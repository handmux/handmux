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
  responding: boolean;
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
  const bindingRef = useRef(binding);
  const ownerRef = useRef<Observation | null>(null);
  const authRef = useRef(onAuthFail);
  const [state, setState] = useState<InteractionState>({ ...emptyState, display: null, binding: null });
  bindingRef.current = binding;
  authRef.current = onAuthFail;

  useEffect(() => {
    setState((current) => ({
      ...emptyState, display, binding,
      pending: pendingForDisplay(current, display, confirmedRunId),
    }));
    if (!binding) return;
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
      binding, pending: null, responding: false,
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
    const connect = async (): Promise<void> => {
      if (!owner.isCurrent()) return;
      setState((current) => ({ ...current, status: current.status === 'idle' ? 'connecting' : 'reconnecting' }));
      try {
        await streamAgentInteractions(binding, {
          signal: controller.signal,
          onReady: (checkpoint) => {
            if (!owner.isCurrent()) return;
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
        setState((current) => ({ ...current, error: 'unavailable', status: 'reconnecting' }));
        reconnectTimer = setTimeout(() => { void connect(); }, 1_000);
      }
    };
    void connect();
    return disconnect;
  }, [binding, display, confirmedRunId]);

  const respond = useCallback(async (
    interaction: PendingAgentInteraction,
    value: AgentInteractionValue,
  ): Promise<void> => {
    const owner = ownerRef.current;
    const isTarget = (item: PendingAgentInteraction): boolean => item.runId === interaction.runId
      && item.id === interaction.id && item.resolutionToken === interaction.resolutionToken;
    const current = owner?.pending?.find(isTarget);
    if (!owner || owner.binding !== binding || !owner.isCurrent() || owner.responding || !current) {
      throw new Error('Interaction is no longer current');
    }
    owner.responding = true;
    setState((state) => ({ ...state, respondingId: current.id, error: null }));
    try {
      const receipt = await respondAgentInteraction(owner.binding, current, value);
      if (!owner.isCurrent() || !owner.pending) return;
      // Keep a clarification available while another client's response claim is pending.
      if (receipt.status === 'already_resolved' && current.type === 'select'
        && current.intent === 'input_request') return;
      if (receipt.status === 'accepted' || receipt.status === 'already_resolved') {
        owner.updatePending(owner.pending.filter((item) => !isTarget(item)));
        return;
      }
      throw new Error('interaction_response_rejected');
    } catch (cause) {
      if (!owner.isCurrent()) return;
      if (cause instanceof UnauthorizedError) owner.endAccess();
      else setState((state) => ({ ...state, error: 'response_failed' }));
      throw new Error('Agent interaction response failed');
    } finally {
      owner.responding = false;
      if (owner.isCurrent()) setState((state) => ({ ...state, respondingId: null }));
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
