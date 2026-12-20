import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { t } from '../i18n';
import { useAgentCatalogDescriptor } from '../agentCatalog.js';
import type { TerminalHistorySource } from '../agentHistory.js';
import AgentHistoryPicker, { type HistoryChoice } from './AgentHistoryPicker.js';
import Dropdown from './Dropdown.jsx';
import { ChevronRightIcon } from './icons.jsx';

// Startup command to auto-run after a window/session is created (typed + Enter in the new shell).
// '' = plain shell (no command). Add presets here as new vibe-coding launchers come up.
const PRESETS = [
  { value: '', label: 'Shell' },
  { value: 'claude', agentId: 'claude', label: 'Claude Code' },
  { value: 'pi', agentId: 'pi', label: 'Pi' },
  { value: 'handmux codex', agentId: 'codex', label: 'Codex' },
  { value: 'codebuddy', agentId: 'codebuddy', label: 'CodeBuddy' },
];
const CUSTOM = '__custom__';
const OPTIONS = [...PRESETS, { value: CUSTOM, label: t('startup.custom') }];

export interface StartupCmdPickerProps {
  value?: string;
  onChange?: (command: string) => void;
  directory?: {
    value: string;
    choose: () => void;
    resetLabel: string;
    reset: (() => void) | null;
  };
  history?: {
    source: TerminalHistorySource | null;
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

// Pick a startup command via the themed Dropdown, with a free-text "自定义" fallback. Reports the
// final command string out via onChange ('' = none). `value` seeds the initial selection (e.g. the
// last-used command), read once at mount — the parent owns the value, this just edits it.
export default function StartupCmdPicker({ value = '', onChange, directory, history, disabled = false }: StartupCmdPickerProps) {
  const isPreset = PRESETS.some((p) => p.value === value);
  const [mode, setMode] = useState(isPreset ? value : CUSTOM);
  const [custom, setCustom] = useState(isPreset ? '' : value);

  const agentId = PRESETS.find(preset => preset.value === mode)?.agentId;
  const { descriptor } = useAgentCatalogDescriptor(agentId ?? '');
  const onPick = (modeValue: string): void => {
    if (modeValue !== mode) history?.onChange(undefined);
    setMode(modeValue);
    onChange?.(modeValue === CUSTOM ? custom : modeValue);
  };
  const onCustomInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const command = event.target.value;
    setCustom(command);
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
        <Dropdown disabled={disabled} value={mode} options={OPTIONS} onChange={onPick}
          inlineLabel ariaLabel={t('startup.label')} />
      </div>
      {history?.source && agentId && (descriptor?.capabilities.sessionHistory || history.choice) &&
        <AgentHistoryPicker agentId={agentId} label={descriptor?.label ?? agentId} source={history.source}
          disabled={disabled} choice={history.choice} onChange={history.onChange}/>}
      {mode === CUSTOM && (
        <input
          disabled={disabled}
          className="bind-input startup-custom" aria-label={t('startup.custom')}
          value={custom}
          placeholder={t('startup.custom_placeholder')}
          onChange={onCustomInput}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
    </>
  );
}
