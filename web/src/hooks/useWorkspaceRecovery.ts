import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError, getWorkspaceCheckpoints, getWorkspaceProtectionStatus, getWorkspaceRestoreOperation, getWorkspaceRestorePlan,
  startWorkspaceRestore,
} from '../api.js';
import { reportBound } from '../push.js';
import {
  applyWorkspaceRestoreMapping, getBoundSessions, getWorkspacePromptState,
  ignoreWorkspaceCheckpoint, removeRestoredSessionBindings,
} from '../storage.js';
import type { WorkspaceCheckpoint, WorkspaceProtectionStatus, WorkspaceRecoveryPlan, WorkspaceRestoreOperation } from '../../../server/src/workspaceProtocol.js';
import { usePollingLoop } from './usePollingLoop.js';

// The server lists archives newest first. Older servers and slow status reads can
// leave the latest id unavailable until after the user has restored a session.
const latestId = (rows: WorkspaceCheckpoint[]) => rows.find(row => row.id && row.status === 'ok')?.id;

export function useWorkspaceRecovery(
  enabled: boolean,
  handledAuth: (error: unknown) => boolean,
  setBound: (sessions: string[]) => void,
) {
  const [protection, setProtection] = useState<WorkspaceProtectionStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [checkpoints, setCheckpoints] = useState<WorkspaceCheckpoint[]>([]);
  const [selection, setSelection] = useState<{ id: string; historical: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState(false);
  const [plan, setPlan] = useState<WorkspaceRecoveryPlan | null>(null);
  const [operation, setOperation] = useState<WorkspaceRestoreOperation | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const busy = useRef(false);

  const reset = useCallback(() => {
    generation.current++;
    busy.current = false;
    setOperation(null);
    setPlan(null);
    setCheckpoints([]);
    setSelection(null);
    setOpen(false);
  }, []);
  useEffect(() => {
    if (!enabled) { reset(); setProtection(null); }
    return () => { generation.current++; };
  }, [enabled, reset]);

  function applyMapping(mapping: unknown) {
    if (mapping && applyWorkspaceRestoreMapping(mapping)) setBound(getBoundSessions());
  }

  // This read never builds a restore plan. Mappings matter even after the prompt expires.
  usePollingLoop({
    enabled, intervalMs: 15_000, deps: [revision],
    fetch: getWorkspaceProtectionStatus,
    apply(status) {
      setProtection(previous => status.recovery === undefined && previous?.recovery
        ? { ...status, recovery: previous.recovery } : status);
      if (!busy.current) applyMapping(status.recovery?.mapping);
    },
    onError: handledAuth,
  });
  const hint = protection?.recovery;
  const pending = hint?.promptEligible && hint.pendingCount > 0 && !getWorkspacePromptState(hint.checkpointId).ignored
    ? hint : null;

  async function show(checkpointId?: string, historical = true) {
    setOpen(true);
    if (busy.current || (operation && !checkpointId)) return;
    const current = ++generation.current;
    setLoading(true);
    setReadError(false);
    setOperation(null);
    setPlan(null);
    try {
      if (!checkpointId) {
        const history = await getWorkspaceCheckpoints();
        if (current !== generation.current) return;
        setCheckpoints(history);
        // Default to unfinished work. A full historical restore may re-create a session
        // the user deliberately closed after an earlier partial recovery.
        historical = hint?.pendingCount === 0;
        checkpointId = hint?.checkpointId ?? latestId(history) ?? undefined;
        if (!checkpointId) return;
      }
      setSelection({ id: checkpointId, historical });
      const preview = await getWorkspaceRestorePlan(checkpointId, historical);
      if (current !== generation.current) return;
      if (!preview || preview.checkpointId !== checkpointId || (!historical && preview.historical)) {
        throw new Error('invalid workspace preview');
      }
      setPlan(preview);
    } catch (error) {
      if (current === generation.current && !handledAuth(error)) setReadError(true);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }

  const close = useCallback(() => {
    if (busy.current) setOpen(false);
    else reset();
  }, [reset]);
  function ignore() {
    if (busy.current) return;
    if (plan?.checkpointId) ignoreWorkspaceCheckpoint(plan.checkpointId);
    close();
  }

  async function restore(sessions: string[]) {
    if (busy.current || !plan?.checkpointId || sessions.length === 0) return;
    busy.current = true;
    const current = ++generation.current;
    setOperation({ status: 'pending', progress: { completed: 0, total: sessions.length } });
    try {
      // Older servers only preview pending sessions. Keep submission scoped to the preview.
      const started = await startWorkspaceRestore({
        checkpointId: plan.checkpointId, sessions, ...(plan.historical ? { historical: true } : {}),
      });
      if (current !== generation.current) return;
      if (!started?.operationId) throw new Error('restore operation id missing');
      setOperation({ id: started.operationId, status: 'pending', progress: { completed: 0, total: sessions.length } });
    } catch (error) {
      if (current !== generation.current || handledAuth(error)) return;
      busy.current = false;
      setOperation({ status: 'failed', errorCode: 'restore-failed' });
    }
  }

  // Closing the page leaves the submitted operation alive. A transport error retries
  // the same id, never the POST. Neither a newer checkpoint nor a delayed poll can replace it.
  const operationId = operation?.id;
  usePollingLoop({
    enabled: enabled && !!operationId && busy.current,
    intervalMs: 1000, deps: [operationId],
    fetch: () => getWorkspaceRestoreOperation(operationId!),
    apply(result) {
      if (!operationId || !result || !busy.current || (result.id && result.id !== operationId)) return;
      setOperation({ ...result, id: operationId });
      if (!['succeeded', 'partial', 'failed', 'interrupted'].includes(result.status || '')) return;
      busy.current = false;
      // Older archives can reuse current tmux identifiers. Their mappings must not
      // migrate the active workspace, even when the user restored one of their sessions.
      const latest = hint === undefined ? latestId(checkpoints) : hint?.checkpointId;
      if (plan?.checkpointId && plan.checkpointId === latest) applyMapping(result.mapping);
      if (result.results?.some(row => row.status === 'restored')) {
        setBound(removeRestoredSessionBindings(result.results));
        reportBound();
      }
      setRevision(value => value + 1);
    },
    onError(error) {
      if (handledAuth(error) || !(error instanceof ApiError) || error.status < 400 || error.status >= 500) return;
      busy.current = false;
      setOperation({ status: 'failed', errorCode: error.status === 404 ? 'operation-not-found' : 'restore-failed' });
    },
  });

  return {
    protection, pending, open, checkpoints, selection, loading, readError, plan,
    operation, show, close, ignore, restore, reset,
  };
}
