import { createHash } from 'node:crypto';
import type { CarrierObservation } from '../projectTask/agentLaunch.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import type {
  AdoptedPaneIdentity, AdoptionSource, OwnedAgentTarget, ReleasedProjectCarriers,
} from '../projectTask/agentLaunchStore.js';
import { ProjectTaskError } from '../projectTask/schema.js';
import { tmuxFormat, parseTmuxRows } from '../tmux/format.js';
import type { createOwnedProjectTmux, OwnedProjectIntent } from './ownedProjectTmux.js';

export type PaneAdoption<I> = {
  list(released?: ReleasedProjectCarriers): Promise<AdoptionSource[]>;
  move(intent: I, source: AdoptionSource, beforeMove: () => Promise<void>): Promise<void>;
  discardStaging(intent: I): Promise<boolean>;
};

export function paneIdentity(source: AdoptedPaneIdentity): AdoptedPaneIdentity {
  const { epoch, sessionId, windowId, paneId, runnerPid, tty } = source;
  return { epoch, sessionId, windowId, paneId, runnerPid, tty };
}
export function sourceToken(source: AdoptedPaneIdentity) {
  return createHash('sha256').update(JSON.stringify(Object.values(paneIdentity(source)))).digest('base64url');
}
export function adoptedDisplayName(windowName: string, fallback: string): string {
  // Both project editors accept a single line and at most 120 UTF-16 code units.
  return windowName.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 120).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() || fallback;
}
export function adoptedSessionName(prefix: 'hm-a' | 'hm-t', source: AdoptionSource, fallback: string, operationId: string) {
  const sourceName = source.formerOwner ? source.windowName : [source.sessionName, source.windowName].join('-');
  const slug = sourceName.normalize('NFKC').replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return [prefix, Array.from(slug).slice(0, 48).join('') || fallback, operationId.slice(0, 8)].join('-');
}
export function originalPaneObservation(source: AdoptedPaneIdentity | undefined, observed: CarrierObservation): CarrierObservation {
  if (source && observed.kind === 'owned' && (source.paneId !== observed.target.paneId
    || source.epoch !== observed.target.epoch || source.runnerPid !== observed.target.runnerPid)) return { kind: 'unknown' };
  return observed;
}

type Run = (args: string[]) => Promise<string>;
const changed = () => new ProjectTaskError(
  'PROJECT_AGENT_IDENTITY_MISMATCH', 409, 'Agent or terminal changed. Refresh the list and select it again.',
);
const fields = [
  'pid', 'start_time', 'session_id', 'session_name', 'window_id', 'window_name', 'window_index', 'pane_index',
  'pane_id', 'pane_pid', 'pane_tty', 'pane_current_path', 'pane_dead', 'window_linked', 'HANDMUX_PROJECT_OWNER',
  'HANDMUX_PROJECT_ROLE', 'HANDMUX_PROJECT_TERMINAL', 'pane_width', 'pane_height', 'pane_current_command',
  'HANDMUX_AGENT_PROJECT', 'HANDMUX_PROJECT_OPERATION', 'HANDMUX_TERMINAL_PROJECT',
];
const positive = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

async function ordinaryPanes(run: Run, releasedCarriers?: ReleasedProjectCarriers): Promise<AdoptionSource[]> {
  let output: string;
  try {
    output = await run(['list-panes', '-a', '-F', tmuxFormat(fields)]);
  } catch (error) {
    if (/no server running|no sessions|error connecting to .*No such file/.test(String(error))) return [];
    throw error;
  }
  const candidates: AdoptionSource[] = [];
  for (const row of parseTmuxRows(output, 23, 'adoptable panes')) {
    const [pid, started, sessionId, sessionName, windowId, windowName, wi, pi, paneId, rootPid, tty, cwd,
      dead, linked, ownerToken, roleId, terminalId, width, height, currentCommand, agentProject, operationId, terminalProject] = row;
    if (dead !== '0' || linked !== '0' || (roleId && terminalId) || !tty || !cwd
      || ![pid, started, rootPid, width, height].every(positive) || !/^\$\d+$/.test(sessionId)
      || !/^@\d+$/.test(windowId) || !/^%\d+$/.test(paneId) || !/^\d+$/.test(wi) || !/^\d+$/.test(pi)) continue;

    let formerOwner: AdoptionSource['formerOwner'];
    if (ownerToken || roleId || terminalId) {
      const projectId = terminalId ? terminalProject : agentProject;
      if (![ownerToken, roleId || terminalId, projectId, operationId].every(value => /^[a-zA-Z0-9-]+$/.test(value))) continue;
      formerOwner = { sessionId, ownerToken, roleId, terminalId, projectId, operationId };
    }
    candidates.push({
      epoch: pid + ':' + started, sessionId, sessionName, windowId, windowName, windowIndex: Number(wi),
      paneIndex: Number(pi), paneId, runnerPid: Number(rootPid), tty, cwd, width: Number(width), height: Number(height),
      currentCommand, ...(formerOwner ? { formerOwner } : {}),
    });
  }
  const claims = candidates.flatMap(source => source.formerOwner ? [source.formerOwner] : []);
  const released = claims.length ? releasedCarriers?.(claims) : undefined;
  return candidates.filter(source => !source.formerOwner || released?.has(source.sessionId));
}

function sourceGuard(source: AdoptionSource): string {
  const [pid, started] = source.epoch.split(':');
  const { formerOwner } = source;
  const facts = [
    ['pid', pid], ['start_time', started], ['session_id', source.sessionId], ['window_id', source.windowId],
    ['pane_id', source.paneId], ['pane_pid', source.runnerPid], ['pane_dead', '0'], ['window_linked', '0'],
    ['HANDMUX_PROJECT_OWNER', formerOwner?.ownerToken ?? ''], ['HANDMUX_PROJECT_ROLE', formerOwner?.roleId ?? ''],
    ['HANDMUX_PROJECT_TERMINAL', formerOwner?.terminalId ?? ''],
  ];
  if (formerOwner) {
    facts.push([formerOwner.terminalId ? 'HANDMUX_TERMINAL_PROJECT' : 'HANDMUX_AGENT_PROJECT', formerOwner.projectId], ['HANDMUX_PROJECT_OPERATION', formerOwner.operationId]);
  }
  return facts.map(([key, value]) => '#{==:#{' + key + '},' + value + '}')
    .reduce((left, right) => '#{&&:' + left + ',' + right + '}');
}

export function createPaneAdoption<I>(run: Run, shared: ReturnType<typeof createOwnedProjectTmux>,
  ownedIntent: (intent: I) => OwnedProjectIntent & { source: AdoptedPaneIdentity | undefined }): PaneAdoption<I> {
  const mismatch = 'display-message -p handmux-adoption-changed';
  const stagingGuard = (intent: OwnedProjectIntent, target: OwnedAgentTarget) =>
    '#{&&:' + shared.guard(intent, target) + ',#{==:#{pane_start_command},/bin/sleep 60}}';

  return {
    list: (released?: ReleasedProjectCarriers) => ordinaryPanes(run, released),

    async discardStaging(intent: I) {
      const owned = { ...ownedIntent(intent), phase: 'prepared' as const };
      const observed = await shared.read(owned);
      if (observed.kind === 'missing') return true;
      if (observed.kind !== 'owned' || observed.target.paneId === owned.source?.paneId) return false;
      assertRequestAuthority();
      await run(['if-shell', '-F', '-t', observed.target.paneId, stagingGuard(owned, observed.target),
        'kill-pane -t ' + observed.target.paneId, mismatch]);
      return (await shared.read(owned)).kind === 'missing';
    },

    async move(intent: I, source: AdoptionSource, beforeMove: () => Promise<void>) {
      const owned = ownedIntent(intent);
      let destination = await shared.read(owned);
      if (destination.kind === 'missing') {
        await beforeMove();
        assertRequestAuthority();
        // A short-lived process reserves the destination. Recheck its pane ID, owner, epoch, PID and
        // original command immediately before replacing it with the live source.
        await run([
          'new-session', '-d', '-s', owned.sessionName, '-n', source.windowName.replaceAll('#', '##'), '-c', source.cwd.replaceAll('#', '##'),
          '-x', String(source.width), '-y', String(source.height),
          '-e', 'HANDMUX_PROJECT_OWNER=' + owned.ownerToken, '-e', shared.identityKey + '=' + owned.identityId,
          '-e', 'HANDMUX_PROJECT_OPERATION=' + owned.operationId, '-e', shared.projectKey + '=' + owned.projectId,
          '/bin/sleep', '60',
        ]);
        destination = await shared.read(owned);
      }
      if (destination.kind !== 'owned') throw changed();
      const temporary = destination.target;
      if (temporary.epoch !== source.epoch) throw changed();
      if (temporary.paneId === source.paneId) {
        if (temporary.runnerPid === source.runnerPid) return;
        throw changed();
      }

      // Both guards and the swap/removal execute in one tmux command queue. Command strings include
      // only validated numeric IDs, alphanumeric identifiers and fixed syntax.
      const swap = 'swap-pane -d -s ' + source.paneId + ' -t ' + temporary.paneId + ' ; kill-pane -t ' + temporary.paneId;
      const checkedSwap = "if-shell -F -t " + temporary.paneId + " '" + stagingGuard(owned, temporary) + "' '" + swap + "' '" + mismatch + "'";
      await beforeMove();
      assertRequestAuthority();
      const result = await run(['if-shell', '-F', '-t', source.paneId, sourceGuard(source), checkedSwap, mismatch]);
      if (result.includes('handmux-adoption-changed')) throw changed();
    },
  };
}
