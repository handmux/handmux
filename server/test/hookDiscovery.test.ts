import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { expect, it, vi } from 'vitest';
import { ClaudeHookBridgeConnector } from '../connectors/claude/index.js';
import { CodeBuddyHookBridgeConnector } from '../connectors/codebuddy/index.js';
import { createBuiltinAgentRuntime } from '../src/agent-runtime/builtinRuntime.js';
import type { LivePane } from '../src/agent-runtime/adapter.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-obs-'));
  const socketPath = path.join(root, 'bridge.sock');
  const listeners = new Set<(snapshot: readonly LivePane[]) => void>();
  const snapshot: LivePane[] = Array.from({ length: 23 }, (_, i) => ({
    paneId: '%' + i, sessionName: 'main', windowId: '@1', windowName: 'main',
    currentCommand: i === 20 ? '2_1_196' : i === 21 ? 'node' : i === 22 ? 'claude' : 'zsh',
    tty: '/dev/ttys' + i, ...(i === 22 ? { agentIds: ['pi'] } : {}),
  }));
  const panes = {
    list: vi.fn(async () => structuredClone(snapshot)),
    subscribe(listener: (snapshot: readonly LivePane[]) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const process = {
    inspectForeground: vi.fn(async (pane: LivePane) => pane.paneId === '%20'
      ? { pid: 120, startedAt: 1000, tty: '/dev/ttys20', executable: '/home/.local/share/claude/versions/2.1.196' }
      : { pid: 122, startedAt: 1000, tty: '/dev/ttys21', executable: '/usr/bin/npm', commandLine: 'npm list' }),
    inspectForegroundGroup: vi.fn(async (_pane: LivePane) => [
      { pid: 121, startedAt: 1000, tty: '/dev/ttys21', commandLine: 'node /usr/local/bin/codebuddy' },
      { pid: 122, ppid: 121, startedAt: 1000, tty: '/dev/ttys21', commandLine: 'npm list' },
    ]),
    inspectProcess: vi.fn(async (pid: number) => ({ pid, startedAt: 1000 })),
  };
  const options = (id: string) => ({
    panes, process, socketPath,
    credentialFile: path.join(root, 'bridge-credential.json'),
    stateDirectory: path.join(root, 'clients', id),
    hookStateFile: path.join(root, id),
    eventDirectory: path.join(root, 'spool', id),
  });
  const claudeConnector = new ClaudeHookBridgeConnector(options('claude'));
  const codebuddyConnector = new CodeBuddyHookBridgeConnector(options('codebuddy'));
  const runtime = createBuiltinAgentRuntime({
    socketPath, stateDirectory: root, panes, process, claudeConnector, codebuddyConnector,
  });
  const emit = () => { for (const listener of listeners) listener(structuredClone(snapshot)); };
  return {
    root, snapshot, emit, runtime, process, panes, claudeConnector, codebuddyConnector,
    close: async () => { await runtime.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

it('shares verified candidates across both Hook bridges, ignoring shells and unsupported backends', async () => {
  const { runtime, process, snapshot, emit, close } = fixture();
  try {
    await runtime.start();
    await vi.waitFor(() => expect(runtime.activeRuns().map(run => run.agentId).sort()).toEqual(['claude', 'codebuddy']));
    expect(runtime.runs.currentForPane('%21')?.process?.pid).toBe(121);
    expect(process.inspectForeground.mock.calls.map(([pane]) => pane.paneId).sort()).toEqual(['%20', '%21']);
    expect(process.inspectForegroundGroup.mock.calls.map(([pane]) => pane.paneId)).toEqual(['%21']);
    snapshot[21]!.currentCommand = 'npm';
    emit();
    await vi.waitFor(() => expect(process.inspectProcess.mock.calls.length).toBeGreaterThan(2));
    expect(runtime.runs.currentForPane('%21')?.process?.pid).toBe(121);
    snapshot.splice(20);
    emit();
    await vi.waitFor(() => expect(runtime.activeRuns()).toEqual([]));
    expect(process.inspectForegroundGroup).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

function writeHook(root: string, sequence: number, src = 'stop'): string {
  const process = { pid: 121, startedAt: 1000, tty: '/dev/ttys21' };
  const payload = { session_id: 'session', prompt: 'Run', last_assistant_message: 'Done' };
  const row = { agent: 'codebuddy', process, sequence, payload, src };
  fs.writeFileSync(path.join(root, 'temp'), JSON.stringify({ '%21': { ...row, ts: sequence * 10 } }));
  fs.renameSync(path.join(root, 'temp'), path.join(root, 'codebuddy'));
  const directory = path.join(root, 'spool', 'codebuddy');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'event-' + sequence + '-121.json'), JSON.stringify({
    ...row, version: 1, type: 'event', eventId: 'codebuddy-hook-' + sequence, paneId: '%21',
    sessionId: 'session', sourceOccurredAt: sequence * 10,
  }));
  return directory;
}

it('wakes without another roster, drains delayed spool creation and stops observing after shutdown', async () => {
  const { root, runtime, close, panes } = fixture();
  try {
    await runtime.start();
    await vi.waitFor(() => expect(runtime.activeRuns()).toHaveLength(2));
    const dir = writeHook(root, 1, 'prompt');
    writeHook(root, 2);
    await vi.waitFor(() => expect(runtime.inbox.read().terminalNotifications)
      .toEqual([expect.objectContaining({ eventId: 'codebuddy-hook-2' })]));
    await vi.waitFor(() => expect(fs.readdirSync(dir)).toEqual([]));
    await runtime.close();
    panes.list.mockClear();
    writeHook(root, 3);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(panes.list).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toHaveLength(1);
  } finally { await close(); }
});

it('recovers pre-existing files and missed events on the shared heartbeat when watching fails', async () => {
  const { root, runtime, close, emit } = fixture();
  const watcher = vi.spyOn(fs, 'watch').mockImplementation(() => { throw new Error('EMFILE'); });
  try {
    const dir = writeHook(root, 1);
    await runtime.start();
    await vi.waitFor(() => expect(fs.readdirSync(dir)).toHaveLength(0));
    writeHook(root, 2, 'prompt');
    emit();
    await vi.waitFor(() => expect(runtime.inbox.read().records[0]?.state).toBe('working'));
    watcher.mockRestore();
    emit();
    await vi.waitFor(() => expect(fs.readdirSync(dir)).toHaveLength(0));
    writeHook(root, 3);
    await vi.waitFor(() => expect(runtime.inbox.read().terminalNotifications.some(
      record => record.eventId === 'codebuddy-hook-3',
    )).toBe(true));
  } finally { watcher.mockRestore(); await close(); }
});
