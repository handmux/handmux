import type { LivePane, ReadonlyPaneSource, ProcessContext } from '../agent-runtime/adapter.js';
import type { ForegroundProcessIdentity } from '../agent-runtime/adapter.js';
import type { AgentConversationActivationControllerV1 } from '../agent-runtime/conversationActivation.js';
import type { ConversationActivationRecoveryReceipt } from '../agent-runtime/conversationActivation.js';
import { ConversationActivationError } from '../agent-runtime/conversationActivation.js';
import { serializePaneInput } from '../paneInput.js';
import { codex } from './codex.js';
import { sameCodexOpenSession } from './codexOpenSession.js';
import { codexExitNoticeSessionId } from './codexExitNotice.js';
import { isSessionUuid } from './scanUtils.js';
import { codexAppSocketPath, codexUsesPaneSocket } from '../cli/codexManaged.js';
import type { CodexOpenSession } from './codexOpenSession.js';
import type {
  CodexActivationReceipt,
  CodexActivationReceiptStore,
  CodexActivationCaptureReceipt,
} from './codexActivationReceipt.js';

export interface CodexActivationOutputCapture {
  sendKey(key: string): Promise<void>;
  output(): Buffer | null;
  outputFrames?(): readonly Buffer[] | null;
  close(): void;
}

export interface CodexActivationCommands {
  openOutputCapture(pane: string): Promise<CodexActivationOutputCapture>;
  paneEpoch?(pane: string): Promise<string | null>;
  inspectOpenSession(pid: number): Promise<CodexOpenSession | null>;
  inspectEmptySession?(sessionId: string): Promise<{ cwd: string } | null>;
  runPaneCommand(pane: string, command: string): Promise<unknown>;
}

export interface CodexActivationApp {
  discover(pane: string): Promise<{
    managed: boolean | null;
    threadId?: string | null;
  } | null | undefined>;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh']);
const REMOTE_ARG_RE = /(?:^|\s)--remote(?:=|\s|$)/;

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Activation cancelled');
}

export function createCodexConversationActivationController({
  app,
  panes,
  process,
  commands,
  receipts,
  home,
  wait = pause,
}: {
  app: CodexActivationApp;
  panes: ReadonlyPaneSource;
  process: ProcessContext;
  commands: CodexActivationCommands;
  receipts?: Pick<
    CodexActivationReceiptStore,
    'prepare' | 'transition' | 'clearManaged' | 'latestForPane' | 'get'
  > & Partial<Pick<CodexActivationReceiptStore, 'capture' | 'bindCaptured' | 'captureForPane' | 'clearCapture'
    | 'startEmptyReplacement' | 'bindEmptyReplacement'>>;
  wait?: (ms: number) => Promise<void>;
  home?: string;
}): AgentConversationActivationControllerV1 {
  if (!app || typeof app.discover !== 'function' || !panes || !process || !commands
    || typeof commands.openOutputCapture !== 'function'
    || typeof commands.inspectOpenSession !== 'function'
    || typeof commands.runPaneCommand !== 'function') {
    throw new TypeError('Codex Conversation activation requires pane control');
  }
  const pane = async (paneId: string) => (await panes.list()).find((item) => item.paneId === paneId) ?? null;
  const foreground = (current: LivePane): Promise<ForegroundProcessIdentity | null> => (
    process.inspectForegroundFresh ? process.inspectForegroundFresh(current) : process.inspectForeground(current)
  );
  const codexIdentity = async (paneId: string): Promise<ForegroundProcessIdentity | null> => {
    const current = await pane(paneId);
    if (!current) return null;
    const identity = await foreground(current);
    if (!identity) return null;
    return await codex.process.verify(current, { inspectForeground: async () => identity })
      ? identity : null;
  };
  const managedCodexIdentity = async (paneId: string): Promise<ForegroundProcessIdentity | null> => {
    const current = await pane(paneId);
    if (!current) return null;
    // The host fresh group is already restricted to this TTY's live foreground group.
    // Its oldest owner may be the App Server sibling; select the actual pane TUI instead.
    // When group evidence exists, empty/ambiguous evidence must never fall back to that owner.
    const group = process.inspectForegroundGroupFresh
      ? await process.inspectForegroundGroupFresh(current) : [await foreground(current)];
    const matches = await Promise.all(group.map(async (identity) => {
      if (!identity || identity.startedAt === undefined || identity.tty !== current.tty || !identity.executable
        || !codexUsesPaneSocket(identity.commandLine, codexAppSocketPath(paneId, home))) return null;
      return await codex.process.verify(current, { inspectForeground: async () => identity }) ? identity : null;
    }));
    const candidates = matches.filter((identity): identity is ForegroundProcessIdentity => identity !== null);
    return candidates.length === 1 ? candidates[0]! : null;
  };
  const nativeCodexTakeoverIdentity = async (
    paneId: string,
  ): Promise<ForegroundProcessIdentity | null> => {
    const identity = await codexIdentity(paneId);
    if (!identity) return null;
    const ownership = await app.discover(paneId);
    if (ownership?.managed === true && ownership.threadId) {
      receipts?.clearManaged(paneId, ownership.threadId);
    }
    if (identity.commandLine && REMOTE_ARG_RE.test(identity.commandLine)) return null;
    if (ownership?.managed === false) return identity;
    // A dead App Server can leave its socket file behind. Only an explicit unknown ownership result
    // plus a complete native command line is authoritative enough to treat that process as native.
    return ownership?.managed === null && identity.commandLine ? identity : null;
  };
  const shellIdentity = async (paneId: string): Promise<ForegroundProcessIdentity | null> => {
    const current = await pane(paneId);
    if (!current) return null;
    const identity = await foreground(current);
    if (!identity) return null;
    const executable = identity.executable?.split('/').pop()?.toLowerCase();
    return executable && SHELLS.has(executable) ? identity : null;
  };
  const processAfterInterrupt = async (paneId: string): Promise<{
    kind: 'codex' | 'shell' | 'other' | 'unknown';
    identity: ForegroundProcessIdentity | null;
  } | null> => {
    const current = await pane(paneId);
    if (!current) return null;
    const identity = await foreground(current);
    if (!identity) return { kind: 'unknown', identity: null };
    // During Codex shutdown, tmux/ps can briefly expose the old pane command without an executable.
    // Only this bounded post-interrupt wait treats that incomplete snapshot as transient.
    if (!identity.executable) return { kind: 'unknown', identity };
    const executable = identity.executable.split('/').pop()?.toLowerCase();
    if (executable && SHELLS.has(executable)) return { kind: 'shell', identity };
    const isCodex = await codex.process.verify(current, { inspectForeground: async () => identity });
    return { kind: isCodex ? 'codex' : 'other', identity };
  };
  const sameProcess = (first: ForegroundProcessIdentity, second: ForegroundProcessIdentity): boolean => (
    first.pid === second.pid
    && first.startedAt !== undefined && second.startedAt === first.startedAt
    && first.tty !== undefined && second.tty === first.tty
    && first.executable !== undefined && second.executable === first.executable
  );
  const sameRunProcess = (
    locked: { readonly pid: number; readonly startedAt?: number; readonly tty?: string },
    current: ForegroundProcessIdentity,
  ): boolean => (
    locked.pid === current.pid
    && locked.startedAt !== undefined && current.startedAt === locked.startedAt
    && locked.tty !== undefined && current.tty === locked.tty
  );
  const samePane = (first: LivePane, second: LivePane): boolean => (
    first.paneId === second.paneId && first.sessionName === second.sessionName
    && first.windowId === second.windowId && first.tty === second.tty
  );
  const receiptRecovery = (receipt: CodexActivationReceipt) => ({
    kind: 'codex_resume' as const,
    sessionId: receipt.sessionId,
    command: receipt.command,
  });
  const recoveryReceipt = async (
    paneId: string,
    expectedOperationId?: string,
  ): Promise<{ receipt: CodexActivationReceipt; view: ConversationActivationRecoveryReceipt } | null> => {
    const receipt = expectedOperationId
      ? receipts?.get(expectedOperationId) : receipts?.latestForPane(paneId);
    if (!receipt || receipt.pane.paneId !== paneId) return null;
    // A new TUI may be starting, but its UUID is not known yet. Never replay the launch,
    // or publish the old empty UUID as the expected identity of that new conversation.
    if (receipt.replacingEmpty) return null;
    const ownership = await app.discover(paneId);
    if (ownership?.managed === true && ownership.threadId === receipt.sessionId) {
      receipts?.clearManaged(paneId, receipt.sessionId);
      return null;
    }
    const currentPane = await pane(paneId);
    const currentEpoch = await commands.paneEpoch?.(paneId);
    const current = !!currentPane
      && currentPane.paneId === receipt.pane.paneId
      && currentPane.sessionName === receipt.pane.sessionName
      && currentPane.windowId === receipt.pane.windowId
      && !!currentEpoch && currentEpoch === receipt.pane.tmuxEpoch;
    let canResume = false;
    if (current && receipt.phase !== 'resuming') {
      const identity = await shellIdentity(paneId);
      canResume = identity !== null;
    }
    return {
      receipt,
      view: {
        operationId: receipt.operationId,
        recovery: receiptRecovery(receipt),
        phase: receipt.phase,
        state: current ? 'current' : 'stale',
        canResume,
      },
    };
  };
  return {
    apiVersion: 1,
    async recovery(paneId) {
      return (await recoveryReceipt(paneId))?.view ?? null;
    },
    async recover(paneId, operationId, signal, progress) {
      return await serializePaneInput(paneId, async () => {
        throwIfAborted(signal);
        const resolved = await recoveryReceipt(paneId, operationId);
        if (!resolved) throw new ConversationActivationError(
          'Conversation recovery is no longer available',
          'unavailable',
        );
        const recovery = receiptRecovery(resolved.receipt);
        progress.recovery(recovery);
        if (resolved.view.state !== 'current' || !resolved.view.canResume) {
          if (resolved.receipt.phase === 'resuming') return { recovery };
          throw new ConversationActivationError(
            'The original pane is no longer safe to resume; copy the recovery command instead',
            'unavailable',
            recovery,
          );
        }
        const claimed = receipts?.transition(
          operationId,
          ['prepared', 'interrupted'],
          'resuming',
        );
        if (!claimed) throw new ConversationActivationError(
          'Conversation recovery is unavailable',
          'unavailable',
          recovery,
        );
        throwIfAborted(signal);
        const rechecked = await recoveryReceipt(paneId, operationId);
        if (!rechecked || rechecked.view.state !== 'current') {
          throw new ConversationActivationError(
            'The pane changed before Conversation recovery; copy the recovery command instead',
            'unavailable',
            recovery,
          );
        }
        const shell = await shellIdentity(paneId);
        if (!shell) throw new ConversationActivationError(
          'The pane shell changed before Conversation recovery; copy the recovery command instead',
          'unavailable',
          recovery,
        );
        // The service can time out while either asynchronous recheck above is still pending.
        // Revalidate cancellation at the side-effect boundary, not only before the rechecks.
        throwIfAborted(signal);
        await commands.runPaneCommand(paneId, recovery.command);
        return { recovery };
      });
    },
    async describe(run) {
      if (run.ref.sessionId || run.signal.aborted) return null;
      const lockedProcess = run.process;
      if (!lockedProcess || lockedProcess.startedAt === undefined || !lockedProcess.tty) return null;
      let processIdentity: ForegroundProcessIdentity | null;
      try {
        processIdentity = await codexIdentity(run.ref.paneId);
      } catch {
        return { state: 'pending' };
      }
      if (!processIdentity || !processIdentity.executable
        || !sameRunProcess(lockedProcess, processIdentity)) return null;
      let ownership: Awaited<ReturnType<CodexActivationApp['discover']>>;
      try { ownership = await app.discover(run.ref.paneId); }
      catch { return { state: 'pending' }; }
      if (ownership?.managed === true && ownership.threadId) {
        receipts?.clearManaged(run.ref.paneId, ownership.threadId);
      }
      if (ownership?.managed === true || REMOTE_ARG_RE.test(processIdentity.commandLine ?? '')) {
        return { state: 'pending' };
      }
      if (ownership?.managed !== false
        && !(ownership?.managed === null && processIdentity.commandLine)) return { state: 'pending' };
      // The user's confirmed operation can obtain the exact ID from this TUI's fresh exit notice.
      // A default shared-daemon TUI holds no rollout FD; absence is not ineligibility.
      return { effect: 'replace-process-preserve-session' };
    },
    async activate(run, signal, progress) {
      return await serializePaneInput(run.ref.paneId, async () => {
        const paneId = run.ref.paneId;
        throwIfAborted(signal);
        const originalPane = await pane(paneId);
        if (!originalPane) throw new Error('The pane closed before Conversation activation');
        const lockedProcess = run.process;
        if (!lockedProcess || lockedProcess.startedAt === undefined || !lockedProcess.tty) {
          throw new Error('The Agent run identity is incomplete; continue in the terminal');
        }
        const original = !run.ref.sessionId && !run.signal.aborted
          ? await nativeCodexTakeoverIdentity(paneId) : null;
        throwIfAborted(signal);
        if (!original || !sameRunProcess(lockedProcess, original)) {
          throw new Error('The Agent run changed before Conversation activation');
        }
        if (original.startedAt === undefined || !original.tty || !original.executable) {
          throw new Error('The Agent process identity is incomplete; continue in the terminal');
        }
        const lockedSession = await commands.inspectOpenSession(original.pid);
        throwIfAborted(signal);
        if (!lockedSession && (!receipts?.capture || !receipts.bindCaptured || !receipts.captureForPane)) {
          throw new Error('Codex current session could not be identified safely; continue in the terminal');
        }
        const tmuxEpoch = receipts ? await commands.paneEpoch?.(paneId) : null;
        if (receipts && (!tmuxEpoch || original.startedAt === undefined || !original.tty
          || !original.executable)) {
          throw new Error('The pane identity is incomplete; continue in the terminal');
        }
        let sessionId = lockedSession?.sessionId;
        let resume = sessionId ? codex.sessions.managedResumeCmd?.(sessionId) : undefined;
        let recovery = sessionId && resume ? { kind: 'codex_resume' as const, sessionId, command: resume } : null;
        let durable: CodexActivationReceipt | null = null;
        let capture: CodexActivationCaptureReceipt | null = null;
        if (receipts && tmuxEpoch && original.startedAt !== undefined && original.tty && original.executable) {
          const identity = {
            pane: {
              paneId,
              sessionName: originalPane.sessionName,
              windowId: originalPane.windowId,
              tmuxEpoch,
            },
            process: {
              pid: original.pid,
              startedAt: original.startedAt,
              tty: original.tty,
              executable: original.executable,
            },
          };
          const previous = receipts.captureForPane?.(paneId);
          if (previous && sameProcess(previous.process, original)) {
            throw new Error('An unfinished exit capture exists; continue in the terminal');
          }
          if (sessionId && resume) durable = receipts.prepare({ ...identity, sessionId, command: resume });
          else {
            capture = receipts.capture!(identity);
          }
        }
        let outputCapture: CodexActivationOutputCapture;
        try { outputCapture = await commands.openOutputCapture(paneId); }
        catch (error) { if (capture) receipts?.clearCapture?.(capture.operationId); throw error; }
        let interruptAttempted = false;
        const abortCapture = (): void => outputCapture.close();
        signal.addEventListener('abort', abortCapture, { once: true });
        try {
          throwIfAborted(signal);
          // Authorization is bound to the verified run above. Exiting that exact process intentionally revokes
          // its lease, so subsequent checks bind recovery to the shell that replaced it.
          let exited = false;
          let shell: ForegroundProcessIdentity | null = null;
          for (let press = 0; press < 3 && !exited; press += 1) {
            throwIfAborted(signal);
            const beforePane = await pane(paneId);
            if (!beforePane || !samePane(originalPane, beforePane)) {
              throw new Error('The pane changed before Conversation activation');
            }
            if (tmuxEpoch && await commands.paneEpoch?.(paneId) !== tmuxEpoch) {
              throw new Error('The tmux server changed before Conversation activation');
            }
            // A previous activation may have returned before Runtime revoked this sessionless lease.
            // Re-read provider ownership at the irreversible boundary so a second client can never
            // interrupt the newly managed replacement through the still-resolvable old run.
            const beforePress = await nativeCodexTakeoverIdentity(paneId);
            if (!beforePress || !sameProcess(original, beforePress)) {
              throw new Error('The Agent process changed before Conversation activation');
            }
            if (lockedSession) {
              const stillOpen = await commands.inspectOpenSession(original.pid);
              if (!stillOpen || !sameCodexOpenSession(lockedSession, stillOpen)) {
                throw new Error('The Codex session changed before Conversation activation');
              }
            }
            throwIfAborted(signal);
            // This exact control-mode connection sends C-c and arms collection synchronously at that
            // command's %end. Output rendered before the interrupt can never satisfy freshness.
            interruptAttempted = true;
            await outputCapture.sendKey('C-c');
            if (durable) {
              durable = receipts?.transition(
                durable.operationId,
                ['prepared', 'interrupted'],
                'interrupted',
              ) ?? durable;
            }
            let originalStillVerified = true;
            for (let attempt = 0; attempt < 10; attempt += 1) {
              await wait(500);
              throwIfAborted(signal);
              const current = await processAfterInterrupt(paneId);
              if (!current) throw new Error('The pane closed during Conversation activation');
              if (current.kind === 'unknown') {
                originalStillVerified = false;
                continue;
              }
              if (current.kind === 'shell') {
                shell = current.identity;
                exited = true;
                break;
              }
              if (current.kind === 'other' || !current.identity
                || !sameProcess(original, current.identity)) {
                throw new Error('The Agent process changed during Conversation activation');
              }
              originalStillVerified = true;
            }
            // Never send another interrupt unless the last complete snapshot still proves the original Codex.
            if (!originalStillVerified) break;
          }
          if (!exited || !shell) throw new Error('Codex did not exit; close any open panel in the terminal and try again');
          if (!sessionId) {
            for (let attempt = 0; attempt < 20; attempt += 1) {
              throwIfAborted(signal);
              const currentPane = await pane(paneId);
              const currentShell = await shellIdentity(paneId);
              if (!currentPane || !samePane(originalPane, currentPane) || !currentShell || !sameProcess(shell, currentShell)
                || await commands.paneEpoch?.(paneId) !== tmuxEpoch) {
                throw new Error('The pane changed during native exit capture');
              }
              const frames = outputCapture.outputFrames?.();
              const bytes = frames === undefined ? outputCapture.output() : null;
              const candidate = codexExitNoticeSessionId(frames === undefined ? (bytes ? [bytes] : null) : frames);
              if (candidate) { sessionId = candidate; break; }
              await wait(100);
            }
            if (!sessionId || !capture) throw new Error('Codex did not expose a unique native exit session; continue in the terminal');
            // No command or session becomes public before the exact captured identity is durable.
            durable = receipts!.bindCaptured!(capture.operationId, sessionId);
            resume = durable.command;
            recovery = receiptRecovery(durable);
          }
          if (!resume || !recovery) throw new Error('Managed Conversation activation is unavailable');
          try {
            const empty = commands.inspectEmptySession && durable && receipts?.startEmptyReplacement
              && receipts.bindEmptyReplacement ? await commands.inspectEmptySession(sessionId!) : null;
            throwIfAborted(signal);
            const [beforePane, beforeEpoch, beforeResume] = await Promise.all([
              pane(paneId), tmuxEpoch ? commands.paneEpoch?.(paneId) : Promise.resolve(null), shellIdentity(paneId),
            ]);
            if (!beforePane || !samePane(originalPane, beforePane)
              || (tmuxEpoch && beforeEpoch !== tmuxEpoch)
              || !beforeResume || !sameProcess(shell, beforeResume)) {
              throw new Error('The pane or shell changed before Conversation activation');
            }
            throwIfAborted(signal);
            if (empty) {
              durable = receipts!.startEmptyReplacement!(durable!.operationId);
              const quotedCwd = `'${empty.cwd.replace(/'/g, `'"'"'`)}'`;
              await commands.runPaneCommand(paneId, `handmux codex --cd ${quotedCwd}`);
              for (let attempt = 0; attempt < 40; attempt += 1) {
                throwIfAborted(signal);
                const currentPane = await pane(paneId);
                if (!currentPane || !samePane(originalPane, currentPane)
                  || await commands.paneEpoch?.(paneId) !== tmuxEpoch) {
                  throw new Error('The pane changed while the new Conversation started');
                }
                const [ownership, current] = await Promise.all([app.discover(paneId), managedCodexIdentity(paneId)])
                  .catch(() => [null, null] as const);
                throwIfAborted(signal);
                if (ownership?.managed === true && isSessionUuid(ownership.threadId)
                  && ownership.threadId !== sessionId && current
                  && current.startedAt !== undefined && current.tty === original.tty && !!current.executable
                  && !sameProcess(original, current)
                  && codexUsesPaneSocket(current.commandLine, codexAppSocketPath(paneId, home))) {
                  const [finalPane, finalEpoch, finalIdentity] = await Promise.all([
                    pane(paneId), commands.paneEpoch?.(paneId), managedCodexIdentity(paneId),
                  ]);
                  throwIfAborted(signal);
                  if (!finalPane || !samePane(originalPane, finalPane) || finalEpoch !== tmuxEpoch
                    || !finalIdentity || !sameProcess(current, finalIdentity)
                    || finalIdentity.commandLine !== current.commandLine
                    || !codexUsesPaneSocket(finalIdentity.commandLine, codexAppSocketPath(paneId, home))) {
                    throw new Error('The pane changed before the new Conversation identity was bound');
                  }
                  durable = receipts!.bindEmptyReplacement!(durable!.operationId, ownership.threadId!);
                  recovery = receiptRecovery(durable);
                  progress.recovery(recovery);
                  return { recovery };
                }
                await wait(100);
              }
              throw new Error('The new managed Conversation is not ready; continue in the terminal');
            }
            progress.recovery(recovery);
            if (durable) {
              durable = receipts?.transition(
                durable.operationId,
                ['interrupted', 'resuming'],
                'resuming',
              ) ?? durable;
            }
            await commands.runPaneCommand(paneId, resume);
          } catch (error) {
            if (error instanceof ConversationActivationError) throw error;
            throw new ConversationActivationError(
              'Conversation activation could not finish; use the recovery command or continue in the terminal',
              'unavailable',
              recovery,
            );
          }
          return { recovery };
        } finally {
          signal.removeEventListener('abort', abortCapture);
          outputCapture.close();
          if (capture && !interruptAttempted) receipts?.clearCapture?.(capture.operationId);
        }
      });
    },
  };
}
