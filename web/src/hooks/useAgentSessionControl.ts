import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readAgentModelControl,
  updateAgentModelControl,
} from '../agentSessionControlApi.js';
import type {
  AgentModelControlPatch,
  AgentModelControlSnapshot,
} from '../agentSessionControlApi.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { UnauthorizedError } from '../apiErrors.js';

export interface AgentSessionControlController {
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';
  error: string | null;
  modelControl: AgentModelControlSnapshot | null;
  canRequestUpdate?: boolean;
  saving: boolean;
  loadCatalog?(): Promise<void>;
  refresh(): Promise<void>;
  update(patch: AgentModelControlPatch): Promise<void>;
}

type ReadMode = 'current' | 'catalog' | 'refresh';

type SessionIdentity = Pick<AgentRunRef, 'agentId' | 'paneId' | 'sessionId'>;
type DisplayedModel = { owner: AgentRunRef; model: AgentModelControlSnapshot; live: boolean };

function sameSession(left: SessionIdentity, right: SessionIdentity): boolean {
  return left.agentId === right.agentId && left.paneId === right.paneId && left.sessionId === right.sessionId;
}

const message = (): string => 'session_control_unavailable';

function isCurrentRun(current: AgentRunRef | null, expected: AgentRunRef): boolean {
  return current !== null && current.runId === expected.runId && sameSession(current, expected);
}

export function useAgentSessionControl(
  target: AgentRunRef | null,
  onAuthFail?: () => void,
  displayIdentity?: SessionIdentity | null,
): AgentSessionControlController & { onModelChanged(target: AgentRunRef): void } {
  const display = displayIdentity === undefined ? target : displayIdentity;
  const run = target && display && sameSession(target, display) ? target : null;
  const [status, setStatus] = useState<AgentSessionControlController['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const operation = useRef(0);
  const writeToken = useRef(0);
  const stateRun = useRef<AgentRunRef | null>(null);
  // Retain only the displayed conversation, read-only while waiting for its live run.
  const [displayed, setDisplayed] = useState<DisplayedModel | null>(null);
  const current = displayed?.live && isCurrentRun(run, displayed.owner) ? displayed.model : null;
  const retained = !current && display?.sessionId && displayed && sameSession(display, displayed.owner)
    ? displayed.model : null;
  const currentRef = useRef(current);
  currentRef.current = current;
  const savingRef = useRef(false);
  const reading = useRef<ReadMode | null>(null);
  const pendingRead = useRef<'catalog' | 'current' | null>(null);
  const runRef = useRef(run);
  const authRef = useRef(onAuthFail);
  runRef.current = run;
  authRef.current = onAuthFail;

  const clearModel = useCallback((): void => {
    pendingRead.current = null;
    setDisplayed(null);
  }, []);

  const load = useCallback(async (mode: ReadMode): Promise<void> => {
    const active = runRef.current;
    if (!active) return;
    if (mode === 'catalog') {
      if (reading.current === 'catalog' || reading.current === 'refresh') return;
      if (!currentRef.current?.catalogOnOpen && !currentRef.current?.currentOnly) return;
    }
    if (savingRef.current) {
      if (mode === 'catalog') pendingRead.current = 'catalog';
      return;
    }
    const requestGeneration = generation.current;
    const requestOperation = ++operation.current;
    reading.current = mode;
    pendingRead.current = null;
    setError(null);
    if (mode === 'refresh' || (mode === 'catalog' && currentRef.current?.currentOnly)) setStatus('loading');
    try {
      const next = await readAgentModelControl(active,
        mode === 'catalog' ? { catalog: true } : { refresh: mode === 'refresh' });
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      setError(mode !== 'current' && next?.currentOnly ? 'catalog_unavailable' : null);
      setDisplayed(next ? { owner: active, model: next, live: true } : null);
      setStatus(next ? 'ready' : 'unavailable');
    } catch (cause) {
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      if (cause instanceof UnauthorizedError) {
        clearModel();
        authRef.current?.();
      }
      setError(mode === 'current' ? message() : 'catalog_unavailable');
      setStatus('error');
    } finally {
      if (generation.current === requestGeneration && operation.current === requestOperation
        && isCurrentRun(runRef.current, active)) {
        reading.current = null;
        if (pendingRead.current) void load(pendingRead.current);
      }
    }
  }, [clearModel]);

  const loadCatalog = useCallback(() => load('catalog'), [load]);

  // One trailing read covers a burst without interrupting a write or explicit catalog refresh.
  const onModelChanged = useCallback((target: AgentRunRef): void => {
    if (!isCurrentRun(runRef.current, target)) return;
    if (reading.current || savingRef.current) pendingRead.current ??= 'current';
    else void load('current');
  }, [load]);

  useEffect(() => {
    generation.current += 1;
    operation.current += 1;
    writeToken.current += 1;
    savingRef.current = false;
    reading.current = null;
    pendingRead.current = null;
    stateRun.current = run;
    setDisplayed(previous => previous && display?.sessionId && sameSession(display, previous.owner)
      ? { ...previous, live: false } : null);
    setError(null);
    setSaving(false);
    setStatus(run ? 'loading' : 'idle');
    if (run) void load('current');
    return () => { generation.current += 1; };
  }, [run?.runId, display?.agentId, display?.paneId, display?.sessionId, load]);

  const update = useCallback(async (patch: AgentModelControlPatch): Promise<void> => {
    const active = runRef.current;
    if (!active || savingRef.current) return;
    if (!currentRef.current?.canUpdate) throw new Error('session_control_read_only');
    const requestGeneration = generation.current;
    const requestOperation = ++operation.current;
    const requestWriteToken = ++writeToken.current;
    reading.current = null;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const next = await updateAgentModelControl(active, patch);
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      setDisplayed({ owner: active, model: next, live: true });
      setStatus('ready');
    } catch (cause) {
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      if (cause instanceof UnauthorizedError) {
        clearModel();
        authRef.current?.();
      }
      setStatus('error');
      setError(message());
      throw cause;
    } finally {
      if (writeToken.current === requestWriteToken) savingRef.current = false;
      if (generation.current === requestGeneration && writeToken.current === requestWriteToken
        && isCurrentRun(runRef.current, active)) {
        setSaving(false);
        if (pendingRead.current) void load(pendingRead.current);
      }
    }
  }, [clearModel, load]);

  const stateMatchesRun = run !== null && isCurrentRun(stateRun.current, run);
  return {
    status: stateMatchesRun ? status : run ? 'loading' : 'idle',
    error: stateMatchesRun ? error : null,
    modelControl: current ?? (retained ? { ...retained, canUpdate: false } : null),
    canRequestUpdate: current?.canUpdate ?? retained?.canUpdate ?? false,
    saving: stateMatchesRun && saving,
    ...(stateMatchesRun && current ? { loadCatalog } : {}),
    refresh: () => load('refresh'),
    onModelChanged,
    update,
  };
}
