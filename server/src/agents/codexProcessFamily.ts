import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForegroundProcessIdentity } from '../agent-runtime/adapter.js';
import type { ForegroundSelector } from '../agent-runtime/tmuxRuntime.js';
import { codexAppSocketPath, codexUsesPaneSocket } from '../cli/codexManaged.js';
import { isSessionUuid, normTty } from './scanUtils.js';

const CODEX_EXE_RE = /^codex(?:\.exe)?$/i;
export interface ManagedCodexProcessFamily {
  tui: ForegroundProcessIdentity;
  wrapper: ForegroundProcessIdentity;
  appServer: ForegroundProcessIdentity;
  tuiShim?: ForegroundProcessIdentity;
  appServerShim?: ForegroundProcessIdentity;
}

function commandTokens(identity: ForegroundProcessIdentity): string[] {
  return identity.commandLine?.trim().split(/\s+/).filter(Boolean) ?? [];
}

function uniqueOptionValue(tokens: readonly string[], option: string): string | undefined {
  const index = tokens.findIndex(token => token === option || token.startsWith(`${option}=`));
  if (index < 0 || tokens[index] !== option
    || tokens.slice(index + 1).some(token => token === option || token.startsWith(`${option}=`))) return undefined;
  return tokens[index + 1];
}

export function executableName(identity: ForegroundProcessIdentity): string {
  return identity.executable?.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
}

export function sameIdentity(first: ForegroundProcessIdentity, second: ForegroundProcessIdentity): boolean {
  return first.pid === second.pid
    && first.startedAt !== undefined && second.startedAt === first.startedAt
    && first.tty !== undefined && normTty(first.tty) === normTty(second.tty)
    && first.executable !== undefined && second.executable === first.executable
    && first.ppid !== undefined && second.ppid === first.ppid
    && first.commandLine !== undefined && second.commandLine === first.commandLine;
}

function isHandmuxCodexWrapper(identity: ForegroundProcessIdentity): boolean {
  const tokens = commandTokens(identity);
  const scriptIndex = tokens.findIndex((token) => /(?:^|[\\/])handmux(?:\.js)?$/i.test(token));
  return scriptIndex >= 0
    && tokens.slice(scriptIndex + 1).some((token) => token === 'codex')
    && !!identity.startedAt && !!identity.tty && !!identity.executable && !!identity.commandLine;
}

function isCodexTui(identity: ForegroundProcessIdentity, socketPath: string): boolean {
  return CODEX_EXE_RE.test(executableName(identity)) && commandTokens(identity)[1] !== 'app-server'
    && codexUsesPaneSocket(identity.commandLine, socketPath)
    && !!identity.startedAt && !!identity.tty && !!identity.executable && !!identity.commandLine;
}

function isCodexAppServer(identity: ForegroundProcessIdentity, socketPath: string): boolean {
  const tokens = commandTokens(identity);
  if (/^node(?:\.exe)?$/i.test(executableName(identity))) {
    const script = tokens[1];
    const ownScript = fileURLToPath(new URL(`../cli/codexRelayChild${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));
    try {
      return !!script && fs.realpathSync(script) === fs.realpathSync(ownScript)
        && uniqueOptionValue(tokens, '--socket') === socketPath
        && isSessionUuid(uniqueOptionValue(tokens, '--thread'))
        && !!identity.startedAt && !!identity.tty && !!identity.executable && !!identity.commandLine
        && Number.isSafeInteger(identity.ppid);
    } catch { return false; }
  }
  return CODEX_EXE_RE.test(executableName(identity))
    && tokens[1] === 'app-server' && uniqueOptionValue(tokens, '--listen') === `unix://${socketPath}`
    && !!identity.startedAt && !!identity.tty && !!identity.executable && !!identity.commandLine
    && Number.isSafeInteger(identity.ppid);
}

function isNpmCodexShim(
  identity: ForegroundProcessIdentity,
  socketPath: string,
  role: 'tui' | 'appServer',
): boolean {
  if (!/^node(?:\.exe)?$/i.test(executableName(identity)) || !identity.startedAt
    || !identity.tty || !identity.commandLine || !Number.isSafeInteger(identity.ppid)) return false;
  const tokens = commandTokens(identity);
  if (!/^node(?:\.exe)?$/i.test(path.basename(tokens[0] ?? '')) || !path.isAbsolute(tokens[1] ?? '')) return false;
  let entrypoint: string;
  try { entrypoint = fs.realpathSync(tokens[1]!); }
  catch { return false; }
  if (!/[\\/]@openai[\\/]codex[\\/]bin[\\/]codex\.js$/i.test(entrypoint)) return false;
  const args = tokens.slice(2);
  if (role === 'tui') {
    return codexUsesPaneSocket(identity.commandLine, socketPath) && !args.includes('app-server');
  }
  return args[0] === 'app-server' && uniqueOptionValue(args, '--listen') === `unix://${socketPath}`;
}

function managedParent(
  group: readonly ForegroundProcessIdentity[],
  child: ForegroundProcessIdentity,
  socketPath: string,
  role: 'tui' | 'appServer',
  isWrapper: (identity: ForegroundProcessIdentity) => boolean,
): { wrapper: ForegroundProcessIdentity; shim?: ForegroundProcessIdentity } | null {
  const parent = group.find((candidate) => candidate.pid === child.ppid
    && normTty(candidate.tty) === normTty(child.tty));
  if (!parent) return null;
  if (isWrapper(parent)) return { wrapper: parent };
  if (!isNpmCodexShim(parent, socketPath, role)) return null;
  const wrapper = group.find((candidate) => candidate.pid === parent.ppid
    && normTty(candidate.tty) === normTty(parent.tty)
    && isWrapper(candidate));
  return wrapper ? { wrapper, shim: parent } : null;
}

function verifyFamily(
  group: readonly ForegroundProcessIdentity[],
  socketPath: string,
  isWrapper: (identity: ForegroundProcessIdentity) => boolean,
): ManagedCodexProcessFamily | null {
  const clients = group.filter(row => isCodexTui(row, socketPath));
  const servers = group.filter(row => isCodexAppServer(row, socketPath));
  if (clients.length !== 1 || servers.length !== 1) return null;
  const tui = clients[0]!;
  const appServer = servers[0]!;
  if (tui.pid === appServer.pid) return null;
  const tuiParent = managedParent(group, tui, socketPath, 'tui', isWrapper);
  const serverParent = managedParent(group, appServer, socketPath, 'appServer', isWrapper);
  if (!tuiParent || !serverParent || !sameIdentity(tuiParent.wrapper, serverParent.wrapper)) return null;
  const { wrapper } = tuiParent;
  if (!Number.isSafeInteger(wrapper.ppid) || !wrapper.startedAt) return null;
  return {
    tui, wrapper, appServer,
    ...(tuiParent.shim ? { tuiShim: tuiParent.shim } : {}),
    ...(serverParent.shim ? { appServerShim: serverParent.shim } : {}),
  };
}

// Ordinary restart is allowed only for the public CLI wrapper. A project runner has
// its own lifecycle and must never acquire shell restart authority from this check.
export function verifyManagedCodexProcessFamily(group: readonly ForegroundProcessIdentity[], socketPath: string) {
  return verifyFamily(group, socketPath, isHandmuxCodexWrapper);
}

const projectScript = fileURLToPath(new URL('./codexProjectRunner.js', import.meta.url));
function isProjectRunner(identity: ForegroundProcessIdentity): boolean {
  if (!/^node(?:\.exe)?$/i.test(executableName(identity)) || !identity.startedAt || !identity.tty) return false;
  const script = commandTokens(identity)[1];
  if (!script || !path.isAbsolute(script)) return false;
  if (script === projectScript) return true;
  // npm upgrades can move Handmux to another Node prefix while the runner stays alive.
  const suffix = '/node_modules/handmux/dist/src/agents/codexProjectRunner.js';
  if (!script.endsWith(suffix)) return false;
  try { return fs.realpathSync(script).endsWith(suffix); }
  catch { return false; }
}

export function verifyProjectCodexProcessFamily(
  group: readonly ForegroundProcessIdentity[], socketPath: string, runnerPid: number,
) {
  // The fixed runner appends a single JSON-quoted configuration argument. ps flattens
  // argv, so instruction examples like "--listen ..." must not become actual options.
  const marker = ' -c developer_instructions=';
  const evidence = group.map(row => {
    const line = row.commandLine;
    if (!line) return row;
    const index = line.indexOf(marker);
    if (index < 0 || !line.slice(0, index).endsWith(' app-server --listen unix://' + socketPath)) return row;
    try {
      if (typeof JSON.parse(line.slice(index + marker.length)) === 'string') {
        return { ...row, commandLine: line.slice(0, index) };
      }
    } catch { /* Trailing options or malformed payload. Keep all tokens for strict matching. */ }
    return row;
  });
  return verifyFamily(evidence, socketPath, row => row.pid === runnerPid && isProjectRunner(row));
}

export function selectManagedCodexForeground(home: string): ForegroundSelector {
  return async (pane, rows, inspectGroup) => {
    if (!/^%\d+$/.test(pane.paneId)) return undefined;
    const runners = rows.filter(row => /^\S+\s+\S*\/codexProjectRunner\.js(?:\s|$)/.test(row.command));
    if (runners.length > 1) return null;
    const socket = codexAppSocketPath(pane.paneId, home);
    const runner = runners[0];
    if (!runner && !rows.some(({ command }) => command.includes(socket) && (
      codexUsesPaneSocket(command, socket) || command.includes('app-server --listen unix://' + socket)
      || command.includes('codexRelayChild.js --socket ' + socket)
    ))) return undefined;
    const group = await inspectGroup();
    const family = runner ? verifyProjectCodexProcessFamily(group, socket, runner.pid)
      : verifyManagedCodexProcessFamily(group, socket);
    return family?.tui ?? null;
  };
}
