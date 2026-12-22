import { useState } from 'react';
import type { AgentHistoryRef } from './agentHistory.js';
import { useTerminalLaunchers } from './agentCatalog.js';

export type StartupKind = 'terminal' | 'agent';
interface StartupPreferences {
  kind: StartupKind;
  terminal: string;
  agent: string;
  legacy?: string;
}

const KEY = 'tw_terminal_startup';
const empty: StartupPreferences = {kind: 'terminal', terminal: '', agent: ''};

export function readStartup(): StartupPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (saved) return {
      kind: saved.kind === 'agent' ? 'agent' : 'terminal',
      terminal: typeof saved.terminal === 'string' ? saved.terminal : '',
      agent: typeof saved.agent === 'string' ? saved.agent : '',
    };
    const legacy = localStorage.getItem('tw_startup_cmd');
    return legacy ? {...empty, legacy} : empty;
  } catch { return empty; }
}

type Launchers = ReturnType<typeof useTerminalLaunchers>;
function resolveStartup(saved: StartupPreferences, launchers: Launchers): StartupPreferences {
  // Never replay a retired Agent preset as a custom shell command while discovery is loading.
  if (saved.legacy && launchers.length) {
    const legacy = launchers.find(entry => entry.value === saved.legacy || entry.preset.legacyCommand === saved.legacy);
    if (legacy) return {kind: 'agent', terminal: '', agent: legacy.value};
    return {...empty, terminal: saved.legacy};
  }
  return saved;
}

export function useTerminalStartup(projectTerminal = false) {
  const launchers = useTerminalLaunchers();
  const [draft, setCommands] = useState(() => projectTerminal ? empty : readStartup());
  const saved = resolveStartup(draft, launchers);
  const selected = launchers.find(entry => entry.value === saved.agent)
    ?? launchers.find(entry => entry.preset.preferred) ?? launchers[0];
  const commands = {kind: saved.kind, terminal: saved.terminal, agent: selected?.value ?? ''};
  const remember = (kind: StartupKind) => rememberStartup(kind, commands[kind], launchers);
  const canLaunch = (history?: AgentHistoryRef) => !!selected && (!history ||
    (selected.descriptor.capabilities.sessionHistory === true && history.agentId === selected.descriptor.id));
  return {commands, setCommands, remember, canLaunch};
}

// Only persist the selected launcher. History references and the other draft stay in memory.
export function rememberStartup(kind: StartupKind, command: string, launchers: Launchers = []): void {
  try {
    const saved = resolveStartup(readStartup(), launchers);
    localStorage.setItem(KEY, JSON.stringify({terminal: saved.terminal, agent: saved.agent, kind, [kind]: command}));
    localStorage.removeItem('tw_startup_cmd');
  } catch { /* A denied preference must not block creation. */ }
}
