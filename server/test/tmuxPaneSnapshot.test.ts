import { execFile } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { createOwnedAgentTmux } from '../src/agent-runtime/ownedTmux.js';
import { TmuxAgentPaneSource } from '../src/agent-runtime/tmuxRuntime.js';
import type { ProjectAgentLaunchIntent } from '../src/projectTask/agentLaunchStore.js';
import type { ProjectTerminalIntent } from '../src/projectTask/terminals.js';
import { createProjectTerminalTmux } from '../src/projectTask/terminalTmux.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import * as commands from '../src/tmux/commands.js';
import { createTmuxPaneSnapshot } from '../src/tmux/paneSnapshot.js';

const execute = vi.hoisted(() => vi.fn<(args: readonly string[]) => string>());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn((_file: string, args: string[], _options: object, done: (error: null, output: string) => void) => done(null, execute(args))),
}));

afterEach(() => {
  commands.paneSnapshot.invalidate();
  execute.mockReset();
  vi.restoreAllMocks();
});

function inventory(args: readonly string[], owner = 'owner') {
  const format = args.at(-1)!;
  const row = (values: Record<string, string>) => format.replace(/#\{q:(\w+)\}/g, (_, key: string) => values[key] ?? '');
  const base = {
    pid: '10', start_time: '100', window_activity: '1712345678', window_panes: '1', session_windows: '1', window_linked: '0', pane_dead: '0',
    HANDMUX_PROJECT_OWNER: owner, HANDMUX_PROJECT_OPERATION: 'operation',
  };
  return [
    row({ ...base, session_name: 'hm-a-operation', session_id: '$1', window_id: '@1', pane_id: '%1', pane_pid: '41',
      HANDMUX_PROJECT_ROLE: 'agent', pane_current_command: 'node', window_name: '窗口\\|一' }),
    row({ ...base, session_name: 'hm-t-operation', session_id: '$2', window_id: '@2', pane_id: '%2', pane_pid: '42',
      HANDMUX_PROJECT_TERMINAL: 'terminal', pane_current_command: 'zsh' }),
  ].join('\n');
}

it('serves both project rosters and Agent discovery from one scan but verifies operations independently', async () => {
  let owner = 'owner';
  execute.mockImplementation(args => inventory(args, owner));
  const source = new TmuxAgentPaneSource({ commands });
  const agents = createOwnedAgentTmux(commands.runTmux, commands.paneSnapshot);
  const terminals = createProjectTerminalTmux(commands.runTmux, undefined, undefined, commands.paneSnapshot);
  const base = { ownerToken: 'owner', operationId: 'operation', phase: 'dispatched' as const, requestId: 'r', cwd: '/tmp' };
  const agent: ProjectAgentLaunchIntent = { ...base, sessionName: 'hm-a-operation', roleId: 'agent', agentId: 'any', roleVersion: 1, instructions: '' };
  const terminal: ProjectTerminalIntent = { ...base, sessionName: 'hm-t-operation', cmd: '', cmdPhase: 'complete',
    terminal: { id: 'terminal', name: 'shell', projectId: 'p', description: '', cwd: '/tmp', version: 1, createdAt: '', updatedAt: '' } };
  const unsubscribe = source.subscribe(() => {});
  try {
    expect(await agents.readMany!([agent], false, true)).toMatchObject([{ kind: 'owned', target: { paneId: '%1' } }]);
    expect(await terminals.readMany([terminal], false, true)).toMatchObject([{ kind: 'owned', target: { paneId: '%2' } }]);
    expect((await source.list('roster'))[0]).toEqual({
      paneId: '%1', sessionName: 'hm-a-operation', windowId: '@1', windowName: '窗口|一', currentCommand: 'node',
    });
    expect(execute).toHaveBeenCalledTimes(1);
    owner = 'replaced';
    expect(await agents.read(agent)).toEqual({ kind: 'mismatch' });
    expect(await terminals.read(terminal)).toEqual({ kind: 'mismatch' });
    await source.list();
    expect(execute).toHaveBeenCalledTimes(4);
    await source.inboxPanes(true);
    expect(await agents.readMany!([agent], false, true)).toEqual([{ kind: 'mismatch' }]);
    expect(execute).toHaveBeenCalledTimes(5);
  } finally { unsubscribe(); }
});

it('shares project activity and timed reads across devices but verifies active requests independently', async () => {
  let owner = 'owner';
  execute.mockImplementation(args => inventory(args, owner));
  const agents = createOwnedAgentTmux(commands.runTmux, commands.paneSnapshot);
  const terminals = createProjectTerminalTmux(commands.runTmux, undefined, undefined, commands.paneSnapshot);
  const base = { ownerToken: 'owner', operationId: 'operation', phase: 'dispatched' as const, requestId: 'r', cwd: '/tmp' };
  const agent: ProjectAgentLaunchIntent = { ...base, sessionName: 'hm-a-operation', roleId: 'agent', agentId: 'any', roleVersion: 1, instructions: '' };
  const terminal: ProjectTerminalIntent = { ...base, sessionName: 'hm-t-operation', cmd: '', cmdPhase: 'complete',
    terminal: { id: 'terminal', name: 'shell', projectId: 'p', description: '', cwd: '/tmp', version: 1, createdAt: '', updatedAt: '' } };
  const display = () => Promise.all([agents.readMany!([agent], true, true), terminals.readMany([terminal], true, true)]);
  for (const device of await Promise.all([display(), display()])) {
    expect(device).toMatchObject([[{ kind: 'owned', activityAt: 1712345678000 }], [{ kind: 'owned', activityAt: 1712345678000 }]]);
  }
  await display();
  expect(execute).toHaveBeenCalledTimes(1);
  owner = 'replaced';
  expect(await agents.readMany!([agent], false, true)).toMatchObject([{ kind: 'owned' }]);
  expect(await terminals.readMany([terminal], false, true)).toMatchObject([{ kind: 'owned' }]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(await agents.read(agent)).toEqual({ kind: 'mismatch' });
  expect(await terminals.read(terminal)).toEqual({ kind: 'mismatch' });
  expect(execute).toHaveBeenCalledTimes(3);
});

it('expires with a monotonic clock, invalidates on structural changes and checks every reader', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  execute.mockImplementation(args => args.includes('list-panes') ? inventory(args) : '');
  const { rows } = commands.paneSnapshot;
  const [first, second] = await Promise.all([rows(['pane_id']), rows(['pane_id'])]);
  first[0]![0] = 'edited';
  expect(second[0]![0]).toBe('%1');
  expect(execute).toHaveBeenCalledTimes(1);
  await expect(withRequestAuthority(() => { throw Error('revoked'); }, () => rows(['pane_id']))).rejects.toThrow('revoked');
  await commands.runTmux(['send-keys', '-t', '%1', 'Enter']);
  await rows(['pane_id']);
  expect(execute).toHaveBeenCalledTimes(2);
  await commands.runTmux(['rename-window', '-t', '@1', 'new']);
  await rows(['pane_id']);
  expect(execute).toHaveBeenCalledTimes(4);
  clock.mockReturnValue(2_900);
  await rows(['pane_id']);
  expect(execute).toHaveBeenCalledTimes(4);
  clock.mockReturnValue(3_001);
  await rows(['pane_id']);
  expect(execute).toHaveBeenCalledTimes(5);
});

it('does not retain a malformed or failed read or let an old failure evict a newer snapshot', async () => {
  let fail!: (reason: Error) => void;
  const run = vi.fn(async (args: string[]) => inventory(args))
    .mockImplementationOnce(() => new Promise<string>((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce('bad');
  const snapshot = createTmuxPaneSnapshot(run);
  const first = snapshot.rows(['pane_id']);
  snapshot.invalidate();
  await expect(snapshot.rows(['pane_id'])).rejects.toThrow('invalid pane snapshot format');
  expect(await snapshot.rows(['pane_id'])).toEqual([['%1'], ['%2']]);
  fail(new Error('offline'));
  await expect(first).rejects.toThrow('offline');
  expect(await snapshot.rows(['pane_id'])).toEqual([['%1'], ['%2']]);
  expect(run).toHaveBeenCalledTimes(3);
});

it('bounds only the shared child and retries after all waiting readers receive its timeout', async () => {
  execute.mockImplementationOnce(() => { throw new Error('timed out'); }).mockImplementation(args => inventory(args));
  const first = commands.listLivePanes('roster');
  const second = commands.paneSnapshot.rows(['pane_id']);
  await expect(first).rejects.toThrow('timed out');
  await expect(second).rejects.toThrow('timed out');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execFile).toHaveBeenLastCalledWith('tmux', expect.any(Array), expect.objectContaining({
    timeout: 2500, killSignal: 'SIGKILL',
  }), expect.any(Function));
  expect(await commands.listLivePanes('roster')).toHaveLength(2);
  await commands.listLivePanes();
  expect(execute).toHaveBeenCalledTimes(3);
  expect(execFile).toHaveBeenLastCalledWith('tmux', expect.any(Array), {
    maxBuffer: 32 * 1024 * 1024,
  }, expect.any(Function));
});
