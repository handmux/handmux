export const AGENT_LAUNCHERS = [
  { value: 'claude', agentId: 'claude', label: 'Claude Code' },
  { value: 'pi', agentId: 'pi', label: 'Pi' },
  { value: 'handmux codex', agentId: 'codex', label: 'Codex' },
  { value: 'codebuddy', agentId: 'codebuddy', label: 'CodeBuddy' },
];

export type StartupKind = 'terminal' | 'agent';
interface StartupPreferences {
  kind: StartupKind;
  terminal: string;
  agent: string;
}

const KEY = 'tw_terminal_startup';
const isAgent = (cmd: unknown) => AGENT_LAUNCHERS.some(entry => entry.value === cmd);

export function startupDefaults(cmd = ''): StartupPreferences {
  return isAgent(cmd)
    ? {kind: 'agent', terminal: '', agent: cmd}
    : {kind: 'terminal', terminal: cmd, agent: 'handmux codex'};
}

export function readStartup(): StartupPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (saved) return {
      kind: saved.kind === 'agent' ? 'agent' : 'terminal',
      terminal: typeof saved.terminal === 'string' ? saved.terminal : '',
      agent: isAgent(saved.agent) ? saved.agent : 'handmux codex',
    };
    // Migrate the retired preset without replaying an unspecified conversation.
    const legacy = localStorage.getItem('tw_startup_cmd') || '';
    return startupDefaults(legacy === 'claude --continue' ? 'claude' : legacy);
  } catch { return startupDefaults(); }
}

// Only persist the selected launcher. History references and the other draft stay in memory.
export function rememberStartup(kind: StartupKind, command: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({...readStartup(), kind, [kind]: command}));
    localStorage.removeItem('tw_startup_cmd');
  } catch { /* A denied preference must not block creation. */ }
}
