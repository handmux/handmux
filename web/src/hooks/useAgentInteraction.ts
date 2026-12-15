import { useStreamEpoch } from './useStreamEpoch.js';
import { backoffDelay } from '../backoff.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { respondAgentInteraction, streamAgentInteractions } from '../agentInteractionApi.js';
import { UnauthorizedError } from '../apiErrors.js';
import type { AgentRunRef } from '../agentCatalog.js';
import type {
  AgentInteractionValue,
  PendingAgentInteraction,
} from '../agentInteractionTypes.js';
import type { AgentConversationIdentity } from './useAgentConversation.js';

export interface AgentInteractionController {
  pending: PendingAgentInteraction[];
  status: 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'error';
  error: 'unavailable' | 'response_failed' | null;
  respondingId: string | null;
  respond(interaction: PendingAgentInteraction, value: AgentInteractionValue): Promise<void>;
}

const emptyState = {
  pending: [] as PendingAgentInteraction[], status: 'idle', error: null, respondingId: null,
} as const;

type InteractionState = Omit<AgentInteractionController, 'respond'> & {
  display: AgentConversationIdentity | null;
  binding: AgentRunRef | null;
};

function pendingForDisplay(
  state: InteractionState,
  display: AgentConversationIdentity | null,
  confirmedRunId: string | undefined,
): PendingAgentInteraction[] {
  return display && state.display === display
    && (confirmedRunId === undefined || state.pending[0]?.runId === confirmedRunId)
    ? state.pending : emptyState.pending;
}

interface Observation {
  binding: AgentRunRef;
  pending: PendingAgentInteraction[] | null;
  isCurrent(): boolean;
  updatePending(items: PendingAgentInteraction[]): void;
  endAccess(): void;
}

export function useAgentInteraction(
  run: AgentRunRef | null,
  enabled: boolean,
  onAuthFail?: () => void,
  displayIdentity?: AgentConversationIdentity | null,
): AgentInteractionController {
  const identity = displayIdentity === undefined ? (enabled ? run : null) : displayIdentity;
  const implicitRunId = displayIdentity === undefined ? run?.runId : undefined;
  const display = useMemo(() => identity?.sessionId ? {
    agentId: identity.agentId, paneId: identity.paneId, sessionId: identity.sessionId,
  } : null, [identity?.agentId, identity?.paneId, identity?.sessionId, implicitRunId]);
  const confirmedRunId = run && display && run.sessionId === display.sessionId
    && run.agentId === display.agentId && run.paneId === display.paneId ? run.runId : undefined;
  const binding = useMemo(() => enabled && run && confirmedRunId !== undefined ? { ...run } : null,
    [enabled, display, confirmedRunId]);
  const { epoch: foregroundEpoch, noteActivity } = useStreamEpoch(!!binding);
  const bindingRef = useRef(binding);
  const responseRef = useRef<{binding: AgentRunRef; id: string} | null>(null);
  const ownerRef = useRef<Observation | null>(null);
  const authRef = useRef(onAuthFail);
  const [state, setState] = useState<InteractionState>({ ...emptyState, display: null, binding: null });
  bindingRef.current = binding;
  authRef.current = onAuthFail;

  useEffect(() => {
    setState((current) => ({
      ...emptyState, display, binding,
      respondingId: responseRef.current?.binding === binding ? responseRef.current.id : null,
      pending: pendingForDisplay(current, display, confirmedRunId),
    }));
    if (!binding || document.hidden) return;
    const controller = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    // Revisions restart when the server opens a new observation, even for the same run.
    let epoch: string | null = null;
    let revision = -1;
    const disconnect = (): void => {
      if (ownerRef.current === owner) ownerRef.current = null;
      controller.abort();
      clearTimeout(reconnectTimer);
    };
    const owner: Observation = {
      binding, pending: null,
      isCurrent: () => ownerRef.current === owner && bindingRef.current === binding,
      updatePending: (pending) => {
        owner.pending = pending;
        setState((current) => ({ ...current, pending }));
      },
      endAccess: () => {
        disconnect();
        setState((current) => ({ ...current, ...emptyState, status: 'error' }));
        authRef.current?.();
      },
    };
    ownerRef.current = owner;
    let failures = 0;
    const connect = async (): Promise<void> => {
      if (!owner.isCurrent()) return;
      setState((current) => ({ ...current, status: current.status === 'idle' ? 'connecting' : 'reconnecting' }));
      const startedAt = Date.now();
      try {
        await streamAgentInteractions(binding, {
          signal: controller.signal,
          onActivity: noteActivity,
          onReady: (checkpoint) => {
            if (!owner.isCurrent()) return;
            noteActivity();
            if (checkpoint.epoch !== epoch) {
              epoch = checkpoint.epoch;
              revision = -1;
            }
            if (checkpoint.revision < revision) return;
            revision = checkpoint.revision;
            owner.updatePending(checkpoint.pending.filter((item) => item.runId === binding.runId));
            setState((current) => ({ ...current, error: null, status: 'ready' }));
          },
          onEvent: (event) => {
            if (!owner.isCurrent() || !owner.pending || event.revision <= revision) return;
            revision = event.revision;
            if (event.type === 'opened') {
              if (event.interaction.runId !== binding.runId) return;
              owner.updatePending([
                ...owner.pending.filter((item) => item.id !== event.interaction.id), event.interaction,
              ]);
            } else owner.updatePending(owner.pending.filter((item) => item.id !== event.interactionId));
          },
        });
        if (!controller.signal.aborted) throw new Error('Agent Interaction stream closed');
      } catch (cause) {
        if (!owner.isCurrent()) return;
        if (cause instanceof UnauthorizedError) { owner.endAccess(); return; }
        // Keep the last presentation, but only a new checkpoint can authorize a response.
        owner.pending = null;
        setState((current) => ({ ...current, error: 'unavailable', status: 'reconnecting' }));
        if (Date.now() - startedAt >= 20_000) failures = 0;
        reconnectTimer = setTimeout(() => { void connect(); }, ++failures === 1 ? 1000 : backoffDelay(failures));
      }
    };
    void connect();
    return disconnect;
  }, [binding, display, confirmedRunId, foregroundEpoch, noteActivity]);

  const respond = useCallback(async (
    interaction: PendingAgentInteraction,
    value: AgentInteractionValue,
  ): Promise<void> => {
    const owner = ownerRef.current;
    const isTarget = (item: PendingAgentInteraction): boolean => item.runId === interaction.runId
      && item.id === interaction.id && item.resolutionToken === interaction.resolutionToken;
    const current = owner?.pending?.find(isTarget);
    if (!owner || owner.binding !== binding || !owner.isCurrent() || responseRef.current?.binding === binding || !current) {
      throw new Error('Interaction is no longer current');
    }
    // A visibility change replaces the observation while the write is still in flight.
    const attempt = { binding: owner.binding, id: current.id };
    responseRef.current = attempt;
    setState((state) => ({ ...state, respondingId: current.id, error: null }));
    try {
      const receipt = await respondAgentInteraction(owner.binding, current, value);
      // Keep a clarification available while another client's response claim is pending.
      if (receipt.status === 'already_resolved' && current.type === 'select'
        && current.intent === 'input_request') return;
      if (receipt.status === 'accepted' || receipt.status === 'already_resolved') {
        const attached = ownerRef.current;
        if (attached?.binding === binding && attached?.pending && attached.isCurrent()) {
          attached.updatePending(attached.pending.filter((item) => !isTarget(item)));
        }
        return;
      }
      throw new Error('interaction_response_rejected');
    } catch (cause) {
      if (bindingRef.current !== binding) return;
      const attached = ownerRef.current;
      if (cause instanceof UnauthorizedError) {
        if (attached?.isCurrent()) attached.endAccess();
        else authRef.current?.();
      } else {
        setState(state => state.binding === binding && state.pending.some(isTarget)
          ? { ...state, error: 'response_failed' } : state);
      }
      throw new Error('Agent interaction response failed');
    } finally {
      if (responseRef.current === attempt) {
        responseRef.current = null;
        if (bindingRef.current === binding) setState((state) => ({ ...state, respondingId: null }));
      }
    }
  }, [binding]);

  const current = state.binding === binding && state.display === display ? state : emptyState;
  return {
    pending: pendingForDisplay(state, display, confirmedRunId),
    status: current.status,
    error: current.error,
    respondingId: current.respondingId,
    respond,
  };
}
