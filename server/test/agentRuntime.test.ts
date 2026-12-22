import { builtinHistory } from '../src/agents/builtinHistory.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentAdapter,
  AdapterLogger,
  ForegroundProcessIdentity,
  LivePane,
  ReadonlyPaneSource,
} from '../src/agent-runtime/adapter.js';
import type { AgentConversationAdapterV1 } from '../src/agent-runtime/conversationTypes.js';
import type { AgentInteractionAdapterV1 } from '../src/agent-runtime/interactionTypes.js';
import {
  createBuiltinAgentRuntime,
  createClaudeConversationActivityReader,
  createCodexConversationActivityReader,
} from '../src/agent-runtime/builtinRuntime.js';
import { connectBridgeTransport } from '../src/agent-runtime/bridgeTransport.js';
import { ConversationService } from '../src/agent-runtime/conversation.js';
import { AgentRuntime } from '../src/agent-runtime/runtime.js';
import type { AgentRuntimeAdapterFactory } from '../src/agent-runtime/runtime.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';
import type { AgentAttachmentCandidate, AgentRunLease } from '../src/agent-runtime/run.js';
import { PrivateStateStore } from '../src/privateStateStore.js';
import { createCodexConversationActivationController } from '../src/agents/codexConversationActivation.js';
import { NativeInboxCoordinator } from '../src/agents/nativeInbox.js';
import { CodexRestartReceiptStore } from '../src/agents/codexRestartReceipt.js';

const AUTH_TOKEN = 'runtime-test-auth-token-that-is-at-least-32-bytes';
const directories: string[] = [];
const runtimes: AgentRuntime[] = [];

class TestPanes implements ReadonlyPaneSource {
  snapshot: readonly LivePane[];
  readonly listeners = new Set<Parameters<ReadonlyPaneSource['subscribe']>[0]>();

  constructor(snapshot: readonly LivePane[]) { this.snapshot = snapshot; }

  async list(): Promise<readonly LivePane[]> { return structuredClone(this.snapshot); }

  subscribe(listener: (snapshot: readonly LivePane[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(snapshot: readonly LivePane[]): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener(structuredClone(snapshot));
  }
}

function directory(): string {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'handmux-agent-runtime-'));
  directories.push(value);
  return value;
}

function pane(command = 'pi'): LivePane {
  return {
    paneId: '%1', sessionName: 'main', windowId: '@1', windowName: 'agent',
    currentCommand: command, tty: '/dev/ttys001', foregroundPid: 101,
  };
}

function candidate(overrides: Partial<AgentAttachmentCandidate> = {}): AgentAttachmentCandidate {
  return {
    paneId: '%1', attachmentId: 'extension-1', sessionId: 'session-1',
    process: { pid: 101, startedAt: 1_000, tty: '/dev/ttys001' },
    ...overrides,
  };
}

function adapter(id: string, capabilities: AgentAdapter['capabilities'] = {}): AgentAdapter {
  return {
    adapterApiVersion: 1,
    id,
    label: id,
    process: { commands: [id] },
    capabilities,
  };
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  for (const value of directories.splice(0)) fs.rmSync(value, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const inertConversation: AgentConversationAdapterV1 = {
  apiVersion: 1,
  discoverNative: async () => null,
  readNativePage: async () => { throw new Error('not used'); },
};

const inertInteraction: AgentInteractionAdapterV1 = {
  apiVersion: 1,
  observeNative: async () => { throw new Error('not used'); },
  dispatchResponse: async () => ({ status: 'accepted' }),
};

function runtimeWithAllStateFiles(stateDirectory: string, logger?: AdapterLogger): AgentRuntime {
  return new AgentRuntime({
    adapters: [adapter('pi', {
      conversation: { apiVersion: 1 }, interaction: { apiVersion: 1 },
    })],
    panes: new TestPanes([]),
    process: { inspectForeground: async () => null },
    stateDirectory,
    authToken: AUTH_TOKEN,
    ...(logger === undefined ? {} : { logger }),
    adapterFactories: {
      pi: () => ({ conversation: inertConversation, interaction: inertInteraction }),
    },
  });
}

describe('AgentRuntime composition root', () => {
  it.each([false, true])('keeps maintenance alive and only rescans without schedules for pending delivery (%s)', async pending => {
    const panes = new TestPanes([]);
    const list = vi.spyOn(panes, 'list');
    const runtime = new AgentRuntime({
      adapters: [adapter('test', { conversation: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: inertConversation }) },
    });
    runtimes.push(runtime);
    const maintenance = vi.fn(async () => {});
    runtime.conversationMaintenance = maintenance;
    if (pending) vi.spyOn(runtime.conversation!, 'pendingScheduledSessions')
      .mockReturnValue([{ agentId: 'test', sessionId: 'queued-before-schedule-deletion' }]);
    await runtime.start();
    await vi.waitFor(() => expect(maintenance).toHaveBeenCalledOnce());
    expect(list).toHaveBeenCalledTimes(pending ? 2 : 1);
  });

  it('shares a reconciled pane roster only for Inbox and falls back to fresh reads on stale topology', async () => {
    const panes = new TestPanes([pane('sh')]);
    const list = vi.spyOn(panes, 'list');
    const read = vi.fn(async (_panes: readonly LivePane[]) => ({ availability: 'ready' as const, rows: [] }));
    let inbox!: NativeInboxCoordinator;
    const runtime = new AgentRuntime({
      adapters: [adapter('test', { inbox: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: context => {
        inbox = new NativeInboxCoordinator({ agentId: 'test', sourceId: 'test', context, source: { read } });
        return { inbox: true };
      } },
    });
    runtimes.push(runtime);
    await runtime.start();
    await inbox.reconcile();
    expect(read).toHaveBeenLastCalledWith([pane('sh')]);
    expect(list).toHaveBeenCalledOnce();
    panes.emit([]);
    await vi.waitFor(async () => {
      await inbox.reconcile();
      expect(read).toHaveBeenLastCalledWith([]);
    });
    expect(list).toHaveBeenCalledOnce();
    panes.snapshot = [pane('zsh')];
    await expect(runtime.livePanes()).resolves.toEqual([pane('zsh')]);
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10_000);
    await inbox.reconcile();
    expect(read).toHaveBeenLastCalledWith([pane('zsh')]);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('does not read providers without schedules and discovers a sessionless target offline when scheduled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const discover = vi.fn(async (target: { agentId: string; paneId?: string; runId?: string; sessionId?: string }) => ({
      session: { agentId: 'test', sessionId: 'original' }, sourceViewId: 'view',
      ...('runId' in target ? { run: { ...target, sessionId: 'original' } } : {}),
      capabilities: { history: true as const, live: 'poll' as const, sendable: true as const },
    }));
    const definition = adapter('test', { conversation: { apiVersion: 1 } });
    definition.process.runtimeAttach = true;
    const panes = new TestPanes([pane('test')]);
    const runtime = new AgentRuntime({
      adapters: [definition], panes,
      process: { inspectForeground: async () => ({ pid: 101, startedAt: 1000, tty: '/dev/ttys001' }) },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: {
        apiVersion: 1, discoverNative: discover as AgentConversationAdapterV1['discoverNative'],
        readNativePage: async () => ({ sessionId: 'original', sourceViewId: 'view', sourceHistoryToken: 'history', items: [], hasMore: false }),
        dispatchPrompt: async () => ({ outcome: 'accepted' as const }),
      } }) },
    });
    runtimes.push(runtime); await runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(discover).not.toHaveBeenCalled();
    const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const scheduled = runtime.scheduledMessages!.create({ agentId: 'test', sessionId: 'original', paneId: '%1', tmuxSession: 'main' }, { text: 'hello', frequency: 'once', slots: [{ date, time: '12:00' }] });
    vi.setSystemTime(scheduled.nextAt!);
    await vi.waitFor(() => expect(runtime.activeRuns()[0]?.sessionId).toBe('original'), { timeout: 4500 });
    await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot({ tmuxSession: 'main', paneId: '%1' }).tasks[0]?.lastResult).toBe('submitted'), { timeout: 1500 });
    const lease = runtime.runs.currentForPane('%1')!;
    const read = vi.spyOn(panes, 'list');
    expect(runtime.scheduledScope(lease)).toEqual({ tmuxSession: 'main', paneId: '%1' });
    expect(runtime.scheduledScope({ ...lease, ref: { ...lease.ref, runId: 'expired' } })).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect((await runtime.conversation!.queueSnapshot(lease)).items[0]?.text).toBe('hello');
    expect(discover).toHaveBeenCalled();
  }, 8000);

  it('cleans stale startup and externally deleted panes while preserving Agent exit and renamed/moved panes', async () => {
    const stateDirectory = directory(); const panes = new TestPanes([pane('zsh'), { ...pane('zsh'), paneId: '%2' }]);
    const runtime = new AgentRuntime({ adapters: [adapter('test', { conversation: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null }, stateDirectory, authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: inertConversation }) } });
    runtimes.push(runtime);
    const rule = { text: 'keep', frequency: 'once', slots: [{ date: '2030-01-01', time: '12:00' }] };
    const target = { agentId: 'test', sessionId: 'old-agent', paneId: '%1', tmuxSession: 'main' };
    const scope = { tmuxSession: 'main', paneId: '%1' };
    runtime.scheduledMessages!.create(target, rule); runtime.scheduledMessages!.create({ ...target, paneId: '%2' }, rule);
    runtime.scheduledMessages!.create({ ...target, paneId: '%99' }, rule);
    await runtime.start();
    expect(runtime.scheduledMessages!.snapshot({ ...scope, paneId: '%99' }).tasks).toEqual([]);
    expect(runtime.scheduledMessages!.snapshot(scope).tasks).toHaveLength(1);
    panes.emit([{ ...pane('zsh'), sessionName: 'renamed', windowId: '@5' }, { ...pane('zsh'), paneId: '%2' }]);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(runtime.scheduledMessages!.snapshot(scope).tasks).toHaveLength(1);
    panes.emit([{ ...pane('zsh'), paneId: '%2' }]);
    await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot(scope).tasks).toEqual([]));
    expect(runtime.scheduledMessages!.snapshot({ ...scope, paneId: '%2' }).tasks).toHaveLength(1);
    panes.emit([]);
    await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot({ ...scope, paneId: '%2' }).tasks).toEqual([]));
    expect(JSON.parse(fs.readFileSync(path.join(stateDirectory, 'scheduled-messages.json'), 'utf8'))).toMatchObject({ tasks: [], exceptions: [] });
  });

  it.each(['original', 'different-root'] as const)('rebinds a moved Rex schedule only to its verified original root (%s)', async root => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const oldSession = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const newSession = '7f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const block = '86db1c30-93fe-4b31-8fdd-4c562ffd2212';
    const old = { agentId: 'codex', sessionId: 'original', tmuxSession: `rex:session:${oldSession}`,
      paneId: `rex:p:instance:${oldSession}:975efde3-0fa4-45df-bea1-364dc6d4b0e0:${block}` };
    const moved = { ...old, paneId: `rex:p:instance:${newSession}:775efde3-0fa4-45df-bea1-364dc6d4b0e0:${block}`,
      tmuxSession: `rex:session:${newSession}` };
    const panes = new TestPanes([{ ...pane('codex'), paneId: moved.paneId, sessionName: moved.tmuxSession,
      sessionId: `rex:s:instance:${newSession}`, agentIds: ['codex'] }]);
    const definition = adapter('codex', { conversation: { apiVersion: 1 } });
    definition.process.runtimeAttach = true;
    const discover: AgentConversationAdapterV1['discoverNative'] = async target => ({
      session: { agentId: 'codex', sessionId: root }, sourceViewId: 'view',
      ...('runId' in target ? { run: { ...target, sessionId: root } } : {}),
      capabilities: { history: true, live: 'poll', sendable: true },
    });
    const runtime = new AgentRuntime({ adapters: [definition],
      panes: { list: () => panes.list(), subscribe: listener => panes.subscribe(listener), isPaneMissing: async () => false },
      process: { inspectForeground: async () => ({ pid: 101, startedAt: 1000, tty: '/dev/ttys001' }) },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { codex: () => ({ conversation: { apiVersion: 1, discoverNative: discover,
        readNativePage: async () => ({ sessionId: root, sourceViewId: 'view', sourceHistoryToken: 'history', items: [], hasMore: false }),
        dispatchPrompt: async () => ({ outcome: 'accepted' }),
      } }) },
    });
    runtimes.push(runtime);
    const afterScheduledTick = vi.fn(async () => {});
    runtime.conversationMaintenance = afterScheduledTick;
    const scheduled = runtime.scheduledMessages!.create(old, { text: 'relocated message', frequency: 'once', slots: [{ date: '2030-01-02', time: '12:00' }] });
    vi.setSystemTime(scheduled.nextAt!);
    await runtime.start();
    await vi.waitFor(() => expect(runtime.activeRuns()[0]?.sessionId).toBe(root));
    await vi.waitFor(() => expect(afterScheduledTick).toHaveBeenCalled());
    const lease = runtime.runs.currentForPane(moved.paneId)!;
    if (root === old.sessionId) {
      await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot(moved).tasks[0]).toMatchObject({
        id: scheduled.id, target: moved, state: 'ended', lastResult: 'submitted',
      }));
      expect(runtime.scheduledMessages!.snapshot(old).tasks).toEqual([]);
      expect((await runtime.conversation!.queueSnapshot(lease)).items[0]?.text).toBe('relocated message');
    } else {
      expect(runtime.scheduledMessages!.snapshot(old).tasks[0]).toMatchObject({ id: scheduled.id, enabled: true, nextAt: scheduled.nextAt });
      expect(runtime.scheduledMessages!.snapshot(moved).tasks).toEqual([]);
      expect((await runtime.conversation!.queueSnapshot(lease)).items).toEqual([]);
    }
  });

  it('retains schedules when initial topology fails and cleans on the next successful empty snapshot', async () => {
    const panes = new TestPanes([]); const list = vi.spyOn(panes, 'list').mockRejectedValue(new Error('tmux disconnected'));
    const runtime = new AgentRuntime({ adapters: [adapter('test', { conversation: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null }, stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: inertConversation }) } });
    runtimes.push(runtime); const scope = { tmuxSession: 'main', paneId: '%1' };
    runtime.scheduledMessages!.create({ ...scope, agentId: 'test', sessionId: 'original' }, { text: 'stale', frequency: 'once', slots: [{ date: '2030-01-01', time: '12:00' }] });
    await runtime.start(); await new Promise(resolve => setTimeout(resolve, 20));
    expect(runtime.scheduledMessages!.snapshot(scope).tasks).toHaveLength(1);
    list.mockRestore(); panes.emit([]); await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot(scope).tasks).toEqual([]));
  });

  it('verifies a missing candidate against a fresh read and preserves it when that read fails', async () => {
    const panes = new TestPanes([pane('zsh')]);
    const runtime = new AgentRuntime({ adapters: [adapter('test', { conversation: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null }, stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: inertConversation }) } });
    runtimes.push(runtime); await runtime.start(); await new Promise(resolve => setTimeout(resolve, 20));
    const scope = { tmuxSession: 'main', paneId: '%1' };
    runtime.scheduledMessages!.create({ ...scope, agentId: 'test', sessionId: 'original' }, { text: 'live', frequency: 'once', slots: [{ date: '2030-01-01', time: '12:00' }] });
    // A late subscription read can describe a topology older than the current command read.
    for (const listener of panes.listeners) listener([]);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(runtime.scheduledMessages!.snapshot(scope).tasks).toHaveLength(1);
    const list = vi.spyOn(panes, 'list').mockRejectedValue(new Error('fresh topology unavailable'));
    panes.emit([]); await new Promise(resolve => setTimeout(resolve, 20));
    expect(runtime.scheduledMessages!.snapshot(scope).tasks).toHaveLength(1);
    list.mockRestore(); panes.emit([]);
    await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot(scope).tasks).toEqual([]));
  });

  it('does not clean a newly scheduled pane from a fresh read already in flight', async () => {
    const panes = new TestPanes([pane('zsh')]);
    const runtime = new AgentRuntime({ adapters: [adapter('test', { conversation: { apiVersion: 1 } })], panes,
      process: { inspectForeground: async () => null }, stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { test: () => ({ conversation: inertConversation }) } });
    runtimes.push(runtime); await runtime.start(); await new Promise(resolve => setTimeout(resolve, 20));
    const target = { tmuxSession: 'main', paneId: '%1', agentId: 'test', sessionId: 'original' };
    const rule = { text: 'new pane', frequency: 'once', slots: [{ date: '2030-01-01', time: '12:00' }] };
    runtime.scheduledMessages!.create(target, rule);
    let finish!: (value: readonly LivePane[]) => void;
    const list = vi.spyOn(panes, 'list').mockImplementation(async () => await new Promise(resolve => { finish = resolve; }));
    panes.emit([]); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    runtime.scheduledMessages!.create({ ...target, paneId: '%2' }, rule);
    finish([]); await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot(target).tasks).toEqual([]));
    expect(runtime.scheduledMessages!.snapshot({ ...target, paneId: '%2' }).tasks).toHaveLength(1);
    list.mockRestore(); panes.emit([]);
    await vi.waitFor(() => expect(runtime.scheduledMessages!.snapshot({ ...target, paneId: '%2' }).tasks).toEqual([]));
  });

  it('restores restart recovery and keeps the Codex queue fenced across Runtime recreation', async () => {
    const sessionId = '12345678-1234-1234-1234-123456789abc';
    const stateDirectory = directory();
    const receiptFile = path.join(stateDirectory, 'codex-restart-receipts.json');
    const initialStore = new CodexRestartReceiptStore(receiptFile);
    const saved = initialStore.prepare({
      pane: {
        paneId: '%1', sessionName: 'main', windowId: '@1', tty: '/dev/ttys001',
        tmuxEpoch: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
      process: {
        tui: {
          pid: 101, ppid: 102, startedAt: 1_000, tty: '/dev/ttys001', executable: '/usr/bin/codex',
        },
        wrapper: {
          pid: 102, ppid: 2, startedAt: 900, tty: '/dev/ttys001', executable: '/usr/bin/node',
        },
        appServer: {
          pid: 103, ppid: 102, startedAt: 1_001, tty: '/dev/ttys001', executable: '/usr/bin/codex',
        },
      },
      sessionId,
      previousRunId: 'previous-run',
    });
    const expectedReceipt = {
      agentId: 'codex', paneId: '%1',
      operationId: saved.operationId,
      recovery: {
        kind: 'codex_resume' as const,
        sessionId,
        command: `handmux codex resume ${sessionId}`,
      },
      phase: 'prepared' as const,
      state: 'current' as const,
      canResume: true,
    };
    const dispatch = vi.fn(async () => ({ outcome: 'accepted' as const }));

    const createRuntime = (receipts: CodexRestartReceiptStore, validBinding = true) => {
      const panes = new TestPanes([]);
      const codexAdapter = adapter('codex', {
        conversation: { apiVersion: 1 }, conversationRestart: { apiVersion: 1 },
      });
      codexAdapter.process = { commands: ['codex'], verify: async () => true };
      const restartController = {
        apiVersion: 1 as const,
        validRecovery: (value: { kind: string; sessionId: string; command: string }) => (
          value.kind === 'codex_resume' && value.sessionId === sessionId
          && value.command === `handmux codex resume ${sessionId}`
        ),
        restart: vi.fn(async () => expectedReceipt),
        recovery: vi.fn(async (paneId: string) => (
          receipts.latestForPane(paneId) ? expectedReceipt : null
        )),
        recover: vi.fn(async () => expectedReceipt),
      };
      const runtime = new AgentRuntime({
        adapters: [codexAdapter],
        panes,
        process: {
          inspectForeground: async () => ({
            pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/usr/bin/codex',
          }),
          inspectProcess: async (pid) => pid === 101
            ? { pid, startedAt: 1_000, tty: '/dev/ttys001' } : null,
        },
        stateDirectory,
        authToken: AUTH_TOKEN,
        conversationRestartReceipts: receipts,
        adapterFactories: {
          codex: () => ({
            conversation: {
              apiVersion: 1,
              discoverNative: async (target) => ({
                session: { agentId: 'codex', sessionId },
                ...('runId' in target ? { run: target } : {}),
                sourceViewId: 'codex-view',
                capabilities: { history: true, live: 'delta', sendable: true, send: ['prompt'] },
              }),
              readNativePage: async () => ({
                sessionId, sourceViewId: 'codex-view', sourceHistoryToken: 'codex-history',
                items: [], hasMore: false,
              }),
              dispatchPrompt: dispatch,
            },
            conversationActivity: { read: async () => ({
              activity: 'idle' as const, activeTurn: { state: 'none' as const },
            }) },
            conversationRestart: validBinding ? restartController : {
              apiVersion: 1,
              restart: restartController.restart,
              recovery: restartController.recovery,
              recover: restartController.recover,
            } as unknown as typeof restartController,
          }),
        },
      });
      runtimes.push(runtime);
      return { runtime, restartController };
    };

    const attach = async (runtime: AgentRuntime) => await runtime.runs.controller(
      'codex', async () => true,
    ).attach({
      paneId: '%1', attachmentId: 'restart-test', sessionId,
      process: { pid: 101, startedAt: 1_000, tty: '/dev/ttys001' },
    });
    const first = createRuntime(new CodexRestartReceiptStore(receiptFile));
    expect(first.runtime.capabilities().find((item) => item.id === 'codex')?.capabilities.conversationRestart)
      .toBe(true);
    const firstLease = await attach(first.runtime);
    await expect(first.runtime.conversationRestart?.recovery('%1')).resolves.toEqual(expectedReceipt);
    await expect(first.runtime.conversation!.send(firstLease, {
      clientRequestId: 'queued-before-restart', text: 'hold during restart', delivery: 'prompt',
    })).resolves.toMatchObject({ status: 'queued', submission: { state: 'queued' } });
    expect(dispatch).not.toHaveBeenCalled();
    await first.runtime.close();

    const second = createRuntime(new CodexRestartReceiptStore(receiptFile));
    const secondLease = await attach(second.runtime);
    await expect(second.runtime.conversationRestart?.recovery('%1')).resolves.toEqual(expectedReceipt);
    await expect(second.runtime.conversation!.send(secondLease, {
      clientRequestId: 'queued-before-restart', text: 'hold during restart', delivery: 'prompt',
    })).resolves.toMatchObject({ status: 'queued', submission: { state: 'queued' } });
    expect(dispatch).not.toHaveBeenCalled();
    expect(second.restartController.recovery).toHaveBeenCalledWith('%1');
    const invalid = createRuntime(new CodexRestartReceiptStore(receiptFile), false);
    expect(invalid.runtime.capabilities().find((item) => item.id === 'codex')?.capabilities.conversationRestart)
      .toBe(false);
    expect(invalid.runtime.conversationRestart).toBeNull();
  });

  it('maps Claude and Codex terminal identities to provider completion tokens', async () => {
    const signal = new AbortController().signal;
    const claudeRun = {
      ref: {
        agentId: 'claude', paneId: '%1', runId: 'claude-run', sessionId: 'claude-session',
      },
      signal,
    };
    const claudeReader = createClaudeConversationActivityReader({
      paneKind: () => 'done',
      paneCompletionToken: () => 'claude-completed:1234',
    } as NonNullable<Parameters<typeof createClaudeConversationActivityReader>[0]>);
    await expect(claudeReader.read(claudeRun)).resolves.toEqual({
      activity: 'idle', activeTurn: { state: 'none' }, completionToken: 'claude-completed:1234',
    });

    const status = vi.fn(async () => ({
      managed: true,
      status: { type: 'idle' }, activeTurnId: null,
      lastTurn: { id: 'turn-7', status: 'completed' }, approvals: [], userInputs: [],
    }));
    const codexReader = createCodexConversationActivityReader({ status } as unknown as Parameters<
      typeof createCodexConversationActivityReader
    >[0]);
    await expect(codexReader.read({
      ref: { agentId: 'codex', paneId: '%2', runId: 'codex-run', sessionId: 'thread-1' },
      signal,
    })).resolves.toEqual({
      activity: 'idle', activeTurn: { state: 'none' },
      completionToken: 'codex-completed:turn-7:completed',
    });
  });

  it.each([
    ['unmanaged App Server', { managed: false, status: { type: 'idle' } }],
    ['missing native status', { managed: true }],
    ['unknown native status', { managed: true, status: { type: 'reconnecting' } }],
  ])('fails closed for %s activity', async (_name, raw) => {
    const reader = createCodexConversationActivityReader({
      status: vi.fn(async () => raw),
    } as unknown as Parameters<typeof createCodexConversationActivityReader>[0]);
    await expect(reader.read({
      ref: { agentId: 'codex', paneId: '%2', runId: 'codex-run', sessionId: 'thread-1' },
      signal: new AbortController().signal,
    })).resolves.toEqual({ activity: 'unknown', activeTurn: { state: 'unknown' } });
  });

  it('treats a recoverable Codex system error with direct input enabled as idle', async () => {
    const reader = createCodexConversationActivityReader({
      status: vi.fn(async () => ({
        managed: true,
        status: { type: 'systemError' },
        canAcceptDirectInput: true,
        activeTurnId: null,
        lastTurn: { id: 'turn-failed', status: 'failed' },
        approvals: [], userInputs: [],
      })),
    } as unknown as Parameters<typeof createCodexConversationActivityReader>[0]);
    await expect(reader.read({
      ref: { agentId: 'codex', paneId: '%2', runId: 'codex-run', sessionId: 'thread-1' },
      signal: new AbortController().signal,
    })).resolves.toEqual({
      activity: 'idle', activeTurn: { state: 'none' },
      completionToken: 'codex-completed:turn-failed:failed',
    });
  });

  it('does not claim or dispatch a Codex Queue item while App Server is disconnected', async () => {
    const runs = new AgentRunRuntime({ newRunId: () => 'codex-run' });
    const lease = await runs.controller('codex', async () => true).attach({
      paneId: '%2', attachmentId: 'codex-app', sessionId: 'thread-1', process: { pid: 202 },
    });
    const status = vi.fn(async () => ({ managed: false }));
    const reader = createCodexConversationActivityReader({ status } as unknown as Parameters<
      typeof createCodexConversationActivityReader
    >[0]);
    const dispatchPrompt = vi.fn(async () => ({ outcome: 'accepted' as const }));
    const conversation = new ConversationService({
      runs,
      adapters: { codex: {
        apiVersion: 1,
        discoverNative: async () => null,
        readNativePage: async () => { throw new Error('not used'); },
        dispatchPrompt,
      } },
      activitySource: { read: async (run) => {
        const snapshot = await reader.read(run);
        return {
          ...snapshot,
          activeTurn: snapshot.activeTurn ?? { state: 'unknown' },
          revision: 1,
          epoch: run.ref.runId,
        };
      } },
    });

    await expect(conversation.send(lease, {
      clientRequestId: 'request-1', text: 'wait for reconnect', delivery: 'prompt',
    })).resolves.toMatchObject({ status: 'queued', submission: { state: 'queued' } });
    expect(dispatchPrompt).not.toHaveBeenCalled();
  });

  it('fences only Codex dispatch when legacy migration is blocked', async () => {
    const ids = ['codex', 'pi', 'claude'] as const;
    const statics = ids.map((id) => {
      const value = adapter(id, { conversation: { apiVersion: 1 } });
      return value;
    });
    const dispatch = Object.fromEntries(ids.map((id) => [id, vi.fn(async () => ({
      outcome: 'accepted' as const,
    }))])) as Record<(typeof ids)[number], ReturnType<typeof vi.fn>>;
    const interrupt = vi.fn(async () => ({ status: 'accepted' as const }));
    const factories = Object.fromEntries(ids.map((id) => [id, () => ({
      conversation: {
        apiVersion: 1 as const,
        discoverNative: async (target: { sessionId?: string; runId?: string }) => ({
          session: { agentId: id, sessionId: target.sessionId! },
          ...('runId' in target ? { run: target } : {}), sourceViewId: `${id}-view`,
          capabilities: {
            history: true as const, live: 'delta' as const,
            ...('runId' in target ? { sendable: true as const } : {}),
          },
        }),
        readNativePage: async (session: { sessionId: string }) => ({
          sessionId: session.sessionId, sourceViewId: `${id}-view`,
          sourceHistoryToken: `${id}-history`, items: [], hasMore: false,
        }),
        observeNative: async () => ({
          checkpoint: { sourceViewId: `${id}-view`, sourceSequence: 0 }, close() {},
        }),
        dispatchPrompt: dispatch[id],
        ...(id === 'codex' ? { dispatchInterrupt: interrupt } : {}),
      },
      conversationActivity: { read: async () => ({
        activity: 'idle' as const, activeTurn: { state: 'none' as const },
      }) },
    })])) as unknown as Record<string, AgentRuntimeAdapterFactory>;
    const livePanes = ids.map((id, index) => ({
      ...pane(id), paneId: `%${index + 1}`, windowId: `@${index + 1}`,
      tty: `/dev/ttys00${index + 1}`, foregroundPid: 101 + index,
    }));
    const runtime = new AgentRuntime({
      adapters: statics, panes: new TestPanes(livePanes),
      process: { inspectForeground: async (value) => ({
        pid: value.foregroundPid!,
        ...(value.tty === undefined ? {} : { tty: value.tty }),
        executable: `/opt/${value.currentCommand}`,
      }) },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: factories,
      conversationDispatchFences: { codex: 'legacy Codex migration conflict' },
    });
    runtimes.push(runtime);
    const leases = Object.fromEntries(await Promise.all(ids.map(async (id, index) => [
      id,
      await runtime.runControlFor(id).attach(candidate({
        paneId: `%${index + 1}`, attachmentId: `${id}-attachment`, sessionId: `${id}-session`,
        process: { pid: 101 + index, tty: `/dev/ttys00${index + 1}` },
      })),
    ]))) as Record<(typeof ids)[number], AgentRunLease>;

    expect(runtime.conversation).not.toBeNull();
    await expect(runtime.conversation!.readPage(
      { agentId: 'codex', sessionId: 'codex-session' }, { limit: 20 },
    )).resolves.toMatchObject({ status: 'ok' });
    const live = await runtime.conversation!.open(leases.codex, {}, () => {});
    live.close();
    await expect(runtime.conversation!.interrupt(leases.codex))
      .resolves.toEqual({ status: 'accepted' });
    await expect(runtime.conversation!.send(leases.codex, {
      clientRequestId: 'codex-request', text: 'must stay fenced', delivery: 'prompt',
    })).resolves.toEqual({
      status: 'rejected', reason: 'temporarily_unavailable', nativeMutation: false,
    });
    await expect(runtime.conversation!.queueAction(leases.codex, {
      action: 'remove', itemId: 'legacy-item',
    })).rejects.toMatchObject({ code: 'session_unavailable' });
    expect(dispatch.codex).not.toHaveBeenCalled();

    for (const id of ['pi', 'claude'] as const) {
      await expect(runtime.conversation!.send(leases[id], {
        clientRequestId: `${id}-request`, text: `${id} still sends`, delivery: 'prompt',
      })).resolves.toMatchObject({ status: 'accepted' });
      expect(dispatch[id]).toHaveBeenCalledOnce();
    }
    expect(runtime.capabilities().every((entry) => entry.capabilities.conversation)).toBe(true);
  });

  it.each([
    ['bridge-state.json', 'bridge'],
    ['inbox-state.json', 'inbox'],
    ['conversation-state.json', 'conversation'],
    ['interaction-state.json', 'interaction'],
  ] as const)('quarantines malformed %s and starts with empty %s state', async (fileName, kind) => {
    const stateDirectory = directory();
    const file = path.join(stateDirectory, fileName);
    fs.writeFileSync(file, 'not json');
    const logger = {
      debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    } satisfies AdapterLogger;

    const runtime = runtimeWithAllStateFiles(stateDirectory, logger);
    runtimes.push(runtime);
    await runtime.start();

    const quarantined = fs.readdirSync(stateDirectory)
      .filter((name) => name.startsWith(`${fileName}.corrupt.`));
    if (kind === 'conversation') {
      expect(quarantined).toHaveLength(0);
      expect(fs.readFileSync(file, 'utf8')).toBe('not json');
      expect(runtime.conversation).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        'Conversation state is invalid; dispatch is disabled',
        expect.objectContaining({ kind, file }),
      );
      return;
    }
    expect(quarantined).toHaveLength(1);
    expect(fs.readFileSync(path.join(stateDirectory, quarantined[0]!), 'utf8')).toBe('not json');
    expect(fs.existsSync(file)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'Corrupt Agent Runtime state was quarantined',
      expect.objectContaining({ kind, file }),
    );
  });

  it.each([
    ['bridge-state.json', 'bridge'],
    ['inbox-state.json', 'inbox'],
    ['conversation-state.json', 'conversation'],
    ['interaction-state.json', 'interaction'],
  ] as const)('quarantines schema-invalid %s and starts with empty %s state', async (fileName, kind) => {
    const stateDirectory = directory();
    const file = path.join(stateDirectory, fileName);
    fs.writeFileSync(file, '{"version":999}');
    const logger = {
      debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    } satisfies AdapterLogger;

    const runtime = runtimeWithAllStateFiles(stateDirectory, logger);
    runtimes.push(runtime);
    await runtime.start();

    const quarantined = fs.readdirSync(stateDirectory)
      .filter((name) => name.startsWith(`${fileName}.corrupt.`));
    if (kind === 'conversation') {
      expect(quarantined).toHaveLength(0);
      expect(fs.readFileSync(file, 'utf8')).toBe('{"version":999}');
      expect(runtime.conversation).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        'Conversation state is invalid; dispatch is disabled',
        expect.objectContaining({ kind, file }),
      );
      return;
    }
    expect(quarantined).toHaveLength(1);
    expect(fs.readFileSync(path.join(stateDirectory, quarantined[0]!), 'utf8'))
      .toBe('{"version":999}');
    expect(fs.existsSync(file)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'Corrupt Agent Runtime state was quarantined',
      expect.objectContaining({ kind, file }),
    );
  });

  it('keeps a malformed v2 Conversation ledger in place and disables dispatch', async () => {
    const stateDirectory = directory();
    const file = path.join(stateDirectory, 'conversation-state.json');
    const raw = JSON.stringify({
      version: 2, ledgerRevision: 0, cycles: [], legacySends: [],
      submissions: [{
        agentId: 'pi', sessionId: 'session-1', clientRequestId: 'request-1', text: 'hello',
        payloadHash: '0'.repeat(64), state: 'queued', revision: 1,
        queueOrderKey: '0000000000000001:0000000000000001', createdAt: 1, updatedAt: 1,
      }],
    });
    fs.writeFileSync(file, raw);
    const logger = {
      debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    } satisfies AdapterLogger;

    const runtime = runtimeWithAllStateFiles(stateDirectory, logger);
    runtimes.push(runtime);
    await runtime.start();

    expect(runtime.conversation).toBeNull();
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    expect(fs.readdirSync(stateDirectory)
      .filter((name) => name.startsWith('conversation-state.json.corrupt.'))).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(
      'Conversation state is invalid; dispatch is disabled',
      expect.objectContaining({ kind: 'conversation', file }),
    );
  });

  it.each(['EACCES', 'EIO'])('does not quarantine, retry, or swallow %s state read failures', (code) => {
    const failure = Object.assign(new Error('state read failed'), { code });
    const readStrict = vi.spyOn(PrivateStateStore.prototype, 'readStrict')
      .mockImplementation(function mockedReadStrict(this: PrivateStateStore<unknown>) {
        if (this.file.endsWith('bridge-state.json')) throw failure;
        return null;
      });
    const quarantine = vi.spyOn(PrivateStateStore.prototype, 'quarantine');

    expect(() => runtimeWithAllStateFiles(directory())).toThrow(failure);
    expect(readStrict).toHaveBeenCalledTimes(1);
    expect(quarantine).not.toHaveBeenCalled();
  });

  it('recovers corrupt state even when diagnostic logging fails', async () => {
    const stateDirectory = directory();
    fs.writeFileSync(path.join(stateDirectory, 'bridge-state.json'), 'not json');
    const logger: AdapterLogger = {
      debug: () => {},
      info: () => {},
      warn: () => { throw new Error('logger unavailable'); },
      error: () => {},
    };

    const runtime = runtimeWithAllStateFiles(stateDirectory, logger);
    runtimes.push(runtime);
    await expect(runtime.start()).resolves.toBeUndefined();
    expect(fs.readdirSync(stateDirectory)
      .filter((name) => name.startsWith('bridge-state.json.corrupt.'))).toHaveLength(1);
  });

  it('owns one verified run, private transport, lifecycle, and persisted credential', async () => {
    const stateDirectory = directory();
    const panes = new TestPanes([pane()]);
    const process = vi.fn(async (): Promise<ForegroundProcessIdentity> => ({
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
    }));
    const start = vi.fn(() => vi.fn());
    const connected = vi.fn();
    const runtime = new AgentRuntime({
      adapters: [adapter('pi', { inbox: { apiVersion: 1 } })],
      panes,
      process: { inspectForeground: process },
      stateDirectory,
      authToken: AUTH_TOKEN,
      newRunId: () => 'run-1',
      newBridgeConnectionId: () => 'connection-1',
      adapterFactories: { pi: () => ({ inbox: true, start, onBridgeConnected: connected }) },
    });
    runtimes.push(runtime);
    await runtime.start();

    const client = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: runtime.bridgeAuthToken,
      adapterId: 'pi',
      candidate: candidate(),
    });
    expect(client.run).toEqual({
      agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1',
    });
    expect(connected).toHaveBeenCalledOnce();
    expect(process).toHaveBeenCalled();
    expect(fs.statSync(runtime.socketPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(stateDirectory, 'bridge-credential.json')).mode & 0o777).toBe(0o600);
    expect(runtime.capabilities()[0]?.capabilities.inbox).toBe(true);

    const lease = runtime.runs.resolve(client.run)!;
    await runtime.close();
    await vi.waitFor(() => expect(client.signal.aborted).toBe(true));
    expect(lease.signal.reason).toBe('runtime_shutdown');
    expect(start.mock.results[0]?.value).toHaveBeenCalledOnce();
    expect(panes.listeners.size).toBe(0);

    const restarted = new AgentRuntime({
      adapters: [adapter('pi')], panes, process: { inspectForeground: process }, stateDirectory,
    });
    runtimes.push(restarted);
    expect(restarted.bridgeAuthToken).toBe(AUTH_TOKEN);
  });

  it('rolls back a transport start failure and retries without double-starting adapters', async () => {
    const stateDirectory = directory();
    const socketDirectory = path.join(stateDirectory, 'shared');
    fs.mkdirSync(socketDirectory, { mode: 0o755 });
    const panes = new TestPanes([]);
    const activateCleanup = vi.fn();
    const activate = vi.fn(async () => activateCleanup);
    const bindingCleanup = vi.fn();
    const bindingStart = vi.fn(async () => bindingCleanup);
    const runtime = new AgentRuntime({
      adapters: [{ ...adapter('pi'), activate }],
      panes,
      process: { inspectForeground: async () => null },
      stateDirectory,
      socketPath: path.join(socketDirectory, 'agent.sock'),
      authToken: AUTH_TOKEN,
      adapterFactories: { pi: () => ({ start: bindingStart }) },
    });
    runtimes.push(runtime);

    await expect(runtime.start()).rejects.toThrow(/private directory/i);
    expect(activate).not.toHaveBeenCalled();
    expect(bindingStart).not.toHaveBeenCalled();
    expect(panes.listeners.size).toBe(0);
    expect(runtime.health()).toContainEqual(expect.objectContaining({
      adapterId: 'pi', availability: 'unavailable', message: expect.stringMatching(/private directory/i),
    }));

    fs.chmodSync(socketDirectory, 0o700);
    await expect(Promise.all([runtime.start(), runtime.start()])).resolves.toEqual([undefined, undefined]);
    expect(activate).toHaveBeenCalledOnce();
    expect(bindingStart).toHaveBeenCalledOnce();
    expect(panes.listeners.size).toBe(1);
    expect(runtime.health()).toContainEqual(expect.objectContaining({
      adapterId: 'pi', availability: 'ready',
    }));

    await runtime.close();
    expect(activateCleanup).toHaveBeenCalledOnce();
    expect(bindingCleanup).toHaveBeenCalledOnce();
  });

  it('waits for Interaction cancellation and native close during Runtime shutdown', async () => {
    const panes = new TestPanes([pane()]);
    let releaseNativeClose!: () => void;
    const nativeClose = vi.fn(() => new Promise<void>((resolve) => { releaseNativeClose = resolve; }));
    const runtime = new AgentRuntime({
      adapters: [adapter('pi', { interaction: { apiVersion: 1 } })],
      panes,
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'interaction-run',
      adapterFactories: {
        pi: () => ({
          interaction: {
            apiVersion: 1,
            observeNative: async () => ({
              checkpoint: {
                sourceCursor: 'cursor-1',
                pending: [{ id: 'approval-1', type: 'text', prompt: 'Value?' }],
              },
              close: nativeClose,
            }),
            dispatchResponse: async () => ({ status: 'accepted' }),
          },
        }),
      },
    });
    runtimes.push(runtime);
    await runtime.start();
    const lease = await runtime.runControlFor('pi').attach(candidate());
    const events: Array<{ type: string; reason?: string }> = [];
    const handle = await runtime.interaction!.open(lease, (event) => { events.push(event); });
    let closed = false;

    const closing = runtime.close().then(() => { closed = true; });
    await vi.waitFor(() => expect(nativeClose).toHaveBeenCalledOnce());
    expect(closed).toBe(false);
    expect(events).toEqual([expect.objectContaining({ type: 'cancelled', reason: 'stale_run' })]);

    releaseNativeClose();
    await closing;
    await handle.closed;
    expect(closed).toBe(true);
  });

  it('fails closed on process mismatch and revokes a run when its pane identity changes', async () => {
    const panes = new TestPanes([pane()]);
    let foreground: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
    };
    const runtime = new AgentRuntime({
      adapters: [adapter('pi')],
      panes,
      process: { inspectForeground: async () => foreground },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'run-1',
    });
    runtimes.push(runtime);
    await runtime.start();
    await expect(connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: candidate({ process: { pid: 999, startedAt: 1_000, tty: '/dev/ttys001' } }),
    })).rejects.toMatchObject({ code: 'attachment-unverified', message: expect.stringContaining('live process') });

    const client = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: candidate(),
    });
    foreground = { ...foreground, pid: 202, startedAt: 2_000 };
    panes.emit([{ ...pane(), foregroundPid: 202 }]);
    await vi.waitFor(() => expect(client.signal.aborted).toBe(true));
    expect(runtime.runs.status(client.run)).toBe('revoked');
  });

  it('reconciles only the refreshed backend and keeps both latest updates while a round is busy', async () => {
    const tmux = pane('codex');
    const rex = { ...tmux, agentIds: ['codex'], sessionId: 'rex:s:instance:test',
      paneId: 'rex:p:instance:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:975efde3-0fa4-45df-bea1-364dc6d4b0e0:86db1c30-93fe-4b31-8fdd-4c562ffd2212',
      foregroundPid: 202, tty: '/dev/ttys002' };
    const panes = new TestPanes([tmux, rex]);
    const foreground = (pid: number) => ({ pid, startedAt: 1_000, tty: pid === 101 ? tmux.tty! : rex.tty });
    let gate: Promise<void> | undefined;
    const inspectProcess = vi.fn(async (pid: number) => { await gate; return foreground(pid); });
    const onDiscovery = vi.fn();
    const hook = vi.fn();
    const runtime = new AgentRuntime({
      adapters: [{ ...adapter('codex'), process: { commands: ['codex'], runtimeAttach: true } }, adapter('pi')],
      panes, process: { inspectProcess, inspectForeground: async value => foreground(value.foregroundPid!) },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: { codex: () => ({ onDiscovery }), pi: () => ({ onDiscovery: hook }) },
    });
    runtimes.push(runtime);
    await runtime.start();
    expect(runtime.activeRuns()).toHaveLength(2);
    const [publish] = panes.listeners;
    inspectProcess.mockClear();
    hook.mockClear();
    onDiscovery.mockClear();

    // A stale or missing tmux projection cannot be taken as a new tmux observation.
    publish!([rex], 'rex');
    await vi.waitFor(() => expect(onDiscovery).toHaveBeenCalledOnce());
    expect(inspectProcess.mock.calls).toEqual([[202]]);
    expect(runtime.activeRuns()).toHaveLength(2);
    expect(hook).not.toHaveBeenCalled();
    expect(onDiscovery.mock.calls[0]![0].panes).toEqual([tmux, rex]);
    expect(onDiscovery.mock.calls[0]![0].candidates.size).toBe(2);

    let release!: () => void;
    gate = new Promise<void>(resolve => { release = resolve; });
    publish!([tmux, rex], 'rex');
    await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(2));
    publish!([{ ...tmux, availability: 'unknown' }, rex], 'tmux');
    publish!([tmux, rex], 'rex');
    publish!([tmux], 'rex');
    release();
    await vi.waitFor(() => expect(onDiscovery).toHaveBeenCalledTimes(3));
    expect(runtime.activeRuns().map(run => run.paneId)).toEqual(['%1']);
    expect(inspectProcess.mock.calls).toEqual([[202], [202]]);
    expect(onDiscovery.mock.calls[2]![0].unknown).toEqual(new Set(['%1']));
    publish!([tmux, rex], 'tmux');
    await vi.waitFor(() => expect(inspectProcess.mock.calls).toEqual([[202], [202], [101]]));
    expect(runtime.activeRuns()).toHaveLength(1);
  });

  it('keeps inbox reads isolated during a backend outage and delivers empty tmux ticks', async () => {
    const unavailable = { ...pane(), availability: 'unknown' as const };
    const rex = { ...pane(), agentIds: ['codex'],
      paneId: 'rex:p:instance:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:975efde3-0fa4-45df-bea1-364dc6d4b0e0:86db1c30-93fe-4b31-8fdd-4c562ffd2212' };
    const panes = new TestPanes([unavailable, rex]);
    const hook = vi.fn();
    const codex = vi.fn();
    let inbox!: () => readonly LivePane[] | undefined;
    const runtime = new AgentRuntime({
      adapters: [adapter('pi'), adapter('codex')], panes,
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: {
        pi: () => ({ onDiscovery: hook }),
        codex: context => { inbox = context.inboxPanes!; return { onDiscovery: codex }; },
      },
    });
    runtimes.push(runtime);
    await runtime.start();
    const [publish] = panes.listeners;
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10_000);
    publish!([unavailable, rex], 'rex');
    await vi.waitFor(() => expect(codex).toHaveBeenCalledTimes(2));
    expect(inbox()).toEqual([unavailable, rex]);
    expect(hook).toHaveBeenCalledOnce();
    publish!([rex], 'tmux');
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(2));
    publish!([rex], 'tmux');
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(3));
    expect(hook.mock.calls[2]![0].panes).toEqual([]);
  });

  it('owns a sessionless foreground run only for an opted-in Adapter and replaces it on process change', async () => {
    const codexPane: LivePane = { ...pane('codex') };
    delete codexPane.foregroundPid;
    const panes = new TestPanes([codexPane]);
    let foreground: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    const inspectForeground = vi.fn(async () => foreground);
    let run = 0;
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('codex'),
        process: { commands: ['codex'], runtimeAttach: true },
      }, adapter('pi')],
      panes,
      process: { inspectForeground },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => `process-run-${++run}`,
    });
    runtimes.push(runtime);
    await runtime.start();

    expect(runtime.activeRuns()).toEqual([{
      agentId: 'codex', paneId: '%1', runId: 'process-run-1',
    }]);
    const first = runtime.runs.currentForPane('%1')!;

    panes.emit([codexPane]);
    await vi.waitFor(() => expect(runtime.activeRuns()[0]?.runId).toBe('process-run-1'));
    expect(run).toBe(1);

    // One partial ps result is uncertainty, not proof that the complete process generation changed.
    const callsBeforePartialProbe = inspectForeground.mock.calls.length;
    const partialPane = { ...codexPane };
    delete partialPane.tty;
    foreground = { pid: 101, executable: '/opt/codex/bin/codex' };
    panes.emit([partialPane]);
    await vi.waitFor(() => expect(inspectForeground.mock.calls.length)
      .toBeGreaterThan(callsBeforePartialProbe));
    expect(runtime.activeRuns()[0]?.runId).toBe('process-run-1');
    expect(first.signal.aborted).toBe(false);

    // Executable lookup is useful evidence at the destructive controller boundary, but it can
    // transiently fail. It must not churn the Runtime generation for the same stable process.
    foreground = { pid: 101, startedAt: 1_000, tty: '/dev/ttys001' };
    panes.emit([codexPane]);
    await vi.waitFor(() => expect(runtime.activeRuns()[0]?.runId).toBe('process-run-1'));
    expect(run).toBe(1);

    foreground = {
      pid: 202, startedAt: 2_000, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    await expect(runtime.runControlFor('codex').associateSession(first, 'stale-thread'))
      .rejects.toMatchObject({ code: 'attachment-unverified' });
    expect(first.ref).not.toHaveProperty('sessionId');
    // Tmux pane metadata is unchanged: only the separately inspected process generation changed.
    panes.emit([codexPane]);
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([{
      agentId: 'codex', paneId: '%1', runId: 'process-run-2',
    }]));
    expect(first.signal.reason).toBe('process_exit');

    panes.emit([pane('pi')]);
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([]));
    expect(run).toBe(2);
  });

  it('bounds an exact-command attachment probe during startup and discards its late result before retrying', async () => {
    const blockedPane = pane('codex');
    const healthyPane = { ...blockedPane, paneId: '%2' };
    const panes = new TestPanes([blockedPane, healthyPane]);
    const foreground: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    let release!: (value: ForegroundProcessIdentity) => void;
    const blocked = new Promise<ForegroundProcessIdentity>((resolve) => { release = resolve; });
    let retry = false;
    const runtime = new AgentRuntime({
      adapters: [{ ...adapter('codex'), process: { commands: ['codex'], runtimeAttach: true } }],
      panes,
      process: { inspectForeground: async (value) => (
        value.paneId === '%1' && !retry ? blocked : foreground
      ) },
      stateDirectory: directory(), authToken: AUTH_TOKEN, verifyTimeoutMs: 20,
    });
    runtimes.push(runtime);
    let started = false;
    const starting = runtime.start().then(() => { started = true; });
    try {
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 500 });
      expect(runtime.runs.currentForPane('%1')).toBeNull();
      expect(runtime.runs.currentForPane('%2')).not.toBeNull();

      release(foreground);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(runtime.runs.currentForPane('%1')).toBeNull();
      retry = true;
      panes.emit(panes.snapshot);
      await vi.waitFor(() => expect(runtime.runs.currentForPane('%1')).not.toBeNull());
    } finally {
      release(foreground);
      await starting;
    }
  });

  it('continues coalesced reconciliation and closes while an exact-command attachment probe stays pending', async () => {
    const blockedPane = pane('codex');
    const healthyPane = { ...blockedPane, paneId: '%2' };
    const panes = new TestPanes([]);
    const foreground: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    let release!: (value: null) => void;
    const blocked = new Promise<null>((resolve) => { release = resolve; });
    let onBlockedProbe = (): void => {};
    const inspectForeground = vi.fn(async (value: LivePane) => {
      if (value.paneId !== '%1') return foreground;
      onBlockedProbe();
      return blocked;
    });
    const runtime = new AgentRuntime({
      adapters: [{ ...adapter('codex'), process: { commands: ['codex'], runtimeAttach: true } }],
      panes, process: { inspectForeground },
      stateDirectory: directory(), authToken: AUTH_TOKEN, verifyTimeoutMs: 20,
    });
    runtimes.push(runtime);
    await runtime.start();
    try {
      panes.emit([blockedPane]);
      await vi.waitFor(() => expect(inspectForeground).toHaveBeenCalledWith(blockedPane));
      panes.emit([healthyPane]);
      await vi.waitFor(() => expect(runtime.runs.currentForPane('%2')).not.toBeNull(), { timeout: 500 });
      expect(runtime.runs.currentForPane('%1')).toBeNull();

      const probing = new Promise<void>((resolve) => { onBlockedProbe = resolve; });
      panes.emit([blockedPane, healthyPane]);
      await probing;
      let closed = false;
      const closing = runtime.close().then(() => { closed = true; });
      await vi.waitFor(() => expect(closed).toBe(true), { timeout: 500 });
      await closing;
    } finally {
      release(null);
    }
  });

  it('retries Runtime attachment after an incomplete process identity becomes complete', async () => {
    const codexPane: LivePane = { ...pane('codex') };
    delete codexPane.foregroundPid;
    const panes = new TestPanes([codexPane]);
    let foreground: ForegroundProcessIdentity = {
      pid: 101, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('codex'),
        process: { commands: ['codex'], runtimeAttach: true },
      }],
      panes,
      process: { inspectForeground: async () => foreground },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'complete-process-run',
    });
    runtimes.push(runtime);
    await runtime.start();

    expect(runtime.runs.currentForPane('%1')).toBeNull();
    foreground = { ...foreground, startedAt: 1_000 };
    panes.emit([codexPane]);

    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([{
      agentId: 'codex', paneId: '%1', runId: 'complete-process-run',
    }]));
    expect(runtime.runs.currentForPane('%1')?.process).toEqual({
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001',
    });
  });

  it.each([
    ['PID', { pid: 202, executable: '/opt/codex/bin/codex' }],
    ['TTY', { pid: 101, tty: '/dev/ttys999', executable: '/opt/codex/bin/codex' }],
  ])('revokes a complete Runtime run on an explicit %s mismatch despite a missing start time', async (
    _field,
    changed: ForegroundProcessIdentity,
  ) => {
    const codexPane: LivePane = { ...pane('codex') };
    delete codexPane.foregroundPid;
    const panes = new TestPanes([codexPane]);
    let foreground: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/codex/bin/codex',
    };
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('codex'),
        process: { commands: ['codex'], runtimeAttach: true },
      }],
      panes,
      process: { inspectForeground: async () => foreground },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'original-process-run',
    });
    runtimes.push(runtime);
    await runtime.start();
    const original = runtime.runs.currentForPane('%1')!;

    foreground = changed;
    panes.emit([codexPane]);

    await vi.waitFor(() => expect(original.signal.aborted).toBe(true));
    expect(original.signal.reason).toBe('process_exit');
    expect(runtime.runs.currentForPane('%1')).toBeNull();
  });

  it('coalesces slow pane reconciliation to the first and latest snapshots and drops pending work on close', async () => {
    const base = pane('pi');
    const panes = new TestPanes([base]);
    const seen: string[] = [];
    let gate: Promise<void> | null = null;
    const runtime = new AgentRuntime({
      adapters: [adapter('pi')],
      panes,
      process: { inspectForeground: async (value) => {
        seen.push(value.windowName);
        if (gate) await gate;
        return {
          pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
        };
      } },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'coalesced-run',
    });
    runtimes.push(runtime);
    await runtime.start();
    await runtime.runControlFor('pi').attach(candidate());
    seen.length = 0;

    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    panes.emit([{ ...base, windowName: 'first' }]);
    await vi.waitFor(() => expect(seen).toEqual(['first']));
    panes.emit([{ ...base, windowName: 'middle-1' }]);
    panes.emit([{ ...base, windowName: 'middle-2' }]);
    panes.emit([{ ...base, windowName: 'latest' }]);
    release();
    gate = null;
    await vi.waitFor(() => expect(seen).toEqual(['first', 'latest']));

    let releaseClose!: () => void;
    gate = new Promise<void>((resolve) => { releaseClose = resolve; });
    panes.emit([{ ...base, windowName: 'close-current' }]);
    await vi.waitFor(() => expect(seen).toEqual(['first', 'latest', 'close-current']));
    for (let index = 0; index < 1_000; index += 1) {
      panes.emit([{ ...base, windowName: `close-pending-${index}` }]);
    }
    let closed = false;
    const closing = runtime.close().then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    releaseClose();
    await closing;
    expect(seen).toEqual(['first', 'latest', 'close-current']);
  });

  it('replaces Codex through the shell gap and lets its coordinator bind the resumed session', async () => {
    const sessionId = '12345678-1234-1234-1234-123456789abc';
    let livePane = pane('codex');
    const panes = new TestPanes([livePane]);
    let identity: ForegroundProcessIdentity = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/usr/bin/codex',
    };
    let runSequence = 0;
    let first: AgentRunLease | null = null;
    let nativeSessionId: string | undefined;
    const runPaneCommand = vi.fn(async (_paneId: string, command: string) => {
      expect(command).toBe(`handmux codex resume ${sessionId}`);
      identity = {
        pid: 202, startedAt: 2_000, tty: '/dev/ttys001', executable: '/usr/bin/codex',
      };
      livePane = { ...livePane, currentCommand: 'node', foregroundPid: 202 };
      nativeSessionId = sessionId;
      panes.emit([livePane]);
    });
    const codexAdapter: AgentAdapter = {
      ...adapter('codex', {
        conversationActivation: { apiVersion: 1 }, inbox: { apiVersion: 1 },
      }),
      process: {
        commands: ['codex'], ambiguousCommands: ['node'], runtimeAttach: true,
        verify: async (candidate, context) => (
          (await context.inspectForeground(candidate))?.executable === '/usr/bin/codex'
        ),
      },
    };
    const runtime = new AgentRuntime({
      adapters: [codexAdapter],
      panes,
      process: { inspectForeground: async () => identity },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => `takeover-run-${++runSequence}`,
      adapterFactories: {
        codex: (context) => {
          const inbox = new NativeInboxCoordinator({
            agentId: 'codex', sourceId: 'codex.test', context, pollMs: 100,
            source: { read: async () => ({
              availability: 'ready',
              rows: nativeSessionId ? [{
                paneId: '%1', sessionId: nativeSessionId, cursor: nativeSessionId, state: null,
              }] : [],
            }) },
          });
          return {
            inbox: true,
            conversationActivation: createCodexConversationActivationController({
              app: { discover: vi.fn(async () => ({ managed: false, threadId: null })) },
              panes,
              process: { inspectForeground: async () => identity },
              commands: {
                inspectOpenSession: vi.fn(async () => ({
                  sessionId,
                  file: `/home/test/.codex/sessions/2026/09/06/rollout-${sessionId}.jsonl`,
                  cwd: '/repo', fd: '42', device: '1', inode: '2',
                })),
                openOutputCapture: vi.fn(async () => ({
                  sendKey: vi.fn(async () => {
                    identity = {
                      pid: 150, startedAt: 1_500, tty: '/dev/ttys001', executable: '/bin/zsh',
                    };
                    livePane = { ...livePane, currentCommand: 'zsh', foregroundPid: 150 };
                    panes.emit([livePane]);
                    await vi.waitFor(() => expect(first?.signal.aborted).toBe(true));
                  }),
                  output: vi.fn(() => Buffer.from(
                    'Token usage: total=10 input=9 output=1\r\n'
                    + 'To continue this session, run codex resume, then select '
                    + `排查财务共享平台内存溢出 (${sessionId})\r\n`,
                  )),
                  close: vi.fn(),
                })),
                runPaneCommand,
              },
              wait: vi.fn(async () => {}),
            }),
            start: () => inbox.start(),
            onDiscovery: ({ panes }) => inbox.onDiscovery(panes),
          };
        },
      },
    });
    runtimes.push(runtime);
    await runtime.start();
    first = runtime.runs.currentForPane('%1');
    expect(first?.ref).toEqual({ agentId: 'codex', paneId: '%1', runId: 'takeover-run-1' });

    await runtime.conversationActivation!.activate(first!);
    expect(runPaneCommand).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([{
      agentId: 'codex', paneId: '%1', runId: 'takeover-run-2', sessionId,
    }]), { timeout: 2_000 });
  });

  it('auto-attaches only a verified built-in Codex node launcher', async () => {
    const panes = new TestPanes([
      pane('node'),
      { ...pane('node'), paneId: '%2', windowId: '@2', tty: '/dev/ttys002', foregroundPid: 202 },
    ]);
    const runtime = createBuiltinAgentRuntime({
      panes,
      process: { inspectForeground: async (value) => value.paneId === '%1' ? {
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001',
        executable: '/opt/node_modules/@openai/codex/vendor/aarch64-apple-darwin/codex',
        commandLine: 'codex --remote unix:///tmp/codex.sock',
      } : {
        pid: 202, startedAt: 2_000, tty: '/dev/ttys002', executable: '/usr/local/bin/node',
        commandLine: 'node server.js',
      } },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'verified-codex-run',
    });
    runtimes.push(runtime);
    await runtime.start();

    expect(runtime.activeRuns()).toEqual([{
      agentId: 'codex', paneId: '%1', runId: 'verified-codex-run',
    }]);
    expect(runtime.runs.currentForPane('%2')).toBeNull();
  });

  it('uses the canonical resolver for pane identity and fails closed on ambiguous conflicts', async () => {
    const first = {
      ...adapter('first'),
      process: { commands: ['first'], ambiguousCommands: ['node'], verify: vi.fn(async () => true) },
    };
    const second = {
      ...adapter('second'),
      process: { commands: ['second'], ambiguousCommands: ['node'], verify: vi.fn(async () => true) },
    };
    const runtime = new AgentRuntime({
      adapters: [first, second],
      panes: new TestPanes([]),
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/wrapper/node',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
    });
    runtimes.push(runtime);
    await expect(runtime.identifyPanes([
      pane('first'),
      { ...pane('node'), paneId: '%2' },
      { ...pane('zsh'), paneId: '%3' },
    ])).resolves.toEqual({ '%1': 'first', '%2': null, '%3': null });
    expect(first.process.verify).toHaveBeenCalledOnce();
    expect(second.process.verify).toHaveBeenCalledOnce();
  });

  it('offers only the adapters implemented for a terminal backend and omits unknown pane identity', async () => {
    const runtime = new AgentRuntime({
      adapters: [adapter('codex'), adapter('pi')],
      panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
    });
    runtimes.push(runtime);
    await expect(runtime.identifyPanes([
      pane('pi'),
      { ...pane('pi'), paneId: 'restricted', agentIds: ['codex'] },
      { ...pane('codex'), paneId: 'eligible', agentIds: ['codex'] },
      { ...pane('codex'), paneId: 'unavailable', availability: 'unknown' },
    ])).resolves.toEqual({ '%1': 'pi', restricted: null, eligible: 'codex' });
  });

  it('reuses an ambiguous pane identity for the short UI projection window', async () => {
    const verify = vi.fn(async () => true);
    const probe: AgentAdapter = {
      adapterApiVersion: 1,
      id: 'probe',
      label: 'Probe',
      process: { commands: ['probe'], ambiguousCommands: ['node'], verify },
      capabilities: {},
    };
    const runtime = new AgentRuntime({
      adapters: [probe],
      panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
    });
    runtimes.push(runtime);

    await expect(runtime.identifyPanes([pane('node')])).resolves.toEqual({ '%1': 'probe' });
    await expect(runtime.identifyPanes([pane('node')])).resolves.toEqual({ '%1': 'probe' });
    expect(verify).toHaveBeenCalledOnce();
  });

  it('preserves a live run across an unknown process probe and revokes only on confirmed mismatch', async () => {
    const panes = new TestPanes([pane()]);
    let foreground: ForegroundProcessIdentity | Error | null = {
      pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
    };
    const inspectForeground = vi.fn(async () => {
      if (foreground instanceof Error) throw foreground;
      return foreground;
    });
    const runtime = new AgentRuntime({
      adapters: [adapter('pi')],
      panes,
      process: { inspectForeground },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'run-probe',
    });
    runtimes.push(runtime);
    await runtime.start();
    const client = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: candidate(),
    });

    foreground = new Error('temporary ps failure');
    panes.emit([pane()]);
    await vi.waitFor(() => expect(inspectForeground).toHaveBeenCalledTimes(2));
    expect(client.signal.aborted).toBe(false);
    expect(runtime.runs.status(client.run)).toBe('current');

    foreground = null;
    panes.emit([pane()]);
    await vi.waitFor(() => expect(inspectForeground).toHaveBeenCalledTimes(3));
    expect(client.signal.aborted).toBe(false);
    expect(runtime.runs.status(client.run)).toBe('current');

    foreground = { pid: 202, startedAt: 2_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi' };
    panes.emit([{ ...pane(), foregroundPid: 202 }]);
    await vi.waitFor(() => expect(client.signal.aborted).toBe(true));
    expect(runtime.runs.status(client.run)).toBe('revoked');
  });

  it('isolates one adapter activation failure without disabling another adapter', async () => {
    const broken = { ...adapter('broken'), activate: vi.fn(async () => { throw new Error('boom'); }) };
    const healthy = adapter('healthy', { inbox: { apiVersion: 1 } });
    const panes = new TestPanes([pane('healthy')]);
    const runtime = new AgentRuntime({
      adapters: [broken, healthy],
      panes,
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/healthy',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'healthy-run',
      adapterFactories: {
        healthy: () => ({
          inbox: true,
          start: () => { throw new Error('inbox boom'); },
        }),
      },
    });
    runtimes.push(runtime);
    await runtime.start();
    expect(runtime.health()).toEqual(expect.arrayContaining([
      expect.objectContaining({ adapterId: 'broken', availability: 'unavailable', message: 'boom' }),
      expect.objectContaining({ adapterId: 'healthy', availability: 'ready' }),
      expect.objectContaining({
        adapterId: 'healthy', capability: 'inbox', availability: 'unavailable', message: 'inbox boom',
      }),
    ]));
    await expect(runtime.runControlFor('healthy').attach(candidate())).resolves.toMatchObject({
      ref: { agentId: 'healthy', runId: 'healthy-run' },
    });
    await expect(runtime.runControlFor('broken').attach(candidate()))
      .rejects.toMatchObject({ code: 'runtime-unavailable' });
  });

  it('mounts the CodeBuddy capabilities it declares, experimental flag included', async () => {
    // The frontend keys the 对话 lens and the approval card off exactly this: a declared capability is only
    // usable once the Runtime has mounted its adapter, and the experimental flag is what marks it as such
    // there. Interaction is mounted only when the pane control is supplied, so the test supplies it.
    const runtime = createBuiltinAgentRuntime({
      panes: new TestPanes([pane()]),
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/usr/local/bin/node',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'codebuddy-run',
      codebuddyInteractionControl: { capturePlain: async () => '', sendChoice: async () => {} },
    });
    runtimes.push(runtime);
    expect(runtime.capabilities().find((value) => value.id === 'codebuddy')).toMatchObject({
      iconId: 'codebuddy',
      capabilities: {
        inbox: true, conversation: true, interaction: true, subscriptionUsage: false,
      },
      capabilityMetadata: { conversation: { experimental: true } },
    });
  });

  it('wires proven Pi Inbox and Conversation capabilities without an external plugin loader', async () => {
    const panes = new TestPanes([pane()]);
    const runtime = createBuiltinAgentRuntime({
      panes,
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'pi-run',
      newBridgeConnectionId: () => 'pi-connection',
    });
    runtimes.push(runtime);
    expect(runtime.capabilities().find((value) => value.id === 'pi')).toMatchObject({
      iconId: 'pi',
      capabilities: {
        inbox: true, conversation: true, conversationContext: true,
        interaction: false, subscriptionUsage: false,
      },
      capabilityMetadata: { conversation: { experimental: true } },
    });
    expect(runtime.capabilities().some((value) => (
      Object.hasOwn(value.capabilities, 'conversationQueue')
    ))).toBe(false);
    expect(runtime.capabilities().find((value) => value.id === 'claude')).toMatchObject({
      capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: true },
    });
    await runtime.start();
    const client = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: candidate({ implementationVersion: 7 }),
    });
    client.channel('conversation').handle('context', async () => ({
      activity: 'working', usedTokens: 64_000, totalTokens: 128_000, cwd: '/work/project',
    }));
    await client.channel('inbox').setSnapshot({ availability: 'ready' });
    await vi.waitFor(() => expect(runtime.inbox.read().availability.pi).toEqual({ availability: 'ready' }));
    const lease = runtime.runs.resolve({
      agentId: 'pi', paneId: '%1', runId: 'pi-run', sessionId: 'session-1',
    });
    expect(lease).not.toBeNull();
    await expect(runtime.conversationControls?.read(lease!)).resolves.toMatchObject({
      context: {
        activity: 'working', usedTokens: 64_000, totalTokens: 128_000, cwd: '/work/project',
      },
    });
    client.close();
  });

  it('does not advertise an invalid Subscription Usage binding', () => {
    const declared = adapter('usage-agent');
    declared.capabilities.subscriptionUsage = { apiVersion: 1 };
    const runtime = new AgentRuntime({
      adapters: [declared], panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: {
        'usage-agent': () => ({ subscriptionUsage: { apiVersion: 1 } as never }),
      },
    });
    runtimes.push(runtime);
    expect(runtime.capabilities()[0]?.capabilities.subscriptionUsage).toBe(false);
    expect(runtime.health()).toContainEqual(expect.objectContaining({
      adapterId: 'usage-agent', capability: 'subscriptionUsage', availability: 'unavailable',
    }));
  });

  it('does not advertise an invalid Conversation Permission binding', () => {
    const declared = adapter('permission-agent');
    declared.capabilities.conversationPermission = { apiVersion: 1 };
    const runtime = new AgentRuntime({
      adapters: [declared], panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: {
        'permission-agent': () => ({ conversationPermission: { apiVersion: 1 } as never }),
      },
    });
    runtimes.push(runtime);
    expect(runtime.capabilities()[0]?.capabilities.conversationPermission).toBe(false);
    expect(runtime.health()).toContainEqual(expect.objectContaining({
      adapterId: 'permission-agent', capability: 'conversationPermission', availability: 'unavailable',
    }));
  });

  it('publishes a read-only Session Control binding without reporting it unavailable', async () => {
    const declared = adapter('read-only-agent', { sessionControl: { apiVersion: 1 } });
    const runtime = new AgentRuntime({
      adapters: [declared], panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(), authToken: AUTH_TOKEN,
      adapterFactories: {
        'read-only-agent': () => ({
          sessionControl: {
            apiVersion: 1,
            readModelControl: async () => ({
              models: [{ id: 'model', label: 'Model', efforts: [] }],
              selected: { model: 'model', effort: null },
            }),
          },
        }),
      },
    });
    runtimes.push(runtime);
    expect(runtime.capabilities()[0]?.capabilities.sessionControl).toBe(true);
    expect(runtime.health()).not.toContainEqual(expect.objectContaining({
      adapterId: 'read-only-agent', capability: 'sessionControl', availability: 'unavailable',
    }));
    await expect(runtime.sessionControl?.readModelControl({
      ref: { agentId: 'read-only-agent', paneId: '%1', runId: 'run-1' },
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ canUpdate: false, selected: { model: 'model' } });
  });

  it('statically wires Claude and managed Codex Inbox sources when native dependencies exist', () => {
    const panes = new TestPanes([]);
    const stateDirectory = directory();
    const claudeEvents = {
      getStates: vi.fn(async () => ({})),
      paneSession: vi.fn(() => null),
    };
    const codexApp = {
      discover: vi.fn(async () => ({ managed: false, threadId: null })),
      inboxStates: vi.fn(async () => ({})),
      observeConversation: vi.fn(),
      observeInteractions: vi.fn(),
      decide: vi.fn(),
      answerInput: vi.fn(),
      send: vi.fn(),
      interrupt: vi.fn(),
    };
    const runtime = createBuiltinAgentRuntime({
      panes,
      process: {
        inspectForeground: async () => null,
        inspectForegroundFresh: async () => null,
        inspectForegroundGroupFresh: async () => [],
        inspectProcessGenerationFresh: async () => 'unknown',
      },
      stateDirectory,
      authToken: AUTH_TOKEN,
      claudeEvents,
      codexApp: codexApp as unknown as NonNullable<Parameters<typeof createBuiltinAgentRuntime>[0]['codexApp']>,
      codexRestartReceipts: new CodexRestartReceiptStore(
        path.join(stateDirectory, 'codex-restart-receipts.json'),
      ),
      codexRestartCommands: {
        paneEpoch: async () => 'tmux-epoch',
        runPaneCommand: async () => {},
        terminate: () => true,
      },
    });
    runtimes.push(runtime);
    expect(runtime.capabilities()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'claude', capabilities: expect.objectContaining({
          inbox: true, conversation: true, conversationRestart: false, interaction: false,
          sessionControl: false, subscriptionUsage: true,
        }), capabilityMetadata: { conversation: { experimental: true }, terminalLaunch: {command:'claude', legacyCommand:'claude --continue'} },
      }),
      expect.objectContaining({
        id: 'codex', capabilities: expect.objectContaining({
          inbox: true, conversation: true, conversationRestart: true, interaction: true,
          sessionControl: false, subscriptionUsage: true,
        }), capabilityMetadata: { conversation: { experimental: false }, terminalLaunch: {command:'handmux codex', preferred:true} },
      }),
    ]));
    expect(runtime.capabilities().filter((item) => item.id !== 'codex')
      .every((item) => !item.capabilities.conversationRestart)).toBe(true);
  });

  it.each(['new pane', 'new tmux epoch'])('retires a restart fence through native polling after manual recovery in a %s', async (migration) => {
    const stateDirectory = directory();
    const home = stateDirectory;
    const sessionId = '12345678-1234-1234-1234-123456789abc';
    const paneId = migration === 'new pane' ? '%2' : '%1';
    const currentPane = { ...pane('codex'), paneId, foregroundPid: 40 };
    const socket = `${home}/.handmux/codex-app/${paneId.slice(1)}.sock`;
    const tui = {
      pid: 40, ppid: 50, startedAt: 400, tty: currentPane.tty!, executable: '/usr/local/bin/codex',
      commandLine: `/usr/local/bin/codex --remote unix://${socket} resume ${sessionId}`,
    };
    const group = [tui, {
      pid: 50, ppid: 2, startedAt: 500, tty: currentPane.tty!, executable: '/usr/local/bin/node',
      commandLine: '/usr/local/lib/node_modules/handmux/bin/handmux.js codex',
    }, {
      pid: 51, ppid: 50, startedAt: 501, tty: currentPane.tty!, executable: '/usr/local/bin/codex',
      commandLine: `/usr/local/bin/codex app-server --listen unix://${socket}`,
    }];
    const receipts = new CodexRestartReceiptStore(path.join(stateDirectory, 'restart.json'));
    const saved = receipts.prepare({
      pane: { paneId: '%1', sessionName: 'main', windowId: '@1', tty: currentPane.tty!, tmuxEpoch: 'old-epoch' },
      process: {
        tui: { pid: 10, ppid: 20, startedAt: 100, tty: currentPane.tty!, executable: '/usr/local/bin/codex' },
        wrapper: { pid: 20, ppid: 2, startedAt: 200, tty: currentPane.tty!, executable: '/usr/local/bin/node' },
        appServer: { pid: 21, ppid: 20, startedAt: 201, tty: currentPane.tty!, executable: '/usr/local/bin/codex' },
      },
      sessionId, previousRunId: 'old-run',
    });
    receipts.transition(saved.operationId, 'prepared', 'resuming');
    let oldStatus: 'unknown' | 'exited' = 'unknown';
    let failProbe = true;
    const probed: number[] = [];
    const dispatched: string[] = [];
    const mutations: string[] = [];
    const codexApp = {
      discover: async () => ({ managed: true, threadId: sessionId }),
      observeConversation: vi.fn(), observeInteractions: vi.fn(), decide: vi.fn(), answerInput: vi.fn(),
      inboxStates: async () => ({ [paneId]: { kind: 'working', threadId: sessionId } }),
      status: async () => ({ managed: true, status: { type: 'idle' } }),
      dispatchPrompt: async (_paneId: string, _sessionId: string, text: string) => {
        dispatched.push(text);
        return { status: 'accepted' };
      },
    };
    const runtime = createBuiltinAgentRuntime({
      home, panes: new TestPanes([currentPane]), stateDirectory, authToken: AUTH_TOKEN,
      process: {
        inspectForeground: async () => tui,
        inspectForegroundFresh: async () => tui,
        inspectForegroundGroupFresh: async () => group,
        inspectProcessGenerationFresh: async (identity) => {
          probed.push(identity.pid);
          if (failProbe) throw new Error('process inspection unavailable');
          return oldStatus;
        },
      },
      conversationRestartReceipts: receipts, codexRestartReceipts: receipts,
      codexApp: codexApp as unknown as NonNullable<Parameters<typeof createBuiltinAgentRuntime>[0]['codexApp']>,
      codexRestartCommands: {
        paneEpoch: async () => migration === 'new pane' ? 'old-epoch' : 'new-epoch',
        runPaneCommand: async () => { mutations.push('command'); },
        terminate: () => { mutations.push('terminate'); return true; },
      },
    });
    runtimes.push(runtime);
    await runtime.start();
    await vi.waitFor(() => expect(runtime.activeRuns()[0]?.sessionId).toBe(sessionId));
    const run = runtime.runs.resolve(runtime.activeRuns()[0]!)!;
    expect(await runtime.conversation!.send(run, {
      clientRequestId: 'manual-resume', text: 'continue', delivery: 'prompt',
    })).toMatchObject({ status: 'queued' });
    expect(receipts.isPending('codex', sessionId)).toBe(true);
    expect(dispatched).toEqual([]);
    await vi.waitFor(() => expect(probed).toContain(10), { timeout: 2_000 });
    expect(runtime.inbox.read().availability.codex?.availability).toBe('ready');
    expect(runtime.inbox.read().records).toEqual(expect.arrayContaining([
      expect.objectContaining({ run: expect.objectContaining({ paneId, sessionId }), state: 'working' }),
    ]));
    failProbe = false;
    oldStatus = 'exited';
    await vi.waitFor(() => expect(receipts.isPending('codex', sessionId)).toBe(false), { timeout: 2_000 });
    await vi.waitFor(() => expect(dispatched).toEqual(['continue']), { timeout: 2_000 });
    expect(new CodexRestartReceiptStore(path.join(stateDirectory, 'restart.json')).get(saved.operationId)?.phase).toBe('ready');
    expect(probed).toEqual(expect.arrayContaining([10, 20, 21]));
    expect(mutations).toEqual([]);
  });

  it.each([true, false])('projects managed Codex native Inbox transitions while Claude waits for its Bridge Connector (subscribed=%s)', async subscribed => {
    const panes = new TestPanes([
      pane('claude'),
      {
        ...pane('codex'), paneId: '%2', windowId: '@2', tty: '/dev/ttys002', foregroundPid: 202,
      },
    ]);
    const list = vi.spyOn(panes, 'list');
    let codexKind: 'working' | 'done' = 'working';
    const claudeEvents = {
      paneSession: vi.fn(() => ({
        sessionId: 'claude-session', transcriptPath: null, agent: 'claude',
      })),
    };
    let managed = false;
    let wake!: () => void;
    let changed!: () => void;
    const codexApp = {
      start(listener: () => void, observer: { inboxChanged(): void }) {
        wake = listener;
        changed = observer.inboxChanged;
      },
      inboxSubscribed: () => subscribed,
      close: vi.fn(),
      hasSocketCandidate: () => managed,
      discover: vi.fn(async () => ({ managed: true, threadId: 'codex-thread' })),
      inboxStates: vi.fn(async () => ({
        '%2': { kind: codexKind, msg: codexKind, ts: codexKind === 'working' ? 10 : 20, threadId: 'codex-thread' },
      })),
      observeConversation: vi.fn(),
      observeInteractions: vi.fn(),
      decide: vi.fn(),
      answerInput: vi.fn(),
      send: vi.fn(),
      interrupt: vi.fn(),
    };
    let run = 0;
    const runtime = createBuiltinAgentRuntime({
      panes,
      process: { inspectForeground: async (value) => ({
        pid: value.paneId === '%1' ? 101 : 202,
        startedAt: value.paneId === '%1' ? 1_000 : 2_000,
        ...(value.tty === undefined ? {} : { tty: value.tty }),
        executable: value.paneId === '%1' ? '/opt/claude/bin/claude' : '/opt/codex/bin/codex',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => `native-run-${++run}`,
      claudeEvents,
      codexApp: codexApp as unknown as NonNullable<Parameters<typeof createBuiltinAgentRuntime>[0]['codexApp']>,
    });
    runtimes.push(runtime);
    await runtime.start();
    await new Promise(resolve => setTimeout(resolve, 550));
    expect(codexApp.inboxStates).not.toHaveBeenCalled();
    managed = true;
    wake();
    await vi.waitFor(() => expect(runtime.inbox.read().records).toEqual(expect.arrayContaining([
      expect.objectContaining({ run: expect.objectContaining({ agentId: 'codex', sessionId: 'codex-thread' }), state: 'working' }),
    ])), { timeout: 2_000 });
    expect(runtime.activeRuns()).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: 'codex', paneId: '%2', sessionId: 'codex-thread' }),
    ]));
    expect(runtime.activeRuns()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: 'claude' }),
    ]));
    expect(run).toBe(1);

    const reads = list.mock.calls.length;
    if (subscribed) {
      const baseline = codexApp.inboxStates.mock.calls.length;
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(codexApp.inboxStates).toHaveBeenCalledTimes(baseline);
    }
    codexKind = 'done';
    if (subscribed) changed();
    await vi.waitFor(() => expect(runtime.inbox.read().terminalNotifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: 'codex', state: 'done' }),
    ])), { timeout: 2_000 });
    expect(list).toHaveBeenCalledTimes(reads);
    expect(codexApp.inboxStates).toHaveBeenLastCalledWith([expect.objectContaining({ id: '%2' })]);
    managed = false;
    wake();
    await vi.waitFor(() => expect(runtime.inbox.read().records).toEqual([]));
    await runtime.close();
    expect(codexApp.close).toHaveBeenCalledOnce();
  });

  it('replaces a Pi run once for an idempotent native session generation', async () => {
    const panes = new TestPanes([pane()]);
    let run = 0;
    const runtime = new AgentRuntime({
      adapters: [adapter('pi')],
      panes,
      process: { inspectForeground: async () => ({
        pid: 101, startedAt: 1_000, tty: '/dev/ttys001', executable: '/opt/pi/bin/pi',
      }) },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => `run-${++run}`,
    });
    runtimes.push(runtime);
    await runtime.start();
    const first = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: candidate(),
    });
    const firstLease = runtime.runs.resolve(first.run)!;
    const replacementCandidate = candidate({ sessionId: 'session-2' });
    const second = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: replacementCandidate,
      generation: { id: 'pi-generation-2', replace: true },
    });
    expect(second.run.runId).toBe('run-2');
    expect(firstLease.signal.reason).toBe('session_replaced');

    const retry = await connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: replacementCandidate,
      generation: { id: 'pi-generation-2', replace: true },
    });
    expect(retry.run.runId).toBe('run-2');
    await vi.waitFor(() => expect(second.signal.aborted).toBe(true));
    const thirdCandidate = candidate({ sessionId: 'session-3' });
    const parallel = await Promise.all([1, 2].map(() => connectBridgeTransport({
      socketPath: runtime.socketPath,
      authToken: AUTH_TOKEN,
      adapterId: 'pi',
      candidate: thirdCandidate,
      generation: { id: 'pi-generation-3', replace: true },
    })));
    expect(parallel.map((connection) => connection.run.runId)).toEqual(['run-3', 'run-3']);
    expect(run).toBe(3);
    parallel.forEach((connection) => connection.close());
    retry.close();
  });
});

describe('per-pane process evidence', () => {
  // The evidence a verifier receives is assembled per pane by the Runtime, so a new probe method is only
  // usable by adapters once it is forwarded there. This asserts the forwarding, not just the probe itself.
  it('forwards the foreground group to a verifier that asks for it', async () => {
    const observed: string[] = [];
    const probe: AgentAdapter = {
      adapterApiVersion: 1,
      id: 'probe',
      label: 'Probe',
      process: {
        commands: ['probe'],
        ambiguousCommands: ['node'],
        verify: async (current, context) => {
          const group = await context.inspectForegroundGroup?.(current) ?? [];
          observed.push(...group.map((entry) => entry.commandLine ?? ''));
          return group.some((entry) => (entry.commandLine ?? '').endsWith('/probe-agent'));
        },
      },
      capabilities: {},
    };
    const runtime = new AgentRuntime({
      adapters: [probe],
      panes: new TestPanes([]),
      process: {
        inspectForeground: async () => null,
        inspectForegroundGroup: async () => [{ pid: 500, commandLine: 'node /opt/bin/probe-agent' }],
      },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
    });
    runtimes.push(runtime);

    await expect(runtime.identifyPanes([pane('node')])).resolves.toEqual({ '%1': 'probe' });
    expect(observed).toEqual(['node /opt/bin/probe-agent']);
  });

  it('degrades a group-only verifier to unknown when the host cannot supply the group', async () => {
    const probe: AgentAdapter = {
      adapterApiVersion: 1,
      id: 'probe',
      label: 'Probe',
      process: {
        commands: ['probe'],
        ambiguousCommands: ['node'],
        verify: async (current, context) => {
          if (!context.inspectForegroundGroup) throw new Error('foreground group is unavailable');
          return false;
        },
      },
      capabilities: {},
    };
    const runtime = new AgentRuntime({
      adapters: [probe],
      panes: new TestPanes([]),
      process: { inspectForeground: async () => null },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
    });
    runtimes.push(runtime);

    // An inconclusive probe must omit the pane (preserving the last confirmed owner), never revoke it.
    await expect(runtime.identifyPanes([pane('node')])).resolves.toEqual({});
  });

  // CodeBuddy's shape: the Agent is not the foreground leaf, so a verifier hands back the process it proved.
  // Everything downstream must then track that process, not the leaf that keeps moving under it.
  // A lease already carries its process generation, so rechecking it every tick must not re-probe the pane:
  // that probe (a `ps -t` plus the lsof for an executable) is the expensive half of reconciliation.
  it("attaches from the hook's process anchor without scanning the pane's process group", async () => {
    // A hook-supplied candidate already names the process that owns the pane. While that generation is alive on
    // the pane's own tty, the group scan must not be consulted: it looks for the pane's FOREGROUND owner, which
    // during a tool call is the tool, so the scan refuses an Agent that is plainly still there and the run gets
    // revoked and recreated — an Agent row blinking in and out of the roster.
    const agentPane: LivePane = { ...pane('node'), tty: '/dev/ttys001' };
    const panes = new TestPanes([agentPane]);
    const inspectForegroundGroup = vi.fn(async () => { throw new Error('the group must not be scanned'); });
    const inspectProcess = vi.fn(async (pid: number) => ({ pid, startedAt: 5_000, tty: '/dev/ttys001' }));
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('probe'),
        process: {
          commands: ['probe'], ambiguousCommands: ['node'], runtimeAttach: true,
          verify: async () => false, // the slow path would refuse this candidate
        },
      }],
      panes,
      process: { inspectForeground: async () => null, inspectForegroundGroup, inspectProcess },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'anchor-attach-run',
    });
    runtimes.push(runtime);
    await runtime.start();

    const lease = await runtime.runControlFor('probe').attach(candidate({
      paneId: '%1', attachmentId: 'hook-attachment', sessionId: 'hook-session',
      process: { pid: 4_001, startedAt: 5_000, tty: '/dev/ttys001' },
    }));

    expect(lease.ref.paneId).toBe('%1');
    expect(inspectProcess).toHaveBeenCalledWith(4_001);
    expect(inspectForegroundGroup).not.toHaveBeenCalled();
  });

  it('revalidates an existing lease from its anchor without re-probing the pane', async () => {
    const agentPane: LivePane = { ...pane('node') };
    delete agentPane.foregroundPid;
    const panes = new TestPanes([agentPane]);
    type Foreground = { pid: number; startedAt: number; tty: string; commandLine: string };
    const inspectForeground = vi.fn(
      async (): Promise<Foreground | null> => ({
        pid: 400, startedAt: 1_000, tty: '/dev/ttys001', commandLine: 'node /opt/bin/probe',
      }),
    );
    const inspectProcess = vi.fn(
      async (pid: number): Promise<{ pid: number; startedAt: number } | null> => ({ pid, startedAt: 1_000 }),
    );
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('probe'),
        process: {
          commands: ['probe'], ambiguousCommands: ['node'], runtimeAttach: true,
          verify: async (current, context) => {
            const foreground = await context.inspectForeground(current);
            return foreground?.commandLine === 'node /opt/bin/probe' ? foreground : false;
          },
        },
      }],
      panes,
      process: { inspectForeground, inspectProcess },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => 'anchor-run-1',
    });
    runtimes.push(runtime);
    await runtime.start();
    expect(runtime.activeRuns()).toHaveLength(1);
    const probesAfterAttach = inspectForeground.mock.calls.length;

    // Steady state: the anchor still matches, so the pane is not probed again and the lease holds.
    panes.emit([{ ...agentPane }]);
    await vi.waitFor(() => expect(inspectProcess.mock.calls.length).toBeGreaterThan(0));
    expect(runtime.activeRuns()).toHaveLength(1);
    expect(inspectForeground.mock.calls.length).toBe(probesAfterAttach);

    // The anchor can no longer be confirmed, so the full verification runs — and finds the Agent gone.
    inspectProcess.mockResolvedValue(null);
    inspectForeground.mockResolvedValue(null);
    panes.emit([{ ...agentPane }]);
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([]));
    expect(inspectForeground.mock.calls.length).toBeGreaterThan(probesAfterAttach);
  });

  it('anchors the run lease on the process a verifier names instead of the leaf', async () => {
    const agentPane: LivePane = { ...pane('node') };
    delete agentPane.foregroundPid;
    const panes = new TestPanes([agentPane]);
    const inspectForeground = vi.fn(async () => ({
      pid: 401, startedAt: 1_001, tty: '/dev/ttys001', commandLine: 'npm list',
    }));
    const inspectForegroundGroup = vi.fn(async () => [
      {
        pid: 400, ppid: 90, startedAt: 1_000, tty: '/dev/ttys001',
        commandLine: 'node /usr/local/bin/codebuddy',
      },
      { pid: 401, ppid: 400, startedAt: 1_001, tty: '/dev/ttys001', commandLine: 'npm list' },
    ]);
    let run = 0;
    const runtime = new AgentRuntime({
      adapters: [{
        ...adapter('codebuddy'),
        process: {
          commands: ['codebuddy'], ambiguousCommands: ['node'], runtimeAttach: true,
          verify: async (current, context) => {
            const group = await context.inspectForegroundGroup?.(current) ?? [];
            return group.find((entry) => (entry.commandLine ?? '').endsWith('/codebuddy')) ?? false;
          },
        },
      }],
      panes,
      process: { inspectForeground, inspectForegroundGroup },
      stateDirectory: directory(),
      authToken: AUTH_TOKEN,
      newRunId: () => `anchor-run-${++run}`,
    });
    runtimes.push(runtime);
    await runtime.start();

    expect(runtime.activeRuns()).toEqual([
      { agentId: 'codebuddy', paneId: '%1', runId: 'anchor-run-1' },
    ]);

    // The leaf is a different process on every probe; the named anchor is stable, so the lease must not churn.
    const lease = runtime.runs.currentForPane('%1')!;
    panes.emit([agentPane]);
    await vi.waitFor(() => expect(inspectForegroundGroup.mock.calls.length).toBeGreaterThan(1));
    expect(runtime.activeRuns()[0]?.runId).toBe('anchor-run-1');
    expect(run).toBe(1);
    expect(lease.signal.aborted).toBe(false);

    // The Agent really exiting still revokes: the pane falls back to a shell and nothing claims it.
    panes.emit([{ ...agentPane, currentCommand: 'zsh' }]);
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([]));
    expect(lease.signal.aborted).toBe(true);
  });
});

it('publishes cliLaunch only when the canonical declaration and valid binding intersect',()=>{
 const declared=adapter('launch-agent',{cliLaunch:{apiVersion:1}});
 const unavailable=adapter('unsupported-agent');
 const invalid=adapter('invalid-launch',{cliLaunch:{apiVersion:1}});
 const prepare=async()=>({executable:'/runner',args:[]});
 const runtime=new AgentRuntime({adapters:[declared,unavailable,invalid],panes:new TestPanes([]),process:{inspectForeground:async()=>null},stateDirectory:directory(),authToken:AUTH_TOKEN,
  adapterFactories:{'launch-agent':()=>({cliLaunch:{apiVersion:1,prepare}}),'unsupported-agent':()=>({cliLaunch:{apiVersion:1,prepare}}),'invalid-launch':()=>({cliLaunch:{apiVersion:1} as never})}});
 runtimes.push(runtime);
 expect(runtime.capabilities().map(value=>[value.id,value.capabilities.cliLaunch])).toEqual([['launch-agent',true],['unsupported-agent',false],['invalid-launch',false]]);
 expect(runtime.cliLaunchFor('launch-agent')).toBeTruthy();expect(runtime.cliLaunchFor('unsupported-agent')).toBeNull();expect(runtime.cliLaunchFor('missing')).toBeNull();
});

it.each([true,false])('retries a failed metadata handoff on at most two verified snapshots (recovers=%s)',async recovers=>{
  const target=pane('test');
  const panes=new TestPanes([target]);
  const inspectForeground=vi.fn(async()=>candidate().process);
  const save=vi.fn(async():Promise<void>=>{if(!recovers)throw new Error('unavailable')});
  save.mockRejectedValueOnce(new Error('transient'));
  const runtime=new AgentRuntime({
    adapters:[{...adapter('test'),process:{commands:['test'],runtimeAttach:true}}],
    panes,process:{inspectForeground},stateDirectory:directory(),authToken:AUTH_TOKEN,onSessionAssociated:save,
  });
  runtimes.push(runtime);
  await runtime.start();
  const lease=runtime.runs.currentForPane('%1')!;
  await runtime.runControlFor('test').associateSession(lease,'thread');
  expect(save).toHaveBeenCalledOnce();
  for(let i=0;i<4;i++){
    const before=inspectForeground.mock.calls.length;
    panes.emit([target]);
    await vi.waitFor(()=>expect(inspectForeground.mock.calls.length).toBeGreaterThan(before));
  }
  expect(save).toHaveBeenCalledTimes(recovers?2:3);
});

it('publishes only the public preset and routes native history through a new adapter declaration', async () => {
  const preset = {command: 'future chat', privateField: 'private'};
  const read = vi.fn(async () => [{sessionId:'id1', cwd:'/dev', title:'t', updatedAt:1}]);
  const agent = adapter('future', {terminalLaunch: {apiVersion:1, preset,
    history:{keys:['FUTURE_HOME'], resumeArg:'--restore', read}}});
  const basic = adapter('basic', {terminalLaunch: {apiVersion:1, preset:{command:'basic'}}});
  const runtime = new AgentRuntime({
    adapters:[agent,basic,adapter('no-launch')], panes:new TestPanes([]),
    process:{inspectForeground:async()=>null}, stateDirectory:directory(), authToken:AUTH_TOKEN,
  });
  runtimes.push(runtime);
  expect(runtime.capabilities().map(item => item.capabilityMetadata)).toEqual([
    {terminalLaunch:{command:'future chat'}}, {terminalLaunch:{command:'basic'}}, undefined,
  ]);
  const environment = vi.fn(async () => ({FUTURE_HOME:'/dev'}));
  const history = builtinHistory({ adapters:runtime.adapters, active:()=>[], bound:()=>[], environment });
  expect(history.supports('future')).toBe(true);
  expect(history.supports('basic')).toBe(false);
  expect(history.supports('no-launch')).toBe(false);
  const launch = await history.terminal({agentId:'future',sessionId:'id1'},'/dev',{tmuxSession:'$1'},new AbortController().signal);
  expect(environment).toHaveBeenCalledWith(['HOME','PATH','FUTURE_HOME'],{tmuxSession:'$1',signal:expect.any(AbortSignal)});
  expect(read).toHaveBeenCalledWith(expect.objectContaining({agentId:'future',sessionId:'id1', env:expect.objectContaining({FUTURE_HOME:'/dev'})}));
  expect(launch.command).toBe('future chat --restore id1');
  launch.release();
});
