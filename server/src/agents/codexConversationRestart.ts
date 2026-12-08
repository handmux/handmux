import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRunLease, AgentRunRef } from '../agent-runtime/run.js';
import type {
  ForegroundProcessIdentity,
  LivePane,
  ProcessContext,
  ReadonlyPaneSource,
} from '../agent-runtime/adapter.js';
import {
  ConversationRestartError,
  type AgentConversationRestartControllerV1,
  type ConversationRestartRecovery,
  type ConversationRestartReceipt,
} from '../agent-runtime/conversationRestart.js';
import { parseRexPaneAddress } from '../terminalBackends.js';
import { codexPaneEpoch, codexReceiptEpoch, codexReceiptPane, findCodexLifecyclePane, generationEnded, serializeCodexLifecycleOperation,
  type CodexRexPaneControl, type CodexRexProcessCommand } from './codexTerminalLifecycle.js';
import { codexAppSocketPath, codexUsesPaneSocket } from '../cli/codexManaged.js';
import { isSessionUuid, normTty } from './scanUtils.js';
import { CodexRestartReceiptStore } from './codexRestartReceipt.js';
import type {
  CodexRestartGeneration,
  CodexRestartProcessIdentity,
  CodexRestartReceipt,
  CodexRestartReceiptInput,
} from './codexRestartReceipt.js';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh']);
const CODEX_EXE_RE = /^codex(?:\.exe)?$/i;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface CodexRestartApp {
  discover(pane: string): Promise<{
    managed: boolean | null;
    threadId?: string | null;
  } | null | undefined>;
}

export interface CodexRestartCommands {
  paneEpoch(pane: string): Promise<string | null>;
  runPaneCommand(pane: string, command: string): Promise<unknown>;
  terminate(pid: number, signal: NodeJS.Signals): void | boolean | Promise<void | boolean>;
  rex?: CodexRexPaneControl & {
    terminate: CodexRexProcessCommand;
    returnShell(paneId: string, wrapper: ForegroundProcessIdentity): Promise<ForegroundProcessIdentity | null>;
  };
}

export interface CodexRestartDeliveryFence {
  pauseSessionDelivery(session: { agentId: string; sessionId: string }): Promise<() => void>;
}

export interface CodexConversationRestartController extends AgentConversationRestartControllerV1 {
  // Provider observation may retire a fence after a verified manual resume, including pane migration.
  reconcileRun(run: AgentRunLease): Promise<void>;
}

export interface CodexConversationRestartControllerOptions {
  app: CodexRestartApp;
  panes: ReadonlyPaneSource;
  process: ProcessContext;
  commands: CodexRestartCommands;
  receipts: CodexRestartReceiptStore;
  pauseSessionDelivery(session: { agentId: string; sessionId: string }): Promise<() => void>;
  resolveRun(ref: AgentRunRef): AgentRunLease | null;
  isRuntimeRunReady(paneId: string, sessionId: string, previousRunId: string): boolean | Promise<boolean>;
  home?: string;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
}

interface ManagedCodexProcessFamily {
  tui: ForegroundProcessIdentity;
  wrapper: ForegroundProcessIdentity;
  appServer: ForegroundProcessIdentity;
  tuiShim?: ForegroundProcessIdentity;
  appServerShim?: ForegroundProcessIdentity;
}

interface RestartEvidence extends ManagedCodexProcessFamily {
  pane: LivePane;
  epoch: string;
  returnShell?: CodexRestartGeneration;
}

interface RecoveryView extends ConversationRestartReceipt {
  // Keep the public receipt intentionally small; all target identities stay in the private store.
}

class RestartFault extends Error {
  constructor(message: string, readonly code: 'unavailable' | 'stale_run') {
    super(message);
    this.name = 'RestartFault';
  }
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

function executableName(identity: ForegroundProcessIdentity): string {
  return identity.executable?.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
}

function samePane(first: LivePane, second: LivePane): boolean {
  return first.paneId === second.paneId
    && first.sessionName === second.sessionName
    && first.windowId === second.windowId
    && normTty(first.tty) !== ''
    && normTty(first.tty) === normTty(second.tty);
}

function sameRecordedPane(pane: LivePane, receipt: CodexRestartReceipt): boolean {
  return pane.paneId === receipt.pane.paneId
    && pane.sessionName === receipt.pane.sessionName
    && pane.windowId === receipt.pane.windowId
    && normTty(pane.tty) === normTty(receipt.pane.tty);
}

function sameIdentity(first: ForegroundProcessIdentity, second: ForegroundProcessIdentity): boolean {
  return first.pid === second.pid
    && first.startedAt !== undefined && second.startedAt === first.startedAt
    && first.tty !== undefined && normTty(first.tty) === normTty(second.tty)
    && first.executable !== undefined && second.executable === first.executable
    && first.ppid !== undefined && second.ppid === first.ppid
    && first.commandLine !== undefined && second.commandLine === first.commandLine;
}

function sameOptionalIdentity(
  first: ForegroundProcessIdentity | undefined,
  second: ForegroundProcessIdentity | undefined,
): boolean {
  return first === undefined ? second === undefined : second !== undefined && sameIdentity(first, second);
}

function sameRunProcess(locked: AgentRunLease['process'], identity: ForegroundProcessIdentity): boolean {
  return !!locked && locked.pid === identity.pid
    && locked.startedAt !== undefined && locked.startedAt === identity.startedAt
    && !!locked.tty && normTty(locked.tty) === normTty(identity.tty);
}

function sameGeneration(first: CodexRestartGeneration, second: ForegroundProcessIdentity): boolean {
  return first.pid === second.pid
    && first.startedAt === second.startedAt
    && normTty(first.tty) === normTty(second.tty)
    && first.executable === second.executable;
}

function toStoredGeneration(identity: ForegroundProcessIdentity): CodexRestartGeneration | null {
  if (!identity.startedAt || !identity.tty || !identity.executable
    || !Number.isSafeInteger(identity.pid) || identity.pid <= 0) return null;
  return { pid: identity.pid, startedAt: identity.startedAt, tty: identity.tty, executable: identity.executable };
}

function sameRestartEvidence(first: RestartEvidence, second: RestartEvidence): boolean {
  return samePane(first.pane, second.pane) && first.epoch === second.epoch
    && sameIdentity(first.tui, second.tui) && sameIdentity(first.wrapper, second.wrapper)
    && sameIdentity(first.appServer, second.appServer)
    && sameOptionalIdentity(first.tuiShim, second.tuiShim)
    && sameOptionalIdentity(first.appServerShim, second.appServerShim)
    && (first.returnShell ? !!second.returnShell && sameGeneration(first.returnShell, second.returnShell)
      : !second.returnShell);
}

function toStoredIdentity(identity: ForegroundProcessIdentity): CodexRestartProcessIdentity | null {
  if (!identity.startedAt || !identity.tty || !identity.executable
    || !Number.isSafeInteger(identity.pid) || identity.pid <= 0
    || !Number.isSafeInteger(identity.ppid) || (identity.ppid ?? -1) < 0) return null;
  return {
    pid: identity.pid,
    ppid: identity.ppid!,
    startedAt: identity.startedAt,
    tty: identity.tty,
    executable: identity.executable,
  };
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
): { wrapper: ForegroundProcessIdentity; shim?: ForegroundProcessIdentity } | null {
  const parent = group.find((candidate) => candidate.pid === child.ppid
    && normTty(candidate.tty) === normTty(child.tty));
  if (!parent) return null;
  if (isHandmuxCodexWrapper(parent)) return { wrapper: parent };
  if (!isNpmCodexShim(parent, socketPath, role)) return null;
  const wrapper = group.find((candidate) => candidate.pid === parent.ppid
    && normTty(candidate.tty) === normTty(parent.tty)
    && isHandmuxCodexWrapper(candidate));
  return wrapper ? { wrapper, shim: parent } : null;
}

export function verifyManagedCodexProcessFamily(
  group: readonly ForegroundProcessIdentity[],
  socketPath: string,
): ManagedCodexProcessFamily | null {
  const matches: ManagedCodexProcessFamily[] = [];
  for (const tui of group) {
    if (!isCodexTui(tui, socketPath)) continue;
    const tuiParent = managedParent(group, tui, socketPath, 'tui');
    if (!tuiParent) continue;
    const { wrapper } = tuiParent;
    if (!Number.isSafeInteger(wrapper.ppid) || !wrapper.startedAt) continue;
    const servers = group.filter((process) => process.pid !== tui.pid && isCodexAppServer(process, socketPath)
      && normTty(process.tty) === normTty(wrapper.tty)
      && managedParent(group, process, socketPath, 'appServer')?.wrapper.pid === wrapper.pid);
    if (servers.length !== 1) continue;
    const appServer = servers[0]!;
    const serverParent = managedParent(group, appServer, socketPath, 'appServer');
    if (!serverParent || !sameIdentity(wrapper, serverParent.wrapper)) continue;
    matches.push({
      tui, wrapper, appServer,
      ...(tuiParent.shim ? { tuiShim: tuiParent.shim } : {}),
      ...(serverParent.shim ? { appServerShim: serverParent.shim } : {}),
    });
  }
  return matches.length === 1 ? matches[0]! : null;
}

function recoveryOf(receipt: CodexRestartReceipt) {
  return {
    kind: 'codex_resume' as const,
    sessionId: receipt.sessionId,
    command: receipt.command,
  };
}

function validCodexRestartRecovery(value: ConversationRestartRecovery): boolean {
  return value.kind === 'codex_resume' && isSessionUuid(value.sessionId)
    && value.command === `handmux codex resume ${value.sessionId}`;
}

function stableRun(run: AgentRunLease, resolveRun: (ref: AgentRunRef) => AgentRunLease | null): boolean {
  return !run.signal.aborted && resolveRun(run.ref) === run;
}

export function createCodexConversationRestartController({
  app,
  panes,
  process,
  commands,
  receipts,
  pauseSessionDelivery,
  resolveRun,
  isRuntimeRunReady,
  home,
  now = Date.now,
  wait = pause,
  pollMs = 250,
  timeoutMs = 45_000,
}: CodexConversationRestartControllerOptions): CodexConversationRestartController {
  if (!app || typeof app.discover !== 'function' || !panes || !process
    || typeof process.inspectForegroundFresh !== 'function'
    || typeof process.inspectForegroundGroupFresh !== 'function'
    || typeof process.inspectProcessGenerationFresh !== 'function'
    || !commands || typeof commands.paneEpoch !== 'function'
    || typeof commands.runPaneCommand !== 'function' || typeof commands.terminate !== 'function'
    || !receipts || typeof receipts.prepare !== 'function'
    || typeof pauseSessionDelivery !== 'function' || typeof resolveRun !== 'function'
    || typeof isRuntimeRunReady !== 'function'
    || !Number.isSafeInteger(pollMs) || pollMs < 1
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < pollMs) {
    throw new TypeError('Codex Conversation restart requires fresh process, pane, and runtime controls');
  }

  const socketPath = (paneId: string): string => codexAppSocketPath(paneId, home);
  const paneEpoch = (paneId: string) => codexPaneEpoch(paneId, commands);
  const deliveryFenceReleases = new Map<string, () => void>();
  const releaseDeliveryFence = (operationId: string): void => {
    const release = deliveryFenceReleases.get(operationId);
    if (!release) return;
    release();
    deliveryFenceReleases.delete(operationId);
  };
  const ensureDeliveryFence = async (receipt: CodexRestartReceipt) => {
    if (deliveryFenceReleases.has(receipt.operationId)) return;
    const release = await pauseSessionDelivery({ agentId: 'codex', sessionId: receipt.sessionId });
    if (deliveryFenceReleases.has(receipt.operationId) || receipts.get(receipt.operationId)?.phase === 'ready') release();
    else deliveryFenceReleases.set(receipt.operationId, release);
  };
  const oldFamilyEnded = async (receipt: CodexRestartReceipt): Promise<boolean> => {
    const { tui, wrapper, appServer, tuiShim, appServerShim } = receipt.process;
    if (!appServer) return false;
    try {
      const identities = [tui, wrapper, appServer, ...(tuiShim ? [tuiShim] : []), ...(appServerShim ? [appServerShim] : [])];
      const statuses = await Promise.all(identities.map((identity) => process.inspectProcessGenerationFresh!(identity)));
      return statuses.every(generationEnded);
    } catch { return false; }
  };
  const oldAppServerStatus = async (receipt: CodexRestartReceipt) => {
    if (!receipt.process.appServer) return 'unknown' as const;
    try { return await process.inspectProcessGenerationFresh!(receipt.process.appServer); }
    catch { return 'unknown' as const; }
  };
  const paneFor = async (paneId: string): Promise<LivePane | null> => (
    findCodexLifecyclePane(await panes.list(), paneId)
  );
  const freshForeground = async (pane: LivePane): Promise<ForegroundProcessIdentity | null> => (
    process.inspectForegroundFresh!(pane)
  );
  const freshGroup = async (pane: LivePane): Promise<readonly ForegroundProcessIdentity[]> => (
    process.inspectForegroundGroupFresh!(pane)
  );
  const paneAndEpochMatch = async (receipt: CodexRestartReceipt): Promise<LivePane | null> => {
    const current = await paneFor(receipt.pane.paneId);
    if (!current || !sameRecordedPane(current, receipt)) return null;
    const epoch = await paneEpoch(current.paneId);
    return epoch === codexReceiptEpoch(receipt.pane) ? current : null;
  };
  const mayResumeOldFamily = async (receipt: CodexRestartReceipt): Promise<boolean> => (
    receipt.pane.backend === 'rex' ? await oldFamilyEnded(receipt) : generationEnded(await oldAppServerStatus(receipt))
  );
  const matchesReturnShell = (receipt: CodexRestartReceipt, identity: ForegroundProcessIdentity): boolean => (
    SHELLS.has(executableName(identity))
    && (receipt.pane.backend !== 'rex' || (!!receipt.process.returnShell
      && sameGeneration(receipt.process.returnShell, identity)))
  );
  const recoveryShell = async (
    receipt: CodexRestartReceipt,
  ): Promise<{ pane: LivePane; identity: ForegroundProcessIdentity } | null> => {
    if (!await mayResumeOldFamily(receipt)) return null;
    const pane = await paneAndEpochMatch(receipt);
    if (!pane) return null;
    const ownership = await app.discover(pane.paneId);
    if (ownership?.managed !== false) return null;
    const [foreground, group] = await Promise.all([freshForeground(pane), freshGroup(pane)]);
    if (!foreground || !matchesReturnShell(receipt, foreground)) return null;
    const originalPresent = group.some((identity) => (
      sameGeneration(receipt.process.tui, identity)
      || sameGeneration(receipt.process.wrapper, identity)
      || (receipt.process.tuiShim && sameGeneration(receipt.process.tuiShim, identity))
      || (receipt.process.appServerShim && sameGeneration(receipt.process.appServerShim, identity))
    ));
    return originalPresent ? null : { pane, identity: foreground };
  };
  const managedTui = async (pane: LivePane, forSocket: string) => {
    const [foreground, group] = await Promise.all([freshForeground(pane), freshGroup(pane)]);
    if (!foreground) return null;
    const anchor = group.find((candidate) => candidate.pid === foreground.pid);
    if (!anchor || !sameIdentity(foreground, anchor)) return null;
    const family = verifyManagedCodexProcessFamily(group, forSocket);
    return family && (sameIdentity(anchor, family.tui) || sameIdentity(anchor, family.appServer)) ? family : null;
  };
  const inspectEvidence = async (run: AgentRunLease, requireShell = true): Promise<RestartEvidence> => {
    const pane = await paneFor(run.ref.paneId);
    if (!pane || pane.paneId !== run.ref.paneId || !normTty(pane.tty)) {
      throw new RestartFault('The original terminal pane is unavailable', 'stale_run');
    }
    const epoch = await paneEpoch(pane.paneId);
    if (!epoch) throw new RestartFault('The terminal pane identity cannot be verified', 'unavailable');
    const ownership = await app.discover(pane.paneId);
    if (ownership?.managed !== true || ownership.threadId !== run.ref.sessionId) {
      throw new RestartFault('The managed Codex session no longer matches this conversation', 'unavailable');
    }
    const identity = await freshForeground(pane);
    const group = await freshGroup(pane);
    if (!identity || !sameRunProcess(run.process, identity)) {
      throw new RestartFault('The Codex process changed; no process was stopped', 'stale_run');
    }
    const anchor = group.find((candidate) => candidate.pid === identity.pid);
    if (!anchor || !sameIdentity(identity, anchor)) {
      throw new RestartFault('The foreground Codex TUI cannot be verified as managed', 'unavailable');
    }
    // The foreground selector may pick the App Server. Only accept it as the lease anchor when it
    // shares the one verified wrapper with the TUI using this pane's private socket.
    const family = verifyManagedCodexProcessFamily(group, socketPath(pane.paneId));
    if (!family || (!sameIdentity(anchor, family.tui) && !sameIdentity(anchor, family.appServer))) {
      throw new RestartFault('The managed Codex TUI and App Server pair cannot be verified uniquely', 'unavailable');
    }
    const result: RestartEvidence = { ...family, pane, epoch };
    if (requireShell && parseRexPaneAddress(pane.paneId)) {
      const shell = await commands.rex?.returnShell(pane.paneId, result.wrapper);
      const returnShell = shell && toStoredGeneration(shell);
      if (!shell || !returnShell || result.wrapper.ppid !== returnShell.pid
        || !SHELLS.has(executableName(shell)) || normTty(returnShell.tty) !== normTty(pane.tty)) {
        throw new RestartFault('The original Codex return shell could not be verified', 'unavailable');
      }
      result.returnShell = returnShell;
    }
    return result;
  };
  const recordInput = (run: AgentRunLease, evidence: RestartEvidence): CodexRestartReceiptInput => {
    const tui = toStoredIdentity(evidence.tui);
    const wrapper = toStoredIdentity(evidence.wrapper);
    const tuiShim = evidence.tuiShim ? toStoredIdentity(evidence.tuiShim) : undefined;
    const appServerShim = evidence.appServerShim ? toStoredIdentity(evidence.appServerShim) : undefined;
    const appServer = toStoredIdentity(evidence.appServer);
    if (!tui || !wrapper || !appServer || (evidence.tuiShim && !tuiShim)
      || (evidence.appServerShim && !appServerShim) || !run.ref.sessionId) {
      throw new RestartFault('The Codex process generation is incomplete', 'unavailable');
    }
    const location = codexReceiptPane(evidence.pane, evidence.epoch);
    if (!location || (location.backend === 'rex' && !evidence.returnShell)) {
      throw new RestartFault('The original terminal location could not be verified', 'unavailable');
    }
    return {
      pane: location.backend === 'rex' ? { ...location, tty: evidence.pane.tty! } : {
        paneId: location.paneId, sessionName: location.sessionName, windowId: location.windowId,
        tty: evidence.pane.tty!, tmuxEpoch: location.tmuxEpoch,
      },
      process: {
        tui, wrapper, appServer,
        ...(tuiShim ? { tuiShim } : {}),
        ...(appServerShim ? { appServerShim } : {}),
        ...(evidence.returnShell ? { returnShell: evidence.returnShell } : {}),
      },
      sessionId: run.ref.sessionId,
      previousRunId: run.ref.runId,
    };
  };
  const receiptView = async (
    receipt: CodexRestartReceipt,
    { allowResume = true }: { allowResume?: boolean } = {},
  ): Promise<RecoveryView> => {
    const recovery = recoveryOf(receipt);
    let state: 'current' | 'stale' = 'stale';
    let canResume = false;
    try {
      const currentPane = await paneAndEpochMatch(receipt);
      if (currentPane) {
        state = 'current';
        if (allowResume && receipt.phase !== 'resuming' && receipt.phase !== 'ready') {
          canResume = await recoveryShell(receipt) !== null;
        }
      }
    } catch { state = 'stale'; canResume = false; }
    return {
      agentId: receipt.agentId,
      paneId: receipt.pane.paneId,
      operationId: receipt.operationId,
      recovery,
      phase: receipt.phase,
      state,
      canResume,
    };
  };
  const errorWithReceipt = async (
    message: string,
    code: 'unavailable' | 'stale_run',
    receipt: CodexRestartReceipt,
    allowResume = true,
  ): Promise<ConversationRestartError> => new ConversationRestartError(
    message,
    code,
    await receiptView(receipt, { allowResume }),
  );
  const originalStillPresent = async (receipt: CodexRestartReceipt): Promise<boolean> => {
    try {
      const probePane: LivePane = {
        paneId: receipt.pane.paneId,
        sessionName: receipt.pane.sessionName,
        windowId: receipt.pane.windowId,
        windowName: receipt.pane.sessionName,
        currentCommand: 'codex',
        tty: receipt.pane.tty,
      };
      const [ownership, group] = await Promise.all([
        app.discover(receipt.pane.paneId), freshGroup(probePane),
      ]);
      return ownership?.managed === true && ownership.threadId === receipt.sessionId
        && group.some((identity) => sameGeneration(receipt.process.tui, identity));
    } catch { return false; }
  };
  const resumeReady = async (receipt: CodexRestartReceipt): Promise<boolean> => {
    if (!await mayResumeOldFamily(receipt)) return false;
    const pane = await paneAndEpochMatch(receipt);
    if (!pane) throw new RestartFault('The original pane was replaced during restart', 'unavailable');
    const ownership = await app.discover(pane.paneId);
    if (ownership?.managed === true && ownership.threadId && ownership.threadId !== receipt.sessionId) {
      throw new RestartFault('A different Codex session appeared in the original pane', 'unavailable');
    }
    if (ownership?.managed !== true || ownership.threadId !== receipt.sessionId) return false;
    const current = await managedTui(pane, socketPath(pane.paneId));
    if (!current || sameGeneration(receipt.process.tui, current.tui)
      || sameGeneration(receipt.process.wrapper, current.wrapper)
      || (receipt.process.tuiShim && current.tuiShim
        && sameGeneration(receipt.process.tuiShim, current.tuiShim))) return false;
    return await isRuntimeRunReady(pane.paneId, receipt.sessionId, receipt.previousRunId);
  };
  const waitForShell = async (
    receipt: CodexRestartReceipt,
    signal: AbortSignal,
  ): Promise<ForegroundProcessIdentity> => {
    const deadline = now() + timeoutMs;
    while (now() <= deadline) {
      if (signal.aborted) throw new RestartFault('Conversation restart timed out after stopping Codex', 'unavailable');
      const pane = await paneAndEpochMatch(receipt);
      if (!pane) throw new RestartFault('The original pane was replaced during restart', 'unavailable');
      const [ownership, foreground, group, familyEnded] = await Promise.all([
        app.discover(pane.paneId), freshForeground(pane), freshGroup(pane), mayResumeOldFamily(receipt),
      ]);
      if (ownership?.managed === true && ownership.threadId && ownership.threadId !== receipt.sessionId) {
        throw new RestartFault('A different Codex session appeared in the original pane', 'unavailable');
      }
      const originalPresent = group.some((identity) => (
        sameGeneration(receipt.process.tui, identity)
        || sameGeneration(receipt.process.wrapper, identity)
        || (receipt.process.tuiShim && sameGeneration(receipt.process.tuiShim, identity))
        || (receipt.process.appServerShim && sameGeneration(receipt.process.appServerShim, identity))
      ));
      if (familyEnded && ownership?.managed === false && !originalPresent && foreground
        && matchesReturnShell(receipt, foreground)) return foreground;
      await wait(pollMs);
    }
    throw new RestartFault('Codex did not return to the original shell before the restart timed out', 'unavailable');
  };
  const waitForReady = async (receipt: CodexRestartReceipt, signal: AbortSignal): Promise<void> => {
    const deadline = now() + timeoutMs;
    while (now() <= deadline) {
      if (signal.aborted) throw new RestartFault('Conversation restart timed out; copy the recovery command', 'unavailable');
      if (await resumeReady(receipt)) return;
      await wait(pollMs);
    }
    throw new RestartFault('The Codex session did not become ready before the restart timed out', 'unavailable');
  };
  const finalizeReady = (receipt: CodexRestartReceipt): CodexRestartReceipt => {
    const ready = receipts.transition(receipt.operationId, ['prepared', 'stopped', 'resuming', 'ready'], 'ready');
    releaseDeliveryFence(receipt.operationId);
    return ready;
  };
  const maybeReconcileReady = async (receipt: CodexRestartReceipt): Promise<CodexRestartReceipt> => {
    if (receipt.phase === 'ready') {
      releaseDeliveryFence(receipt.operationId);
      return receipt;
    }
    if (await resumeReady(receipt)) {
      if (receipt.pane.backend === 'rex') {
        await ensureDeliveryFence(receipt);
        if (!await resumeReady(receipt)) return receipt;
      }
      return finalizeReady(receipt);
    }
    return receipt;
  };

  return {
    apiVersion: 1,
    validRecovery: validCodexRestartRecovery,
    async reconcileRun(run): Promise<void> {
      if (run.ref.agentId !== 'codex' || !run.ref.sessionId || !stableRun(run, resolveRun)) return;
      const pending = receipts.list().filter((receipt) => receipt.phase !== 'ready'
        && receipt.sessionId === run.ref.sessionId && receipt.previousRunId !== run.ref.runId);
      if (!pending.length) return;
      const evidence = await inspectEvidence(run, false);
      for (const receipt of pending) {
        // A new runId or vanished pane cannot prove the stopped process family is gone.
        if (!await oldFamilyEnded(receipt)) continue;
        // Reloaded receipts need a release callback to wake Core's normal Queue dispatcher.
        await ensureDeliveryFence(receipt);
        const current = await inspectEvidence(run, false);
        if (!sameRestartEvidence(evidence, current)
          || !stableRun(run, resolveRun) || run.ref.sessionId !== receipt.sessionId) return;
        finalizeReady(receipt);
      }
    },
    async available(run): Promise<boolean> {
      if (run.ref.agentId !== 'codex' || !isSessionUuid(run.ref.sessionId)
        || !stableRun(run, resolveRun)) return false;
      try {
        // Keep carrier recognition at the same provider boundary as the destructive operation.
        // Project fixed runners have no return shell and are intentionally not accepted here.
        recordInput(run, await inspectEvidence(run));
        return stableRun(run, resolveRun);
      } catch { return false; }
    },
    async restart(run, signal): Promise<ConversationRestartReceipt> {
      if (run.ref.agentId !== 'codex') throw new ConversationRestartError(
        'Conversation restart is not supported for this Agent', 'unsupported',
      );
      if (!run.ref.sessionId || !isSessionUuid(run.ref.sessionId) || !stableRun(run, resolveRun)) {
        throw new ConversationRestartError('The Agent run changed; restart was not started', 'not_started');
      }
      const existing = receipts.latestForPane(run.ref.paneId);
      if (existing && existing.sessionId === run.ref.sessionId && existing.phase !== 'ready') {
        throw new ConversationRestartError(
          'Conversation restart is already in progress', 'in_progress', await receiptView(existing),
        );
      }

      let evidence: RestartEvidence;
      try { evidence = await inspectEvidence(run); }
      catch (error) {
        if (error instanceof RestartFault) {
          throw new ConversationRestartError(`Restart not started: ${error.message}`, 'not_started');
        }
        throw new ConversationRestartError('Codex process could not be verified; restart was not started', 'not_started');
      }
      if (!stableRun(run, resolveRun)) throw new ConversationRestartError(
        'The Agent run changed; restart was not started', 'not_started',
      );

      const rex = parseRexPaneAddress(run.ref.paneId);
      const competing = rex ? receipts.list().find((candidate) => candidate.sessionId === run.ref.sessionId
        && candidate.phase !== 'ready') : null;
      if (competing) {
        throw new ConversationRestartError(
          'Conversation restart is already in progress',
          'in_progress',
          competing.pane.paneId === run.ref.paneId ? await receiptView(competing) : undefined,
        );
      }
      let receipt: CodexRestartReceipt;
      try { receipt = receipts.prepare(recordInput(run, evidence)); }
      catch {
        throw new ConversationRestartError('Restart state could not be saved; Codex was not stopped', 'not_started');
      }
      let release: (() => void) | undefined;
      let signalAttempted = false;
      let terminationFailed = false;
      const clearBeforeStop = async (message: string): Promise<never> => {
        // Before terminate() is called we know this request did not stop anything, even if the
        // original process independently vanished during the final identity probe.
        if (!signalAttempted || await originalStillPresent(receipt)) {
          let cleared = false;
          try {
            cleared = receipts.clear(receipt.operationId);
          } catch { /* The durable pending marker still blocks delivery; fail closed. */ }
          if (cleared) {
            releaseDeliveryFence(receipt.operationId);
            throw new ConversationRestartError(`Restart not started: ${message}`, 'not_started');
          }
        }
        throw await errorWithReceipt(message, 'unavailable', receipt, false);
      };

      try {
        release = await pauseSessionDelivery({ agentId: 'codex', sessionId: run.ref.sessionId });
        deliveryFenceReleases.set(receipt.operationId, release);
        if (signal.aborted) return await clearBeforeStop('The operation timed out before Codex was stopped');
        const result = await serializeCodexLifecycleOperation(run.ref.paneId, async () => {
          if (!stableRun(run, resolveRun)) {
            return await clearBeforeStop('The Agent run changed before Codex could be stopped');
          }
          let current: RestartEvidence;
          try { current = await inspectEvidence(run); }
          catch (error) {
            return await clearBeforeStop(
              error instanceof Error ? error.message : 'Codex process could not be verified before the stop boundary',
            );
          }
          if (!sameRestartEvidence(evidence, current)) {
            return await clearBeforeStop('The original Codex process or pane changed before the stop boundary');
          }
          const verifyBeforeStop = async () => {
            if (rex && !sameRestartEvidence(evidence, await inspectEvidence(run))) {
              throw new RestartFault('The original Codex process or pane changed before the stop boundary', 'stale_run');
            }
            if (!stableRun(run, resolveRun)) {
              throw new RestartFault('The Agent run changed during the final process identity probe', 'stale_run');
            }
            if (signal.aborted) throw new RestartFault('The operation timed out before Codex was stopped', 'unavailable');
          };

          let terminateError: unknown;
          try {
            let accepted: unknown;
            if (rex) {
              accepted = await commands.rex!.terminate(run.ref.paneId, current.tui, verifyBeforeStop, signal, () => {
                if (!stableRun(run, resolveRun)) {
                  throw new RestartFault('The Agent run changed before Codex was stopped', 'stale_run');
                }
                signalAttempted = true;
              });
            } else {
              await verifyBeforeStop();
              signalAttempted = true;
              accepted = await commands.terminate(receipt.process.tui.pid, 'SIGTERM');
            }
            if (accepted === false) {
              terminationFailed = true;
              terminateError = new Error('SIGTERM was not accepted');
            }
          } catch (error) {
            if (!signalAttempted) return await clearBeforeStop(error instanceof Error ? error.message : 'The original Codex target changed');
            terminationFailed = true;
            terminateError = error;
          }

          let shell: ForegroundProcessIdentity;
          try { shell = await waitForShell(receipt, signal); }
          catch (error) {
            if (terminateError && await originalStillPresent(receipt)) {
              return await clearBeforeStop('Codex is still running; the restart signal could not be delivered');
            }
            throw error;
          }
          receipt = receipts.transition(receipt.operationId, 'prepared', 'stopped');
          if (rex) {
            await commands.rex!.runPaneCommand(run.ref.paneId, receipt.command, async () => {
              const currentShell = await recoveryShell(receipt);
              if (!currentShell || !receipt.process.returnShell || !sameGeneration(receipt.process.returnShell, shell)
                || !sameGeneration(receipt.process.returnShell, currentShell.identity)) {
                throw new RestartFault('The original shell changed before the recovery command could be sent', 'unavailable');
              }
            }, signal, () => {
              if (signal.aborted) throw new RestartFault('Conversation restart timed out; copy the recovery command', 'unavailable');
              receipt = receipts.transition(receipt.operationId, 'stopped', 'resuming');
            });
          } else {
            const beforeResume = await paneAndEpochMatch(receipt);
            const currentShell = beforeResume ? await freshForeground(beforeResume) : null;
            if (!beforeResume || !currentShell || !sameIdentity(shell, currentShell)
              || !SHELLS.has(executableName(currentShell))) {
              throw new RestartFault('The original shell changed before the recovery command could be sent', 'unavailable');
            }
            if (signal.aborted) throw new RestartFault('Conversation restart timed out; copy the recovery command', 'unavailable');
            receipt = receipts.transition(receipt.operationId, 'stopped', 'resuming');
            await commands.runPaneCommand(run.ref.paneId, receipt.command);
          }
          await waitForReady(receipt, signal);
          receipt = finalizeReady(receipt);
          return await receiptView(receipt, { allowResume: false });
        });
        return result;
      } catch (error) {
        if (error instanceof ConversationRestartError) throw error;
        if (!signalAttempted) {
          await clearBeforeStop(
            error instanceof Error ? error.message : 'Restart failed before Codex was stopped',
          );
        }
        if (terminationFailed && await originalStillPresent(receipt)) {
          try {
            if (receipts.clear(receipt.operationId)) {
              releaseDeliveryFence(receipt.operationId);
              throw new ConversationRestartError('Codex is still running; the restart signal could not be delivered', 'not_started');
            }
          } catch (cleanupError) {
            if (cleanupError instanceof ConversationRestartError) throw cleanupError;
            // If the durable clear failed, preserve the on-disk marker and its delivery fence.
          }
        }
        throw await errorWithReceipt(
          error instanceof Error ? error.message : 'Codex restart was not completed',
          error instanceof RestartFault ? error.code : 'unavailable',
          receipt,
        );
      }
    },
    async recovery(paneId): Promise<ConversationRestartReceipt | null> {
      let receipt = receipts.latestForPane(paneId);
      if (!receipt) return null;
      try { receipt = await maybeReconcileReady(receipt); } catch { /* persisted recovery remains available */ }
      return await receiptView(receipt);
    },
    async recover(paneId, operationId, signal): Promise<ConversationRestartReceipt> {
      return await serializeCodexLifecycleOperation(paneId, async () => {
        let receipt = receipts.get(operationId);
        if (!receipt || receipt.pane.paneId !== paneId || receipt.phase === 'ready') {
          throw new ConversationRestartError('Conversation restart recovery is no longer available', 'unavailable');
        }
        const existing = await maybeReconcileReady(receipt);
        if (existing.phase === 'ready') return await receiptView(existing, { allowResume: false });
        const view = await receiptView(existing);
        const beforeResume = await recoveryShell(existing);
        if (signal.aborted || view.state !== 'current' || !view.canResume
          || !beforeResume || existing.phase === 'resuming') {
          throw new ConversationRestartError(
            'The original pane is not safe to resume; copy the recovery command and continue in the terminal',
            view.state === 'stale' ? 'stale_run' : 'unavailable',
            view,
          );
        }
        if (existing.pane.backend === 'rex') {
          await ensureDeliveryFence(existing);
          await commands.rex!.runPaneCommand(paneId, receipt.command, async () => {
            const afterResume = await recoveryShell(existing);
            if (signal.aborted || !afterResume || !existing.process.returnShell
              || !sameGeneration(existing.process.returnShell, afterResume.identity)) {
              throw await errorWithReceipt('The original pane changed before recovery', 'stale_run', existing, false);
            }
          }, signal, () => {
            if (signal.aborted) throw new RestartFault('Conversation restart timed out; copy the recovery command', 'unavailable');
            receipt = receipts.transition(existing.operationId, ['prepared', 'stopped'], 'resuming');
          });
        } else {
          receipt = receipts.transition(existing.operationId, ['prepared', 'stopped'], 'resuming');
          const afterResume = await recoveryShell(receipt);
          const rechecked = await receiptView(receipt, { allowResume: false });
          if (signal.aborted || !afterResume || !sameIdentity(beforeResume.identity, afterResume.identity)
            || rechecked.state !== 'current') {
            throw new ConversationRestartError('The original pane changed before recovery', 'stale_run', rechecked);
          }
          await commands.runPaneCommand(paneId, receipt.command);
        }
        try {
          await waitForReady(receipt, signal);
          receipt = finalizeReady(receipt);
          return await receiptView(receipt, { allowResume: false });
        } catch (error) {
          throw await errorWithReceipt(
            error instanceof Error ? error.message : 'Codex recovery did not become ready',
            error instanceof RestartFault ? error.code : 'unavailable',
            receipt,
          );
        }
      });
    },
  };
}
