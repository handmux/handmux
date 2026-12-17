import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { nativeProcessQuery } from '../src/agents/localProcess.js';
import { darwinProcessTable } from '../src/agents/localProcessDarwin.js';
import { linuxProcessTable } from '../src/agents/localProcessLinux.js';
import { parseTtyProcessRows, TTY_PROCESS_FORMAT } from '../src/agents/scanUtils.js';

const pid = String(process.pid);
const optionalNativeInstalled = (() => {
  try { return !!createRequire(import.meta.url).resolve('koffi'); }
  catch { return false; }
})();

describe('native probes', () => {
  it('leaves non-probe commands, open-file scans and manual orphan scans to the caller', async () => {
    expect(await nativeProcessQuery('tmux', ['list-panes'])).toBeUndefined();
    expect(await nativeProcessQuery('lsof', ['-a', '-p', pid, '-FfinD'])).toBeUndefined();
    expect(await nativeProcessQuery('ps', ['-Ao', 'pid=,ppid=,stat=,etime=,tty=,args='])).toBeUndefined();
  });

  it.runIf(process.platform === 'linux' || (process.platform === 'darwin' && optionalNativeInstalled))(
    'resolves own executable and cwd and keeps missing probes distinct from unsupported ones', async () => {
      const query = (kind: string) => nativeProcessQuery('lsof', ['-a', '-p', pid, '-d', kind, '-Fn']);
      expect(await query('txt')).toBe('n' + realpathSync(process.execPath));
      expect(await query('cwd')).toBe('n' + realpathSync(process.cwd()));
      expect(await nativeProcessQuery('ps', ['-p', '2147483647', '-o', 'tty='])).toBe('');
      expect(await nativeProcessQuery('ps', ['-t', '../etc/passwd', '-o', TTY_PROCESS_FORMAT])).toBe('');
    });

  it.runIf(process.platform === 'darwin' && optionalNativeInstalled)(
    'reads Darwin kinfo_proc fields, preserves whole-second starts, and excludes environment', async () => {
      const query = (field: string) => nativeProcessQuery('ps', ['-p', pid, '-o', field]);
      const start = Date.parse(await query('lstart=') ?? '');
      expect(start % 1000).toBe(0);
      expect(Math.abs(start - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
      const row = await query('uid=,' + TTY_PROCESS_FORMAT);
      expect(row?.startsWith(`${process.getuid!()} ${pid} ${process.ppid} `)).toBe(true);
      expect(row).not.toContain('PATH=');
      const tty = await query('tty=');
      if (!tty) return; // CI may have no controlling terminal.
      const output = await nativeProcessQuery('ps', ['-ww', '-t', tty, '-o', TTY_PROCESS_FORMAT]);
      expect(parseTtyProcessRows(output)).toContainEqual(expect.objectContaining({ pid: process.pid, tty }));
    });

  it.runIf(process.platform === 'darwin' && optionalNativeInstalled)(
    'rejects an empty argv[0] without consuming the first environment entry', async () => {
      const table = darwinProcessTable();
      const commands = await Promise.all(['', 'cat'].map(async argv0 => {
        const child = spawn('/bin/cat', ['-'], { argv0, env: { HANDMUX_TEST_ONLY: 'demo' } });
        const exited = once(child, 'exit');
        try {
          const ready = once(child.stdout, 'data');
          child.stdin.write('ready');
          await ready;
          return await table.argv(child.pid!);
        } finally {
          child.stdin.end();
          await exited;
        }
      }));
      expect(commands).toEqual(['', 'cat -']);
    });

  it.runIf(process.platform === 'darwin' && optionalNativeInstalled)(
    'retains an unlinked Darwin executable without trusting argv[0] or a misleading launch symlink', async () => {
      const table = darwinProcessTable();
      const root = await fs.mkdtemp(join(realpathSync(tmpdir()), 'local-proc-'));
      const binary = join(root, 'reader');
      const alias = join(root, 'other');
      try {
        await fs.copyFile('/bin/cat', binary);
        await fs.symlink(binary, alias);
        const children = [binary, alias].map(file => spawn(file, ['-'], { argv0: alias }));
        const exits = children.map(child => once(child, 'exit'));
        try {
          for (const child of children) {
            const ready = once(child.stdout, 'data');
            child.stdin.write('ready');
            await ready;
            expect(await table.file(child.pid!, 'txt')).toBe(binary);
          }
          await fs.unlink(binary);
          expect(await Promise.all(children.map(child => table.file(child.pid!, 'txt')))).toEqual([binary, '']);
        } finally {
          for (const child of children) child.stdin.end();
          await Promise.all(exits);
        }
      } finally { await fs.rm(root, { recursive: true, force: true }); }
    });

  it('shares simultaneous Linux scans, handles parenthesized comm and distinguishes back/foreground and stopped processes', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'local-proc-'));
    const table = linuxProcessTable(root);
    async function add(id: number, device: number, pgid: number, state: string) {
      const path = join(root, String(id));
      await fs.mkdir(path);
      const fields = [state, 1, pgid, 2, device, 3, ...Array(13).fill(0), 123];
      await fs.writeFile(join(path, 'stat'), `${id} (x ) y) ${fields.join(' ')}\n`);
      await fs.writeFile(join(path, 'cmdline'), 'node\0a b\0');
    }
    try {
      await add(10, 136 * 256 + 3, 3, 'S');
      await add(11, 136 * 256 + 3, 4, 'R');
      await add(12, 137 * 256 + 2, 3, 'T');
      const scans = vi.spyOn(fs, 'readdir');
      try {
        const [one, two] = await Promise.all([table.rows(new Set(['pts/3'])), table.rows(new Set(['pts/258']))]);
        expect(scans).toHaveBeenCalledTimes(1);
        expect(one).toHaveLength(2);
        expect(one).toContainEqual(expect.objectContaining({ pid: 10, ppid: 1, stat: 'S+' }));
        expect(one).toContainEqual(expect.objectContaining({ pid: 11, stat: 'R' }));
        expect(two).toEqual([expect.objectContaining({ pid: 12, stat: 'T+' })]);
        expect(await table.argv(10)).toBe('node a b');
        await fs.unlink(join(root, '10', 'stat'));
        expect(await table.rows(new Set(['pts/3']))).toHaveLength(1);
      } finally { scans.mockRestore(); }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});
