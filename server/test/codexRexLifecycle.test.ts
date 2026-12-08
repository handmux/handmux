import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ForegroundProcessIdentity, LivePane } from '../src/agent-runtime/adapter.js';
import { CodexActivationReceiptStore } from '../src/agents/codexActivationReceipt.js';
import { createCodexConversationActivationController } from '../src/agents/codexConversationActivation.js';
import { CodexRestartReceiptStore } from '../src/agents/codexRestartReceipt.js';
import { createCodexConversationRestartController, verifyManagedCodexProcessFamily } from '../src/agents/codexConversationRestart.js';
import { PrivateStateStore } from '../src/privateStateStore.js';

const ROOT = '12345678-1234-1234-1234-123456789abc';
const SESSION = '00000000-0000-0000-0000-000000000001';
const WINDOW = '00000000-0000-0000-0000-000000000002';
const MOVE = '00000000-0000-0000-0000-000000000003';
const BLOCK = '00000000-0000-0000-0000-000000000004';
const INSTANCE = 'rex-instance';
const TTY = '/dev/ttys001';
const RESUME = `handmux codex resume ${ROOT}`;
function location(instance = INSTANCE, window = WINDOW) {
  return {
    paneId: `rex:p:${instance}:${SESSION}:${window}:${BLOCK}`,
    sessionName: 'work',
    windowId: `rex:w:${instance}:${SESSION}:${window}`,
    backend: 'rex' as const,
    rexInstance: instance,
    rexSessionId: `session:${SESSION}`,
    rexWindowId: `window:${window}`,
    rexBlockId: `block:${BLOCK}`,
  };
}
function file() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-rex-')), 'receipts.json');
}
const original = { pid: 42, ppid: 30, startedAt: 1_000, tty: TTY, executable: '/usr/bin/codex', commandLine: '/usr/bin/codex' };
const shell = { pid: 30, ppid: 2, startedAt: 90, tty: TTY, executable: '/bin/zsh' };
const openRoot = { sessionId: ROOT, file: '/sessions/root.jsonl', cwd: '/work', fd: '7', device: '1', inode: '2' };
type Generation = 'same' | 'exited' | 'replaced' | 'unknown';
function activationFixture() {
  const receiptFile = file();
  const receipts = new CodexActivationReceiptStore(receiptFile);
  const initial = location();
  let current: LivePane = { ...initial, currentCommand: 'codex', windowName: 'Work', tty: TTY };
  let foreground: ForegroundProcessIdentity = original;
  let generation: Generation = 'same';
  let openSession: typeof openRoot | null = openRoot;
  const interrupt = vi.fn(async (
    _paneId: string, _target: ForegroundProcessIdentity, verify: () => Promise<void>, signal: AbortSignal, beforeSend: () => void,
  ) => {
    await verify();
    signal.throwIfAborted();
    beforeSend();
    expect(receipts.latestForPane(initial.paneId)?.phase).toBe('prepared');
    foreground = shell;
    generation = 'exited';
  });
  const sent: string[] = [];
  const write = vi.fn(async (
    _paneId: string, command: string, verify: () => Promise<void>, signal: AbortSignal, beforeSend: () => void,
  ) => {
    await verify();
    signal.throwIfAborted();
    beforeSend();
    expect(new CodexActivationReceiptStore(receiptFile).latestForPane(initial.paneId)?.phase).toBe('resuming');
    sent.push(command);
  });
  const legacy = vi.fn(async () => { throw new Error('tmux command called on Rex'); });
  const options = {
    home: '/home/test', receipts,
    app: { discover: async () => ({ managed: false as const }) },
    panes: { list: async () => [current], subscribe: () => () => {} },
    process: {
      inspectForeground: async () => foreground,
      inspectForegroundFresh: async () => foreground,
      inspectProcessGenerationFresh: async () => generation,
    },
    commands: {
      openOutputCapture: legacy, inspectOpenSession: async () => openSession, paneEpoch: legacy, runPaneCommand: legacy,
      rex: { paneEpoch: async (paneId: string) => paneId === current.paneId ? INSTANCE : null, interrupt, runPaneCommand: write },
    },
    wait: async () => {},
  };
  const abort = new AbortController();
  const run = { ref: { agentId: 'codex', paneId: initial.paneId, runId: 'native' }, process: original, signal: new AbortController().signal };
  return {
    initial, options, receipts, receiptFile, run, abort, sent, legacy,
    controller: createCodexConversationActivationController(options), interrupt, write,
    setOpenSession(next: typeof openRoot | null) { openSession = next; },
    setForeground(next: ForegroundProcessIdentity) { foreground = next; },
    setGeneration(next: Generation) { generation = next; },
    changeLocation(next: ReturnType<typeof location>) { current = { ...current, ...next }; },
  };
}
describe('Rex Codex lifecycle', () => {
  it('reloads both receipt types and rejects inconsistent Rex locations', () => {
    const activationFile = file();
    const restartFile = file();
    const activation = new CodexActivationReceiptStore(activationFile).prepare({
      pane: location(), process: original, sessionId: ROOT, command: RESUME,
    });
    const restart = new CodexRestartReceiptStore(restartFile).prepare({
      pane: { ...location(), tty: TTY },
      process: { tui: original, wrapper: shell, appServer: { ...original, pid: 44 },
        returnShell: { ...shell, pid: 2 } },
      sessionId: ROOT, previousRunId: 'old-run',
    });
    expect(new CodexActivationReceiptStore(activationFile).get(activation.operationId)?.pane).toEqual(location());
    expect(new CodexRestartReceiptStore(restartFile).get(restart.operationId)?.pane).toEqual({ ...location(), tty: TTY });
    for (const [receiptFile, receipt, Store] of [
      [activationFile, activation, CodexActivationReceiptStore],
      [restartFile, restart, CodexRestartReceiptStore],
    ] as const) {
      for (const wrongAddress of [
        { rexInstance: 'new-instance' }, { rexSessionId: `session:${BLOCK}` },
        { rexWindowId: `window:${MOVE}` }, { rexBlockId: `block:${MOVE}` },
        { windowId: location(INSTANCE, MOVE).windowId },
      ]) {
        new PrivateStateStore(receiptFile).write({ version: 1, receipts: [{ ...receipt, pane: { ...receipt.pane, ...wrongAddress } }] });
        expect(() => new Store(receiptFile).list()).toThrow(/state is unavailable/);
      }
    }
  });
  it('resumes the verified original Rex root after an independently confirmed exit', async () => {
    const f = activationFixture();
    await expect(f.controller.describe(f.run)).resolves.toEqual({ effect: 'replace-process-preserve-session' });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() }))
      .resolves.toEqual({ recovery: { kind: 'codex_resume', sessionId: ROOT, command: RESUME } });
    expect(f.sent).toEqual([RESUME]);
    expect(f.legacy).not.toHaveBeenCalled();
  });
  it('withholds takeover without an exact root held by the original Rex process', async () => {
    const f = activationFixture();
    f.setOpenSession(null);
    await expect(f.controller.describe(f.run)).resolves.toEqual({ state: 'unavailable', reason: 'session_unidentified' });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/session/i);
    expect(f.interrupt).not.toHaveBeenCalled();
    expect(f.receipts.list()).toEqual([]);
  });
  it.each(['same', 'unknown'] as const)('withholds resume when the original generation is %s', async (status) => {
    const f = activationFixture();
    f.interrupt.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.setForeground(shell);
      f.setGeneration(status);
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();
    expect(f.sent).toEqual([]);
    expect(f.receipts.latestForPane(f.initial.paneId)?.phase).toBe('interrupted');
    expect((await f.controller.recovery?.(f.initial.paneId))?.canResume).toBe(false);
  });
  it.each([location(INSTANCE, MOVE), location('new-instance')])('keeps a move or new instance stale on persisted recovery', async (next) => {
    const f = activationFixture();
    f.interrupt.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.setForeground(shell);
      f.setGeneration('exited');
      f.changeLocation(next);
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();
    const receipts = new CodexActivationReceiptStore(f.receiptFile);
    const controller = createCodexConversationActivationController({ ...f.options, receipts });
    const recovery = await controller.recovery?.(f.initial.paneId);
    expect(recovery).toMatchObject({ state: 'stale', canResume: false, recovery: { sessionId: ROOT } });
    await expect(controller.recover?.(f.initial.paneId, recovery!.operationId, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();
    expect(f.sent).toEqual([]);
  });
  it('leaves the interrupted receipt recoverable if the final guarded write is cancelled', async () => {
    const f = activationFixture();
    f.write.mockImplementationOnce(async (_pane, _command, verify) => {
      f.abort.abort();
      await verify();
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();
    expect(await f.controller.recovery?.(f.initial.paneId)).toMatchObject({
      phase: 'interrupted', state: 'current', canResume: true,
    });
    expect(f.sent).toEqual([]);
  });

  it('permits explicit activation recovery after a failure at the final topology check', async () => {
    const f = activationFixture();
    const verifyThenDisconnect = async (_pane: string, _command: string, verify: () => Promise<void>) => {
      await verify();
      // The transport has not reached the synchronous write boundary.
      throw new Error('Final Rex topology check disconnected');
    };
    f.write.mockImplementationOnce(verifyThenDisconnect);
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();

    const old = await f.controller.recovery?.(f.initial.paneId);
    expect(old).toMatchObject({ phase: 'interrupted', state: 'current', canResume: true });
    f.write.mockImplementationOnce(verifyThenDisconnect);
    await expect(f.controller.recover?.(f.initial.paneId, old!.operationId, f.abort.signal, { recovery: vi.fn() }))
      .rejects.toThrow();
    expect(await f.controller.recovery?.(f.initial.paneId)).toMatchObject({ phase: 'interrupted', canResume: true });
    expect(f.sent).toEqual([]);

    await f.controller.recover?.(f.initial.paneId, old!.operationId, f.abort.signal, { recovery: vi.fn() });
    expect(f.sent).toEqual([RESUME]);
  });

  it('will not replay activation after a disconnect at the write boundary', async () => {
    const f = activationFixture();
    f.write.mockImplementationOnce(async (_pane, _command, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      throw new Error('Write receipt was lost');
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();

    const receipts = new CodexActivationReceiptStore(f.receiptFile);
    const controller = createCodexConversationActivationController({ ...f.options, receipts });
    const recovery = await controller.recovery?.(f.initial.paneId);
    expect(recovery).toMatchObject({ phase: 'resuming', canResume: false });
    await controller.recover?.(f.initial.paneId, recovery!.operationId, f.abort.signal, { recovery: vi.fn() });
    expect(f.write).toHaveBeenCalledOnce();
  });

  it('rechecks the verified native root inside the interrupt guard', async () => {
    const f = activationFixture();
    f.interrupt.mockImplementationOnce(async (_pane, _target, verify) => {
      f.setOpenSession({ ...openRoot, inode: '3' });
      await verify();
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/session changed/);
    expect(f.receipts.list()).toEqual([]);
    expect(f.sent).toEqual([]);
  });

  it('permits another activation when Rex disconnects before the interrupt is sent', async () => {
    const f = activationFixture();
    f.interrupt.mockImplementationOnce(async (_pane, _target, verify) => {
      await verify();
      throw new Error('Rex disconnected before interrupt');
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow('Rex disconnected');
    expect(f.receipts.list()).toEqual([]);
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).resolves.toHaveProperty('recovery');
    expect(f.sent).toEqual([RESUME]);
  });

  it('recovers a durable interrupted Rex operation in the same place exactly once', async () => {
    const f = activationFixture();
    const interrupted = f.receipts.prepare({ pane: f.initial, process: original, sessionId: ROOT, command: RESUME });
    f.receipts.transition(interrupted.operationId, 'prepared', 'interrupted');
    f.setForeground(shell);
    f.setGeneration('replaced');
    const controller = createCodexConversationActivationController({ ...f.options, receipts: new CodexActivationReceiptStore(f.receiptFile) });
    expect(await controller.recovery?.(f.initial.paneId)).toMatchObject({ state: 'current', canResume: true });
    await controller.recover?.(f.initial.paneId, interrupted.operationId, f.abort.signal, { recovery: vi.fn() });
    await controller.recover?.(f.initial.paneId, interrupted.operationId, f.abort.signal, { recovery: vi.fn() });
    expect(f.sent).toEqual([RESUME]);
  });
});

const SOCKET = '/home/test/.handmux/codex-app/r-c3df85fdefab6cfce311f87f.sock';
const oldTui = { ...original, ppid: 50, commandLine: `codex --remote unix://${SOCKET}` };
const oldWrapper = { ...original, pid: 50, ppid: shell.pid, executable: '/usr/bin/node',
  commandLine: 'node /usr/local/bin/handmux.js codex' };
const oldAppServer = { ...original, pid: 51, ppid: 50, commandLine: `codex app-server --listen unix://${SOCKET}` };
const newTui = { ...oldTui, pid: 60, ppid: 61, startedAt: 2_000 };
const newWrapper = { ...oldWrapper, pid: 61, startedAt: 2_001 };
const newAppServer = { ...oldAppServer, pid: 62, ppid: 61, startedAt: 2_002 };

function restartFixture() {
  const receiptFile = file();
  const receipts = new CodexRestartReceiptStore(receiptFile);
  const initial = location();
  let current: LivePane = { ...initial, currentCommand: 'codex', windowName: 'Work', tty: TTY };
  let foreground: ForegroundProcessIdentity = oldTui;
  let group: ForegroundProcessIdentity[] = [oldTui, oldWrapper, oldAppServer];
  let app: { managed: boolean; threadId: string | null } = { managed: true, threadId: ROOT };
  const ended = new Set<number>();
  let time = 100;
  const sent: string[] = [];
  const legacy = vi.fn(async () => { throw new Error('tmux command called on Rex'); });
  const release = vi.fn();
  const returnShell = vi.fn(async () => shell as ForegroundProcessIdentity | null);
  const pauseSessionDelivery = vi.fn(async () => release);
  const stop = () => {
    ended.add(oldTui.pid).add(oldWrapper.pid).add(oldAppServer.pid);
    foreground = shell;
    group = [shell];
    app = { managed: false, threadId: null };
  };
  const resume = () => {
    foreground = newTui;
    group = [newTui, newWrapper, newAppServer];
    app = { managed: true, threadId: ROOT };
  };
  const terminate = vi.fn(async (
    _pane: string, target: ForegroundProcessIdentity, verify: () => Promise<void>, signal: AbortSignal, beforeSend: () => void,
  ) => {
    await verify();
    signal.throwIfAborted();
    beforeSend();
    expect(target).toMatchObject({ pid: oldTui.pid, startedAt: oldTui.startedAt });
    expect(receipts.latestForPane(initial.paneId)?.phase).toBe('prepared');
    expect(receipts.isPending('codex', ROOT)).toBe(true);
    stop();
  });
  const write = vi.fn(async (
    _pane: string, command: string, verify: () => Promise<void>, signal: AbortSignal, beforeSend: () => void,
  ) => {
    await verify();
    signal.throwIfAborted();
    beforeSend();
    expect(new CodexRestartReceiptStore(receiptFile).latestForPane(initial.paneId)?.phase).toBe('resuming');
    sent.push(command);
    resume();
  });
  const abort = new AbortController();
  const runSignal = new AbortController().signal;
  const run = { ref: { agentId: 'codex', paneId: initial.paneId, runId: 'old-run', sessionId: ROOT },
    process: oldTui, signal: runSignal };
  const options = {
    app: { discover: async () => app },
    panes: { list: async () => [current], subscribe: () => () => {} },
    process: {
      inspectForeground: async () => foreground,
      inspectForegroundFresh: async () => foreground,
      inspectForegroundGroupFresh: async () => group,
      inspectProcessGenerationFresh: async ({ pid }: { pid: number }): Promise<Generation> => ended.has(pid) ? 'exited' : 'same',
    },
    commands: {
      paneEpoch: legacy, runPaneCommand: legacy, terminate: legacy,
      rex: {
        paneEpoch: async (paneId: string) => paneId === current.paneId ? location().rexInstance : null,
        returnShell, terminate, runPaneCommand: write,
      },
    },
    receipts, pauseSessionDelivery, resolveRun: () => run,
    isRuntimeRunReady: (_paneId: string, root: string, previousRunId: string) => (
      foreground.pid === newTui.pid && root === ROOT && previousRunId === 'old-run'
    ),
    home: '/home/test', now: () => time, wait: async (ms: number) => { time += ms; }, pollMs: 1, timeoutMs: 3,
  };
  return {
    initial, options, receipts, receiptFile, run, abort, sent, legacy, returnShell, release, pauseSessionDelivery,
    terminate, write, stop, resume, ended,
    controller: createCodexConversationRestartController(options),
    changeLocation(next: ReturnType<typeof location>) { current = { ...current, ...next }; },
    setForeground(next: ForegroundProcessIdentity) { foreground = next; group = [next]; },
  };
}

describe('managed Codex process family proof', () => {
  it('rejects one process claiming both TUI and App Server roles', () => {
    const ambiguousProcess = { ...oldAppServer, commandLine: `${oldAppServer.commandLine} --remote unix://${SOCKET}` };
    expect(verifyManagedCodexProcessFamily([oldWrapper, ambiguousProcess], SOCKET)).toBeNull();
  });

  it('rejects a native App Server with conflicting listeners', () => {
    const ambiguous = { ...oldAppServer, commandLine: `${oldAppServer.commandLine} --listen unix:///tmp/other.sock` };
    expect(verifyManagedCodexProcessFamily([oldTui, oldWrapper, ambiguous], SOCKET)).toBeNull();
  });

  it('rejects a socket argument from a different wrapper or a non-Codex executable', () => {
    const independentWrapper = { ...oldWrapper, pid: 75 };
    const server = { ...oldAppServer, ppid: independentWrapper.pid };
    expect(verifyManagedCodexProcessFamily([oldTui, oldWrapper, server, independentWrapper], SOCKET)).toBeNull();
    expect(verifyManagedCodexProcessFamily([
      { ...oldTui, executable: '/usr/bin/node' }, oldWrapper, oldAppServer,
    ], SOCKET)).toBeNull();
  });
});

describe('Rex Codex restart', () => {
  it('pauses the original root until the newly verified managed run is ready', async () => {
    const f = restartFixture();
    await expect(f.controller.available!(f.run)).resolves.toBe(true);
    await expect(f.controller.restart(f.run, f.abort.signal)).resolves.toMatchObject({
      phase: 'ready', recovery: { sessionId: ROOT },
    });
    expect(f.sent).toEqual([RESUME]);
    expect(f.receipts.isPending('codex', ROOT)).toBe(false);
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.legacy).not.toHaveBeenCalled();
  });

  it('rejects a direct exec target without a verified original return shell', async () => {
    const f = restartFixture();
    f.returnShell.mockResolvedValue(null);
    await expect(f.controller.available!(f.run)).resolves.toBe(false);
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toMatchObject({ code: 'not_started' });
    expect(f.terminate).not.toHaveBeenCalled();
    expect(f.receipts.list()).toEqual([]);
  });

  it('releases the restart fence when Rex disconnects before a signal is sent', async () => {
    const f = restartFixture();
    f.terminate.mockImplementationOnce(async (_pane, _target, verify) => {
      await verify();
      f.changeLocation(location(INSTANCE, MOVE));
      throw new Error('Rex disconnected before SIGTERM');
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toMatchObject({ code: 'not_started' });
    expect(f.receipts.list()).toEqual([]);
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.sent).toEqual([]);
  });

  it('keeps the queue fenced if the old TUI leaves the group without proof of exit', async () => {
    const f = restartFixture();
    f.terminate.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.stop();
      f.ended.delete(oldTui.pid);
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toMatchObject({ recovery: { canResume: false } });
    expect(f.sent).toEqual([]);
    expect(f.receipts.isPending('codex', ROOT)).toBe(true);
    expect(f.release).not.toHaveBeenCalled();
  });

  it('persists the original shell through recovery and rejects its replacement', async () => {
    const f = restartFixture();
    f.terminate.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.stop();
      f.abort.abort();
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toMatchObject({ recovery: { recovery: { sessionId: ROOT } } });
    f.setForeground({ ...shell, startedAt: 100 });
    const controller = createCodexConversationRestartController({ ...f.options, receipts: new CodexRestartReceiptStore(f.receiptFile) });
    expect(await controller.recovery(f.initial.paneId)).toMatchObject({ state: 'current', canResume: false });
    f.setForeground(shell);
    const receipt = await controller.recovery(f.initial.paneId);
    expect(receipt).toMatchObject({ state: 'current', canResume: true });
    await expect(controller.recover(f.initial.paneId, receipt!.operationId, new AbortController().signal))
      .resolves.toMatchObject({ phase: 'ready' });
    expect(f.sent).toEqual([RESUME]);
  });

  it('permits explicit restart recovery after a failure at the final topology check', async () => {
    const f = restartFixture();
    const verifyThenDisconnect = async (_pane: string, _command: string, verify: () => Promise<void>) => {
      await verify();
      throw new Error('Final Rex topology check disconnected');
    };
    f.write.mockImplementationOnce(verifyThenDisconnect);
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toThrow();

    const old = await f.controller.recovery(f.initial.paneId);
    expect(old).toMatchObject({ phase: 'stopped', state: 'current', canResume: true });
    f.write.mockImplementationOnce(verifyThenDisconnect);
    await expect(f.controller.recover(f.initial.paneId, old!.operationId, f.abort.signal)).rejects.toThrow();
    expect(await f.controller.recovery(f.initial.paneId)).toMatchObject({ phase: 'stopped', canResume: true });
    expect(f.sent).toEqual([]);
    expect(f.receipts.isPending('codex', ROOT)).toBe(true);

    await expect(f.controller.recover(f.initial.paneId, old!.operationId, f.abort.signal)).resolves.toMatchObject({ phase: 'ready' });
    expect(f.sent).toEqual([RESUME]);
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('keeps a reopened restart fenced after a disconnect at the write boundary', async () => {
    const f = restartFixture();
    f.write.mockImplementationOnce(async (_pane, _command, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      throw new Error('Write receipt was lost');
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toThrow();

    const receipts = new CodexRestartReceiptStore(f.receiptFile);
    const controller = createCodexConversationRestartController({ ...f.options, receipts });
    const recovery = await controller.recovery(f.initial.paneId);
    expect(recovery).toMatchObject({ phase: 'resuming', canResume: false });
    await expect(controller.recover(f.initial.paneId, recovery!.operationId, f.abort.signal)).rejects.toThrow();
    expect(receipts.isPending('codex', ROOT)).toBe(true);
    expect(f.write).toHaveBeenCalledOnce();
  });

  it('releases a reopened restart fence after manual resume in the moved block with all old processes gone', async () => {
    const f = restartFixture();
    const next = location(INSTANCE, MOVE);
    f.terminate.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.stop();
      f.changeLocation(next);
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toThrow();
    const run = { ...f.run, ref: { ...f.run.ref, paneId: next.paneId, runId: 'manual' }, process: newTui };
    f.resume();
    f.ended.delete(oldWrapper.pid);
    const receipts = new CodexRestartReceiptStore(f.receiptFile);
    const controller = createCodexConversationRestartController({ ...f.options, receipts, resolveRun: () => run });
    await controller.reconcileRun(run);
    expect(receipts.isPending('codex', ROOT)).toBe(true);
    f.ended.add(oldWrapper.pid);
    await controller.reconcileRun(run);
    expect(receipts.isPending('codex', ROOT)).toBe(false);
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.sent).toEqual([]);
  });

  it.each([location(INSTANCE, MOVE), location('new-instance')])('keeps moved or replaced targets stale on persisted restart recovery', async (next) => {
    const f = restartFixture();
    f.terminate.mockImplementationOnce(async (_pane, _target, verify, _signal, beforeSend) => {
      await verify();
      beforeSend();
      f.stop();
      f.changeLocation(next);
    });
    await expect(f.controller.restart(f.run, f.abort.signal)).rejects.toMatchObject({ recovery: { canResume: false } });
    const reopened = new CodexRestartReceiptStore(f.receiptFile);
    const controller = createCodexConversationRestartController({ ...f.options, receipts: reopened });
    const recovery = await controller.recovery(f.initial.paneId);
    expect(recovery).toMatchObject({ state: 'stale', canResume: false });
    await expect(controller.recover(f.initial.paneId, recovery!.operationId, f.abort.signal)).rejects.toThrow();
    expect(f.sent).toEqual([]);
    expect(reopened.isPending('codex', ROOT)).toBe(true);
  });
});
