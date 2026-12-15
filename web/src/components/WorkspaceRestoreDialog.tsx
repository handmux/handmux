import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { getLangCode, t } from '../i18n';
import { isWorkspaceRestoreTargetName, recoveryReasonKey, restoredSessionId } from '../workspaceRecovery.js';
import type { RestoreSelection, WorkspaceCheckpoint, WorkspaceRecoveryPlan, WorkspaceRestoreOperation } from '../workspaceRecovery.js';

function formatCheckpointTime(value: unknown): string {
  if (typeof value !== 'string') return t('workspace.unknownTime');
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return t('workspace.unknownTime');
  try {
    return new Intl.DateTimeFormat(getLangCode(), {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(time));
  } catch {
    return new Date(time).toLocaleString();
  }
}

const SAFE_ERROR_CODES = new Set([
  'restore-interrupted', 'checkpoint-not-found', 'storage-full', 'permission-denied',
  'plan-failed', 'agent-unavailable', 'tmux-unavailable', 'restore-failed',
  'operation-not-found', 'workspace_target_unavailable',
]);
const SAFE_WARNING_CODES = new Set([
  'cwd-fallback', 'layout-fallback', 'agent-warning', 'live-reconcile-failed',
  'workspace-unavailable', 'restore-warning',
]);

function errorCopy(code: string | null | undefined): string {
  return t(`workspace.error.${code && SAFE_ERROR_CODES.has(code) ? code : 'restore-failed'}`);
}

function warningCopy(code: string | null | undefined): string {
  return t(`workspace.warning.${code && SAFE_WARNING_CODES.has(code) ? code : 'restore-warning'}`);
}

export interface WorkspaceRestoreDialogProps {
  open: boolean;
  plan?: WorkspaceRecoveryPlan | null;
  operation?: WorkspaceRestoreOperation | null;
  checkpoints?: WorkspaceCheckpoint[];
  selection?: { id: string; historical: boolean } | null;
  loading?: boolean;
  readError?: boolean;
  onSelect?: (id?: string, historical?: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement> | null;
  onRestore?: (choice: RestoreSelection) => void | Promise<void>;
  onIgnore?: () => void;
  onClose: () => void;
  bound?: string[];
  onOpenSession?: (target: { id: string; name: string; logicalId: string }, bind: boolean, dismissed: () => boolean) => Promise<boolean>;
}

export default function WorkspaceRestoreDialog({
  open, plan, operation = null, checkpoints = [], selection, loading, readError, onSelect,
  returnFocusRef = null,
  onRestore, onIgnore, onClose, bound = [], onOpenSession,
}: WorkspaceRestoreDialogProps) {
  const submitted = useRef(false);
  const [toggled, setToggled] = useState<string[]>([]);
  const [edits, setEdits] = useState(new Map<string, string>());
  const [bind, setBind] = useState(true);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  useEffect(() => {
    setToggled([]);
    setEdits(new Map());
    setOpenFailed(false);
    setOpening(false);
  }, [plan]);
  useEffect(() => { if (!open && !plan) setBind(true); }, [open, plan]);
  const historyRef = useRef<HTMLDetailsElement>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const busy = operation?.status === 'pending' || operation?.status === 'running';
  const completed = operation?.status === 'succeeded' || operation?.status === 'partial';
  useEffect(() => {
    if (!busy) submitted.current = false;
  }, [busy, operation, plan?.checkpointId]);
  useEffect(() => {
    if (!open) return undefined;
    triggerRef.current = returnFocusRef?.current
      || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    closeRef.current?.focus();
    return () => {
      if (triggerRef.current?.isConnected) triggerRef.current.focus();
      triggerRef.current = null;
    };
  }, [open, returnFocusRef]);
  if (!open) return null;

  const historical = !!(selection?.historical || plan?.historical);
  const canConfirmPresent = !historical && plan?.supportsRestoreChoices === true;
  const selectable = (action: string | null | undefined) => action === 'create' || action === 'create-renamed'
    || (canConfirmPresent && action === 'already-present');
  const checked = (plan?.sessions ?? []).filter(row => row.sourceName && selectable(row.action)
    && toggled.includes(row.sourceName) === historical);
  const selected = checked.map(row => row.sourceName!);
  const confirmOnly = checked.filter(row => row.action === 'already-present').map(row => row.sourceName!);
  const restoreCount = checked.length - confirmOnly.length;
  const changes = checked.flatMap(({ sourceName, targetName }) => {
    const value = edits.get(sourceName!);
    return sourceName && value !== undefined && value !== targetName ? [[sourceName, value] as const] : [];
  });
  const invalidName = changes.find(([, value]) => !isWorkspaceRestoreTargetName(value))?.[1];
  const duplicateName = changes.length > 0 && new Set(checked.map(row =>
    edits.get(row.sourceName!) ?? row.targetName ?? row.sourceName)).size !== checked.length;
  const nameError = invalidName === 'constructor' || invalidName === 'prototype'
    ? 'workspace.error.workspace_target_unavailable' : invalidName !== undefined ? 'workspace.invalidName'
      : duplicateName ? 'workspace.duplicateName' : null;
  const alreadyCount = plan?.planSummary?.alreadyPresent || 0;
  const progress = operation?.progress || { completed: 0, total: restoreCount };
  const restoredCount = (operation?.results || []).filter((row) => row.status === 'restored').length;
  const restoredSummary = {
    sessions: operation?.summary?.sessions ?? restoredCount,
    windows: operation?.summary?.windows ?? 0,
    panes: operation?.summary?.panes ?? 0,
  };
  const successes = (operation?.results ?? []).filter(row => row.status === 'restored' || row.status === 'already-present');
  const failures = (operation?.results || []).filter((row) => row.status === 'failed');
  const refreshPlan = !busy && (operation?.errorCode === 'plan-failed'
    || failures.some(row => row.errorCode === 'plan-failed')
    || operation?.status === 'interrupted' || (operation?.status === 'failed' && successes.length > 0));
  const topWarnings = (operation?.warningCodes || []).filter((code) => SAFE_WARNING_CODES.has(code));
  const sessionWarnings = (operation?.results || []).flatMap((row) =>
    (row.warningCodes || []).filter((code) => SAFE_WARNING_CODES.has(code)).map((code) => ({ row, code })));
  const restore = (): void => {
    if (busy || submitted.current || !selected.length || !!nameError) return;
    submitted.current = true;
    void onRestore?.({
      sessions: selected, bind, ...(changes.length ? { targetNames: Object.fromEntries(changes) } : {}),
      ...(confirmOnly.length ? { confirmOnly } : {}),
    });
  };
  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) || [])].filter(element => !element.closest('details:not([open])') || element.tagName === 'SUMMARY');
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div ref={dialogRef} className="file-sheet open workspace-restore-dialog" role="dialog" aria-modal="true"
      aria-labelledby="workspace-restore-title" tabIndex={-1} onKeyDown={trapFocus}>
      <div className="settings-head">
        <span id="workspace-restore-title" className="settings-title">{t('workspace.title')}</span>
        <button ref={closeRef} type="button" className="settings-close workspace-restore-close" onClick={onClose}
          aria-label={t('common.close')}>✕</button>
      </div>
      <div className="workspace-restore-body">
        {!busy && !completed && checkpoints.length > 0 && (
          <details className="workspace-history" ref={historyRef}>
            <summary>{t('workspace.history')}</summary>
            {checkpoints.map((row, index) => (
              <button type="button" key={row.id ?? index} aria-pressed={selection?.historical && row.id === selection.id}
                disabled={!row.id || row.status !== 'ok'}
                onClick={() => {
                  if (historyRef.current) historyRef.current.open = false;
                  if (row.id) onSelect?.(row.id);
                }}>
                {formatCheckpointTime(row.capturedAt)}
                <span>{row.status === 'ok'
                  ? t('workspace.sessions', { count: row.sessionCount })
                  : t('workspace.unavailable')}</span>
              </button>
            ))}
          </details>
        )}
        {loading ? <p role="status">{t('common.loading')}</p> : readError ? (
          <div role="alert">
            <p>{t('workspace.readFailed')}</p>
            <button type="button" className="fontbtn" onClick={() => onSelect?.(selection?.id, selection?.historical)}>{t('common.retry')}</button>
          </div>
        ) : !plan ? (
          <p role="status">{t(checkpoints.length ? 'workspace.unavailable' : 'workspace.empty')}</p>
        ) : <>
          {!completed && !historical && <div className="workspace-restore-reason">{t(recoveryReasonKey(plan))}</div>}
          <div className="workspace-restore-time">
            {t('workspace.savedAt', { time: formatCheckpointTime(plan.capturedAt) })}
          </div>
          {!completed && <div className="workspace-restore-summary">
            {t('workspace.topologySummary', {
              sessions: plan.summary?.sessions ?? 0,
              windows: plan.summary?.windows ?? 0,
              panes: plan.summary?.panes ?? 0,
            })}
          </div>}
          {!completed && !busy && !refreshPlan && <>
            {selection?.historical && !plan.historical && <p className="workspace-restore-note">{t('workspace.legacy')}</p>}
            <div className="workspace-restore-plan">
              {t('workspace.planSummary', { restore: restoreCount, already: alreadyCount })}
            </div>
            <div className="workspace-restore-sessions">
              {plan.sessions?.map((row, index) => {
                const name = row.sourceName;
                const enabled = !!name && selectable(row.action);
                const editable = plan.supportsRestoreChoices && row.action === 'create-renamed' && row.targetName;
                return (
                  <div key={row.logicalId ?? index}>
                    <label>
                      <input type="checkbox" disabled={!enabled} checked={enabled && selected.includes(name)}
                        onChange={() => name && setToggled(previous => previous.includes(name)
                          ? previous.filter(value => value !== name) : [...previous, name])} />
                      <span>{name || t('workspace.unknownSession')}
                        {!editable && row.targetName && row.targetName !== name && <small> → {row.targetName}</small>}
                      </span>
                      {(!enabled || row.action === 'already-present') && <small>{t(row.action === 'already-present'
                        ? 'workspace.present' : 'workspace.unsupported')}</small>}
                    </label>
                    {editable && name && <label className="workspace-restore-target">
                      <small>{t('workspace.rename')}</small>
                      <input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                        aria-label={t('workspace.targetName', { name })} disabled={!selected.includes(name)}
                        value={edits.get(name) ?? row.targetName ?? ''}
                        onChange={event => setEdits(new Map(edits).set(name, event.currentTarget.value))} />
                    </label>}
                  </div>
                );
              })}
            </div>
            {nameError && <div role="alert" className="workspace-restore-errors">{t(nameError)}</div>}
            {canConfirmPresent && alreadyCount > 0 && (
              <p className="workspace-restore-note">{t('workspace.confirmPresent')}</p>
            )}
            <div className="workspace-restore-note">{t('workspace.nonDestructive')}</div>
            {restoreCount > 0 && <div className="workspace-restore-sessions">
              <label>
                <input type="checkbox" checked={bind} onChange={event => setBind(event.currentTarget.checked)} />
                {t('workspace.bind')}
              </label>
            </div>}
          </>}

          {operation?.status === 'partial' && (
            <div className="workspace-restore-progress partial" role="status">
              {t('workspace.progressDone', { completed: restoredCount, total: progress.total || restoreCount })}
            </div>
          )}
          {operation?.status === 'succeeded' && <div className="workspace-restore-success">{t('workspace.complete')}</div>}
          {completed && (
            <div className="workspace-restore-summary workspace-restore-completed-summary">
              {t('workspace.completedSummary', restoredSummary)}
            </div>
          )}
          {!busy && successes.length > 0 && (
            <div className="workspace-restore-sessions">
              {successes.map(({ sourceName, targetName, logicalId, status }, index) => {
                const id = logicalId && restoredSessionId(operation?.mapping, logicalId);
                const needsBinding = !!targetName && !bound.includes(targetName);
                const action = t(needsBinding ? 'workspace.bindOpen' : 'workspace.open');
                return <div key={logicalId ?? index} className="workspace-restore-result">
                  <span>{sourceName}{targetName && targetName !== sourceName && ` → ${targetName}`}</span>
                  {status === 'already-present' && <small>{t('workspace.present')}</small>}
                  {plan.supportsRestoreChoices && status === 'restored' && targetName && logicalId && id && onOpenSession && (
                    <button type="button" className="fontbtn" disabled={opening} aria-label={`${action} ${targetName}`}
                      onClick={async event => {
                        const button = event.currentTarget;
                        setOpening(true);
                        setOpenFailed(false);
                        const opened = await onOpenSession({ name: targetName, id, logicalId }, needsBinding, () => !button.isConnected);
                        if (button.isConnected) { setOpenFailed(!opened); setOpening(false); }
                      }}>{action}</button>
                  )}
                </div>;
              })}
            </div>
          )}
          {openFailed && <div role="alert" className="workspace-restore-errors">{t('app.workspaceSessionGone')}</div>}
          {operation?.errorCode && failures.length === 0 && (
            <div className="workspace-restore-errors" role="alert">{errorCopy(operation.errorCode)}</div>
          )}
          {failures.length > 0 && (
            <ul className="workspace-restore-errors" role="alert">
              {failures.map((row, index) => (
                <li key={row.logicalId || `${row.sourceName}-${index}`}>
                  {t('workspace.sessionFailure', {
                    session: row.sourceName || t('workspace.unknownSession'),
                    reason: errorCopy(row.errorCode),
                  })}
                </li>
              ))}
            </ul>
          )}
          {(topWarnings.length > 0 || sessionWarnings.length > 0) && (
            <ul className="workspace-restore-warnings" role="status">
              {topWarnings.map((code) => <li key={`operation-${code}`}>{warningCopy(code)}</li>)}
              {sessionWarnings.map(({ row, code }, index) => (
                <li key={`${row.logicalId || row.sourceName || index}-${code}`}>
                  {t('workspace.sessionWarning', {
                    session: row.sourceName || t('workspace.unknownSession'),
                    reason: warningCopy(code),
                  })}
                </li>
              ))}
            </ul>
          )}
        </>}
      </div>
      {plan && <div className="workspace-restore-actions">
        {refreshPlan ? (
          <button type="button" className="workspace-restore-primary" onClick={() => onSelect?.(selection?.id, selection?.historical)}>
            {t('workspace.refreshPlan')}
          </button>
        ) : completed ? (
          <button type="button" className="workspace-restore-primary" onClick={onClose}>
            {t('common.done')}
          </button>
        ) : (
          <>
            <button type="button" className="workspace-restore-primary" disabled={busy || !selected.length || !!nameError} onClick={restore}>
              {busy
                ? t('workspace.progress', { completed: progress.completed || 0, total: progress.total || selected.length })
                : restoreCount || !selected.length
                  ? t('workspace.restore', { count: restoreCount })
                  : t('workspace.confirm', { count: selected.length })}
            </button>
            {onIgnore && !busy && <button type="button" className="workspace-restore-ignore" onClick={onIgnore}>
              {t('workspace.ignore')}
            </button>}
          </>
        )}
      </div>}
    </div>
  );
}
