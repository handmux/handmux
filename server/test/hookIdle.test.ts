import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalConnectorBridgeClient } from '../connectors/bridgeClient.js';
import { ClaudeHookBridgeConnector } from '../connectors/claude/index.js';
import { CodeBuddyHookBridgeConnector } from '../connectors/codebuddy/index.js';
import { TmuxAgentPaneSource } from '../src/agent-runtime/tmuxRuntime.js';

it('shares the runtime poll across idle hook connectors, refreshing immediately on hook writes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hook-idle-'));
  vi.useFakeTimers();
  const listLivePanes = vi.fn(async () => [{
    id: '%1', cmd: 'node', tty: '/dev/ttys1', session: 'main', window: '@1', windowName: 'shell',
  }]);
  const panes = new TmuxAgentPaneSource({ commands: { listLivePanes }, pollMs: 3000 });
  const unsubscribe = panes.subscribe(() => {});
  const inspectForeground = vi.fn(async () => null);
  const inspectForegroundGroup = vi.fn(async () => []);
  const connectors = [ClaudeHookBridgeConnector, CodeBuddyHookBridgeConnector].map((Connector, index) =>
    new Connector({
      panes, process: { inspectForeground, inspectForegroundGroup },
      socketPath: path.join(root, 'bridge'), credentialFile: path.join(root, 'credential'),
      stateDirectory: path.join(root, 'client' + index), hookStateFile: path.join(root, 'state' + index),
      eventDirectory: path.join(root, 'events' + index),
    }));
  try {
    for (const connector of connectors) connector.start();
    await vi.advanceTimersByTimeAsync(2900);
    expect(listLivePanes).toHaveBeenCalledTimes(1);
    expect(inspectForegroundGroup).toHaveBeenCalledTimes(1);
    await panes.list();
    expect(listLivePanes).toHaveBeenCalledTimes(2);
    listLivePanes.mockRejectedValueOnce(new Error('tmux unavailable'));
    await vi.advanceTimersByTimeAsync(2800);
    expect(listLivePanes).toHaveBeenCalledTimes(3);
    expect(inspectForegroundGroup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(listLivePanes).toHaveBeenCalledTimes(4);
    expect(inspectForegroundGroup).toHaveBeenCalledTimes(2);
    fs.writeFileSync(path.join(root, 'state0'), '{}');
    await vi.advanceTimersByTimeAsync(300);
    expect(listLivePanes).toHaveBeenCalledTimes(5);
    const spool = path.join(root, 'events1');
    fs.mkdirSync(spool);
    fs.writeFileSync(path.join(spool, 'event-1-1.json'), '{}');
    await vi.advanceTimersByTimeAsync(2100);
    expect(listLivePanes).toHaveBeenCalledTimes(6);
    listLivePanes.mockRejectedValueOnce(new Error('no server running'));
    fs.writeFileSync(path.join(spool, 'event-2-1.json'), '{}');
    await vi.advanceTimersByTimeAsync(300);
    expect(listLivePanes).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(2800);
    expect(listLivePanes).toHaveBeenCalledTimes(8);
  } finally {
    unsubscribe();
    await Promise.all(connectors.map(connector => connector.close()));
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('does not add idle timers or per-shell probes to the Runtime heartbeat', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hook-beat-'));
  vi.useFakeTimers();
  const listLivePanes = vi.fn(async () => Array.from({ length: 20 }, (_, i) => ({
    id: '%' + i, cmd: 'zsh', tty: '/dev/ttys' + i, session: 'main', window: '@1', windowName: 'shell',
  })));
  const panes = new TmuxAgentPaneSource({ commands: { listLivePanes }, pollMs: 3000 });
  const inspectForeground = vi.fn(async () => null);
  const inspectForegroundGroup = vi.fn(async () => []);
  const connectors = [ClaudeHookBridgeConnector, CodeBuddyHookBridgeConnector].map((Connector, index) =>
    new Connector({
      panes, process: { inspectForeground, inspectForegroundGroup },
      socketPath: path.join(root, 'bridge'), credentialFile: path.join(root, 'credential'),
      stateDirectory: path.join(root, 'client' + index), hookStateFile: path.join(root, 'state' + index),
      eventDirectory: path.join(root, 'events' + index),
    }));
  // Measure the heartbeat alone. Native watch events can independently wake
  // both connectors during fake time advancement. pathWake.test.ts covers them.
  const watch = vi.spyOn(fs, 'watch').mockImplementation(() => { throw new Error('unavailable'); });
  const stat = vi.spyOn(fs, 'statSync');
  const unsubscribe = panes.subscribe(snapshot => {
    for (const connector of connectors) {
      connector.onDiscovery({ panes: snapshot, candidates: new Map(), unknown: new Set() });
    }
  });
  try {
    const before = vi.getTimerCount();
    for (const connector of connectors) connector.start('runtime');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listLivePanes).toHaveBeenCalledTimes(4);
    expect(inspectForeground).not.toHaveBeenCalled();
    expect(inspectForegroundGroup).not.toHaveBeenCalled();
    expect(stat.mock.calls.filter(([file]) => String(file).startsWith(root))).toHaveLength(16);
    expect(vi.getTimerCount()).toBe(before);
  } finally {
    stat.mockRestore();
    watch.mockRestore();
    unsubscribe();
    await Promise.all(connectors.map(connector => connector.close()));
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('pauses fast Hook checks on a failed tmux observation without dropping a pending ACK', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hook-outage-'));
  const hookStateFile = path.join(root, 'state');
  const eventDirectory = path.join(root, 'events');
  const file = path.join(eventDirectory, 'event-1-100.json');
  const process = { pid: 100, startedAt: 1000, tty: '/dev/ttys1' };
  const row = { sequence: 1, src: 'prompt', process, payload: { session_id: 'test', prompt: 'work' } };
  fs.mkdirSync(eventDirectory);
  fs.writeFileSync(hookStateFile, JSON.stringify({ '%1': { ...row, ts: 10 } }));
  fs.writeFileSync(file, JSON.stringify({
    ...row, version: 1, type: 'event', eventId: 'claude-hook-1', paneId: '%1',
    sessionId: 'test', sourceOccurredAt: 10,
  }));
  vi.useFakeTimers();
  const watch = vi.spyOn(fs, 'watch').mockImplementation(() => { throw new Error('unavailable'); });
  let online = true;
  const panes = new TmuxAgentPaneSource({ pollMs: 3000, commands: {
    async listLivePanes() {
      if (!online) throw new Error('no server running');
      return [{ id: '%1', cmd: 'claude', tty: process.tty, session: 'main', window: '@1', windowName: 'agent' }];
    },
  } });
  const observe = vi.spyOn(panes, 'inboxPanes');
  let acknowledge!: () => void;
  const ack = new Promise<void>(resolve => { acknowledge = resolve; });
  const closed = vi.fn();
  const connector = new ClaudeHookBridgeConnector({
    panes, process: { inspectForeground: async () => process, inspectProcess: async () => process },
    socketPath: path.join(root, 'bridge'), credentialFile: path.join(root, 'credential'),
    stateDirectory: path.join(root, 'client'), hookStateFile, eventDirectory,
    createClient(options) {
      const client = new LocalConnectorBridgeClient(options);
      vi.spyOn(client, 'start').mockImplementation(() => {});
      vi.spyOn(client, 'close').mockImplementation(closed);
      vi.spyOn(client, 'resumePersistedDurable').mockReturnValue(ack);
      return client;
    },
  });
  connector.start('runtime');
  const unsubscribe = panes.subscribe(snapshot => connector.onDiscovery({
    panes: snapshot, candidates: new Map([['%1', process]]), unknown: new Set(),
  }));
  try {
    await vi.advanceTimersByTimeAsync(500);
    expect(observe).toHaveBeenCalledWith(false);
    online = false;
    await vi.advanceTimersByTimeAsync(3000);
    observe.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(observe).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(fs.existsSync(file)).toBe(true);
    online = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(observe).toHaveBeenCalledWith(false);
    acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    expect(fs.existsSync(file)).toBe(false);
  } finally {
    acknowledge();
    unsubscribe();
    await connector.close();
    watch.mockRestore();
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('uses the latest discovery when several rounds arrive before the connector can read', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hook-burst-'));
  const state = path.join(root, 'state');
  fs.writeFileSync(state, '{}');
  const stat = vi.spyOn(fs, 'statSync');
  const connector = new ClaudeHookBridgeConnector({
    socketPath: path.join(root, 'bridge'), credentialFile: path.join(root, 'credential'),
    stateDirectory: path.join(root, 'client'), hookStateFile: state, eventDirectory: path.join(root, 'events'),
    panes: { list: async () => [], subscribe: () => () => {} },
    process: { inspectForeground: async () => null },
  });
  try {
    connector.start('runtime');
    const round = { panes: [], candidates: new Map(), unknown: new Set<string>() };
    connector.onDiscovery(round);
    await new Promise(resolve => setImmediate(resolve));
    stat.mockClear();
    const unavailable = {
      paneId: '%1', sessionName: 'main', windowId: '@1', windowName: 'shell',
      currentCommand: 'node', availability: 'unknown' as const,
    };
    // An older unavailable snapshot would stop before the second revision check.
    for (let i = 0; i < 4; i++) connector.onDiscovery({ ...round, panes: [unavailable] });
    connector.onDiscovery({ ...round, panes: [] });
    await new Promise(resolve => setImmediate(resolve));
    // One revision check on entry and one before applying the durable events.
    expect(stat.mock.calls.filter(([file]) => file === state)).toHaveLength(2);
  } finally {
    stat.mockRestore();
    await connector.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
