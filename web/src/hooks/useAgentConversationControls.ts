import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  conversationPermissionAction,
  conversationGoalAction,
  conversationQueueAction,
  executeConversationCommand,
  readConversationControls,
} from '../agentConversationControlsApi.js';
import type {
  ConversationCommand,
  ConversationActivity,
  ConversationPermissionSnapshot,
  ConversationControlsSnapshot,
  ConversationGoal,
  ConversationPermissionMode,
  ConversationQueueEditLease,
  ConversationSubmissionActionResult,
} from '../agentConversationControlsApi.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { UnauthorizedError } from '../apiErrors.js';
import type { AgentConversationIdentity } from './useAgentConversation.js';

export interface AgentConversationControlsController {
  status: 'idle' | 'loading' | 'ready' | 'degraded' | 'error';
  error: string | null;
  snapshot: ConversationControlsSnapshot | null;
  snapshotIsCurrent?: boolean;
  busy: boolean;
  refresh(): Promise<void>;
  queueAction(
    action: 'steer' | 'retry' | 'remove' | 'begin_edit' | 'renew_edit' | 'commit_edit' | 'cancel_edit',
    itemId: string,
    options?: {
      token?: string;
      text?: string;
      actionId?: string;
      baseRevision?: number;
      anchor?: { viewId: string; afterItemId?: string };
    },
  ): Promise<ConversationQueueEditLease | ConversationSubmissionActionResult | null>;
  goalAction(
    action: 'start' | 'update' | 'clear',
    options?: { objective?: string; status?: 'active' | 'paused' },
  ): Promise<ConversationGoal | null>;
  setPermission(mode: Exclude<ConversationPermissionMode, 'custom'>): Promise<ConversationPermissionSnapshot>;
  command(command: ConversationCommand): Promise<void>;
}

export class ConversationControlsUnavailableError extends Error {
  constructor() {
    super('Conversation controls unavailable');
  }
}

const errorMessage = (error: unknown): string => (
  error instanceof Error && error.message ? error.message : 'Conversation controls unavailable'
);

const POLL_INTERVAL = 5_000;
const ACTIVE_POLL_DELAYS = [2_000, 3_000];
const FOREGROUND_WAKE_WINDOW = 100;

const emptyState = {
  status: 'idle', error: null, snapshot: null, snapshotIsCurrent: false, busy: false,
} as const;

type ControlsState = Pick<AgentConversationControlsController, keyof typeof emptyState> & {
  display: AgentConversationIdentity | null;
  binding: AgentRunRef | null;
};

interface ControlsOwner {
  binding: AgentRunRef;
  refresh(burst: boolean): Promise<void>;
  mutate<T>(work: (run: AgentRunRef) => Promise<T>): Promise<T>;
}

function hasQueueChange(
  previous: ConversationControlsSnapshot | null, next: ConversationControlsSnapshot,
): boolean {
  const items = next.queue?.items;
  const priorItems = previous?.queue?.items ?? [];
  return items?.some((item, index) => {
    const prior = priorItems[index];
    return item.id !== prior?.id || item.state !== prior.state
      || item.autoDispatchBlockedReason !== prior.autoDispatchBlockedReason;
  }) === true || (items !== undefined && items.length !== priorItems.length);
}

function mergeSnapshot(
  previous: ConversationControlsSnapshot | null, next: ConversationControlsSnapshot,
): ConversationControlsSnapshot {
  if (!previous || !next.slotErrors) return next;
  const merged = { ...next };
  for (const slot of ['queue', 'goal', 'plan', 'context', 'permission', 'commands'] as const) {
    if (!next.slotErrors[slot]) continue;
    const keys = slot === 'goal' ? [slot, 'goalActions'] as const
      : slot === 'permission' ? [slot, 'permissionCanUpdate'] as const : [slot];
    for (const key of keys) {
      if (key in previous) Object.assign(merged, { [key]: previous[key] });
      else delete merged[key];
    }
  }
  return merged;
}

export function useAgentConversationControls(
  run: AgentRunRef | null,
  enabled: boolean,
  onAuthFail?: () => void,
  displayIdentity?: AgentConversationIdentity | null,
): AgentConversationControlsController {
  const identity = displayIdentity === undefined ? (enabled ? run : null) : displayIdentity;
  const implicitRunId = displayIdentity === undefined ? run?.runId : undefined;
  const display = useMemo(() => identity?.sessionId ? {
    agentId: identity.agentId, paneId: identity.paneId, sessionId: identity.sessionId,
  } : null, [identity?.agentId, identity?.paneId, identity?.sessionId, implicitRunId]);
  // Make each visit a distinct owner even when reopening the exact same run.
  const binding = useMemo(() => enabled && run && display && run.sessionId === display.sessionId
    && run.agentId === display.agentId && run.paneId === display.paneId ? { ...run } : null,
  [enabled, display, run?.agentId, run?.paneId, run?.runId, run?.sessionId]);
  const bindingRef = useRef(binding);
  const ownerRef = useRef<ControlsOwner | null>(null);
  const [state, setState] = useState<ControlsState>({
    ...emptyState, display: null, binding: null,
  });
  const stateRef = useRef(state);
  const authRef = useRef(onAuthFail);
  bindingRef.current = binding;
  stateRef.current = state;
  authRef.current = onAuthFail;

  useEffect(() => {
    setState((current) => ({
      ...emptyState,
      display,
      binding,
      snapshot: display && current.display === display ? current.snapshot : null,
    }));
    if (!binding) return undefined;
    let active = true;
    let controller: AbortController | null = null;
    let timer: number | undefined;
    const retained = stateRef.current.display === display ? stateRef.current.snapshot : null;
    let previous = retained;
    let hasReadLiveSnapshot = false;
    let lastKnownActivity: Exclude<ConversationActivity, 'unknown'> = 'idle';
    let failures = 0;
    let nextActiveDelay = ACTIVE_POLL_DELAYS.length;
    let operation: 'writing' | 'reading' | null = null;
    let refreshAfterOperation: 'wake' | 'activity' | null = null;
    let lastWakeAt = -Infinity;
    const isCurrent = () => active && bindingRef.current === binding;
    const isVisible = () => isCurrent() && !document.hidden;

    const suspend = (): void => {
      window.clearTimeout(timer);
      timer = undefined;
      controller?.abort();
      controller = null;
    };

    const endAccess = (cause: UnauthorizedError): void => {
      active = false;
      suspend();
      setState({ ...emptyState, display, binding, status: 'error', error: errorMessage(cause) });
      authRef.current?.();
    };

    const schedule = (): void => {
      if (!isVisible() || operation || controller || timer !== undefined) return;
      const delay = ACTIVE_POLL_DELAYS[nextActiveDelay] ?? POLL_INTERVAL;
      if (nextActiveDelay < ACTIVE_POLL_DELAYS.length) nextActiveDelay += 1;
      timer = window.setTimeout(() => { timer = undefined; void read(); }, delay);
    };

    const read = async (): Promise<void> => {
      if (!isVisible()) return;
      const request = new AbortController();
      controller = request;
      if (!hasReadLiveSnapshot) setState((current) => ({ ...current, status: 'loading' }));
      const canApply = () => isVisible() && controller === request;
      try {
        const next = await readConversationControls(binding, request.signal);
        if (!canApply()) return;
        const snapshot = mergeSnapshot(previous, next);
        const activity = snapshot.activity ?? snapshot.context?.activity;
        const knownActivity = activity && activity !== 'unknown' ? activity : lastKnownActivity;
        if (knownActivity !== lastKnownActivity || hasQueueChange(previous, snapshot)) nextActiveDelay = 0;
        lastKnownActivity = knownActivity;
        previous = snapshot;
        hasReadLiveSnapshot = true;
        failures = 0;
        const degraded = Object.keys(next.slotErrors ?? {}).length > 0;
        setState((current) => ({
          ...current,
          snapshot,
          snapshotIsCurrent: true,
          status: degraded ? 'degraded' : 'ready',
          error: degraded ? 'Conversation controls are partially unavailable' : null,
        }));
      } catch (cause) {
        if (!canApply()) return;
        if (cause instanceof UnauthorizedError) { endAccess(cause); return; }
        failures += 1;
        nextActiveDelay = ACTIVE_POLL_DELAYS.length;
        setState((current) => ({
          ...current, error: errorMessage(cause),
          snapshotIsCurrent: false,
          status: current.snapshot && failures < 3 ? 'degraded' : 'error',
        }));
      } finally {
        if (controller === request) {
          controller = null;
          schedule();
        }
      }
    };

    const refresh = async (burst: boolean, reconnected = false): Promise<void> => {
      if (!isCurrent()) return;
      if (burst) nextActiveDelay = 0;
      if (document.hidden) return;
      if (operation) {
        // Let the mutation finish its post-write read. A later send needs its own read afterward.
        if (burst) refreshAfterOperation = 'activity';
        else if (operation === 'writing' || reconnected || !controller) refreshAfterOperation ??= 'wake';
        return;
      }
      suspend();
      await read();
    };

    const mutate = async <T,>(work: (run: AgentRunRef) => Promise<T>): Promise<T> => {
      if (!isCurrent() || operation !== null || (retained && !hasReadLiveSnapshot)) {
        throw new ConversationControlsUnavailableError();
      }
      // A pre-write read can never apply after a mutation or postpone its readback.
      suspend();
      operation = 'writing';
      setState((current) => ({ ...current, busy: true, error: null }));
      try {
        const result = await work(binding);
        if (isCurrent()) {
          operation = 'reading';
          refreshAfterOperation = null;
          nextActiveDelay = 0;
          await read();
        }
        return result;
      } catch (cause) {
        if (isCurrent()) {
          if (cause instanceof UnauthorizedError) endAccess(cause);
          else setState((current) => ({ ...current, error: errorMessage(cause) }));
        }
        throw cause;
      } finally {
        if (isCurrent()) {
          const needsReadback = refreshAfterOperation;
          operation = null;
          refreshAfterOperation = null;
          setState((current) => ({ ...current, busy: false }));
          if (needsReadback) void refresh(needsReadback === 'activity');
          else schedule();
        }
      }
    };

    const wake = (online = false): void => {
      if (!isVisible()) return;
      const now = Date.now();
      if (!online && now - lastWakeAt < FOREGROUND_WAKE_WINDOW) return;
      lastWakeAt = now;
      void refresh(false, online);
    };
    const onVisibility = (): void => {
      if (document.hidden) {
        lastWakeAt = -Infinity;
        suspend();
      } else wake();
    };
    const onForeground = (): void => wake();
    const onOnline = (): void => wake(true);
    ownerRef.current = { binding, refresh, mutate };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onForeground);
    window.addEventListener('focus', onForeground);
    window.addEventListener('online', onOnline);
    wake();
    return () => {
      active = false;
      suspend();
      ownerRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onForeground);
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('online', onOnline);
    };
  }, [binding, display]);

  const refresh = useCallback(async (): Promise<void> => {
    const owner = ownerRef.current;
    if (owner?.binding === binding) await owner.refresh(true);
  }, [binding]);

  const mutate = async <T,>(work: (run: AgentRunRef) => Promise<T>): Promise<T> => {
    const owner = ownerRef.current;
    if (!owner || owner.binding !== binding) throw new ConversationControlsUnavailableError();
    return owner.mutate(work);
  };
  const current = state.binding === binding && state.display === display ? state
    : { ...emptyState, status: binding ? 'loading' as const : 'idle' as const };
  return {
    status: current.status,
    error: current.error,
    snapshot: display && state.display === display ? state.snapshot : null,
    snapshotIsCurrent: current.snapshotIsCurrent ?? false,
    busy: current.busy,
    refresh,
    queueAction: (action, itemId, options = {}) => mutate((active) => conversationQueueAction(active, {
      action, itemId, ...options,
    })),
    goalAction: (action, options = {}) => mutate((active) => conversationGoalAction(active, {
      action, ...options,
    })),
    setPermission: (permissionMode) => mutate((active) => conversationPermissionAction(active, {
      action: 'set_permission', permissionMode,
    })),
    command: (command) => mutate((active) => executeConversationCommand(active, command)),
  };
}
