import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as roots from '../src/agents/codexOpenSession.js';
import * as relay from '../src/cli/codexPaneRelay.js';
import { takeoverOrphan } from '../src/orphans.js';
import { createLocalAgentProcessContext } from '../src/agent-runtime/tmuxRuntime.js';
import { codexAppSocketPath } from '../src/cli/codexManaged.js';
import { selectManagedCodexForeground, verifyManagedCodexProcessFamily, verifyProjectCodexProcessFamily } from '../src/agents/codexProcessFamily.js';

const home = '/home/test';
const thread = '11111111-1111-4111-8111-111111111111';
const pane = { paneId: '%21', sessionName: 'project', windowId: '@19', windowName: 'agent', currentCommand: 'node', tty: '/dev/ttys028' };
const script = fileURLToPath(new URL('../src/agents/codexProjectRunner.js', import.meta.url));
const socket = codexAppSocketPath(pane.paneId, home);
const wrapper = { pid: 14475, ppid: 4160, startedAt: 100, tty: pane.tty, executable: '/bin/node', commandLine: 'node ' + script + '  ' + thread };
const server = { ...wrapper, ppid: wrapper.pid, pid: 14508, executable: '/bin/codex', commandLine: 'codex app-server --listen unix://' + socket };
const tui = { ...server, pid: 14513, commandLine: 'codex --remote unix://' + socket + ' --cd /work resume ' + thread };

describe('managed Codex process identity', () => {
  beforeEach(() => {
    vi.spyOn(fsp, 'readFile').mockRejectedValue(new Error('no fixture stat'));
    vi.spyOn(fsp, 'readlink').mockRejectedValue(new Error('no fixture exe'));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    { elapsed: '01:00', pid: tui.pid, currentCommand: 'node' },
    { elapsed: '00:59', pid: tui.pid, currentCommand: 'node' },
    { elapsed: '00:59', pid: 1, currentCommand: 'codex' },
  ])('waits for the TUI then selects its generation across scans ($elapsed, $pid, $currentCommand)', async ({ elapsed, pid, currentCommand }) => {
    const current = { ...pane, currentCommand };
    const rows = [wrapper, server];
    const run = vi.fn(async (command: string, args: string[]) => {
      if (command === 'ps' && args[0] === '-p') return 'Mon Dec 14 13:03:52 2026';
      if (command === 'lsof') return 'n' + rows.find(row => row.pid === Number(args[2]))!.executable;
      return rows.map(row => [row.pid, row.ppid, 'S+', row.pid === pid ? elapsed : '01:00', 'ttys028', row.commandLine].join(' ')).join('\n');
    });
    const context = () => createLocalAgentProcessContext({ run, selectForeground: selectManagedCodexForeground(home) });
    expect(await context().inspectForeground(current)).toBeNull();
    rows.push({ ...tui, pid });
    const next = context();
    await expect(next.inspectForeground(current)).resolves.toMatchObject({ pid, tty: pane.tty });
    rows.reverse();
    await expect(next.inspectForegroundFresh!(current)).resolves.toMatchObject({ pid, tty: pane.tty });
    expect(run.mock.calls.filter(([cmd, args]) => cmd === 'ps' && args[0] === '-t')).toHaveLength(3);
  });

  it.each([[true, 'codex'], [false, 'codex'], [true, 'node']] as const)('waits for a managed TUI before confirming external takeover (kill=%s, %s)', async (kill, command) => {
    const rows = [{ ...wrapper, commandLine: 'node /bin/handmux codex resume ' + thread }, server];
    const original = { pid: 123, agent: 'codex', sessionId: thread, cwd: '/work', tty: 'ttys010' };
    const originalArgv = '/bin/codex --model current --cd /work resume ' + thread;
    let sourceArgv = originalArgv;
    const run = async (command: string, args: string[]) => {
      if (command === 'ps' && args[0] === '-p') return 'Mon Dec 14 13:03:52 2026';
      if (command === 'lsof' && args[2] === '123') return 'n/bin/codex';
      if (command === 'ps' && args[1] === original.tty) return sourceArgv ? '123 1 S+ 01:00 ttys010 ' + sourceArgv : '123 1 S 01:00 ttys010 codex';
      if (command === 'lsof') return 'n' + rows.find(row => row.pid === Number(args[2]))!.executable;
      return rows.map(row => [row.pid, row.ppid, 'S+', '01:00', 'ttys028', row.commandLine].join(' ')).join('\n');
    };
    const inspect = vi.spyOn(roots, 'inspectCodexRootEvidence').mockResolvedValue({
      sessionId: thread, cwd: '/work', fd: '4', device: '1', inode: '2', file: fileURLToPath(import.meta.url),
    });
    const probe = vi.spyOn(relay, 'probeSharedCodexRoot').mockResolvedValue('loaded');
    const killProc = vi.fn();
    const launchAgentPane = vi.fn(async () => ({ epoch: '4160:1', name: pane.sessionName, session: '$11', window: pane.windowId, pane: pane.paneId }));
    const resume = () => takeoverOrphan({
      commands: {
        listSessions: async () => [],
        launchAgentPane,
        readAgentLaunchPane: async () => ({ command, tty: pane.tty }),
      },
      scanOpts: { run, home, now: () => Date.now() + 10_000 }, scanFn: async () => [original], delay: async () => {}, pollTries: 1, killProc,
    }, { ...original, kill });
    await expect(resume()).resolves.toMatchObject({ agentUp: false, killed: false });
    expect(killProc).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    rows.push(tui);
    probe.mockResolvedValueOnce('absent');
    await expect(resume()).resolves.toMatchObject({ agentUp: false, killed: false });
    expect(killProc).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledWith(socket, thread, '/work');
    inspect.mockResolvedValueOnce(null);
    await expect(resume()).resolves.toMatchObject({ status: 409, code: 'ORPHAN_SOURCE_UNVERIFIED' });
    // An exact root is insufficient: a server or batch process may own that same file.
    launchAgentPane.mockClear();
    for (sourceArgv of ['codex app-server', 'codex --model current exec task', 'codex e task', 'codex review', 'codex --remote socket', '']) {
      await expect(resume()).resolves.toMatchObject({ status: 409, code: 'ORPHAN_SOURCE_UNVERIFIED' });
    }
    expect(launchAgentPane).not.toHaveBeenCalled();
    sourceArgv = originalArgv;
    if (kill) {
      probe.mockImplementationOnce(async () => { sourceArgv = 'codex app-server'; return 'loaded' as const; });
      await expect(resume()).resolves.toMatchObject({ agentUp: true, killed: false });
      expect(killProc).not.toHaveBeenCalled();
      sourceArgv = originalArgv;
    }
    await expect(resume()).resolves.toMatchObject({ agentUp: true, killed: kill });
    expect(killProc).toHaveBeenCalledTimes(kill ? 1 : 0);
  });

  it('does not authorize ordinary restart for a fixed project runner', () => {
    const group = [server, wrapper, tui];
    expect(verifyProjectCodexProcessFamily(group, socket, wrapper.pid)).toMatchObject({ appServer: server, wrapper, tui });
    expect(verifyManagedCodexProcessFamily(group, socket)).toBeNull();
    expect(verifyProjectCodexProcessFamily(group, socket, wrapper.pid + 1)).toBeNull();
    expect(verifyProjectCodexProcessFamily(group, socket + '2', wrapper.pid)).toBeNull();
  });

  it('treats literal --listen inside project instructions as data only on the fixed project launcher', () => {
    const instructions = JSON.stringify('Example "hello" --listen unix:///other.sock --remote --listen=again');
    const configured = { ...server, commandLine: server.commandLine + ' -c developer_instructions=' + instructions };
    const cli = { ...wrapper, commandLine: '/usr/local/lib/node_modules/handmux/bin/handmux.js codex' };
    expect(verifyProjectCodexProcessFamily([wrapper, configured, tui], socket, wrapper.pid)?.tui).toEqual(tui);
    expect(verifyManagedCodexProcessFamily([cli, configured, tui], socket)).toBeNull();
    const conflicting = { ...configured, commandLine: configured.commandLine + ' --listen unix:///other.sock' };
    expect(verifyProjectCodexProcessFamily([wrapper, conflicting, tui], socket, wrapper.pid)).toBeNull();
  });

  it('rejects missing, unrelated and ambiguous evidence', () => {
    for (const group of [
      [server, wrapper], [server, wrapper, tui, { ...tui, pid: 68 }], [server, wrapper, tui, { ...server, pid: 69 }],
      [server, wrapper, { ...tui, ppid: 3 }], [server, wrapper, { ...tui, tty: 'ttys021' }],
      [server, wrapper, { ...tui, startedAt: 0 }], [server, wrapper, { ...tui, executable: '/bin/liar' }],
      [server, { ...wrapper, commandLine: 'node /tmp/codexProjectRunner.js xxx' }, tui],
    ]) expect(verifyProjectCodexProcessFamily(group, socket, wrapper.pid)).toBeNull();
  });

  it('checks npm shims and a pane relay under the same runner', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-shim-'));
    try {
      const shimScript = path.join(dir, '@openai/codex/bin/codex.js');
      fs.mkdirSync(path.dirname(shimScript), { recursive: true });
      fs.writeFileSync(shimScript, '');
      const shim = { ...wrapper, ppid: wrapper.pid, pid: 66, commandLine: 'node ' + shimScript + ' ' + tui.commandLine.slice(6) };
      const serverArgs = server.commandLine.slice(6) + ' -c developer_instructions="hello --listen token"';
      const appShim = { ...shim, pid: 80, commandLine: 'node ' + shimScript + ' ' + serverArgs };
      const app = { ...server, ppid: 80, commandLine: 'codex ' + serverArgs };
      expect(verifyProjectCodexProcessFamily([wrapper, appShim, app, tui], socket, wrapper.pid)?.tui).toEqual(tui);
      const relayScript = fileURLToPath(new URL('../src/cli/codexRelayChild.ts', import.meta.url));
      const relay = { ...wrapper, ppid: wrapper.pid, pid: 67, commandLine: 'node ' + relayScript + ' --socket ' + socket + ' --thread ' + thread };
      const child = { ...tui, ppid: shim.pid };
      expect(verifyProjectCodexProcessFamily([wrapper, shim, child, relay], socket, wrapper.pid)).toMatchObject({
        appServer: relay, wrapper, tui: child, tuiShim: shim,
      });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(['node /bin/handmux codex', 'node /home/test/handmux/dist/bin/handmux.js codex',
    '/usr/local/lib/node_modules/handmux/bin/handmux.js codex'])('keeps %s separate from native processes', async commandLine => {
    const select = selectManagedCodexForeground(home);
    const inspect = vi.fn(async () => [server, { ...wrapper, commandLine }, tui]);
    const row = { pid: tui.pid, ppid: wrapper.pid, stat: 'S+', elapsedMs: 0, tty: 'ttys028', command: 'codex resume ' + thread };
    expect(await select(pane, [row], inspect)).toBeUndefined();
    expect(await select(pane, [{ ...row, command: 'node reporter.js ' + socket }], inspect)).toBeUndefined();
    expect(inspect).not.toHaveBeenCalled();
    expect(await select(pane, [{ ...row, command: tui.commandLine }], inspect)).toEqual(tui);
  });
});
