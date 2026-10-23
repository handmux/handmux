import { useCallback, useEffect, useRef, useState } from 'react';
import {
  activateConversation,
  describeConversationActivation,
} from '../agentConversationActivationApi.js';
import type { ConversationActivationDescriptor } from '../agentConversationActivationApi.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { ApiError, UnauthorizedError } from '../apiErrors.js';
import type { ApiRecovery } from '../apiErrors.js';

export interface AgentConversationActivationController {
  status: 'idle' | 'loading' | 'ready' | 'activating' | 'waiting' | 'unavailable' | 'error';
  descriptor: ConversationActivationDescriptor | null;
  owner: AgentRunRef | null;
  error: 'stale_run' | 'activation_failed' | 'discovery_timeout' | 'connection_timeout' | null;
  recovery?: ApiRecovery | null;
  activate(): Promise<void>;
  retry(): void;
}

const DISCOVERY_ATTEMPTS = 75;
const DISCOVERY_INTERVAL_MS = 400;
const PREPARATION_TIMEOUT_MS = 15_000;

const delay = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const abort = () => {
    window.clearTimeout(timer);
    reject(signal.reason);
  };
  const timer = window.setTimeout(() => {
    signal.removeEventListener('abort', abort);
    resolve();
  }, ms);
  signal.addEventListener('abort', abort, { once: true });
});

export function useAgentConversationActivation(
  run: AgentRunRef | null,
  enabled: boolean,
  discover: (run: AgentRunRef, signal?: AbortSignal) => Promise<AgentRunRef | null>,
  onAuthFail?: () => void,
): AgentConversationActivationController {
  const [status, setStatus] = useState<AgentConversationActivationController['status']>('idle');
  const [descriptor, setDescriptor] = useState<ConversationActivationDescriptor | null>(null);
  const [owner, setOwner] = useState<AgentRunRef | null>(null);
  const [error, setError] = useState<AgentConversationActivationController['error']>(null);
  const [recovery, setRecovery] = useState<ApiRecovery | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const generation = useRef(0);
  const runRef = useRef(run);
  const discoverRef = useRef(discover);
  const authRef = useRef(onAuthFail);
  const activationRef = useRef<AbortController | null>(null);
  runRef.current = run;
  discoverRef.current = discover;
  authRef.current = onAuthFail;

  useEffect(() => {
    generation.current += 1;
    const requestGeneration = generation.current;
    setDescriptor(null);
    setOwner(null);
    setError(null);
    setRecovery(null);
    if (!enabled || !run || run.sessionId) {
      setStatus('idle');
      return undefined;
    }
    const controller = new AbortController();
    setStatus('loading');
    const deadline = window.setTimeout(() => {
      if (generation.current !== requestGeneration) return;
      controller.abort();
      setError('connection_timeout');
      setStatus('error');
    }, PREPARATION_TIMEOUT_MS);
    void (async () => {
      try {
        while (!controller.signal.aborted) {
          try {
            const next = await describeConversationActivation(run, controller.signal);
            if (controller.signal.aborted || generation.current !== requestGeneration) return;
            if (next && 'effect' in next) {
              setDescriptor(next);
              setOwner({ ...run });
              setStatus('ready');
              return;
            }
            if (!next || next.state === 'unavailable') {
              setStatus('unavailable');
              return;
            }
          } catch (cause) {
            if (controller.signal.aborted || generation.current !== requestGeneration) return;
            if (cause instanceof UnauthorizedError) {
              authRef.current?.();
              setError('activation_failed');
              setStatus('error');
              return;
            }
            if (cause instanceof ApiError && cause.code === 'stale_run') {
              setError('stale_run');
              setStatus('error');
              return;
            }
            // A read failure is uncertainty, not evidence that this process is unsafe to activate.
          }
          try { await discoverRef.current(run, controller.signal); }
          catch (cause) {
            if (cause instanceof UnauthorizedError) {
              if (controller.signal.aborted || generation.current !== requestGeneration) return;
              authRef.current?.();
              setError('activation_failed');
              setStatus('error');
              return;
            }
          }
          if (controller.signal.aborted || generation.current !== requestGeneration) return;
          await delay(DISCOVERY_INTERVAL_MS, controller.signal);
        }
      } finally { window.clearTimeout(deadline); }
    })().catch(() => {});
    return () => {
      window.clearTimeout(deadline);
      controller.abort();
      activationRef.current?.abort();
      activationRef.current = null;
      generation.current += 1;
    };
  }, [enabled, retryKey, run?.agentId, run?.paneId, run?.runId, run?.sessionId]);

  const activate = useCallback(async (): Promise<void> => {
    const active = runRef.current;
    if (!active || !descriptor || !owner
      || owner.agentId !== active.agentId || owner.paneId !== active.paneId || owner.runId !== active.runId
      || status === 'activating' || status === 'waiting') return;
    const requestGeneration = generation.current;
    const controller = new AbortController();
    activationRef.current?.abort();
    activationRef.current = controller;
    setError(null);
    setRecovery(null);
    setStatus('activating');
    let deadline: number | undefined;
    try {
      const activationRecovery = await activateConversation(active, controller.signal);
      if (controller.signal.aborted || generation.current !== requestGeneration) return;
      setRecovery(activationRecovery);
      setStatus('waiting');
      deadline = window.setTimeout(() => {
        if (generation.current !== requestGeneration) return;
        controller.abort();
        setError('discovery_timeout');
        setStatus('error');
      }, DISCOVERY_ATTEMPTS * DISCOVERY_INTERVAL_MS);
      for (let attempt = 0; attempt < DISCOVERY_ATTEMPTS; attempt += 1) {
        if (controller.signal.aborted) return;
        let discovered: AgentRunRef | null = null;
        try { discovered = await discoverRef.current(active, controller.signal); }
        catch (cause) { if (cause instanceof UnauthorizedError) throw cause; }
        if (controller.signal.aborted || generation.current !== requestGeneration) return;
        if (discovered && (discovered.agentId !== active.agentId
          || discovered.paneId !== active.paneId
          || (discovered.sessionId && activationRecovery
            && discovered.sessionId !== activationRecovery.sessionId))) {
          setError('stale_run');
          setStatus('error');
          return;
        }
        if (discovered?.sessionId) return;
        await delay(DISCOVERY_INTERVAL_MS, controller.signal);
      }
      if (controller.signal.aborted || generation.current !== requestGeneration) return;
      setError('discovery_timeout');
      setStatus('error');
    } catch (cause) {
      if (controller.signal.aborted || generation.current !== requestGeneration) return;
      if (cause instanceof UnauthorizedError) authRef.current?.();
      setRecovery(cause instanceof ApiError ? cause.recovery : null);
      setError(cause instanceof ApiError && cause.code === 'stale_run'
        ? 'stale_run' : 'activation_failed');
      setStatus('error');
    } finally {
      window.clearTimeout(deadline);
      if (activationRef.current === controller) activationRef.current = null;
    }
  }, [descriptor, owner, status]);

  return {
    status,
    descriptor,
    owner,
    error,
    recovery,
    activate,
    retry: () => setRetryKey((value) => value + 1),
  };
}
