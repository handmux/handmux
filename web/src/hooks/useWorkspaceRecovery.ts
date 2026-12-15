import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError, getWorkspaceCheckpoints, getWorkspaceProtectionStatus, getWorkspaceRestoreOperation, getWorkspaceRestorePlan,
  startWorkspaceRestore,
} from '../api.js';
import { reportBound } from '../push.js';
import {
  applyWorkspaceRestoreMapping, getBoundSessions, getWorkspacePromptState,
  ignoreWorkspaceCheckpoint, addBoundSession, reserveWorkspaceOptOut,
} from '../storage.js';
import type { WorkspaceCheckpoint, WorkspaceProtectionStatus, WorkspaceRecoveryPlan, WorkspaceRestoreOperation } from '../../../server/src/workspaceProtocol.js';
import type { RestoreSelection } from '../workspaceRecovery.js';
import { usePollingLoop } from './usePollingLoop.js';

// A status poll can lag the newest-first archive list. Only an unlisted
// checkpoint can have appeared after the list was fetched during recovery.
function latestId(rows: WorkspaceCheckpoint[], hintId?: string) {
  if (hintId && !rows.some(row => row.id === hintId)) return hintId;
  return rows.find(row => row.id && row.status === 'ok')?.id;
}

function rejected(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
}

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
  const submitted = useRef<(RestoreSelection & { release?: () => void }) | null>(null);

  const reset = useCallback(() => {
    generation.current++;
    submitted.current = null;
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

  function applyMapping(mapping: unknown, archivedAt?: string | null, selected?: ReadonlySet<string>) {
    if (!mapping) return false;
    const batch = archivedAt && typeof mapping === 'object' ? { ...mapping, archivedAt } : mapping;
    return applyWorkspaceRestoreMapping(batch, selected);
  }

  // This read never builds a restore plan. Mappings matter even after the prompt expires.
  usePollingLoop({
    enabled, intervalMs: 15_000, deps: [revision],
    fetch: getWorkspaceProtectionStatus,
    apply(status) {
      setProtection(previous => status.recovery === undefined && previous?.recovery
        ? { ...status, recovery: previous.recovery } : status);
      if (!submitted.current && applyMapping(status.recovery?.mapping, status.recovery?.archivedAt)) setBound(getBoundSessions());
    },
    onError: handledAuth,
  });
  const hint = protection?.recovery;
  const pending = hint?.promptEligible && hint.pendingCount > 0 && !getWorkspacePromptState(hint.checkpointId).ignored
    ? hint : null;

  async function show(checkpointId?: string, historical = true) {
    setOpen(true);
    if (submitted.current || (operation && !checkpointId)) return;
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
        checkpointId = latestId(history) ?? undefined;
        if (!checkpointId) return;
        historical = hint?.checkpointId === checkpointId && hint.pendingCount === 0;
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
    if (submitted.current) setOpen(false);
    else reset();
  }, [reset]);
  function ignore() {
    if (submitted.current) return;
    if (plan?.checkpointId) ignoreWorkspaceCheckpoint(plan.checkpointId);
    close();
  }

  async function restore(choice: RestoreSelection) {
    const { bind, ...request } = choice;
    const { sessions } = request;
    if (submitted.current || !plan?.checkpointId || sessions.length === 0) return;
    submitted.current = { ...choice };
    const current = ++generation.current;
    setOperation({ status: 'pending', progress: { completed: 0, total: sessions.length } });
    try {
      if (!bind) submitted.current.release = reserveWorkspaceOptOut(plan.checkpointId, sessions);
      // Older servers only preview pending sessions. Keep submission scoped to the preview.
      const started = await startWorkspaceRestore({
        checkpointId: plan.checkpointId, ...request, ...(plan.historical ? { historical: true } : {}),
      });
      if (current !== generation.current) return;
      if (!started?.operationId) throw new Error('restore operation id missing');
      setOperation({ id: started.operationId, status: 'pending', progress: { completed: 0, total: sessions.length } });
    } catch (error) {
      if (current !== generation.current || handledAuth(error)) return;
      // A lost response can hide a successful POST. Keep its opt-out until the
      // corresponding mapping arrives or expires. Only a rejection is final.
      if (rejected(error)) submitted.current?.release?.();
      submitted.current = null;
      setOperation({ status: 'failed', errorCode: error instanceof ApiError && error.code === 'workspace_target_unavailable'
        ? error.code : 'restore-failed' });
    }
  }

  // Closing the page leaves the submitted operation alive. A transport error retries
  // the same id, never the POST. Neither a newer checkpoint nor a delayed poll can replace it.
  const operationId = operation?.id;
  usePollingLoop({
    enabled: enabled && !!operationId && !!submitted.current,
    intervalMs: 1000, deps: [operationId],
    fetch: () => getWorkspaceRestoreOperation(operationId!),
    apply(result) {
      if (!operationId || !result || !submitted.current || (result.id && result.id !== operationId)) return;
      setOperation({ ...result, id: operationId });
      if (!['succeeded', 'partial', 'failed', 'interrupted'].includes(result.status || '')) return;
      const { sessions, bind, release } = submitted.current;
      submitted.current = null;
      // Older archives can reuse current tmux identifiers. Their mappings must not
      // migrate the active workspace, even when the user restored one of their sessions.
      const latest = latestId(checkpoints, hint?.checkpointId);
      const selected = new Set(sessions);
      const mapped = plan?.checkpointId && plan.checkpointId === latest && result.mapping
        && applyMapping(result.mapping, checkpoints.find(row => row.id === latest)?.archivedAt, selected);
      release?.();
      const restored = result.results?.filter(row => row.status === 'restored' && row.sourceName && selected.has(row.sourceName));
      if (bind && restored?.length) {
        for (const row of restored) if (row.targetName) addBoundSession(row.targetName);
        reportBound();
      }
      if (mapped || (bind && restored?.length)) setBound(getBoundSessions());
      setRevision(value => value + 1);
    },
    onError(error) {
      if (handledAuth(error) || !rejected(error)) return;
      submitted.current = null;
      setOperation({ status: 'failed', errorCode: error.status === 404 ? 'operation-not-found' : 'restore-failed' });
    },
  });

  return {
    protection, pending, open, checkpoints, selection, loading, readError, plan,
    operation, show, close, ignore, restore, reset,
  };
}
