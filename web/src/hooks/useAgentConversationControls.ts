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

export interface AgentConversationControlsController {
  status: 'idle' | 'loading' | 'ready' | 'degraded' | 'error';
  error: string | null;
  snapshot: ConversationControlsSnapshot | null;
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

const errorMessage = (error: unknown): string => (
  error instanceof Error && error.message ? error.message : 'Conversation controls unavailable'
);

const POLL_INTERVAL = 5_000;
const ACTIVE_POLL_DELAYS = [2_000, 3_000];
const FOREGROUND_WAKE_WINDOW = 100;

const emptyState = { status: 'idle', error: null, snapshot: null, busy: false } as const;

type ControlsState = Pick<AgentConversationControlsController, keyof typeof emptyState>;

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
): AgentConversationControlsController {
  // Make each visit a distinct owner even when reopening the exact same run.
  const binding = useMemo(() => enabled && run?.sessionId ? { ...run } : null,
    [enabled, run?.agentId, run?.paneId, run?.runId, run?.sessionId]);
  const bindingRef = useRef(binding);
  const ownerRef = useRef<ControlsOwner | null>(null);
  const [state, setState] = useState<ControlsState & { binding: AgentRunRef | null }>({
    ...emptyState, binding: null,
  });
  const authRef = useRef(onAuthFail);
  bindingRef.current = binding;
  authRef.current = onAuthFail;

  useEffect(() => {
    setState({ ...emptyState, binding });
    if (!binding) return undefined;
    let active = true;
    let controller: AbortController | null = null;
    let timer: number | undefined;
    let previous: ConversationControlsSnapshot | null = null;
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
      if (!previous) setState((current) => ({ ...current, status: 'loading' }));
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
        failures = 0;
        const degraded = Object.keys(next.slotErrors ?? {}).length > 0;
        setState((current) => ({
          ...current, snapshot, status: degraded ? 'degraded' : 'ready',
          error: degraded ? 'Conversation controls are partially unavailable' : null,
        }));
      } catch (cause) {
        if (!canApply()) return;
        if (cause instanceof UnauthorizedError) authRef.current?.();
        failures += 1;
        nextActiveDelay = ACTIVE_POLL_DELAYS.length;
        setState((current) => ({
          ...current, error: errorMessage(cause),
          status: previous && failures < 3 ? 'degraded' : 'error',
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
      if (!isCurrent() || operation !== null) throw new Error('Conversation controls unavailable');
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
          if (cause instanceof UnauthorizedError) authRef.current?.();
          setState((current) => ({ ...current, error: errorMessage(cause) }));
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
  }, [binding]);

  const refresh = useCallback(async (): Promise<void> => {
    const owner = ownerRef.current;
    if (owner?.binding === binding) await owner.refresh(true);
  }, [binding]);

  const mutate = async <T,>(work: (run: AgentRunRef) => Promise<T>): Promise<T> => {
    const owner = ownerRef.current;
    if (!owner || owner.binding !== binding) throw new Error('Conversation controls unavailable');
    return owner.mutate(work);
  };
  const current = state.binding === binding ? state
    : { ...emptyState, status: binding ? 'loading' as const : 'idle' as const };
  return {
    status: current.status,
    error: current.error,
    snapshot: current.snapshot,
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
