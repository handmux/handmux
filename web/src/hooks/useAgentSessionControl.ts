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

const message = (): string => 'session_control_unavailable';

function cacheKey(run: AgentRunRef): string {
  return JSON.stringify([run.agentId, run.paneId, run.runId, run.sessionId ?? null]);
}

function isCurrentRun(current: AgentRunRef | null, expected: AgentRunRef): boolean {
  return current !== null && cacheKey(current) === cacheKey(expected);
}

export function useAgentSessionControl(
  target: AgentRunRef | null,
  onAuthFail?: () => void,
  displayIdentity?: Pick<AgentRunRef, 'agentId' | 'paneId' | 'sessionId'> | null,
): AgentSessionControlController & { onModelChanged(target: AgentRunRef): void } {
  const displayCleared = displayIdentity === null;
  const run = displayIdentity === undefined || (displayIdentity
    && target?.agentId === displayIdentity.agentId && target.paneId === displayIdentity.paneId
    && target.sessionId === displayIdentity.sessionId) ? target : null;
  const [status, setStatus] = useState<AgentSessionControlController['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const operation = useRef(0);
  const writeToken = useRef(0);
  const stateRunKey = useRef<string | null>(null);
  // Keep one snapshot per exact run identity; a cached null means this run has no control.
  const [snapshots, setSnapshots] = useState(() => new Map<string, AgentModelControlSnapshot | null>());
  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  const savingRef = useRef(false);
  const reading = useRef<ReadMode | null>(null);
  const changePending = useRef(false);
  const runRef = useRef(run);
  const lastSettledRun = useRef<AgentRunRef | null>(null);
  const authRef = useRef(onAuthFail);
  runRef.current = run;
  authRef.current = onAuthFail;

  const clearSnapshots = useCallback((): void => {
    changePending.current = false;
    lastSettledRun.current = null;
    snapshotsRef.current = new Map();
    setSnapshots(snapshotsRef.current);
  }, []);

  const load = useCallback(async (mode: ReadMode): Promise<void> => {
    const active = runRef.current;
    if (!active || savingRef.current) return;
    if (mode === 'catalog' && (reading.current === 'catalog' || reading.current === 'refresh'
      || !snapshotsRef.current.get(cacheKey(active))?.currentOnly)) return;
    const requestGeneration = generation.current;
    const requestOperation = ++operation.current;
    reading.current = mode;
    changePending.current = false;
    setError(null);
    if (mode !== 'current') setStatus('loading');
    try {
      const next = await readAgentModelControl(active,
        mode === 'catalog' ? { catalog: true } : { refresh: mode === 'refresh' });
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      setError(next?.currentOnly && mode !== 'current' ? 'catalog_unavailable' : null);
      setSnapshots(current => new Map(current).set(cacheKey(active), next));
      setStatus(next ? 'ready' : 'unavailable');
    } catch (cause) {
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      if (cause instanceof UnauthorizedError) {
        clearSnapshots();
        authRef.current?.();
      }
      setError(mode === 'current' ? message() : 'catalog_unavailable');
      setStatus('error');
    } finally {
      if (generation.current === requestGeneration && operation.current === requestOperation
        && isCurrentRun(runRef.current, active)) {
        reading.current = null;
        if (changePending.current) void load('current');
      }
    }
  }, [clearSnapshots]);

  const loadCatalog = useCallback(() => load('catalog'), [load]);

  // One trailing read covers a burst without interrupting a write or explicit catalog refresh.
  const onModelChanged = useCallback((target: AgentRunRef): void => {
    if (!isCurrentRun(runRef.current, target)) return;
    if (reading.current || savingRef.current) changePending.current = true;
    else void load('current');
  }, [load]);

  useEffect(() => {
    generation.current += 1;
    operation.current += 1;
    writeToken.current += 1;
    savingRef.current = false;
    reading.current = null;
    changePending.current = false;
    const key = run ? cacheKey(run) : null;
    stateRunKey.current = key;
    const cached = key ? snapshotsRef.current.get(key) : undefined;
    setError(null);
    setSaving(false);
    if (!run) {
      if (displayCleared) clearSnapshots();
      setStatus('idle');
      return undefined;
    }
    setStatus(cached === undefined ? 'loading' : cached ? 'ready' : 'unavailable');
    void load('current');
    return () => { generation.current += 1; };
  }, [run?.agentId, run?.paneId, run?.runId, run?.sessionId, displayCleared, clearSnapshots, load]);

  const update = useCallback(async (patch: AgentModelControlPatch): Promise<void> => {
    const active = runRef.current;
    if (!active || savingRef.current) return;
    if (!snapshotsRef.current.get(cacheKey(active))?.canUpdate) throw new Error('session_control_read_only');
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
      setSnapshots(current => new Map(current).set(cacheKey(active), next));
      setStatus('ready');
    } catch (cause) {
      if (generation.current !== requestGeneration || operation.current !== requestOperation
        || !isCurrentRun(runRef.current, active)) return;
      if (cause instanceof UnauthorizedError) {
        clearSnapshots();
        authRef.current?.();
      }
      setError(message());
      throw cause;
    } finally {
      if (writeToken.current === requestWriteToken) savingRef.current = false;
      if (generation.current === requestGeneration && writeToken.current === requestWriteToken
        && isCurrentRun(runRef.current, active)) {
        setSaving(false);
        if (changePending.current) void load('current');
      }
    }
  }, [clearSnapshots, load]);

  const key = run ? cacheKey(run) : null;
  const current = key ? snapshots.get(key) : undefined;
  // The visible conversation can outlive its live run during a reconnect. Its last model is read-only.
  if (run && current !== undefined) lastSettledRun.current = run;
  const previous = lastSettledRun.current;
  const retained = current === undefined && displayIdentity?.sessionId && previous
    && previous.agentId === displayIdentity.agentId && previous.paneId === displayIdentity.paneId
    && previous.sessionId === displayIdentity.sessionId ? snapshots.get(cacheKey(previous)) : null;
  const stateMatchesRun = key !== null && stateRunKey.current === key;
  return {
    status: stateMatchesRun ? status : !key ? 'idle' : current === undefined ? 'loading' : current ? 'ready' : 'unavailable',
    error: stateMatchesRun ? error : null,
    modelControl: current ?? (retained ? { ...retained, canUpdate: false } : null),
    canRequestUpdate: current?.canUpdate ?? retained?.canUpdate ?? false,
    saving: stateMatchesRun && saving,
    ...(stateMatchesRun && current?.currentOnly ? { loadCatalog } : {}),
    refresh: () => load('refresh'),
    onModelChanged,
    update,
  };
}
