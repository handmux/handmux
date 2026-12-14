import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn as spawnChild } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isSessionUuid } from '../agents/scanUtils.js';
import { parseRexPaneAddress } from '../terminalBackends.js';
import { probeSharedCodexRoot } from './codexPaneRelay.js';
import type { resolveRexLaunchPane, resolveTmuxLaunchPane } from '../agent-runtime/rexPaneSource.js';

const PANE_RE = /^%\d+$/;

export interface ManagedChild {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: 'error', listener: (error: unknown) => void): unknown;
  kill(signal: NodeJS.Signals): unknown;
}

export interface ManagedSpawnOptions {
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | ['ignore', 'ignore', 'ignore'];
}

export type ManagedSpawn = (
  command: string,
  args: readonly string[],
  options: ManagedSpawnOptions,
) => ManagedChild;

interface WaitForSocketOptions {
  exists?: (socketPath: string) => boolean;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
}

export type ManagedCodexStage = 'pane' | 'daemon' | 'socket' | 'relay' | 'app-server' | 'tui';

interface RunManagedCodexOptions {
  onStage?: (stage: ManagedCodexStage) => void;
  appServerArgs?: readonly string[];
  signal?: AbortSignal;
  home?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  spawn?: ManagedSpawn;
  mkdir?: (directory: string) => unknown;
  unlink?: (file: string) => unknown;
  waitOptions?: WaitForSocketOptions;
  sharedRoot?: (socketPath: string, threadId: string) => Promise<'loaded' | 'absent'>;
  resolveRexPane?: typeof resolveRexLaunchPane;
  resolveTmuxPane?: typeof resolveTmuxLaunchPane;
}

function hasExplicitCwd(args: readonly string[]): boolean {
  const optionsEnd = args.indexOf('--');
  const options = optionsEnd === -1 ? args : args.slice(0, optionsEnd);
  return options.some((arg) => arg === '-C' || arg === '--cd'
    || arg.startsWith('--cd=') || (arg.startsWith('-C') && arg.length > 2));
}

export function managedCodexArgs(args: readonly string[], cwd: string): string[] {
  return hasExplicitCwd(args) ? [...args] : ['--cd', cwd, ...args];
}

const errorCode = (error: unknown): string | null => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
};

export function codexAppSocketPath(pane: unknown, home: string = os.homedir()): string {
  const dir = path.join(home, '.handmux', 'codex-app');
  if (typeof pane === 'string' && PANE_RE.test(pane)) {
    return path.join(dir, `${pane.slice(1)}.sock`);
  }
  const rex = parseRexPaneAddress(pane);
  if (!rex) throw new Error('managed Codex requires a tmux pane or verified Rex pane');
  // A block can move to another tab without replacing the App Server listening on its socket.
  const key = createHash('sha256').update(JSON.stringify([rex.instance, rex.block])).digest('hex').slice(0, 24);
  return path.join(dir, `r-${key}.sock`);
}

export function codexUsesPaneSocket(commandLine: string | undefined, socketPath: string): boolean {
  const tokens = commandLine?.trim().split(/\s+/).filter(Boolean) ?? [];
  const remotes = tokens.flatMap((token, index) => token === '--remote' || token.startsWith('--remote=') ? [index] : []);
  return remotes.length === 1 && tokens[remotes[0]!] === '--remote'
    && tokens[remotes[0]! + 1] === `unix://${socketPath}`;
}

function waitForSocket(socketPath: string, child: ManagedChild, {
  exists = fs.existsSync,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 5_000,
  now = Date.now,
}: WaitForSocketOptions = {}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let exited = false;
    let exitCode = null;
    child.once('exit', (code) => { exited = true; exitCode = code; });
    child.once('error', reject);
    (async () => {
      const started = now();
      while (!exists(socketPath)) {
        if (exited) throw new Error(`Codex App Server exited before startup (${exitCode ?? 'unknown'})`);
        if (now() - started >= timeoutMs) throw new Error('Codex App Server startup timed out');
        await wait(25);
      }
      resolve();
    })().catch(reject);
  });
}

function finish(child: ManagedChild): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

// One App Server belongs to one terminal pane. The TUI and Handmux connect to that pane-owned Unix socket,
// so thread identity, messages, approvals, settings, interrupts and inbox state share one runtime.
export async function runManagedCodexProcess(args: readonly string[] = [], {
  onStage,
  appServerArgs = [],
  signal,
  home = os.homedir(),
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnChild as unknown as ManagedSpawn,
  mkdir = (dir: string) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 }),
  unlink = (file: string) => { try { fs.unlinkSync(file); } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; } },
  waitOptions,
  resolveRexPane = async (input) => (await import('../agent-runtime/rexPaneSource.js')).resolveRexLaunchPane(input),
  resolveTmuxPane = async (input) => (await import('../agent-runtime/rexPaneSource.js')).resolveTmuxLaunchPane(input),
  sharedRoot = async (socket, id) => {
    let isSocket: boolean;
    // Codex may link to a temporary daemon socket that disappears on reboot.
    try { isSocket = fs.statSync(socket).isSocket(); }
    catch (error) { if (errorCode(error) === 'ENOENT') return 'absent'; throw error; }
    try { return await probeSharedCodexRoot(socket, id); }
    catch (error) {
      // An inactive daemon can leave its socket behind or remove it before connect.
      const code = errorCode(error);
      if (isSocket && error instanceof Error && 'syscall' in error && error.syscall === 'connect'
        && (code === 'ECONNREFUSED' || code === 'ENOENT')) return 'absent';
      throw error;
    }
  },
}: RunManagedCodexOptions = {}): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  signal?.throwIfAborted();
  onStage?.('pane');
  let pane = env.TMUX_PANE;
  if (env.REX_BLOCK !== undefined) {
    const context = { env, home, pid: process.pid };
    const verified = await resolveRexPane(context) ?? await resolveTmuxPane(context);
    if (!verified) throw new Error('managed Codex requires a verified tmux or Rex pane. For Rex, enable discovery in handmux setup and run handmux restart.');
    pane = verified;
  }
  const socketPath = codexAppSocketPath(pane, home);
  const resumeIndex = args.indexOf('resume');
  const resumeId = resumeIndex >= 0 ? args[resumeIndex + 1] : undefined;
  const daemonSocket = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'app-server-control', 'app-server-control.sock');
  onStage?.('daemon');
  const shared = isSessionUuid(resumeId) && await sharedRoot(daemonSocket, resumeId! as string) === 'loaded';
  signal?.throwIfAborted();
  onStage?.('socket');
  mkdir(path.dirname(socketPath));
  unlink(socketPath);

  const managedEnv = { ...env, HANDMUX_CODEX_MANAGED: '1' };
  onStage?.(shared ? 'relay' : 'app-server');
  const appServer = spawn(shared ? process.execPath : 'codex', shared ? [
    fileURLToPath(new URL('./codexRelayChild.js', import.meta.url)),
    '--socket', socketPath, '--upstream', daemonSocket, '--thread', resumeId!,
  ] : ['app-server', '--listen', `unix://${socketPath}`, ...appServerArgs], {
    env: managedEnv,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let tui: ManagedChild | null = null;
  // The optional signal belongs to this invocation, never to a shared upstream daemon.
  const appExited = signal ? finish(appServer).catch(() => ({code: null, signal: null})) : null;
  let tuiExited: Promise<{code:number|null;signal:NodeJS.Signals|null}> | null = null;
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (tui && tui.exitCode == null && tui.signalCode == null) tui.kill('SIGTERM');
    if (appServer.exitCode == null && appServer.signalCode == null) appServer.kill('SIGTERM');
    if (signal && !force) force = setTimeout(() => {
      if (tui && tui.exitCode == null && tui.signalCode == null) tui.kill('SIGKILL');
      if (appServer.exitCode == null && appServer.signalCode == null) appServer.kill('SIGKILL');
    }, 1000);
  };
  signal?.addEventListener('abort', stop, {once: true});
  try {
    signal?.throwIfAborted();
    await waitForSocket(socketPath, appServer, waitOptions);
    signal?.throwIfAborted();
    onStage?.('tui');
    tui = spawn('codex', [
      '--remote', `unix://${socketPath}`, ...managedCodexArgs(args, cwd),
    ], {
      env: managedEnv,
      stdio: 'inherit',
    });
    tuiExited = finish(tui);
    return await tuiExited;
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
    if (signal && appExited) {
      try { await Promise.all([appExited, tuiExited?.catch(() => undefined)]); }
      finally { clearTimeout(force); }
    }
    try { unlink(socketPath); }
    catch (error) { onStage?.('socket'); throw error; }
  }
}

export async function runManagedCodex(
  args: readonly string[] = [],
  options: RunManagedCodexOptions = {},
): Promise<number> {
  const result = await runManagedCodexProcess(args, options);
  return typeof result.code === 'number' && Number.isInteger(result.code) ? result.code : 1;
}
