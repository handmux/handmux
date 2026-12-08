import { isAbsolute } from 'node:path';

export interface TerminalBackendsConfig {
  tmux: true;
  rex?: { socket: string };
}

export function localRexSocket(value: unknown): string | undefined {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0') ? value : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseTerminalBackends(value: unknown): TerminalBackendsConfig {
  if (!isRecord(value) || value.tmux !== true) throw new Error('terminalBackends requires tmux: true');
  if (!Object.hasOwn(value, 'rex')) return { tmux: true };
  const socket = localRexSocket(isRecord(value.rex) ? value.rex.socket : undefined);
  if (!socket) throw new Error('terminalBackends.rex.socket must be an absolute local Unix socket path');
  return { tmux: true, rex: { socket } };
}

export function configuredTerminalBackends(config: Record<string, unknown>): TerminalBackendsConfig {
  return Object.hasOwn(config, 'terminalBackends') ? parseTerminalBackends(config.terminalBackends) : { tmux: true };
}
