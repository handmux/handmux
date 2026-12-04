import type { InboxCurrentActivity } from '../agent-runtime/inboxTypes.js';
import type { AgentRunRef } from '../agent-runtime/run.js';

export type ReadResourceInbox = (run: AgentRunRef) => InboxCurrentActivity | undefined;

export interface ProjectResourceStatus {
  status?: 'unstarted' | 'idle' | 'running' | 'done' | 'stopped';
  activityAt?: number;
}

function validActivityTime(value?: number): number {
  return value && value > 0 && value <= 8.64e15 ? value : 0;
}

export function resourceActivityAt(windowActivityAt?: number, inbox?: InboxCurrentActivity): number | undefined {
  const inboxAt = validActivityTime(inbox?.sourceOccurredAt) || validActivityTime(inbox?.acceptedAt);
  if (inbox?.state === 'done' || inbox?.state === 'error') return inboxAt || undefined;
  return Math.max(validActivityTime(windowActivityAt), inboxAt) || undefined;
}

export function liveResourceStatus(fallback: 'idle' | 'running' | undefined, windowActivityAt?: number, inbox?: InboxCurrentActivity): ProjectResourceStatus {
  let status: ProjectResourceStatus['status'] = fallback;
  if (inbox?.state === 'done') status = inbox.terminalUnread ? 'done' : 'idle';
  if (inbox?.state === 'working' || inbox?.state === 'waiting') status = 'running';
  const activityAt = resourceActivityAt(windowActivityAt, inbox);
  return { ...(status ? { status } : {}), ...(activityAt ? { activityAt } : {}) };
}
