import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CodexActivationReceiptStore } from '../src/agents/codexActivationReceipt.js';
import { createCodexConversationActivationController } from '../src/agents/codexConversationActivation.js';
import { AgentConversationActivationService } from '../src/agent-runtime/conversationActivation.js';
const ID = '12345678-1234-1234-1234-123456789abc';
function fixture(output = `To reconnect, run:\r\n  codex resume ${ID}\r\n`) {
  const original = { pid: 10, startedAt: 100, tty: 'ttys001', executable: '/usr/bin/codex', commandLine: '/usr/bin/codex' };
  const shell = { pid: 20, startedAt: 200, tty: 'ttys001', executable: '/bin/zsh', commandLine: '/bin/zsh' };
  let identity = original;
  const location = { windowId: '@1', epoch: 'epoch1' };
  const abort = new AbortController();
  const receipts = new CodexActivationReceiptStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-native-')), 'receipts.json'));
  const sendKey = vi.fn(async () => {
    expect(receipts.captureForPane('%1')).toMatchObject({ phase: 'capturing', process: { pid: 10 } });
    identity = shell;
  });
  const runPaneCommand = vi.fn(async () => {
    expect(receipts.latestForPane('%1')).toMatchObject({ phase: 'resuming', sessionId: ID });
    expect(receipts.captureForPane('%1')).toBeNull();
  });
  const dependencies = {
    home: '/home/test',
    app: { discover: async () => ({ managed: false as const }) },
    panes: { list: async () => [{ paneId: '%1', currentCommand: 'codex', sessionName: 's', windowId: location.windowId, windowName: 'w', tty: 'ttys001' }], subscribe: () => () => {} },
    process: { inspectForeground: async () => identity },
    commands: { inspectOpenSession: async () => null, paneEpoch: async () => location.epoch,
      openOutputCapture: async () => ({ sendKey, output: () => Buffer.from(output),
        outputFrames: () => [...Buffer.from(output)].map((byte) => Buffer.from([byte])), close: vi.fn() }), runPaneCommand },
    receipts, wait: async () => {},
  };
  const run = { ref: { agentId: 'codex', paneId: '%1', runId: 'native' }, process: original, signal: new AbortController().signal };
  return { dependencies, controller: createCodexConversationActivationController(dependencies), run,
    receipts, sendKey, runPaneCommand, abort, location, setIdentity: (next: typeof original) => { identity = next; } };
}
describe('native exit-output activation fallback', () => {
  it('starts a proven-empty root as a new managed conversation and publishes only the new persisted UUID', async () => {
    const f = fixture();
    const next = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    let launched = false;
    const command = vi.fn(async (_pane: string, text: string) => {
      expect(text).toBe("handmux codex --cd '/work/with spaces'");
      expect(f.receipts.latestForPane('%1')).toMatchObject({ replacingEmpty: true, sessionId: ID });
      launched = true;
      f.setIdentity({ pid: 30, startedAt: 300, tty: 'ttys001', executable: '/usr/bin/codex', commandLine: 'codex --remote unix:///home/test/.handmux/codex-app/1.sock' });
    });
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      app: { discover: async () => launched ? { managed: true, threadId: next } : { managed: false } },
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => ({ cwd: '/work/with spaces' }), runPaneCommand: command },
    });
    const progress = { recovery: vi.fn(() => {
      expect(f.receipts.latestForPane('%1')).toMatchObject({ sessionId: next, replacedSessionId: ID });
    }) };
    await expect(controller.activate(f.run, f.abort.signal, progress)).resolves.toEqual({ recovery: {
      kind: 'codex_resume', sessionId: next, command: `handmux codex resume ${next}`,
    } });
    expect(progress.recovery).toHaveBeenCalledOnce();
    expect(progress.recovery).toHaveBeenCalledWith(expect.objectContaining({ sessionId: next }));
    expect(command).toHaveBeenCalledOnce();
  });
  it('preserves the exact old recovery and never repeats an unresolved new launch after a failure', async () => {
    const f = fixture();
    const command = vi.fn(async () => { throw new Error('launch failed'); });
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => ({ cwd: '/work' }), runPaneCommand: command },
    });
    await expect(controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toMatchObject({ recovery: { sessionId: ID } });
    expect(f.receipts.latestForPane('%1')).toMatchObject({ replacingEmpty: true, sessionId: ID });
    expect(await controller.recovery?.('%1')).toBeNull();
    await expect(controller.recover?.('%1', f.receipts.latestForPane('%1')!.operationId, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow();
    expect(command).toHaveBeenCalledOnce();
  });
  it('returns the new exact target through the unchanged immutable Core recovery contract', async () => {
    const f = fixture(); const next = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    let launched = false;
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      app: { discover: async () => launched ? { managed: true, threadId: next } : { managed: false } },
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => ({ cwd: '/work' }),
        runPaneCommand: async () => {
          launched = true;
          f.setIdentity({ pid: 30, startedAt: 300, tty: 'ttys001', executable: '/usr/bin/codex', commandLine: 'codex --remote unix:///home/test/.handmux/codex-app/1.sock' });
        } },
    });
    await expect(new AgentConversationActivationService({ codex: controller }).activate(f.run)).resolves.toEqual({
      recovery: { kind: 'codex_resume', sessionId: next, command: `handmux codex resume ${next}` },
    });
  });
  it.each(['uniqueTui', 'emptyGroup', 'unknownGroup', 'twoTuis', 'groupGenerationChanged'])('uses authoritative %s fresh-group evidence when the older App Server is the generic anchor', async (evidence) => {
    const f = fixture(); const next = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    let launched = false;
    const server = { pid: 29, startedAt: 290, tty: 'ttys001', executable: '/usr/bin/codex',
      commandLine: 'codex app-server --listen unix:///home/test/.handmux/codex-app/1.sock' };
    const tui = { pid: 30, startedAt: 300, tty: 'ttys001', executable: '/usr/bin/codex',
      commandLine: 'codex --remote unix:///home/test/.handmux/codex-app/1.sock' };
    let reads = 0;
    const freshGroup = vi.fn(async () => {
      reads += 1;
      if (evidence === 'emptyGroup') return [];
      if (evidence === 'unknownGroup') throw new Error('fresh group unavailable');
      if (evidence === 'twoTuis') return [server, tui, { ...tui, pid: 31, startedAt: 301 }];
      if (evidence === 'groupGenerationChanged' && reads > 1) return [server, { ...tui, pid: 31, startedAt: 301 }];
      return launched ? [server, tui] : [f.run.process];
    });
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      app: { discover: async () => launched ? { managed: true, threadId: next } : { managed: false } },
      process: { ...f.dependencies.process, inspectForegroundGroupFresh: freshGroup },
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => ({ cwd: '/work' }),
        runPaneCommand: async () => { launched = true; f.setIdentity(server); } },
    });
    const operation = new AgentConversationActivationService({ codex: controller }).activate(f.run);
    if (evidence === 'uniqueTui') {
      await expect(operation).resolves.toMatchObject({ recovery: { sessionId: next } });
      expect(freshGroup).toHaveBeenCalledTimes(2);
      expect(f.receipts.latestForPane('%1')).toMatchObject({ sessionId: next, replacedSessionId: ID });
    } else {
      await expect(operation).rejects.toMatchObject({ recovery: { sessionId: ID } });
      expect(f.receipts.latestForPane('%1')).toMatchObject({ sessionId: ID, replacingEmpty: true });
    }
  });
  it.each(['timeout', 'cancel', 'persist', 'paneChanged', 'wrongEndpoint', 'remoteDecoy', 'duplicateRemote',
    'missingStart', 'missingTTY', 'wrongTTY', 'generationChanged'])('keeps the old accurate recovery after new launch %s without publishing guessed readiness', async (failure) => {
    const f = fixture(); const next = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    let launched = false;
    let postLaunchEpochReads = 0;
    const command = vi.fn(async () => {
      launched = true;
      if (failure === 'cancel') f.abort.abort(new Error('cancelled'));
      if (failure === 'paneChanged') f.location.windowId = '@2';
      const args = failure === 'wrongEndpoint' ? '--remote unix:///other-pane.sock'
        : failure === 'remoteDecoy' ? '--remote unix:///other-pane.sock --config unix:///home/test/.handmux/codex-app/1.sock'
          : failure === 'duplicateRemote' ? '--remote unix:///home/test/.handmux/codex-app/1.sock --remote unix:///other-pane.sock'
            : '--remote unix:///home/test/.handmux/codex-app/1.sock';
      const identity = { pid: 30, startedAt: 300, tty: 'ttys001', executable: '/usr/bin/codex', commandLine: `codex ${args}` };
      if (failure === 'missingStart') delete (identity as Partial<typeof identity>).startedAt;
      if (failure === 'missingTTY') delete (identity as Partial<typeof identity>).tty;
      if (failure === 'wrongTTY') identity.tty = 'ttys999';
      f.setIdentity(identity);
    });
    if (failure === 'persist') vi.spyOn(f.receipts, 'bindEmptyReplacement').mockImplementation(() => { throw new Error('disk unavailable'); });
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      app: { discover: async () => launched && failure !== 'timeout' ? { managed: true, threadId: next } : { managed: false } },
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => ({ cwd: '/work' }), runPaneCommand: command,
        paneEpoch: async () => {
          if (launched && ++postLaunchEpochReads >= 2 && failure === 'generationChanged') {
            f.setIdentity({ pid: 31, startedAt: 301, tty: 'ttys001', executable: '/usr/bin/codex', commandLine: 'codex --remote unix:///other.sock' });
          }
          return f.location.epoch;
        } },
    });
    const progress = { recovery: vi.fn() };
    await expect(controller.activate(f.run, f.abort.signal, progress)).rejects.toMatchObject({ recovery: { sessionId: ID } });
    expect(progress.recovery).not.toHaveBeenCalled();
    expect(f.receipts.latestForPane('%1')).toMatchObject({ replacingEmpty: true, sessionId: ID });
    expect(command).toHaveBeenCalledOnce();
  });
  it.each(['unknown', 'content'])('resumes the original UUID when empty proof returns %s', async () => {
    const f = fixture();
    const controller = createCodexConversationActivationController({ ...f.dependencies,
      commands: { ...f.dependencies.commands, inspectEmptySession: async () => null },
    });
    await expect(controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).resolves.toMatchObject({ recovery: { sessionId: ID } });
    expect(f.runPaneCommand).toHaveBeenCalledWith('%1', `handmux codex resume ${ID}`);
  });
  it('offers confirmed takeover without requiring an in-process rollout FD', async () => {
    const f = fixture();
    await expect(f.controller.describe(f.run)).resolves.toEqual({ effect: 'replace-process-preserve-session' });
  });
  it('captures zero-token daemon exit identity and persists final recovery before resume', async () => {
    const f = fixture();
    const progress = { recovery: vi.fn() };
    await expect(f.controller.activate(f.run, f.abort.signal, progress)).resolves.toEqual({ recovery: {
      kind: 'codex_resume', sessionId: ID, command: `handmux codex resume ${ID}`,
    } });
    expect(f.sendKey).toHaveBeenCalledOnce(); expect(f.runPaneCommand).toHaveBeenCalledOnce();
    expect(progress.recovery).toHaveBeenCalledOnce();
  });
  it('keeps an unknown-session capture private and never replays its interrupt after restart', async () => {
    const f = fixture('old transcript mentions a UUID but no native exit notice\n');
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/exit|session/i);
    expect(f.runPaneCommand).not.toHaveBeenCalled();
    expect(await f.controller.recovery?.('%1')).toBeNull();
    f.setIdentity({ ...f.run.process });
    const restarted = createCodexConversationActivationController(f.dependencies);
    await expect(restarted.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/capture|terminal/i);
    expect(f.sendKey).toHaveBeenCalledOnce();
  });
  it('does not send C-c when the pre-ID capture cannot be made durable', async () => {
    const f = fixture();
    vi.spyOn(f.receipts, 'capture').mockImplementation(() => { throw new Error('disk unavailable'); });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/disk/);
    expect(f.sendKey).not.toHaveBeenCalled();
  });
  it('removes a pre-ID marker when capture startup fails before any key was attempted', async () => {
    const f = fixture();
    f.dependencies.commands.openOutputCapture = async () => { throw new Error('control unavailable'); };
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/control unavailable/);
    expect(f.receipts.captureForPane('%1')).toBeNull();
    expect(f.sendKey).not.toHaveBeenCalled();
  });
  it('keeps the private capture when final ID persistence fails and never executes resume', async () => {
    const f = fixture();
    vi.spyOn(f.receipts, 'bindCaptured').mockImplementation(() => { throw new Error('disk unavailable'); });
    const progress = { recovery: vi.fn() };
    await expect(f.controller.activate(f.run, f.abort.signal, progress)).rejects.toThrow(/disk/);
    expect(f.receipts.captureForPane('%1')).not.toBeNull();
    expect(progress.recovery).not.toHaveBeenCalled(); expect(f.runPaneCommand).not.toHaveBeenCalled();
  });
  it.each(['window', 'epoch'])('rechecks %s after binding the captured ID and before injecting recovery', async (change) => {
    const f = fixture();
    const bind = f.receipts.bindCaptured.bind(f.receipts);
    vi.spyOn(f.receipts, 'bindCaptured').mockImplementation((...args) => {
      const receipt = bind(...args);
      if (change === 'window') f.location.windowId = '@2'; else f.location.epoch = 'epoch2';
      return receipt;
    });
    await expect(f.controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toMatchObject({
      recovery: { sessionId: ID },
    });
    expect(f.runPaneCommand).not.toHaveBeenCalled();
  });
  it('uses a fresh foreground probe before C-c instead of a stale cached native identity', async () => {
    const f = fixture();
    let opened = false;
    const open = f.dependencies.commands.openOutputCapture;
    f.dependencies.commands.openOutputCapture = async () => { opened = true; return open(); };
    const controller = createCodexConversationActivationController({ ...f.dependencies, process: {
      ...f.dependencies.process,
      inspectForegroundFresh: async () => opened ? { ...f.run.process, pid: 99, startedAt: 999 } : f.run.process,
    } });
    await expect(controller.activate(f.run, f.abort.signal, { recovery: vi.fn() })).rejects.toThrow(/process changed/);
    expect(f.sendKey).not.toHaveBeenCalled();
  });
});
