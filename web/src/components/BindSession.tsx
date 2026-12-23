import { isValidSessionName } from '../../../server/src/terminalBackendProtocol.js';
import { isRexSessionBinding, terminalSessionBackend, terminalSessionLabel } from '../terminalSessions.js';
import type { TerminalBackend, TerminalSessionIdentity } from '../terminalSessions.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getSessions, createSession, UnauthorizedError } from '../api.js';
import { isImeKey } from '../keyboardEvent.js';
import { useTerminalStartup, type StartupKind } from '../terminalStartup.js';
import { t } from '../i18n';
import DirPicker from './DirPicker.jsx';
import { AgentHistorySheet, type HistoryChoice } from './AgentHistoryPicker.js';
import { historyError } from '../agentHistory.js';
import StartupCmdPicker from './StartupCmdPicker.jsx';
import TerminalSessionName from './TerminalSessionName.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { ChevronRightIcon, CommandIcon, PlusIcon, XIcon } from './icons.jsx';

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
  onStartupUnconfirmed?: () => void;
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

// Bind a session by picking it. The bottom sheet lists host sessions that are not already bound on this
// device; the create actions open the corresponding launcher directly.
export default function BindSession(props: BindSessionProps) {
  return props.open ? <BindForm {...props}/> : null;
}

function BindForm({ onClose, onBound, onExistingBound = onBound, canCreateRex = false, bound, onAuthFail, onStartupUnconfirmed }: BindSessionProps) {
  const [sessions, setSessions] = useState<HostSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [view, setView] = useState<'pick' | StartupKind>('pick');
  const [name, setName] = useState('');        // new-session name (create mode)
  const [backend, setBackend] = useState<TerminalBackend>('tmux');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cwd, setCwd] = useState<string | null>(null);
  const {commands, setCommands, remember, canLaunch} = useTerminalStartup();
  const [choice, setHistory] = useState<HistoryChoice>();
  const history = view === 'agent' ? choice : undefined;
  const unavailable = view === 'agent' && !canLaunch(history?.ref);
  const [pickerOpen, setPickerOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // A completed POST can outlive its sheet. It must not navigate away from a newer draft.
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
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
  }, []);

  // Focus the name field the moment we enter create mode so the soft keyboard pops right up.
  useEffect(() => {
    if (view === 'pick') return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [view]);
  useBackButton(pickerOpen, () => setPickerOpen(false));

  // Released sessions can keep their generated names. The server resolves ownership.
  const avail = sessions.filter(s => !s.projectOwned && !bound.includes(s.name));

  const bindExisting = async (session: HostSession): Promise<void> => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (session.backend) await onExistingBound(session.name, terminalSessionLabel(session));
      else await onExistingBound(session.name);
    } catch (caught) {
      if (!active.current) return;
      if (caught instanceof UnauthorizedError) onAuthFail?.();
      else setError(caught instanceof Error ? caught.message : t('bind.checkFailed'));
      setBusy(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy || unavailable || view === 'pick') return;

    // Create mode: validate, create, then open.
    const n = name.trim();
    if (!n) return;
    const alreadyBound = backend === 'tmux' && bound.includes(n);
    const exists = sessions.some((s) => terminalSessionBackend(s) === backend
      && (backend === 'rex' ? s.displayName : s.name) === n);
    if (alreadyBound || exists) { setError(t('bind.alreadyExists')); return; }
    if (!isValidSessionName(n)) { setError(t('bind.invalidName')); return; }
    setBusy(true); setError('');
    const cmd = commands[view];
    const startup = history?.ref ?? (cmd || undefined);
    const directory = history?.row.cwd ?? (cwd || undefined);
    remember(view);
    try {
      const created = backend === 'rex'
        ? await createSession(n, directory, startup, backend)
        : await createSession(n, directory, startup);
      let binding = n;
      if (backend === 'rex') {
        if (!created || typeof created !== 'object' || !('backend' in created) || created.backend !== 'rex'
          || !('binding' in created) || typeof created.binding !== 'string' || !isRexSessionBinding(created.binding)) {
          throw new Error('Invalid Rex session binding');
        }
        binding = created.binding;
      }
      if (created && typeof created === 'object' && 'startupUnconfirmed' in created && created.startupUnconfirmed === true) {
        onStartupUnconfirmed?.();
      }
      if (active.current) void onBound(binding);
    } catch (caught) {
      if (!active.current) return;
      if (caught instanceof UnauthorizedError) onAuthFail?.();
      else setError(history ? historyError(caught) : t('bind.createFailed'));
      setBusy(false);
    }
  };

  const showDesktopCommand = !name.trim().startsWith('-'); // handmux open rejects names starting with a dash.
  const nameLabel = t(view === 'agent' ? 'bind.agentName' : 'bind.sessionName');
  const title = t(view === 'pick' ? 'bind.title' : view === 'agent' ? 'bind.createAgent' : 'bind.createTerminal');
  return (
    <>
      <AgentHistorySheet className="creation-sheet" title={title} onClose={onClose}>
        <div className="settings-head">
          <button
            type="button"
            className={`bind-sheet-back${view === 'pick' ? ' is-hidden' : ''}`}
            onClick={() => { setView('pick'); setError(''); setHistory(undefined); }}
            aria-label={t('common.back')}
            tabIndex={view === 'pick' ? -1 : 0}
          ><ChevronRightIcon /></button>
          <span className="settings-title">{title}</span>
          <button type="button" className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon /></button>
        </div>
        {view === 'pick' ? (
          <div key="picker" className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
            <div className="bind-sheet-section bind-sheet-create-section bind-session-kinds">
              {(['terminal', 'agent'] as const).map(kind => (
                <button key={kind} type="button" className="bind-session-row bind-session-create" disabled={busy}
                  onClick={() => { setView(kind); setError(''); }}>
                  <PlusIcon />
                  <span>{t(kind === 'agent' ? 'bind.createAgent' : 'bind.createTerminal')}</span>
                </button>
              ))}
            </div>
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
            {error && <div className="bind-error" role="alert">{error}</div>}
          </div>
        ) : (
          <div key="new" className="bind-sheet-body bind-sheet-page bind-sheet-page-new bind-sheet-form-body">
              {(canCreateRex || backend === 'rex') && <div className="opt">
                <div className="settings-label">{t('bind.terminalBackend')}</div>
                <div className="creation-segments" role="group" aria-label={t('bind.terminalBackend')}>
                  {(['tmux', 'rex'] as const).map((value) => (
                    <button key={value} type="button" aria-pressed={backend === value} disabled={busy}
                      onClick={() => { if (value !== backend) setHistory(undefined); setBackend(value); setError(''); }}>
                      {value === 'rex' ? 'Rex' : 'tmux'}
                    </button>
                  ))}
                </div>
              </div>}
              <div className="opt">
                <div className="settings-label">{nameLabel}</div>
                <input
                  ref={inputRef}
                  className="bind-input"
                  aria-label={nameLabel}
                  value={name}
                  placeholder={t('bind.namePlaceholder')}
                  onChange={(e) => { setName(e.target.value); setError(''); }}
                  onKeyDown={e => {
                    if (e.key !== 'Enter' || isImeKey(e.nativeEvent)) return;
                    if (history) { e.preventDefault(); e.currentTarget.blur(); }
                    else void submit();
                  }}
                />
              </div>
              <div className="opt">
                <StartupCmdPicker kind={view} backend={backend} value={commands[view]} disabled={busy}
                  onChange={cmd => setCommands({...commands, [view]: cmd})} directory={{
                  value: cwd || t('bind.homeDirDefault'), choose: () => setPickerOpen(true),
                  resetLabel: t('bind.reset'), reset: cwd ? () => {setCwd(null); setHistory(undefined); setError('');} : null,
                }} history={{
                  cwd: cwd || '', choice: history, onChange: choice => {setHistory(choice); setError('');},
                }} />
              </div>
            {error && <div className="bind-error" role="alert">{error}</div>}
            <div className="settings-hint">{backend === 'rex' ? t('bind.rexDesktopHint') : !showDesktopCommand ? t('bind.desktopDashHint') : <>
              {t('bind.desktopHint')}
              <code>handmux open {isValidSessionName(name.trim()) ? name.trim() : t('bind.commandName')}</code>
            </>}</div>
            <div className="settings-btns bind-actions">
              <button type="button" className="fontbtn" onClick={onClose}>{t('common.cancel')}</button>
              <button type="button" className="fontbtn bind-confirm" onClick={() => { void submit(); }} disabled={busy || unavailable || !name.trim()}>
                {busy ? t('bind.creating') : t(history ? 'agentHistory.open' : 'bind.createAndOpen')}
              </button>
            </div>
          </div>
        )}
      </AgentHistorySheet>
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
