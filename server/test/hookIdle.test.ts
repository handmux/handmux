import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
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
