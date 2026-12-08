export interface TerminalBackendCapabilities {
  snapshot: boolean;
  live: boolean;
  input: boolean;
  cwd: boolean;
  manage: boolean;
}

export const TMUX_TERMINAL_CAPABILITIES: TerminalBackendCapabilities = {
  snapshot: true, live: true, input: true, cwd: true, manage: true,
};

export const REX_TERMINAL_CAPABILITIES: TerminalBackendCapabilities = {
  snapshot: true, live: false, input: true, cwd: true, manage: false,
};

export function isRexSessionBinding(value: string): boolean {
  return /^rex:session:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}
