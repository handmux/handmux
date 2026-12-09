import { assertRequestAuthority } from './requestAuthority.js';
import { isInteractionOtherText } from './agent-runtime/interactionTypes.js';
import { parsePendingPrompt, pendingPromptIdentity } from './pendingPrompt.js';
import type { PendingPrompt } from './pendingPrompt.js';

export interface PaneInputCommands {
  exitCopyModeIfActive(paneId: string): Promise<unknown>;
  sendText(paneId: string, text: string, beforeWrite?: () => Promise<void>): Promise<unknown>;
  sendEnter(paneId: string): Promise<unknown>;
  sendKey(paneId: string, key: string): Promise<unknown>;
}

export interface PaneInputGuard {
  validate(): boolean | Promise<boolean>;
}

export interface PanePromptResult {
  nativeMutation: boolean;
}

const SUBMIT_GAP_MS = 120;
const paneInputTails = new Map<string, Promise<void>>();
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Every product surface that writes to a tmux pane shares this one per-pane critical section. Keeping
// text + submit in the same operation prevents two clients from interleaving `paste-buffer` and Enter.
export async function serializePaneInput<T>(paneId: string, operation: () => Promise<T>): Promise<T> {
  const previous = paneInputTails.get(paneId) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => { assertRequestAuthority(); return operation(); });
  const tail = current.then(() => {}, () => {});
  paneInputTails.set(paneId, tail);
  try {
    return await current;
  } finally {
    if (paneInputTails.get(paneId) === tail) paneInputTails.delete(paneId);
  }
}

// One-line native editor, as every Claude-lineage TUI draws it: `<prompt> value` on the cursor's line with
// a rule above and below. Wrapped input, attachments, selection menus and unknown layouts fail closed
// (null) — the caller must never delete content it could not read. Callers send End first: placeholder text
// is painted after the cursor but is not part of the editor, while real text leaves the cursor at its end.
// `hint` strips a right-aligned footer the editor paints inside that same line (e.g. CodeBuddy's "↵ send").
//
// Trailing blanks are removed before the line is judged, because how the EMPTY editor looks is not stable:
// Claude writes a non-breaking space after its prompt (which a capture keeps), CodeBuddy a plain one (which
// a capture trims as a trailing blank), so a genuinely empty editor arrives as the bare prompt. Reading
// that as unrecognizable — rather than as empty — refused every send to an idle CodeBuddy pane, and even
// refused the step that verifies our own stale prompt had been cleared, since clearing it produces exactly
// that line. Nothing is lost by trimming: a line that carries only the prompt cannot be hiding text, and
// the rules above and below are what prove this line is the editor rather than a prompt character that
// happens to sit somewhere in the transcript.
//
// The rule ABOVE the editor is not always bare either: Claude Code paints the session title inside it
// (`──── my session title ─`), so a pure run of dashes rejected every send in a titled session — reported
// from the field with per-pane captures, all of them empty editors waiting for input. It therefore accepts
// a dash run that opens the line and closes it with the title painted between; the line BELOW stays bare,
// which is what the same captures show (and what keeps an unrelated decorated line from pairing with the
// prompt into a false editor box).
const RULE_RE = /^\u2500{3,}$/;
const TITLED_RULE_RE = /^\u2500{3,}(?:\s*\S.*\s*\u2500{1,})?$/;

// Why a send was refused has to be diagnosable from the log alone. The editor is judged by exact geometry,
// and when a TUI changes its decoration the reader fails closed: the phone tells the user to "handle the
// draft in the terminal" while they look at an empty composer they cannot do anything about. That happened
// twice in one day (an empty CodeBuddy editor arriving as the bare prompt, a Claude composer whose top rule
// carries the session title), and both times the shape had to come from the reporter's own screen capture.
//
// So when — and ONLY when — the editor could not be read at all, the rows around the cursor are recorded.
// A draft we CAN read is somebody's text and is never logged: a readable-but-foreign draft is a normal
// refusal with a known cause and no diagnostic value.
const DETAIL_ROWS = 3;
const DETAIL_ROW_MAX = 120;
const DETAIL_MAX = 600;

export function describeEditorArea(
  screen: string,
  cursor: { cursorX: number; cursorY: number; },
  rows = DETAIL_ROWS,
): string {
  const lines = screen.split('\n');
  const from = Math.max(0, cursor.cursorY - rows);
  const to = Math.min(lines.length - 1, cursor.cursorY + rows);
  const parts = [`cursor=(${cursor.cursorX},${cursor.cursorY})`];
  for (let i = from; i <= to; i++) {
    const line = lines[i] ?? '';
    const clamped = line.length > DETAIL_ROW_MAX ? `${line.slice(0, DETAIL_ROW_MAX)}…` : line;
    // JSON so escapes of control characters cannot break the surrounding log line.
    parts.push(`${i}${i === cursor.cursorY ? '*' : ''}=${JSON.stringify(clamped)}`);
  }
  const detail = parts.join(' ');
  return detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX)}…` : detail;
}

export function singleLineDraft(
  screen: string,
  cursor: { cursorX: number; cursorY: number },
  prompt = '\u276f',
  hint?: RegExp,
): string | null {
  const lines = screen.split('\n');
  const line = lines[cursor.cursorY];
  if (!line || !TITLED_RULE_RE.test(lines[cursor.cursorY - 1]?.trim() ?? '')
    || !RULE_RE.test(lines[cursor.cursorY + 1]?.trim() ?? '')) return null;
  const body = line.trimEnd();
  if (!body.startsWith(prompt)) return null;
  const rest = body.slice(prompt.length);
  if (!rest) return ''; // The prompt and nothing else: the editor is empty.
  if (rest[0] !== ' ' && rest[0] !== '\u00a0') return null;
  const start = prompt.length + 1;
  let value = hint ? rest.slice(1).replace(hint, '') : rest.slice(1);
  value = value.trimEnd();
  if (cursor.cursorX === start) return ''; // Native suggestions are painted here but End does not enter them.
  if (!value || /[\x00-\x1f\x7f]/.test(value) || cursor.cursorX <= start) return null;
  return value;
}

export function sendPanePrompt(
  commands: PaneInputCommands,
  paneId: string,
  text: string,
  guard?: PaneInputGuard,
): Promise<PanePromptResult> {
  return serializePaneInput(paneId, async () => {
    if (guard && !await guard.validate()) return { nativeMutation: false };
    await commands.exitCopyModeIfActive(paneId);
    assertRequestAuthority();
    await commands.sendText(paneId, text);
    if (text) await delay(SUBMIT_GAP_MS);
    assertRequestAuthority();
    await commands.sendEnter(paneId);
    return { nativeMutation: true };
  });
}

// Stop the pane's turn. Escape is the key BOTH providers answer to, measured one screen at a time:
//
//   Claude                Escape stops the turn (its TUI prints `esc to interrupt` while it is running)
//   CodeBuddy 2.156.0     Escape stops it — `⎿ Interrupted by user`, and the running `sleep 90` was gone;
//                         `ctrl+c` did NOT: sent mid-tool, the sleep kept running and the turn kept going.
//                         Its published keybindings list `ctrl+c → app:interrupt`, which is what this used to
//                         send; whatever that binding belongs to, it is not the interrupt the pane's own
//                         footer advertises. One key for both, so there is one place to be wrong.
export function interruptAgentPane(commands: PaneInputCommands, paneId: string): Promise<void> {
  return serializePaneInput(paneId, async () => {
    await commands.exitCopyModeIfActive(paneId);
    assertRequestAuthority();
    await commands.sendKey(paneId, 'Escape');
  });
}

// Answer a menu that is on the pane. Which key does it depends on the SCREEN, not on the provider — every
// combination below was measured against live panes (CodeBuddy 2.156.0, 2026-09-21), one screen at a time:
//
//   model question menu   `❯ 1. … / 2. … / 3. Type something`   digit ignored; ↓ moves; Enter selects
//   review screen         `❯ 1. Submit answers / 2. Cancel`     digit commits; ↓/↑ + Enter commit
//   permission gate       ` > 1. Yes / 2. … / 3. No, …`         digit commits
//
// And Claude Code's own picker, read out of its bundle (2.1.278) because no live Claude turn could be run:
//
//   if (key.length === 1 && key >= "1" && key <= "9") { … nme(Number(key) - 1) }  // nme = the SAME move
//   else if (key === "return") { … l8(Wm) }                                       // …that ↑/↓ call; THIS commits
//
// So on Claude's question menu a digit moves the highlight and never commits by itself, and on CodeBuddy's it
// is not handled at all. Question menus are therefore answered by walking the cursor and pressing Enter on
// BOTH providers; the digit is used only on a permission gate, where it is measured to commit AND is the
// safer key — it names the row instead of stepping to it, so a misread cursor cannot commit a different
// answer than the user tapped, which on a gate would mean approving something else.
//
// The walk verifies the cursor arrived before pressing Enter. That check is the point of the split: a
// swallowed arrow means nothing happens until Enter turns it into the WRONG row, while a swallowed digit
// simply does nothing and is safe to retry. Either way the caller is told the answer did not land instead of
// being handed a success the pane never saw.
export interface PaneMenuCommands extends PaneInputCommands {
  capturePlain(paneId: string): Promise<string>;
}

export function sendPaneMenuChoice(
  commands: PaneMenuCommands,
  paneId: string,
  choice: string,
  expected?: PendingPrompt,
  validate: () => boolean = () => true,
  verifyBeforeWrite?: () => Promise<boolean>,
): Promise<PaneMenuResult> {
  if (!/^[1-9]$/.test(choice)) throw new TypeError('Pane choice requires a single option digit');
  let dispatched = false;
  return serializePaneInput(paneId, async (): Promise<PaneMenuResult> => {
    const requireCurrent = (): void => {
      assertRequestAuthority();
      if (!validate()) throw new Error('The interaction is no longer current');
    };
    const target = Number(choice);
    const readMenu = async () => {
      const menu = parsePendingPrompt(await commands.capturePlain(paneId), expected?.question?.other?.n);
      requireCurrent();
      return expected && menu && pendingPromptIdentity(menu) !== pendingPromptIdentity(expected) ? null : menu;
    };
    requireCurrent();
    if (!await readMenu()) return 'conflict';
    requireCurrent();
    await commands.exitCopyModeIfActive(paneId);
    if (verifyBeforeWrite && !await verifyBeforeWrite()) return 'conflict';
    const menu = await readMenu();
    if (!menu?.options.some((option) => option.n === target)) return 'conflict';
    if (menu.kind === 'permission') {
      requireCurrent();
      dispatched = true;
      await commands.sendKey(paneId, choice);
      return 'sent';
    }
    // The cursor is reported as the option NUMBER it sits on and every numbered row is selectable, so the
    // distance to travel is just the difference.
    const from = menu.cursor ?? target;
    if (from !== target) {
      const key = target > from ? 'Down' : 'Up';
      for (let step = 0; step < Math.abs(target - from); step++) {
        requireCurrent();
        await commands.sendKey(paneId, key);
      }
      if ((await readMenu())?.cursor !== target) return 'conflict';
    }
    requireCurrent();
    dispatched = true;
    await commands.sendKey(paneId, 'Enter');
    return 'sent';
  }).catch(() => dispatched ? 'unknown' : 'conflict');
}

type PaneQuestionCommands = PaneMenuCommands & {
  captureStyled?(paneId: string): Promise<string>;
  paneInfo?(paneId: string): Promise<{ width: number }>;
};
export type PaneQuestionResponse = { type: 'text'; text: string } | { type: 'cancel' };
export type PaneMenuResult = 'sent' | 'conflict' | 'unknown';

export function sendPaneQuestionResponse(
  commands: PaneQuestionCommands,
  paneId: string,
  expected: PendingPrompt,
  response: PaneQuestionResponse,
  validate: () => boolean,
): Promise<PaneMenuResult> {
  const expectedQuestion = expected.question;
  if (!expectedQuestion) return Promise.resolve('conflict');
  const otherNumber = expectedQuestion.other?.n;
  const identity = pendingPromptIdentity(expected);
  let dispatched = false;
  const requireCurrent = (): void => {
    assertRequestAuthority();
    if (!validate()) throw new Error('The interaction is no longer current');
  };
  const captureQuestion = async (): Promise<{ shown: boolean; question: PendingPrompt | null }> => {
    requireCurrent();
    const screen = response.type === 'text' && commands.captureStyled
      ? await commands.captureStyled(paneId) : await commands.capturePlain(paneId);
    const prompt = parsePendingPrompt(screen, otherNumber);
    requireCurrent();
    return {
      shown: !!screen.replace(/\x1b\[[\d;]*m/g, '').trim(),
      question: prompt?.question && pendingPromptIdentity(prompt) === identity ? prompt : null,
    };
  };
  const readQuestion = async (): Promise<PendingPrompt | null> => (await captureQuestion()).question;
  const waitForQuestion = async (check: (prompt: PendingPrompt) => boolean): Promise<PendingPrompt | null> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await delay(35);
      const prompt = await readQuestion();
      if (prompt && check(prompt)) return prompt;
    }
    return null;
  };
  const waitForExit = async (): Promise<PaneMenuResult> => {
    let absent = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await delay(35);
      const { shown, question } = await captureQuestion();
      absent = shown && !question ? absent + 1 : 0;
      if (absent === 2) return 'sent';
    }
    return 'unknown';
  };
  return serializePaneInput(paneId, async (): Promise<PaneMenuResult> => {
    if (!await readQuestion()) return 'conflict';
    requireCurrent();
    await commands.exitCopyModeIfActive(paneId);
    let prompt = await readQuestion();
    if (!prompt) return 'conflict';
    if (response.type === 'cancel') {
      requireCurrent();
      dispatched = true;
      await commands.sendKey(paneId, 'Escape');
      return await waitForExit();
    }
    if (otherNumber === undefined || !isInteractionOtherText(response.text)) return 'conflict';
    const isEmptyOther = (prompt: PendingPrompt): boolean => (
      prompt.question?.other?.focused === true && prompt.question.other.empty
    );
    // Before touching the field the native picker must offer the observed Other row, or already be
    // focused there with a visibly empty editor. An existing terminal draft belongs to its author.
    if (!prompt.question?.other || (!isEmptyOther(prompt) && !/^Type something\.?$/.test(prompt.question.other.value))) return 'conflict';
    if (!isEmptyOther(prompt)) {
      if (prompt.cursor === null || prompt.cursor >= otherNumber || prompt.question.other.focused) return 'conflict';
      for (let row = prompt.cursor + 1; row <= otherNumber; row++) {
        requireCurrent();
        await commands.sendKey(paneId, 'Down');
        prompt = await waitForQuestion((current) => current.cursor === row);
        if (!prompt) return 'conflict';
      }
    }
    const selected = prompt.question?.other;
    if (!selected || !isEmptyOther(prompt)) return 'conflict';
    // Count printable non-ASCII code points conservatively as two cells. If the current pane cannot
    // fit the answer without wrapping, let the user choose whether to send it from the terminal.
    const cells = [...response.text].reduce((width, char) => width + (char.charCodeAt(0) < 128 ? 1 : 2), 0);
    const fitsCurrentWidth = async (column: number): Promise<boolean> => {
      if (!commands.paneInfo) return true;
      const { width } = await commands.paneInfo(paneId);
      return cells + column + 2 <= width;
    };
    if (!await fitsCurrentWidth(selected.column)) return 'conflict';
    const beforePaste = async (): Promise<void> => {
      if (!await fitsCurrentWidth(selected.column)) throw new Error('The answer no longer fits in the pane');
      const current = await readQuestion();
      if (!current || !isEmptyOther(current) || current.question?.other?.column !== selected.column) {
        throw new Error('The question no longer has the verified answer field');
      }
      requireCurrent();
      dispatched = true;
    };
    await commands.sendText(paneId, response.text, beforePaste);
    const entered = await waitForQuestion((current) => current.question?.other?.focused === true
      && !current.question.other.empty && current.question.other.value === response.text.trimEnd());
    if (!entered) return 'unknown';
    requireCurrent();
    await commands.sendEnter(paneId);
    return await waitForExit();
  }).catch(() => dispatched ? 'unknown' : 'conflict');
}
