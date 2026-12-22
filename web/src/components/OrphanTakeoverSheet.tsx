import { isValidSessionName } from '../../../server/src/terminalBackendProtocol.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { t } from '../i18n';
import { getOrphans, getSessionTopology, type TmuxSession } from '../api.js';
import { ApiError } from '../apiErrors.js';
import { getOrphanKill, setOrphanKill } from '../storage.js';

// Takeover sheet for an orphan Claude session (running outside tmux). Choose WHERE to resume it —
// a brand-new tmux session, or a new window inside an existing session — and whether to SIGTERM the
// original afterwards (default ON, remembered per device: a resumed session shares the same jsonl with
// no lock, so two live writers corrupt history — see server/src/orphans.js). onConfirm performs the
// takeover (App navigates into the new pane + closes on success) and throws on failure so we can show it.
// Native <select> is avoided per project convention — targets are a fontbtn group with aria-pressed.
export interface OrphanSession {
  pid: number;
  cwd: string;
  cwdLabel?: string;
}

export type OrphanTakeoverTarget = { mode: 'new' } | { mode: 'window'; session: string; expected: TmuxSession };

export interface OrphanTakeoverRequest {
  signal: AbortSignal;
  sessionId: string;
  processStart: number;
  target: OrphanTakeoverTarget;
  kill: boolean;
  name?: string;
}

interface OrphanTakeoverSheetProps {
  open: boolean;
  orphan: OrphanSession | null;
  onConfirm: (request: OrphanTakeoverRequest) => Promise<void> | void;
  onClose: () => void;
}

function isTarget(session: TmuxSession): boolean {
  return !!session && typeof session.name === 'string' && !!session.name && typeof session.id === 'string' && /^\$\d+$/.test(session.id)
    && !session.projectOwned && session.backend === undefined && /^\d+:\d+$/.test(session.epoch ?? '');
}

export default function OrphanTakeoverSheet({
  open, orphan, onConfirm, onClose,
}: OrphanTakeoverSheetProps) {
  return open && orphan
    ? <OrphanForm key={JSON.stringify([orphan.pid, orphan.cwd])} orphan={orphan} onConfirm={onConfirm} onClose={onClose}/>
    : null;
}

function OrphanForm({ orphan, onConfirm, onClose }: Omit<OrphanTakeoverSheetProps, 'open' | 'orphan'> & { orphan: OrphanSession }) {
  const submission = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => submission.current?.abort(), []);
  const close = () => { submission.current?.abort(); onClose(); };
  const [sourceReload, setSourceReload] = useState(0);
  const [source, setSource] = useState<{
    sessionId: string; processStart: number; snippet?: string; state?: string;
  } | null>();
  const [sessions, setSessions] = useState<TmuxSession[]>([]);
  const [target, setTarget] = useState<'new' | TmuxSession | null>('new');
  const [reload, setReload] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [name, setName] = useState('');
  const [kill, setKill] = useState(getOrphanKill);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void getOrphans(orphan.pid).then(([row]) => {
      if (cancelled) return;
      setSource(row?.pid === orphan.pid && row.cwd === orphan.cwd && row.sessionId && row.processStart && (row.state === 'busy' || row.state === 'idle')
        ? { ...row, sessionId: row.sessionId, processStart: row.processStart } : null);
    }).catch(() => {
      if (!cancelled) setSource(null);
    });
    return () => { cancelled = true; };
  }, [orphan.pid, orphan.cwd, sourceReload]);

  useEffect(() => {
    let cancelled = false;
    setSessions([]); setLoadFailed(false);
    void getSessionTopology([], { fresh: true }).then(rows => {
      if (!cancelled) setSessions(rows.map(row => row.session).filter(isTarget));
    }).catch(() => {
      if (!cancelled) setLoadFailed(true);
    });
    return () => { cancelled = true; };
  }, [reload]);

  const displayName = target === 'new' ? name : target?.name || '';
  const nameTaken = target === 'new' && sessions.some(s => s.name === displayName);
  const nameInvalid = target === 'new' && !!displayName && !isValidSessionName(displayName);
  const select = (choice: 'new' | TmuxSession) => { setTarget(choice); setError(''); };

  const submit = async (): Promise<void> => {
    if (busy || !target || !source || source.state !== 'idle') return;
    if (nameInvalid || nameTaken) {
      setError(t(nameInvalid ? 'bind.invalidName' : 'bind.alreadyExists'));
      return;
    }
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true); setError('');
    setOrphanKill(kill); // remember the choice for next time
    const tgt: OrphanTakeoverTarget = target === 'new'
      ? { mode: 'new' } : { mode: 'window', session: target.id, expected: target };
    try {
      await onConfirm({
        signal: controller.signal,
        sessionId: source.sessionId, processStart: source.processStart,
        target: tgt,
        kill,
        ...(target === 'new' && displayName ? { name: displayName } : {}),
      });
    } // success → App closes this sheet
    catch (cause) {
      if (controller.signal.aborted) return;
      setBusy(false);
      if (cause instanceof ApiError && cause.code === 'ORPHAN_TARGET_INVALID') {
        setTarget(null);
        setReload(n => n + 1);
        setError(t('inbox.orphans.targetChanged'));
      } else if (cause instanceof ApiError && cause.code === 'ORPHAN_NAME_TAKEN') {
        setError(t('bind.alreadyExists'));
      } else if (cause instanceof ApiError && cause.code === 'ORPHAN_NAME_INVALID') {
        setError(t('bind.invalidName'));
      } else if (cause instanceof ApiError && cause.code === 'ORPHAN_SOURCE_UNVERIFIED') {
        setSource(null);
      } else if (cause instanceof ApiError && cause.code === 'ORPHAN_TRANSFERRING') {
        setError(t('inbox.orphans.transferring'));
      } else setError(t('inbox.orphans.failed'));
    }
  };

  return (
    <>
      <div className="settings-backdrop" onClick={close} />
      <div
        className="settings-card form-dialog"
        role="dialog" aria-label={t('inbox.orphans.takeover')} aria-modal="true"
      >
        <div className="settings-head">
          <span className="settings-title">{t('inbox.orphans.takeover')}</span>
          <button className="settings-close" onClick={close} aria-label={t('common.close')}>✕</button>
        </div>
        <div className="settings-section">
          <div className="opt">
            <div className="settings-label">{orphan.cwdLabel || orphan.cwd}</div>
            {source === undefined && <div className="inbox-msg">{t('common.loading')}</div>}
            {source?.snippet && <div className="inbox-msg">{source.snippet}</div>}
            {source === null && <div className="bind-error" role="alert">{t('inbox.orphans.sourceUnverified')}</div>}
            {source?.state === 'busy' && <div className="inbox-msg">{t('inbox.orphans.busy')}</div>}
            {(source === null || source?.state === 'busy') && (
              <button className="fontbtn" onClick={() => { setSource(undefined); setSourceReload(n => n + 1); }}>
                {t('common.retry')}
              </button>
            )}
          </div>
          <div className="opt">
            <div className="settings-label">{t('inbox.orphans.targetLabel')}</div>
            <div className="orphan-targets">
              <button className="fontbtn" aria-pressed={target === 'new'} disabled={busy} onClick={() => select('new')}>
                {t('inbox.orphans.targetNew')}
              </button>
              {sessions.map((s) => (
                <button key={s.id} className="fontbtn" aria-pressed={target === s} disabled={busy} onClick={() => select(s)}>
                  {s.name}
                </button>
              ))}
              {loadFailed && <button className="fontbtn" disabled={busy} onClick={() => setReload(n => n + 1)}>
                {t('inbox.orphans.retryTargets')}
              </button>}
            </div>
          </div>
          {target === 'new' && (
            <div className="opt">
              <div className="settings-label">{t('inbox.orphans.nameLabel')}</div>
              <input
                className="bind-input"
                aria-label={t('inbox.orphans.nameLabel')}
                disabled={busy} value={name}
                placeholder={t('newwindow.name_placeholder')}
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  setName(event.target.value); setError('');
                }}
              />
            </div>
          )}
          <div className="opt">
            <div className="settings-label">{t('inbox.orphans.killTitle')}</div>
            <div className="orphan-targets orphan-kill">
              <button className="fontbtn" aria-pressed={kill} disabled={busy} onClick={() => setKill(true)}>
                {t('inbox.orphans.killEnd')}<span className="orphan-reco">{t('inbox.orphans.recommended')}</span>
              </button>
              <button className="fontbtn" aria-pressed={!kill} disabled={busy} onClick={() => setKill(false)}>
                {t('inbox.orphans.killKeep')}
              </button>
            </div>
            <div className="orphan-help">{t('inbox.orphans.killWhy')}</div>
            {target && !nameTaken && !error && isValidSessionName(displayName) && !displayName.startsWith('-') && <div className="orphan-help">
              {t('inbox.orphans.reopenPre')}{' '}
              <code className="orphan-cmd">handmux open {displayName}</code>
            </div>}
          </div>
          {error && <div className="bind-error" role="alert">{error}</div>}
          <div className="settings-btns bind-actions">
            <button className="fontbtn" onClick={close}>{t('common.cancel')}</button>
            <button className="fontbtn bind-confirm" onClick={() => void submit()} disabled={busy || !target || source?.state !== 'idle'}>
              {busy ? t('inbox.orphans.working') : t('inbox.orphans.takeover')}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
