import { isRexSessionBinding, terminalSessionBackend, terminalSessionLabel } from '../terminalSessions.js';
import type { TerminalBackend, TerminalSessionIdentity } from '../terminalSessions.js';
import { useEffect, useRef, useState } from 'react';
import { getSessions, createSession, UnauthorizedError } from '../api.js';
import { isImeKey } from '../keyboardEvent.js';
import { getLastStartupCmd, setLastStartupCmd } from '../storage.js';
import { t } from '../i18n';
import DirPicker from './DirPicker.jsx';
import type { HistoryChoice } from './AgentHistoryPicker.js';
import { historyError } from '../agentHistory.js';
import StartupCmdPicker from './StartupCmdPicker.jsx';
import TerminalSessionName from './TerminalSessionName.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { ChevronRightIcon, CommandIcon, PlusIcon, XIcon } from './icons.jsx';

// Mirrors the server's isValidSessionName: letters, digits, hyphens, 1-16 chars. Applied only when
// CREATING a session — binding picks from a list of existing names (which may contain spaces), so no
// regex is needed on that path.
const NEW_NAME_RE = /^[A-Za-z0-9-]{1,16}$/;

interface HostSession extends TerminalSessionIdentity {
  projectOwned?: boolean;
  id?: string;
  name: string;
}

export interface BindSessionProps {
  open: boolean;
  onClose: () => void;
  // Create flow callback (kept as the original public callback contract).
  onBound: (name: string) => void | Promise<void>;
  // Binding an existing host session also opens its first window and pane.
  onExistingBound?: (name: string, label?: string) => void | Promise<void>;
  canCreateRex?: boolean;
  bound: readonly string[];
  onAuthFail?: () => void;
}

const parseSessions = (value: unknown): HostSession[] => {
  if (!Array.isArray(value)) throw new Error('Sessions API returned an invalid response');
  return value.map((entry): HostSession => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Sessions API returned an invalid entry');
    }
    const session = entry as Record<string, unknown>;
    if (typeof session.name !== 'string' || !(session.id === undefined || typeof session.id === 'string')) {
      throw new Error('Sessions API returned an invalid entry');
    }
    return {
      name: session.name,
      ...(session.backend === 'rex' ? { backend: 'rex', displayName: typeof session.displayName === 'string' ? session.displayName : '' } : {}),
      ...(session.projectOwned === true ? {projectOwned:true} : {}),
      ...(typeof session.id === 'string' ? { id: session.id } : {}),
    };
  });
};

const startupCommand = (): string => {
  const value: unknown = getLastStartupCmd();
  return typeof value === 'string' ? value : '';
};

// Bind a session by picking it. The bottom sheet lists host sessions that are not already bound on this
// device; its separate new-session row enters the existing name/start-dir/startup-command form.
export default function BindSession({ open, onClose, onBound, onExistingBound = onBound, canCreateRex = false, bound, onAuthFail }: BindSessionProps) {
  const [sessions, setSessions] = useState<HostSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [view, setView] = useState<'pick' | 'new'>('pick');
  const [name, setName] = useState('');        // new-session name (create mode)
  const [backend, setBackend] = useState<TerminalBackend>('tmux');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cwd, setCwd] = useState<string | null>(null);
  const [cmd, setCmd] = useState<string>(startupCommand); // command for a newly-created session
  const [history, setHistory] = useState<HistoryChoice>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) { setView('pick'); setHistory(undefined); return undefined; }
    let cancelled = false;
    setName(''); setError(''); setBusy(false); setCwd(null); setPickerOpen(false); setBackend('tmux');
    setCmd(startupCommand());
    setSessionsLoading(true);
    getSessions()
      .then((response) => {
        const list = parseSessions(response);
        if (cancelled) return;
        setSessions(list);
      })
      .catch((caught) => {
        if (cancelled) return;
        if (caught instanceof UnauthorizedError) onAuthFail?.(); else setError(t('bind.checkFailed'));
      })
      .finally(() => { if (!cancelled) setSessionsLoading(false); });
    return () => { cancelled = true; };
  }, [open]);

  // Focus the name field the moment we enter create mode so the soft keyboard pops right up.
  useEffect(() => {
    if (view !== 'new') return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [view]);
  useBackButton(open && pickerOpen, () => setPickerOpen(false));

  if (!open) return null;

  // Released sessions can keep their generated names. The server resolves ownership.
  const avail = sessions.filter(s => !s.projectOwned && !bound.includes(s.name));

  const bindExisting = async (session: HostSession): Promise<void> => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (session.backend) await onExistingBound(session.name, terminalSessionLabel(session));
      else await onExistingBound(session.name);
    } catch (caught) {
      if (caught instanceof UnauthorizedError) onAuthFail?.();
      else setError(caught instanceof Error ? caught.message : t('bind.checkFailed'));
      setBusy(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy || history === 'choosing') return;

    // Create mode: validate, create, then open.
    const n = name.trim();
    if (!n) return;
    const alreadyBound = backend === 'tmux' && bound.includes(n);
    const exists = sessions.some((s) => terminalSessionBackend(s) === backend
      && (backend === 'rex' ? s.displayName : s.name) === n);
    if (alreadyBound || exists) { setError(t('bind.alreadyExists')); return; }
    if (!NEW_NAME_RE.test(n)) { setError(t('bind.invalidName')); return; }
    setBusy(true); setError('');
    const startup = history?.ref ?? (cmd || undefined);
    const directory = history?.row.cwd ?? (cwd || undefined);
    setLastStartupCmd(cmd); // remember the launcher for next time
    try {
      if (backend === 'rex') {
        const created = await createSession(n, directory, startup, backend);
        if (!created || typeof created !== 'object' || !('backend' in created) || created.backend !== 'rex'
          || !('binding' in created) || typeof created.binding !== 'string' || !isRexSessionBinding(created.binding)) {
          throw new Error('Invalid Rex session binding');
        }
        void onBound(created.binding);
      } else {
        await createSession(n, directory, startup);
        void onBound(n);
      }
    } catch (caught) {
      if (caught instanceof UnauthorizedError) onAuthFail?.();
      else setError(history ? historyError(caught) : t('bind.createFailed'));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="settings-backdrop bind-session-backdrop" onClick={onClose} />
      <div
        className="settings-card bind-session-sheet"
        role="dialog" aria-label={t('bind.title')} aria-modal="true"
      >
        <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>
        <div className="settings-head">
          <button
            type="button"
            className={`bind-sheet-back${view === 'pick' ? ' is-hidden' : ''}`}
            onClick={() => { setView('pick'); setError(''); setHistory(undefined); }}
            aria-label={t('common.back')}
            tabIndex={view === 'pick' ? -1 : 0}
          ><ChevronRightIcon /></button>
          <span className="settings-title">{t('bind.title')}</span>
          <button type="button" className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon /></button>
        </div>
        {view === 'pick' ? (
          <div key="picker" className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
            <div className="bind-sheet-section">
              <div className="settings-label">{t('bind.modeExisting')}</div>
              {sessionsLoading ? (
                <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
                  {[0, 1, 2].map((row) => <div className="bind-session-skeleton-row" key={row}><i /><i /><i /></div>)}
                </div>
              ) : avail.length > 0 ? (
                <ul className="bind-session-list">
                  {avail.map((session) => (
                    <li key={session.id || session.name}>
                      <button
                        type="button"
                        className="bind-session-row"
                        disabled={busy}
                        onClick={() => { void bindExisting(session); }}
                      >
                        <CommandIcon />
                        <TerminalSessionName session={session} />
                        <ChevronRightIcon />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="bind-session-empty" role="status">
                  <CommandIcon />
                  <div>
                    <strong>{t('bind.noAvailable')}</strong>
                    <span>{t('bind.noAvailableHint')}</span>
                  </div>
                </div>
              )}
            </div>
            <div className="bind-sheet-section bind-sheet-create-section">
              <div className="settings-label">{t('bind.newHeading')}</div>
              <button type="button" className="bind-session-row bind-session-create" onClick={() => { setView('new'); setError(''); }}>
                <PlusIcon />
                <span>{t('bind.modeNew')}</span>
                <ChevronRightIcon />
              </button>
            </div>
            {error && <div className="bind-error" role="alert">{error}</div>}
          </div>
        ) : (
          <div key="new" className="bind-sheet-body bind-sheet-page bind-sheet-page-new bind-sheet-form-body">
              {(canCreateRex || backend === 'rex') && <div className="opt">
                <div className="settings-label">{t('bind.terminalBackend')}</div>
                <div className="settings-btns" role="group" aria-label={t('bind.terminalBackend')}>
                  {(['tmux', 'rex'] as const).map((value) => (
                    <button key={value} type="button" className="fontbtn" aria-pressed={backend === value} disabled={busy}
                      onClick={() => { if (value !== backend) setHistory(undefined); setBackend(value); setError(''); }}>
                      {value === 'rex' ? 'Rex' : 'tmux'}
                    </button>
                  ))}
                </div>
              </div>}
              <div className="opt">
                <div className="settings-label">{t('bind.sessionName')}</div>
                <input
                  ref={inputRef}
                  className="bind-input"
                  aria-label={t('bind.sessionName')}
                  value={name}
                  placeholder={t('bind.invalidName')}
                  onChange={(e) => { setName(e.target.value); setError(''); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e.nativeEvent)) void submit(); }}
                />
              </div>
              <div className="opt">
                <div className="settings-label">{t('bind.startDir')}</div>
                <button type="button" className="field cwd-field" disabled={busy} onClick={() => setPickerOpen(true)}>
                  <span className="cwd-path">{cwd || t('bind.homeDirDefault')}</span>
                  <span className="cwd-action">{t('bind.choose')}</span>
                </button>
                {cwd && <button type="button" className="cwd-reset" disabled={busy} onClick={() => {setCwd(null); setHistory(undefined); setError('');}}>{t('bind.reset')}</button>}
              </div>
              <div className="opt">
                <StartupCmdPicker value={cmd} disabled={busy} onChange={setCmd} history={{
                  source: {cwd: cwd || '', backend}, choice: history, onChange: choice => {setHistory(choice); setError('');},
                }} />
              </div>
            {error && <div className="bind-error" role="alert">{error}</div>}
            <div className="settings-hint">{t(backend === 'rex' ? 'bind.rexDesktopHint' : 'bind.desktopHint')}</div>
            <div className="settings-btns bind-actions">
              <button type="button" className="fontbtn" onClick={onClose}>{t('common.cancel')}</button>
              <button type="button" className="fontbtn bind-confirm" onClick={() => { void submit(); }} disabled={busy || !name.trim() || history === 'choosing'}>
                {busy ? t('bind.creating') : t(history ? 'agentHistory.open' : 'bind.createAndOpen')}
              </button>
            </div>
          </div>
        )}
      </div>
      <DirPicker
        open={pickerOpen}
        seedCwd={cwd}
        allowMkdir
        onPick={(p) => { if (p !== cwd) setHistory(undefined); setCwd(p); setError(''); setPickerOpen(false); }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
