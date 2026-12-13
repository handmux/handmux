import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  codexAppSocketPath,
  managedCodexArgs,
  runManagedCodex,
  type ManagedChild,
  type ManagedSpawnOptions,
} from '../src/cli/codexManaged.js';

function child({ exits = false }: { exits?: boolean } = {}): ManagedChild {
  const process = new EventEmitter() as EventEmitter & ManagedChild;
  process.exitCode = null;
  process.signalCode = null;
  process.kill = () => { process.exitCode = 0; process.emit('exit', 0, null); return true; };
  if (exits) queueMicrotask(() => { process.exitCode = 0; process.emit('exit', 0, null); });
  return process;
}

const rexPane = 'rex:p:rex-test-1:11111111-1111-1111-1111-111111111111:22222222-2222-2222-2222-222222222222:33333333-3333-3333-3333-333333333333';

describe('managed Codex launcher', () => {
  it('resumes a verified daemon root through a pane-owned relay, never a second writer', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const id = '12345678-1234-1234-1234-123456789abc';
    await runManagedCodex(['resume', id], {
      home: '/home/me', env: { TMUX_PANE: '%7', CODEX_HOME: '/native/home' },
      mkdir: () => {}, unlink: () => {}, waitOptions: { exists: () => true },
      sharedRoot: async (socket, thread) => {
        expect(socket).toBe('/native/home/app-server-control/app-server-control.sock');
        expect(thread).toBe(id); return 'loaded';
      },
      spawn: (command, args) => { calls.push({ command, args }); return calls.length === 1 ? child() : child({ exits: true }); },
    });
    expect(calls[0]?.command).toBe(process.execPath);
    expect(calls[0]?.args).toEqual([expect.stringMatching(/codexRelayChild\.js$/),
      '--socket', '/home/me/.handmux/codex-app/7.sock', '--upstream', '/native/home/app-server-control/app-server-control.sock', '--thread', id]);
    expect(calls[1]?.args).toContain(id);
    expect(calls.some((call) => call.args.includes('app-server'))).toBe(false);
  });
  it('does not spawn a private writer when shared ownership is unknown', async () => {
    let spawns = 0;
    await expect(runManagedCodex(['resume', '12345678-1234-1234-1234-123456789abc'], {
      env: { TMUX_PANE: '%7' }, home: '/home/me', mkdir: () => {}, unlink: () => {},
      sharedRoot: async () => { throw new Error('daemon unavailable'); },
      spawn: () => { spawns++; return child(); },
    })).rejects.toThrow(/daemon unavailable/);
    expect(spawns).toBe(0);
  });

  it.each(['socket', 'linked socket', 'broken link'])('resumes locally when the daemon has no listener (%s)', async kind => {
    const home = fs.mkdtempSync('/tmp/hm-codex-');
    const codexHome = path.join(home, 'codex');
    const daemonSocket = path.join(codexHome, 'app-server-control', 'app-server-control.sock');
    const temporarySocket = path.join(home, 'listener.sock');
    const listener = http.createServer();
    try {
      fs.mkdirSync(path.dirname(daemonSocket), { recursive: true });
      listener.listen(temporarySocket);
      await once(listener, 'listening');
      // Leave a real socket inode behind after Node closes its original bind path.
      const target = kind === 'socket' ? daemonSocket : path.join(home, 'daemon.sock');
      fs.renameSync(temporarySocket, target);
      if (kind !== 'socket') fs.symlinkSync(target, daemonSocket);
      if (kind === 'broken link') fs.unlinkSync(target);
      listener.close();
      await once(listener, 'close');
      const stale = fs.lstatSync(daemonSocket);
      expect(stale.isSymbolicLink()).toBe(kind !== 'socket');

      const id = '12345678-1234-1234-1234-123456789abc';
      const calls: Array<{ command: string; args: readonly string[] }> = [];
      const paneSocket = `unix://${home}/.handmux/codex-app/7.sock`;
      await expect(runManagedCodex(['resume', id], {
        home, cwd: '/work/current', env: { TMUX_PANE: '%7', CODEX_HOME: codexHome },
        waitOptions: { exists: () => true },
        spawn: (command, args) => {
          calls.push({ command, args });
          return child({ exits: calls.length === 2 });
        },
      })).resolves.toBe(0);
      expect(calls).toEqual([
        { command: 'codex', args: ['app-server', '--listen', paneSocket] },
        { command: 'codex', args: ['--remote', paneSocket, '--cd', '/work/current', 'resume', id] },
      ]);
      expect(fs.lstatSync(daemonSocket)).toMatchObject({ ino: stale.ino, dev: stale.dev });
    } finally {
      if (listener.listening) await new Promise<void>((resolve) => listener.close(() => resolve()));
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('rejects a regular file at the daemon socket path before spawning a writer', async () => {
    const home = fs.mkdtempSync('/tmp/hm-codex-');
    const daemonSocket = path.join(home, '.codex', 'app-server-control', 'app-server-control.sock');
    try {
      fs.mkdirSync(path.dirname(daemonSocket), { recursive: true });
      fs.writeFileSync(daemonSocket, 'regular file');
      let spawns = 0;
      await expect(runManagedCodex(['resume', '12345678-1234-1234-1234-123456789abc'], {
        home, env: { TMUX_PANE: '%7' }, waitOptions: { exists: () => true },
        spawn: () => { spawns++; return child({ exits: true }); },
      })).rejects.toThrow(/connect/);
      expect(spawns).toBe(0);
      expect(fs.existsSync(path.join(home, '.handmux'))).toBe(false);
      expect(fs.readFileSync(daemonSocket, 'utf8')).toBe('regular file');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('uses a private deterministic socket per tmux pane', () => {
    expect(codexAppSocketPath('%42', '/home/me')).toBe('/home/me/.handmux/codex-app/42.sock');
    expect(() => codexAppSocketPath('42', '/home/me')).toThrow(/tmux pane/);
  });

  it('keeps the Rex socket on pane move and isolates Rex server generations', () => {
    const socket = codexAppSocketPath(rexPane, '/home/me');
    expect(socket).toMatch(/^\/home\/me\/\.handmux\/codex-app\/r-[a-f0-9]{24}\.sock$/);
    expect(codexAppSocketPath(rexPane.replace('22222222', '44444444'), '/home/me')).toBe(socket);
    expect(codexAppSocketPath(rexPane.replace('rex-test-1', 'rex-test-2'), '/home/me')).not.toBe(socket);
    expect(codexAppSocketPath(rexPane.replace('33333333', '55555555'), '/home/me')).not.toBe(socket);
  });

  it('sends Rex resume through the pane-owned relay with the raw Codex arguments', async () => {
    const id = '12345678-1234-1234-1234-123456789abc';
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    await runManagedCodex(['resume', id, '--model', 'test-model'], {
      home: '/home/me', cwd: '/work/rex', env: { REX_BLOCK: 'block:33333333-3333-3333-3333-333333333333', TMUX_PANE: '%7' },
      resolveRexPane: async () => rexPane,
      mkdir: () => {}, unlink: () => {}, waitOptions: { exists: () => true },
      sharedRoot: async () => 'loaded',
      spawn: (command, args) => { calls.push({ command, args }); return calls.length === 1 ? child() : child({ exits: true }); },
    });
    const socket = calls[0]?.args[2];
    expect(calls[0]?.command).toBe(process.execPath);
    expect(socket).toMatch(/\/codex-app\/r-[a-f0-9]{24}\.sock$/);
    expect(calls[0]?.args.slice(-2)).toEqual(['--thread', id]);
    expect(calls[1]?.args).toEqual(['--remote', `unix://${socket}`, '--cd', '/work/rex', 'resume', id, '--model', 'test-model']);
  });

  it('uses a verified nested tmux pane when REX_BLOCK was inherited', async () => {
    const calls: Array<readonly string[]> = [];
    await runManagedCodex([], {
      env: { REX_BLOCK: 'block:33333333-3333-3333-3333-333333333333', TMUX_PANE: '%7' },
      resolveRexPane: async () => null, resolveTmuxPane: async () => '%7',
      home: '/home/me', mkdir: () => {}, unlink: () => {}, waitOptions: { exists: () => true },
      spawn: (_command, args) => { calls.push(args); return calls.length === 1 ? child() : child({ exits: true }); },
    });
    expect(calls[0]).toEqual(['app-server', '--listen', 'unix:///home/me/.handmux/codex-app/7.sock']);
  });

  it('rejects inherited terminal identifiers without a verified pane before changing sockets', async () => {
    const mutations: string[] = [];
    await expect(runManagedCodex([], {
      env: { REX_BLOCK: 'block:33333333-3333-3333-3333-333333333333', TMUX_PANE: '%7' },
      resolveRexPane: async () => null, resolveTmuxPane: async () => null,
      home: '/home/me', mkdir: () => { mutations.push('mkdir'); }, unlink: () => { mutations.push('unlink'); },
      waitOptions: { exists: () => true }, spawn: () => { mutations.push('spawn'); return child({ exits: true }); },
    })).rejects.toThrow(/verified.*pane/);
    expect(mutations).toEqual([]);
  });

  it('starts App Server first, then attaches the TUI to the same socket', async () => {
    const calls: Array<{ command: string; args: readonly string[]; options: ManagedSpawnOptions }> = [];
    const server = child();
    const code = await runManagedCodex(['resume', 'thread-1'], {
      home: '/home/me', cwd: '/work/current', env: { TMUX_PANE: '%7' },
      mkdir: () => {}, unlink: () => {},
      waitOptions: { exists: () => true },
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        return calls.length === 1 ? server : child({ exits: true });
      },
    });
    expect(code).toBe(0);
    expect(calls[0]?.args).toEqual(['app-server', '--listen', 'unix:///home/me/.handmux/codex-app/7.sock']);
    expect(calls[1]?.args).toEqual([
      '--remote', 'unix:///home/me/.handmux/codex-app/7.sock',
      '--cd', '/work/current', 'resume', 'thread-1',
    ]);
    expect(calls[0]?.options.env.HANDMUX_CODEX_MANAGED).toBe('1');
  });

  it.each([
    [['-C', '/work/explicit', 'resume'], ['-C', '/work/explicit', 'resume']],
    [['--cd', '/work/explicit', 'resume'], ['--cd', '/work/explicit', 'resume']],
    [['--cd=/work/explicit', 'resume'], ['--cd=/work/explicit', 'resume']],
    [['-C/work/explicit', 'resume'], ['-C/work/explicit', 'resume']],
  ])('preserves an explicit Codex cwd in %j', (args, expected) => {
    expect(managedCodexArgs(args, '/work/current')).toEqual(expected);
  });

  it('keeps resume selectors while injecting cwd before the Codex subcommand', () => {
    expect(managedCodexArgs(['resume', '--all'], '/work/current'))
      .toEqual(['--cd', '/work/current', 'resume', '--all']);
    expect(managedCodexArgs(['resume', '--last'], '/work/current'))
      .toEqual(['--cd', '/work/current', 'resume', '--last']);
  });

  it('does not mistake arguments after the option terminator for an explicit cwd', () => {
    expect(managedCodexArgs(['exec', '--', '--cd', '/untrusted'], '/work/current'))
      .toEqual(['--cd', '/work/current', 'exec', '--', '--cd', '/untrusted']);
  });
});
