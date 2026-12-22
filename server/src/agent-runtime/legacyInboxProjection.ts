import type { LivePane } from './adapter.js';
import { findCurrentTerminalNotification } from './inbox.js';
import type { InboxRecord, InboxServiceSnapshot, InboxState } from './inboxTypes.js';
import type { AgentRunRef } from './run.js';

export interface LegacyPaneAgentState {
  session?: string;
  sessionLabel?: string;
  window?: string;
  windowName?: string;
  windowAutoName?: string;
  kind: 'working' | 'permission' | 'done' | 'error' | null;
  msg: string;
  ts?: number;
  agent: string;
  terminalUnread?: boolean;
  terminalNotificationId?: string;
}

const LEGACY_KIND: Readonly<Record<InboxState, Exclude<LegacyPaneAgentState['kind'], null>>> = {
  working: 'working',
  waiting: 'permission',
  done: 'done',
  error: 'error',
};

const LEGACY_MESSAGE: Readonly<Record<InboxState, string>> = {
  working: '进行中',
  waiting: '需要你',
  done: '已完成',
  error: '出错',
};

function sameRun(record: InboxRecord, run: AgentRunRef): boolean {
  return record.run.agentId === run.agentId
    && record.run.paneId === run.paneId
    && record.run.runId === run.runId
    && record.run.sessionId === run.sessionId;
}

// Temporary compatibility projection for the existing phone roster. Runtime/Inbox remain the only
// identity and state authorities; tmux contributes presentation location only.
export function projectLegacyInboxStates({
  snapshot,
  runs,
  panes,
  allowedSessions,
}: {
  snapshot: InboxServiceSnapshot;
  runs: readonly AgentRunRef[];
  panes: readonly LivePane[];
  allowedSessions: readonly string[] | null;
}): Record<string, LegacyPaneAgentState> {
  const allowed = allowedSessions === null ? null : new Set(allowedSessions);
  const paneById = new Map(panes.map((pane) => [pane.paneId, pane]));
  const recordByRun = new Map(snapshot.records.map((record) => [record.run.runId, record]));
  const out: Record<string, LegacyPaneAgentState> = {};
  for (const run of runs) {
    const pane = paneById.get(run.paneId);
    if (allowed && (!pane || !allowed.has(pane.sessionName))) continue;
    const record = recordByRun.get(run.runId);
    const current = record && sameRun(record, run) ? record : undefined;
    const terminal = current && (current.state === 'done' || current.state === 'error');
    const notification = findCurrentTerminalNotification(snapshot.terminalNotifications, current);
    const displayTime = terminal
      ? current?.sourceOccurredAt ?? current?.acceptedAt
      : current?.acceptedAt;
    out[run.paneId] = {
      ...(pane === undefined ? {} : {
        session: pane.sessionName,
        ...(pane.sessionLabel !== undefined ? { sessionLabel: pane.sessionLabel } : {}),
        window: pane.windowId,
        windowName: pane.windowName,
        ...(pane.windowAutoName ? { windowAutoName: pane.windowAutoName } : {}),
      }),
      kind: current ? LEGACY_KIND[current.state] : null,
      // `reason` is a machine-readable state code. Adapters may use it for recovery/diagnostics,
      // but the user-facing roster must never render values such as `agent_end_idle` verbatim.
      msg: current?.message ?? (current ? LEGACY_MESSAGE[current.state] : ''),
      ...(displayTime === undefined ? {} : { ts: displayTime }),
      agent: run.agentId,
      ...(terminal ? { terminalUnread: !!notification && notification.readAt === undefined } : {}),
      ...(notification === undefined ? {} : { terminalNotificationId: notification.id }),
    };
  }
  return out;
}
