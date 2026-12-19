import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { t } from '../i18n';
import { useAgentCatalogDescriptor } from '../agentCatalog.js';
import type { TerminalBackend } from '../terminalSessions.js';
import AgentHistoryPicker, { type HistoryChoice } from './AgentHistoryPicker.js';
import Dropdown from './Dropdown.jsx';

// Startup command to auto-run after a window/session is created (typed + Enter in the new shell).
// '' = plain shell (no command). Add presets here as new vibe-coding launchers come up.
const PRESETS = [
  { value: '', label: t('startup.preset_shell') },
  { value: 'claude', agentId: 'claude', label: t('startup.preset_claude') },
  { value: 'pi', agentId: 'pi', label: 'Pi' },
  { value: 'handmux codex', agentId: 'codex', label: t('startup.preset_codex') },
  { value: 'codebuddy', agentId: 'codebuddy', label: t('startup.preset_codebuddy') },
];
const CUSTOM = '__custom__';
const OPTIONS = [...PRESETS, { value: CUSTOM, label: t('startup.custom') }];

export interface StartupCmdPickerProps {
  value?: string;
  onChange?: (command: string) => void;
  history?: {
    cwd: string | null;
    backend: TerminalBackend;
    choice: HistoryChoice;
    onChange: (choice: HistoryChoice) => void;
  };
  disabled?: boolean;
}

// Pick a startup command via the themed Dropdown, with a free-text "自定义" fallback. Reports the
// final command string out via onChange ('' = none). `value` seeds the initial selection (e.g. the
// last-used command), read once at mount — the parent owns the value, this just edits it.
export default function StartupCmdPicker({ value = '', onChange, history, disabled = false }: StartupCmdPickerProps) {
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
      <div className="settings-label">{t('startup.label')}</div>
      <Dropdown disabled={disabled} value={mode} options={OPTIONS} onChange={onPick} ariaLabel={t('startup.aria')} />
      {history && history.cwd !== null && agentId && (descriptor?.capabilities.sessionHistory || history.choice) &&
        <AgentHistoryPicker agentId={agentId} source={{cwd: history.cwd, backend: history.backend}}
          disabled={disabled} choice={history.choice} onChange={history.onChange}/>}
      {mode === CUSTOM && (
        <input
          disabled={disabled}
          className="bind-input startup-custom"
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
