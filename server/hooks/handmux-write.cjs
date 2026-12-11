#!/usr/bin/env node
// handmux hook writer. Updates one JSON latest-state file keyed by tmux pane and, when configured,
// reports the Agent named by HANDMUX_AGENT (its notify script sets it) — defaulting to claude so an
// already-deployed script keeps writing exactly what it wrote before.
// appends the same effective lifecycle edge to a bounded durable Connector spool. Invoked by notify.sh:
//   node handmux-write.cjs <file> <pane> <src> <ts> <host> <event-dir>
//     [claude-pid] [claude-lstart] [claude-tty]
//
// .cjs (not .js): runs standalone via `node <file>`, including from ~/.claude/hooks (no package.json) —
// .cjs forces CommonJS everywhere; a bare .js under the server tree ("type":"module") would be ESM and
// break require().
//
// Why node (not pure shell): the file is a single JSON object, so each event is a read-modify-write that
// must parse JSON and not clobber other panes — shell can't do that safely. The user runs many Claude
// panes at once, so hooks fire concurrently: we take a short O_EXCL lock (stealing a stale one) around
// the read-modify-write and replace atomically (tmp + rename), so concurrent writers don't lose updates
// or corrupt the file. Best-effort throughout and silent — the hook is fire-and-forget and must never
// fail Claude (the shell wrapper swallows errors and always exits 0).
const fs = require('node:fs');

// Which Agent this state and spool belong to. This writer is shared by every Agent's notify script, so the
// marking comes from the caller instead of a literal here.
const AGENT = String(process.env.HANDMUX_AGENT || '').trim() || 'claude';
const path = require('node:path');

const crypto = require('node:crypto');

const [
  , , file, pane, src, ts, host = '', eventDirectory = '',
  claudePid = '', claudeStartedAt = '', claudeTty = '',
] = process.argv;
if (!file || !pane || !src) process.exit(0);

function processFingerprint() {
  const pid = Number(String(claudePid).trim());
  // The Hook reports the platform's start value (see handmux-notify.sh): a raw procfs tick on Linux, an
  // lstart string on macOS. A digit-only value stays numeric — Date.parse would make it NaN.
  const rawStartedAt = String(claudeStartedAt).trim();
  const startedAt = /^\d+$/.test(rawStartedAt) ? Number(rawStartedAt) : Date.parse(rawStartedAt);
  const rawTty = String(claudeTty).trim();
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(startedAt)
    || !rawTty || rawTty === '?' || rawTty === '??') return undefined;
  return {
    pid,
    startedAt,
    tty: rawTty.startsWith('/dev/') ? rawTty : `/dev/${rawTty}`,
  };
}

const sourceProcess = processFingerprint();

function sameSourceProcess(previous) {
  const prior = previous?.process;
  if (!sourceProcess || !prior) return true; // retain compatibility with rows from older Hook versions
  return prior.pid === sourceProcess.pid
    && prior.startedAt === sourceProcess.startedAt
    && prior.tty === sourceProcess.tty;
}

// Same generation, but only on positive evidence. sameSourceProcess above answers "may I REVOKE what this row
// says?", and there an absent fingerprint is deliberately permissive — the Runtime independently verifies the
// process before anything is published. Carrying a pane's session forward is the opposite kind of claim: it
// ASSERTS "this pane is running that session", so an unproven match must not license it. Without that
// distinction a fingerprint that could not be determined (measured: a pane TTY carrying two rows) would let a
// brand-new process inherit a dead session's binding, and the phone's 对话 entry would open onto a stranger's
// transcript.
function sameKnownProcess(previous) {
  const prior = previous?.process;
  if (!sourceProcess || !prior) return false;
  return prior.pid === sourceProcess.pid
    && prior.startedAt === sourceProcess.startedAt
    && prior.tty === sourceProcess.tty;
}

// A pane's SESSION is a property of the pane, not of whichever event happens to arrive next. Some
// Notifications carry no session_id at all — measured live: CodeBuddy fires `auth_success` for every running
// instance when its token refreshes, and two panes lost their binding in the same second — and this row is
// exactly where everything downstream reads that binding from: the Connector derives the run's session from
// it, and the phone's 对话 entry depends on it. Replacing the row wholesale with a session-less event erased
// the binding until that pane's next prompt, which for an idle pane can be a long time.
//
// Carry the identity forward when the event has none — but only while the same process owns the pane, so a
// replacement process can never inherit the session of a dead one. `cwd` is deliberately not carried: it can
// legitimately change between events, and the transcript is already identified by session (or by the pid
// registry, which knows the pane's own cwd).
// The only Notifications that say anything about the pane's turn — everything else is noise that must not
// overwrite the row (see the branch in update()). Both kinds are the same two the readers classify.
const PANE_STATE_NOTIFICATIONS = new Set(['permission_prompt', 'idle_prompt']);

const PANE_IDENTITY_FIELDS = ['session_id', 'transcript_path'];
function withPaneIdentity(payload, previous) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const prior = previous && previous.payload;
  if (!prior || typeof prior !== 'object' || Array.isArray(prior) || !sameKnownProcess(previous)) return payload;
  const missing = PANE_IDENTITY_FIELDS.filter((field) => (
    payload[field] === undefined && prior[field] !== undefined
  ));
  if (missing.length === 0) return payload;
  return Object.fromEntries([
    ...Object.entries(payload),
    ...missing.map((field) => [field, prior[field]]),
  ]);
}

let payload = {};
try { payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { /* unreadable stdin → {} */ }

// idle_prompt ("been idle ~60s") is decided in update() against the pane's PRIOR state: it either trails
// a resting state (done/needs → drop, so it can't bump ts and re-surface an already-cleared 已完成) or it
// terminates an ESC-interrupted working turn (→ clear the stuck 进行中). Flag it here; the read-modify-
// write under the lock — the only place we can read the prior state safely — makes the call.
const isIdle = src === 'notify' && payload && payload.notification_type === 'idle_prompt';
const isPermission = src === 'notify' && payload?.notification_type === 'permission_prompt';

function matchingCodeBuddyPermissionRequest(nextPayload, previous) {
  if (AGENT !== 'codebuddy' || !isPermission || previous?.agent !== AGENT || !sameKnownProcess(previous)) return undefined;
  let request;
  if (previous.src === 'permreq') request = previous.payload;
  if (previous.src === 'notify' && previous.payload?.notification_type === 'permission_prompt') {
    request = previous.permissionRequest;
  }
  if (request?.tool_name !== 'REPL' || !request.session_id || !request.transcript_path
    || request.session_id !== nextPayload.session_id || request.transcript_path !== nextPayload.transcript_path
    || ['tool_use_id', 'call_id', 'generation_id'].some((field) => (
      nextPayload[field] !== undefined && nextPayload[field] !== request[field]
    ))) return undefined;

  // Keep the notification as the lifecycle edge. Only the latest-state row needs the original request
  // evidence, which the server still verifies against the current transcript and screen before use.
  const { session_id, transcript_path, tool_name, tool_use_id, call_id, generation_id, tool_input } = request;
  return { session_id, transcript_path, tool_name, tool_use_id, call_id, generation_id, tool_input };
}

// Synchronous nap without busy-spinning (the hook runs async, so a few ms is free). SharedArrayBuffer
// may be unavailable in odd runtimes — fall back to a tiny busy loop so the lock retry still paces.
const nap = (ms) => {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } }
};

function ensurePrivateDirectory(directory) {
  const resolved = path.resolve(directory);
  const parsed = path.parse(resolved);
  const parts = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  const privateRoot = parts.indexOf('.handmux');
  if (privateRoot < 0) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return;
  }
  for (let i = privateRoot; i < parts.length; i++) {
    const current = path.join(parsed.root, ...parts.slice(0, i + 1));
    fs.mkdirSync(current, { recursive: true, mode: 0o700 });
    fs.chmodSync(current, 0o700);
  }
}

const MAX_EVENT_SPOOL_BYTES = 16 * 1024 * 1024;

function readEvent(fileName) {
  try {
    const value = JSON.parse(fs.readFileSync(fileName, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function allocateSequence(minimum = 0) {
  if (!eventDirectory) return null;
  ensurePrivateDirectory(eventDirectory);
  const sequenceFile = path.join(eventDirectory, '.sequence');
  let current = Number.isSafeInteger(minimum) && minimum > 0 ? minimum : 0;
  try {
    const parsed = Number(fs.readFileSync(sequenceFile, 'utf8'));
    if (Number.isSafeInteger(parsed) && parsed >= 0) current = Math.max(current, parsed);
  } catch { /* first event */ }
  if (current === 0) {
    try {
      for (const name of fs.readdirSync(eventDirectory)) {
        const match = /^event-(\d+)-/.exec(name);
        if (match) current = Math.max(current, Number(match[1]) || 0);
      }
    } catch { /* empty spool */ }
  }
  const next = current + 1;
  const temporary = `${sequenceFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, String(next), { mode: 0o600 });
  fs.renameSync(temporary, sequenceFile);
  fs.chmodSync(sequenceFile, 0o600);
  return next;
}

function safeSequence(minimum = 0) {
  try { return allocateSequence(minimum); } catch { return null; }
}

function writeGapMarker(value) {
  if (!value || !value.paneId) return;
  const paneKey = crypto.createHash('sha256').update(String(value.paneId)).digest('hex').slice(0, 16);
  const marker = path.join(eventDirectory, `gap-${paneKey}.json`);
  const temporary = `${marker}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({
    version: 1,
    type: 'gap',
    agent: AGENT,
    eventId: `${AGENT}-gap-${Date.now()}-${process.pid}`,
    paneId: value.paneId,
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
    ...(value.process ? { process: value.process } : {}),
  }), { mode: 0o600 });
  fs.renameSync(temporary, marker);
  fs.chmodSync(marker, 0o600);
}

function pruneEventSpool() {
  const entries = [];
  let total = 0;
  for (const name of fs.readdirSync(eventDirectory)) {
    if (!/^event-\d+-\d+\.json$/.test(name)) continue;
    const eventFile = path.join(eventDirectory, name);
    try {
      const size = fs.statSync(eventFile).size;
      entries.push({ name, file: eventFile, size });
      total += size;
    } catch { /* concurrently consumed */ }
  }
  entries.sort((first, second) => first.name.localeCompare(second.name));
  const gaps = new Map();
  for (const entry of entries) {
    if (total <= MAX_EVENT_SPOOL_BYTES) break;
    const dropped = readEvent(entry.file);
    if (dropped?.paneId) gaps.set(dropped.paneId, {
      paneId: dropped.paneId,
      sessionId: dropped.sessionId,
      process: dropped.process,
    });
    try { fs.unlinkSync(entry.file); total -= entry.size; } catch { /* already consumed */ }
  }
  for (const gap of gaps.values()) writeGapMarker(gap);
}

function writeBridgeEvent(sequence, rawTs, payload) {
  if (!eventDirectory || !Number.isSafeInteger(sequence)) return;
  const sessionId = typeof payload?.session_id === 'string' ? payload.session_id : undefined;
  const event = {
    version: 1,
    type: 'event',
    agent: AGENT,
    eventId: `${AGENT}-hook-${sequence}`,
    sequence,
    paneId: pane,
    src,
    sourceOccurredAt: Number(rawTs) || 0,
    ...(sessionId ? { sessionId } : {}),
    ...(sourceProcess ? { process: sourceProcess } : {}),
    payload,
  };
  const final = path.join(
    eventDirectory,
    `event-${String(sequence).padStart(16, '0')}-${process.pid}.json`,
  );
  const temporary = `${final}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(event), { mode: 0o600 });
  fs.renameSync(temporary, final);
  fs.chmodSync(final, 0o600);
  pruneEventSpool();
}

try {
  ensurePrivateDirectory(path.dirname(file));
  if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
} catch { /* ignore */ }

function update() {
  let obj = {};
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) obj = j; }
  catch { /* fresh / corrupt / half-written → start clean */ }
  const previous = obj[pane];
  const prevSrc = previous && previous.src;
  const permissionSuggestions = previous?.payload?.permission_suggestions;
  const previousRequestShowsPermission = AGENT !== 'codebuddy'
    || (Array.isArray(permissionSuggestions) && permissionSuggestions.length > 0);
  const previousIsCodeBuddyRepl = AGENT === 'codebuddy' && previous?.payload?.tool_name === 'REPL';
  const nextPayload = withPaneIdentity(payload, previous);
  const permissionRequest = matchingCodeBuddyPermissionRequest(nextPayload, previous);
  const sequenceFloor = Object.values(obj).reduce((maximum, value) => (
    Number.isSafeInteger(value?.sequence) ? Math.max(maximum, value.sequence) : maximum
  ), 0);
  let applied = true;
  if (isIdle) {
    // idle after a resting state (done/needs/nothing) is just the "still waiting" reminder → drop and
    // leave the file as it was (recording it would bump ts and re-surface an already-cleared 已完成).
    // idle after a WORKING turn (prompt/resume) that never got a Stop = an ESC interrupt / walk-away —
    // no Stop hook fires there, so idle is the only signal the turn ended. Without this the pane would
    // stay latched at 进行中 forever; treat it as a soft end and clear the pane.
    if (prevSrc === 'prompt' || prevSrc === 'resume') { delete obj[pane]; }
    else applied = false;                                    // resting → drop without writing
  } else if (src === 'start' && payload?.source === 'compact' && prevSrc === 'compact'
    && typeof payload.prompt_id === 'string' && payload.prompt_id.length > 0
    && payload.prompt_id === previous?.payload?.prompt_id
    && typeof payload.session_id === 'string' && payload.session_id.length > 0
    && payload.session_id === previous?.payload?.session_id
    && sameSourceProcess(previous)
    && Number(ts) > 0 && Number(ts) <= previous.ts) {
    // Native Claude invokes SessionStart(compact) before PostCompact, but async Hook processes can
    // finish out of order. Do not replace the completed state with an earlier-started Hook from that
    // same prompt. Timestamp + prompt/session scope keeps later independent compactions intact.
    applied = false;
  } else if (isPermission
    && prevSrc === 'permreq' && previousRequestShowsPermission
    && (!previousIsCodeBuddyRepl || permissionRequest !== undefined)
    && sameSourceProcess(previous)
    && (!previous?.payload?.session_id || !payload?.session_id
      || previous.payload.session_id === payload.session_id)) {
    // CodeBuddy's detailed REPL approval also needs a matching request identity. A new prompt can
    // arrive under the same pane session, and keeping the older request could expose stale details.
    applied = false;
  } else if (src === 'notify' && !PANE_STATE_NOTIFICATIONS.has(payload?.notification_type)) {
    // A Notification this pipeline does not act on — measured live: `auth_success`, which CodeBuddy fires
    // for every running instance when its token refreshes (CodeBuddy's vocabulary also has
    // `elicitation_dialog`, which no reader maps either). It reports nothing about the pane's turn, yet
    // recording it as the pane's `src` REPLACED what the pane was actually doing — and this row is the only
    // place the Connector, the roster and the conversation Core read that from. The pane's state then
    // resolved to nothing at all: measured on this machine, two panes sat at an unresolvable state for
    // hours, and a message queued for one of them waited for `idle` for seventeen hours without ever being
    // sent (the Core only dispatches a queue when the session reads idle). It also cleared a live card —
    // including 需要你, when a token refresh happened while a gate was open — and erased the pane's session
    // binding on the way, which is the other half of what this function guards.
    //
    // So ignore the noise rather than let it ratchet the pane's record to "nothing known". The pane keeps
    // the last event that actually said something, exactly as the two branches above keep a richer or a
    // resting row.
    applied = false;
  } else if (src === 'end') {
    // SessionEnd drops the pane on a clean exit. But /clear (and /resume) END the old session AND START a
    // new one — SessionEnd(old) + SessionStart(new) fire as two async hooks, in either order. A late end for
    // the OLD session must NOT wipe the NEW session's binding: only drop when what we currently hold IS the
    // ending session (or neither side carries a session_id to compare — preserve the plain clean-exit drop).
    const curSid = obj[pane] && obj[pane].payload && obj[pane].payload.session_id;
    const endSid = payload && payload.session_id;
    if (!curSid || !endSid || curSid === endSid) delete obj[pane];
    else applied = false;
  } else {
    // sequence is allocated under the same pane-state lock, so independently spawned async hooks share
    // one durable source order. Existing readers ignore the additive field.
    const sequence = safeSequence(sequenceFloor);
    obj[pane] = {
      ts: Number(ts) || 0, src, host, payload: nextPayload, agent: AGENT,
      ...(sourceProcess ? { process: sourceProcess } : {}),
      ...(sequence === null ? {} : { sequence }),
      ...(permissionRequest ? { permissionRequest } : {}),
    };
  }
  if (!applied) return;
  const sequence = src === 'end' || isIdle ? safeSequence(sequenceFloor) : obj[pane]?.sequence;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(tmp, file);                                   // atomic: a torn write can't corrupt the file
  fs.chmodSync(file, 0o600);
  try { writeBridgeEvent(sequence, ts, payload); } catch { /* latest snapshot still recovers */ }
}

const lock = `${file}.lock`;
let held = false;
for (let i = 0; i < 60 && !held; i++) {                       // ~0.9s budget; never corrupt order locklessly
  try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); held = true; } // O_EXCL → atomic "I hold it"
  catch {
    try { if (Date.now() - fs.statSync(lock).mtimeMs > 3000) fs.unlinkSync(lock); } catch { /* steal a stale lock */ }
    nap(15);
  }
}
if (held) {
  try { update(); } catch { /* best effort */ }
  try { fs.unlinkSync(lock); } catch { /* ignore */ }
}
