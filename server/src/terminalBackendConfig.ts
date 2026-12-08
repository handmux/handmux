import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export interface TerminalBackendsConfig {
  tmux: true;
  rex?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseTerminalBackends(value: unknown): TerminalBackendsConfig {
  if (!isRecord(value) || value.tmux !== true) throw new Error('terminalBackends requires tmux: true');
  if (!Object.hasOwn(value, 'rex')) return { tmux: true };
  if (typeof value.rex !== 'boolean') throw new Error('terminalBackends.rex must be a boolean');
  return { tmux: true, rex: value.rex };
}

export function configuredTerminalBackends(config: Record<string, unknown>): TerminalBackendsConfig {
  return Object.hasOwn(config, 'terminalBackends') ? parseTerminalBackends(config.terminalBackends) : { tmux: true };
}

interface RuntimeDirectoryStat { uid: number; mode: number; isDirectory(): boolean }
interface RexSocketContext {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  uid: number | undefined;
  statRuntimeDirectory(path: string): RuntimeDirectoryStat | undefined;
}

const absoluteDirectory = (value: string | undefined): string | undefined =>
  value && isAbsolute(value) && !value.includes('\0') ? value : undefined;

function statDirectory(path: string): RuntimeDirectoryStat | undefined {
  try { return lstatSync(path); } catch { return undefined; }
}

/** Select only the current account's native local Rex endpoint, even before its socket exists. */
export function resolveRexSocket(config: TerminalBackendsConfig, {
  platform = process.platform, env = process.env, home = homedir(), uid = process.getuid?.(), statRuntimeDirectory = statDirectory,
}: Partial<RexSocketContext> = {}): string | undefined {
  if (config.rex === false || (platform !== 'darwin' && platform !== 'linux')) return undefined;
  const override = absoluteDirectory(env.REX_RUNTIME_DIR);
  if (override) return join(override, 'server.sock');
  const accountHome = absoluteDirectory(home);
  if (platform === 'darwin') return accountHome && join(accountHome, 'Library', 'Application Support', 'rex', 'server.sock');

  // Rex accepts a runtime directory only if it is private and owned by the current uid.
  if (uid !== undefined) {
    const candidates = new Set([absoluteDirectory(env.XDG_RUNTIME_DIR), `/run/user/${uid}`]);
    for (const candidate of candidates) {
      if (!candidate) continue;
      const stat = statRuntimeDirectory(candidate);
      if (stat?.isDirectory() && stat.uid === uid && (stat.mode & 0o7777) === 0o700) {
        return join(candidate, 'rex', 'server.sock');
      }
    }
  }
  const state = absoluteDirectory(env.XDG_STATE_HOME) ?? (accountHome && join(accountHome, '.local', 'state'));
  return state && join(state, 'rex', 'run', 'server.sock');
}
