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

  it('resumes through a pane-owned App Server when the daemon socket has no listener', async () => {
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
      fs.renameSync(temporarySocket, daemonSocket);
      listener.close();
      await once(listener, 'close');
      const stale = fs.lstatSync(daemonSocket);
      expect(stale.isSocket()).toBe(true);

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
        { command: 'codex', args: ['app-server', '--listen', `unix://${home}/.handmux/codex-app/7.unix`] },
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

  it('starts the owned App Server on a private socket before binding the public TUI relay', async () => {
    const calls: Array<{ command: string; args: readonly string[]; options: ManagedSpawnOptions }> = [];
    const server = child();
    const events: string[] = [];
    const code = await runManagedCodex(['resume', 'thread-1'], {
      home: '/home/me', cwd: '/work/current', env: { TMUX_PANE: '%7' },
      mkdir: () => {}, unlink: () => {},
      waitOptions: { exists: () => true },
      appServerArgs: ['--test-flag'],
      async startRelay(options) {
        expect(options).toEqual({ socketPath: '/home/me/.handmux/codex-app/7.sock',
          upstreamPath: '/home/me/.handmux/codex-app/7.unix', threadId: null, owned: true });
        events.push('relay');
        return { currentThread: () => null, close: async () => { events.push('relay closed'); } };
      },
      spawn: (command, args, options) => {
        calls.push({ command, args, options });
        events.push(calls.length === 1 ? 'server' : 'TUI');
        return calls.length === 1 ? server : child({ exits: true });
      },
    });
    expect(code).toBe(0);
    expect(events).toEqual(['server', 'relay', 'TUI', 'relay closed']);
    expect(calls[0]?.args).toEqual(['app-server', '--listen', 'unix:///home/me/.handmux/codex-app/7.unix', '--test-flag']);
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
