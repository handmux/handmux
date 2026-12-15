import { execFile } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { createOwnedAgentTmux } from '../src/agent-runtime/ownedTmux.js';
import { TmuxAgentPaneSource } from '../src/agent-runtime/tmuxRuntime.js';
import type { ProjectAgentLaunchIntent } from '../src/projectTask/agentLaunchStore.js';
import type { ProjectTerminalIntent } from '../src/projectTask/terminals.js';
import { createProjectTerminalTmux } from '../src/projectTask/terminalTmux.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import * as commands from '../src/tmux/commands.js';
import { createTerminalBackends } from '../src/terminalBackends.js';
import { terminalLayout } from '../src/tmux/terminalLayout.js';
import { createTmuxPaneSnapshot } from '../src/tmux/paneSnapshot.js';

const execute = vi.hoisted(() => vi.fn<(args: readonly string[]) => string>());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn((_file: string, args: string[], _options: object, done: (error: null, output: string) => void) => done(null, execute(args))),
}));

afterEach(() => {
  commands.invalidatePaneSnapshot();
  execute.mockReset();
  vi.restoreAllMocks();
});

function inventory(args: readonly string[], owner = 'owner') {
  const format = args.at(-1)!;
  const row = (values: Record<string, string>) => format.replace(/#\{q:(\w+)\}/g, (_, key: string) => values[key] ?? '');
  const base = {
    pid: '10', start_time: '100', window_activity: '1712345678', pane_active: '1', window_panes: '1', session_windows: '1', window_linked: '0', pane_dead: '0',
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

function terminalPollFixture() {
  const run = vi.fn(async (args: string[]) => {
    const row = (id: number) => args.at(-1)!.replace(/#\{q:(\w+)\}/g, (_, field: string) => ({
      pid: '10', start_time: '100', window_activity: '1712345678', pane_active: '1', window_panes: '1', session_windows: '1',
      session_id: '$' + id, session_name: 'hm-t-' + id, window_id: '@' + id, pane_id: '%' + id,
      pane_tty: '/dev/ttys00' + id, pane_pid: String(40 + id), pane_dead: '0', window_linked: '0',
      HANDMUX_PROJECT_OWNER: 'owner', HANDMUX_PROJECT_OPERATION: 'operation', HANDMUX_PROJECT_TERMINAL: 'terminal' + id,
    } as Record<string, string>)[field] ?? '');
    return [row(1), row(2)].join('\n');
  });
  const snapshot = createTmuxPaneSnapshot(run);
  const idle = '41 1 Ss+ 00:01 ttys001 -zsh\n42 1 Ss+ 00:01 ttys002 -zsh';
  const busy = idle + '\n53 41 S+ 00:01 ttys001 sleep 30';
  const probe = vi.fn(async (_cmd: string, _args: string[]) => idle);
  const carrier = createProjectTerminalTmux(run, undefined, probe, snapshot);
  const intent = (id: number): ProjectTerminalIntent => ({
    ownerToken: 'owner', operationId: 'operation', sessionName: 'hm-t-' + id, phase: 'observed', requestId: 'r', cwd: '/tmp',
    cmd: '', cmdPhase: 'complete',
    terminal: { id: 'terminal' + id, name: 'shell', projectId: 'p', description: '', cwd: '/tmp', version: 1, createdAt: '', updatedAt: '' },
  });
  const read = (ids = [1, 2], poll = true) => carrier.readMany(ids.map(intent), true, poll);
  return { snapshot, probe, read, busy, idle, carrier, intent };
}

it('shares verified foreground status only within a single timed inventory, retaining batched reads', async () => {
  const { snapshot, probe, read, busy } = terminalPollFixture();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1);
  const reads = await Promise.all([read(), read([2, 1]), read([1])]);
  expect(reads[0]).toMatchObject([{ foregroundStatus: 'idle' }, { foregroundStatus: 'idle' }]);
  expect(probe).toHaveBeenCalledOnce();
  expect(probe.mock.calls[0]![1]).toContain('ttys001,ttys002');
  probe.mockResolvedValue(busy);
  expect(await read([1])).toMatchObject([{ foregroundStatus: 'idle' }]);
  expect(probe).toHaveBeenCalledOnce();
  expect(await read([1], false)).toMatchObject([{ foregroundStatus: 'running' }]);
  expect(probe).toHaveBeenCalledTimes(2);
  await snapshot.refreshRows(['pane_id']);
  expect(await read([1])).toMatchObject([{ foregroundStatus: 'running' }]);
  clock.mockReturnValue(3_002);
  await read();
  expect(probe).toHaveBeenCalledTimes(4);
});

it('checks authority and ownership for each caller before reusing a foreground result', async () => {
  const { read, carrier, intent, probe } = terminalPollFixture();
  expect((await read([1]))[0]!.foregroundStatus).toBe('idle');
  const denied = await withRequestAuthority(() => { throw Error('revoked'); }, () => read([1]));
  expect(denied).toEqual([{ kind: 'unknown' }]);
  const mismatched = await carrier.readMany([{ ...intent(1), ownerToken: 'another' }], true, true);
  expect(mismatched).toEqual([{ kind: 'mismatch' }]);
  expect(probe).toHaveBeenCalledOnce();
});

it('retries failed or partial foreground reads and ignores a late prior generation', async () => {
  const { snapshot, probe, read, idle, busy } = terminalPollFixture();
  probe.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce('').mockResolvedValueOnce(idle.split('\n')[0]!);
  for (let i = 0; i < 2; i++) expect((await read())[0]!.foregroundStatus).toBeUndefined();
  expect((await read())[1]!.foregroundStatus).toBeUndefined();
  expect((await read())[1]!.foregroundStatus).toBe('idle');
  expect(probe.mock.calls[3]![1]).toContain('ttys002');
  snapshot.invalidate();
  let finish!: (data: string) => void;
  probe.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const late = read([1]);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  snapshot.invalidate();
  probe.mockResolvedValue(busy);
  expect((await read([1]))[0]!.foregroundStatus).toBe('running');
  finish(idle);
  await late;
  expect((await read([1]))[0]!.foregroundStatus).toBe('running');
  expect(probe).toHaveBeenCalledTimes(6);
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

it('keeps one inventory per generation across mixed, staggered consumers with no display refresh authority', async () => {
  expect(Object.keys(commands.paneSnapshot).sort()).toEqual(['project', 'rows']);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  execute.mockImplementation(args => inventory(args));
  const backend = createTerminalBackends(commands, undefined, () => terminalLayout(commands.paneSnapshot));
  const agents = createOwnedAgentTmux(commands.runTmux, commands.paneSnapshot);
  const role: ProjectAgentLaunchIntent = {
    ownerToken: 'owner', operationId: 'operation', phase: 'dispatched', requestId: 'r', cwd: '/tmp',
    sessionName: 'hm-a-operation', roleId: 'agent', agentId: 'any', roleVersion: 1, instructions: '',
  };
  const display = async () => {
    const [run, windows, panes, roster, sessions] = await Promise.all([
      agents.readMany!([role], false, true), backend.windows('$1', true), backend.panes('@1', true),
      commands.listLivePanes('roster'), backend.sessions(),
    ]);
    expect(run[0]?.kind).toBe('owned');
    expect(windows[0]?.id).toBe('@1');
    expect(panes.panes[0]?.id).toBe('%1');
    expect(roster[0]?.id).toBe('%1');
    expect(sessions).toHaveLength(2);
  };
  for (const clients of [1, 3, 12]) {
    execute.mockClear();
    await commands.listLivePanes('refresh');
    await Promise.all(Array.from({ length: clients }, display));
    clock.mockReturnValue(performance.now() + 2_000);
    await display();
    expect(execute).toHaveBeenCalledOnce();
    await agents.read(role);
    await display();
    expect(execute).toHaveBeenCalledTimes(2);
  }
});
