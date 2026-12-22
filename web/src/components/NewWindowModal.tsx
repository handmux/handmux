import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { fetchPaneCwd } from '../api.js';
import { isImeKey } from '../keyboardEvent.js';
import { useTerminalStartup } from '../terminalStartup.js';
import DirPicker from './DirPicker.jsx';
import { AgentHistorySheet, type HistoryChoice } from './AgentHistoryPicker.js';
import { terminalSessionBackend, type TerminalSessionIdentity } from '../terminalSessions.js';
import { historyError, type Startup } from '../agentHistory.js';
import StartupCmdPicker from './StartupCmdPicker.jsx';
import { useBackButton } from '../hooks/useBackButton.js';
import { XIcon } from './icons.jsx';

const NAME_RE = /^[A-Za-z0-9-]{1,16}$/; // mirrors the server (optional — blank = auto-name)

export interface NewWindowModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, cwd?: string, command?: Startup) => void | Promise<void>;
  paneId?: string | null;
  useHomeDirectory?: boolean;
  session?: (TerminalSessionIdentity & {id: string}) | null;
  projectCwd?: string | undefined;
  className?:string;
}

const cwdOf = (value: unknown): string | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const cwd = (value as Record<string, unknown>).cwd;
  return typeof cwd === 'string' && cwd ? cwd : null;
};

// Create a new window. The name is optional: blank → the server lets tmux auto-name the window;
// a non-blank name must match the same rule as session names. onCreate(name, cwd) does the actual
// create+switch (in App) and may throw — we re-enable the button so the user can retry.
// cwd=undefined means "inherit the pane's current dir" (same as today's behavior when not picked).
export default function NewWindowModal(props: NewWindowModalProps) {
  return props.open ? <WindowForm key={JSON.stringify([props.session?.id, props.paneId])} {...props}/> : null;
}

function WindowForm({ onClose, onCreate, paneId, session, useHomeDirectory = false, projectCwd, className = '' }: NewWindowModalProps) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cwd, setCwd] = useState<string | null>(null); // null → server inherits the pane's dir
  const [defaultCwd, setDefaultCwd] = useState(projectCwd ?? ''); // pane cwd, shown as the default label
  const projectTerminal = projectCwd !== undefined;
  const title = t(projectTerminal ? 'project.terminal.new' : 'newwindow.title');
  const {commands, setCommands, remember, canLaunch} = useTerminalStartup(projectTerminal);
  const kind = projectTerminal ? 'terminal' : commands.kind;
  const cmd = commands[kind];
  const [choice, setHistory] = useState<HistoryChoice>();
  const history = kind === 'agent' ? choice : undefined;
  const unavailable = kind === 'agent' && !canLaunch(history?.ref);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (paneId && !projectTerminal) fetchPaneCwd(paneId).then((response) => {
      const paneCwd = cwdOf(response);
      if (!cancelled) setDefaultCwd(paneCwd || '');
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [paneId, projectTerminal]);
  useBackButton(pickerOpen, () => setPickerOpen(false));

  const backend = session ? terminalSessionBackend(session) : 'tmux';
  const nameLabel = t(projectTerminal ? 'newwindow.terminalName' : 'newwindow.window_name');
  const directory = cwd || defaultCwd || (paneId ? null : '');
  const submit = async (): Promise<void> => {
    if (busy || unavailable) return;
    const n = name.trim();
    if (n && !NAME_RE.test(n)) { setError(t('newwindow.name_rule')); return; }
    setBusy(true);
    setError('');
    if (!projectTerminal) remember(kind);
    try {
      if (history) await onCreate(n, history.row.cwd, history.ref);
      else await onCreate(n, cwd || (projectTerminal ? defaultCwd : undefined), cmd || undefined);
    } catch (cause) {
      if (history) setError(historyError(cause, cause instanceof Error ? cause.message : undefined));
      else if(cause instanceof Error&&cause.message)setError(cause.message);
      setBusy(false); // onCreate handles auth; a generic failure just re-enables the button
    }
  };

  return (
    <>
      <AgentHistorySheet title={title} onClose={onClose} className={`creation-sheet ${className}`}>
        <div className="settings-head">
          <span className="bind-sheet-back is-hidden" aria-hidden="true" />
          <span className="settings-title">{title}</span>
          <button className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon /></button>
        </div>
        <div className="bind-sheet-body bind-sheet-form-body">
          {!projectTerminal && <div className="opt">
            <div className="creation-segments" role="group" aria-label={t('newwindow.title')}>
              {(['terminal', 'agent'] as const).map(value => (
                <button type="button" key={value} aria-pressed={kind === value} disabled={busy}
                  onClick={() => {
                    if (kind === value) return;
                    setCommands({...commands, kind: value});
                    setHistory(undefined);
                    setError('');
                  }}>
                  {value === 'agent' ? 'Agent' : t('settings.group_terminal')}
                </button>
              ))}
            </div>
          </div>}
          <div className="opt">
            <div className="settings-label">{nameLabel}</div>
            <input
              className="bind-input" aria-label={nameLabel}
              value={name}
              placeholder={t('newwindow.name_placeholder')}
              onChange={(e) => { setName(e.target.value); setError(''); }}
              onKeyDown={e => {
                if (e.key !== 'Enter' || isImeKey(e.nativeEvent)) return;
                if (history) { e.preventDefault(); e.currentTarget.blur(); }
                else void submit();
              }}
            />
            {error && <div className="bind-error" role="alert">{error}</div>}
          </div>
          <div className="opt">
            <StartupCmdPicker kind={kind} backend={backend} tmuxSession={session?.id} value={cmd} disabled={busy}
              onChange={value => setCommands({...commands, [kind]: value})} directory={{
              value: cwd || defaultCwd || t(useHomeDirectory ? 'bind.homeDirDefault' : 'newwindow.session_dir_default'),
              choose: () => setPickerOpen(true),
              resetLabel: t(projectTerminal ? 'newwindow.resetToProject' : useHomeDirectory ? 'newwindow.reset_to_home' : 'newwindow.reset_to_session_dir'),
              reset: cwd ? () => {setCwd(null); setHistory(undefined); setError('');} : null,
            }} history={{
              cwd: directory,
              choice: history,
              onChange: choice => {setHistory(choice); setError('');},
            }} />
          </div>
          <div className="settings-btns bind-actions">
            <button className="fontbtn" onClick={onClose}>{t('common.cancel')}</button>
            <button className="fontbtn bind-confirm" onClick={submit} disabled={busy || unavailable}>
              {busy ? t('newwindow.creating') : t(history ? 'agentHistory.open' : 'common.create')}
            </button>
          </div>
        </div>
      </AgentHistorySheet>
      <DirPicker
        className={className}
        closeIcon={className ? <XIcon/> : undefined}
        open={pickerOpen}
        seedCwd={cwd || defaultCwd || null}
        pane={paneId ?? null}
        allowMkdir
        onPick={(p) => { if (p !== cwd) setHistory(undefined); setCwd(p); setError(''); setPickerOpen(false); }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
