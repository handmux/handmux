import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { getLangCode, t } from '../i18n';
import { recoveryReasonKey } from '../workspaceRecovery.js';
import type { WorkspaceCheckpoint, WorkspaceRecoveryPlan, WorkspaceRestoreOperation } from '../workspaceRecovery.js';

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
  'operation-not-found',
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
  onRestore?: (sessions: string[]) => void | Promise<void>;
  onIgnore?: () => void;
  onClose: () => void;
  onRebind?: () => void;
}

export default function WorkspaceRestoreDialog({
  open, plan, operation = null, checkpoints = [], selection, loading, readError, onSelect,
  returnFocusRef = null,
  onRestore, onIgnore, onClose, onRebind,
}: WorkspaceRestoreDialogProps) {
  const submitted = useRef(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  useEffect(() => { setExcluded([]); }, [plan]);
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

  const canConfirmPresent = !plan?.historical;
  const selectable = (action: string | null | undefined) => action === 'create' || action === 'create-renamed'
    || (canConfirmPresent && action === 'already-present');
  const checked = (plan?.sessions ?? []).filter(row => row.sourceName && selectable(row.action)
    && !excluded.includes(row.sourceName));
  const selected = checked.map(row => row.sourceName!);
  const restoreCount = checked.filter(row => row.action !== 'already-present').length;
  const alreadyCount = plan?.planSummary?.alreadyPresent || 0;
  const progress = operation?.progress || { completed: 0, total: restoreCount };
  const restoredCount = (operation?.results || []).filter((row) => row.status === 'restored').length;
  const restoredSummary = {
    sessions: operation?.summary?.sessions ?? restoredCount,
    windows: operation?.summary?.windows ?? 0,
    panes: operation?.summary?.panes ?? 0,
  };
  const renamed = (operation?.results ?? []).filter(row =>
    row.status === 'restored' && row.targetName && row.targetName !== row.sourceName);
  const failures = (operation?.results || []).filter((row) => row.status === 'failed');
  const topWarnings = (operation?.warningCodes || []).filter((code) => SAFE_WARNING_CODES.has(code));
  const sessionWarnings = (operation?.results || []).flatMap((row) =>
    (row.warningCodes || []).filter((code) => SAFE_WARNING_CODES.has(code)).map((code) => ({ row, code })));
  const restore = (): void => {
    if (busy || submitted.current || !selected.length) return;
    submitted.current = true;
    void onRestore?.(selected);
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
          <div className="workspace-restore-reason">{t(recoveryReasonKey(plan))}</div>
          <div className="workspace-restore-time">
            {t('workspace.savedAt', { time: formatCheckpointTime(plan.capturedAt) })}
          </div>
          <div className="workspace-restore-summary">
            {t('workspace.topologySummary', {
              sessions: plan.summary?.sessions ?? 0,
              windows: plan.summary?.windows ?? 0,
              panes: plan.summary?.panes ?? 0,
            })}
          </div>
          {!completed && !busy && <>
            {selection?.historical && !plan.historical && <p className="workspace-restore-note">{t('workspace.legacy')}</p>}
            <div className="workspace-restore-plan">
              {t('workspace.planSummary', { restore: restoreCount, already: alreadyCount })}
            </div>
            <div className="workspace-restore-sessions">
              {plan.sessions?.map((row, index) => {
                const name = row.sourceName;
                const enabled = !!name && selectable(row.action);
                return (
                  <label key={row.logicalId ?? index}>
                    <input type="checkbox" disabled={!enabled} checked={enabled && selected.includes(name)}
                      onChange={() => name && setExcluded(previous => previous.includes(name)
                        ? previous.filter(value => value !== name) : [...previous, name])} />
                    <span>{name || t('workspace.unknownSession')}
                      {row.action === 'create-renamed' && <small> → {row.targetName}</small>}
                    </span>
                    {(!enabled || row.action === 'already-present') && <small>{t(row.action === 'already-present'
                      ? 'workspace.present' : 'workspace.unsupported')}</small>}
                  </label>
                );
              })}
            </div>
            {canConfirmPresent && alreadyCount > 0 && (
              <p className="workspace-restore-note">{t('workspace.confirmPresent')}</p>
            )}
            <div className="workspace-restore-note">{t('workspace.nonDestructive')}</div>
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
          {renamed.length > 0 && (
            <ul className="workspace-restore-note">
              {renamed.map(row => <li key={row.targetName}>{row.sourceName} → {row.targetName}</li>)}
            </ul>
          )}
          {completed && restoredSummary.sessions > 0 && (
            <div className="workspace-restore-note">{t('workspace.rebindHint')}</div>
          )}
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
        {completed ? (
          <>
            {restoredSummary.sessions > 0 && (
              <button type="button" className="workspace-restore-primary" onClick={onRebind}>
                {t('workspace.rebind')}
              </button>
            )}
            <button type="button" className="workspace-restore-ignore" onClick={onClose}>
              {t('common.done')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="workspace-restore-primary" disabled={busy || !selected.length} onClick={restore}>
              {busy
                ? t('workspace.progress', { completed: progress.completed || 0, total: progress.total || selected.length })
                : t('workspace.restore')}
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
