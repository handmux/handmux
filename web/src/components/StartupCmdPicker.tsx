import { useDefaultShell } from '../useDefaultShell.js';
import { AGENT_LAUNCHERS, type StartupKind } from '../terminalStartup.js';
import { t } from '../i18n';
import { useAgentCatalogDescriptor } from '../agentCatalog.js';
import type { TerminalBackend } from '../terminalSessions.js';
import AgentHistoryPicker, { type HistoryChoice } from './AgentHistoryPicker.js';
import Dropdown from './Dropdown.jsx';
import { ChevronRightIcon } from './icons.jsx';

export interface StartupCmdPickerProps {
  kind: StartupKind;
  backend: TerminalBackend;
  tmuxSession?: string | undefined;
  value?: string;
  onChange?: (command: string) => void;
  directory?: {
    value: string;
    choose: () => void;
    resetLabel: string;
    reset: (() => void) | null;
  };
  history?: {
    cwd: string | null;
    choice: HistoryChoice;
    onChange: (choice: HistoryChoice) => void;
  };
  disabled?: boolean;
}

// Keep complete trailing path components when possible. The full value remains available
// on the button even in WebKit, where start-side text-overflow may omit the ellipsis.
function directoryLabel(path: string) {
  if (!path.startsWith('/') || path.length <= 20) return path;
  const tail = Array.from(path).slice(-18).join('');
  const slash = tail.indexOf('/');
  return '…' + (slash >= 0 && slash < tail.length-1 ? tail.slice(slash) : tail);
}

export default function StartupCmdPicker({
  kind, backend, tmuxSession, value = '', onChange, directory, history, disabled = false,
}: StartupCmdPickerProps) {
  const shell = useDefaultShell(kind === 'terminal' && backend === 'tmux', tmuxSession);
  const agentId = kind === 'agent' ? AGENT_LAUNCHERS.find(preset => preset.value === value)?.agentId : undefined;
  const { descriptor } = useAgentCatalogDescriptor(agentId ?? '');
  const onPick = (command: string) => {
    if (command !== value) history?.onChange(undefined);
    onChange?.(command);
  };

  return (
    <>
      <div className="creation-launch">
        {directory && <>
          <button type="button" className="field cwd-field" aria-label={t('bind.startDir') + ' ' + directory.value}
            disabled={disabled} onClick={directory.choose}>
            <span>{t('bind.startDir')}</span>
            <span className="cwd-path" title={directory.value}><bdi>{directoryLabel(directory.value)}</bdi></span>
            <ChevronRightIcon/>
          </button>
          {directory.reset && <button type="button" className="cwd-reset" disabled={disabled}
            onClick={directory.reset}>{directory.resetLabel}</button>}
        </>}
        {kind === 'agent'
          ? <Dropdown disabled={disabled} value={value} options={AGENT_LAUNCHERS} onChange={onPick}
              inlineLabel ariaLabel={t('project.agent.type')} />
          : <div className="startup-shell">
              <span>{t('startup.defaultShell')}</span>
              {shell && <span>{shell}</span>}
            </div>}
      </div>
      {history && history.cwd !== null && agentId && (descriptor?.capabilities.sessionHistory || history.choice) &&
        <AgentHistoryPicker agentId={agentId} label={descriptor?.label ?? agentId}
          source={{cwd: history.cwd, backend, ...(tmuxSession && backend === 'tmux' ? {tmuxSession} : {})}}
          disabled={disabled} choice={history.choice} onChange={history.onChange}/>}
      {kind === 'terminal' && (
        <label className="startup-command">
          <span className="settings-label">{t('startup.command')}</span>
          <input className="bind-input" disabled={disabled} value={value}
            placeholder={t('startup.custom_placeholder')} onChange={event => onChange?.(event.target.value)}
            autoCapitalize="off" autoCorrect="off" spellCheck={false}/>
        </label>
      )}
    </>
  );
}
