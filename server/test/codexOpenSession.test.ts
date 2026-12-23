import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { codex } from '../src/agents/codex.js';
import { inspectCodexRootEvidence, inspectCodexOpenRootSession, sameCodexOpenSession } from '../src/agents/codexOpenSession.js';

const ROOT_ID = '12345678-1234-1234-1234-123456789abc';
const OTHER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function sessionMeta(id: string, overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify({
    timestamp: '2026-09-06T00:00:00.000Z',
    type: 'session_meta',
    payload: {
      session_id: id,
      id,
      cwd: '/repo',
      originator: 'codex-tui',
      source: 'cli',
      thread_source: 'user',
      ...overrides,
    },
  })}\n`;
}

function rollout(root: string, id: string, content = sessionMeta(id)): string {
  const directory = path.join(root, '2026', '09', '06');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `rollout-2026-09-06T00-00-00-${id}.jsonl`);
  fs.writeFileSync(file, content);
  return file;
}

function lsof(...files: string[]): string {
  return files.map((file, index) => {
    const stat = fs.statSync(file);
    return `f${40 + index}\nD0x${stat.dev.toString(16)}\ni${stat.ino}\nn${file}\n`;
  }).join('');
}

describe('Codex foreground open-session identity', () => {
  it('distinguishes an unassociated process from incomplete or conflicting native evidence', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-unassociated-'));
    const first = rollout(root, ROOT_ID), second = rollout(root, OTHER_ID);
    const inspect = (files: string) => inspectCodexRootEvidence(123, root, { platform: 'darwin', run: async () => files });
    await expect(inspect(lsof(root))).resolves.toBe('unassociated');
    await expect(inspect('')).resolves.toBeNull();
    await expect(inspect(lsof(first, second))).resolves.toBeNull();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-other-home-'));
    const unrelated = path.join(other, OTHER_ID + '.jsonl');
    fs.writeFileSync(unrelated, '{}');
    await expect(inspect(lsof(unrelated))).resolves.toBe('unassociated');
    await expect(inspect(lsof(first, unrelated))).resolves.toMatchObject({ sessionId: ROOT_ID });
    const outside = rollout(path.join(other, 'sessions'), OTHER_ID);
    const locks = path.join(other, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, OTHER_ID + '.lock');
    fs.writeFileSync(lock, '');
    for (const file of [outside, lock]) {
      await expect(inspect(lsof(file))).resolves.toBeNull();
      await expect(inspect(lsof(first, file))).resolves.toBeNull();
    }
    await expect(inspect(lsof(first).replace('i' + fs.statSync(first).ino, 'i0'))).resolves.toBeNull();
    const interactive = (commandLine: string) => codex.sessions.interactiveSource({ pid: 123, executable: '/bin/codex', commandLine });
    expect(interactive('codex')).toBe(true);
    for (const args of ['app-server', 'exec', '--remote socket', 'mcp-server']) expect(interactive('codex ' + args)).toBe(false);
  });
  it('keeps the unique root when its process also holds a verified subagent writer lock', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    rollout(root, ROOT_ID);
    rollout(root, OTHER_ID, sessionMeta(OTHER_ID, {
      session_id: ROOT_ID, parent_thread_id: ROOT_ID, thread_source: 'subagent',
    }));
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const files = [ROOT_ID, OTHER_ID].map((id) => path.join(locks, `${id}.lock`));
    files.forEach((file) => fs.writeFileSync(file, ''));
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => lsof(...files),
    })).resolves.toMatchObject({ sessionId: ROOT_ID });
  });
  it('resolves a held writer lock only when its exact UUID has one durable root rollout', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    const file = rollout(root, ROOT_ID);
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, `${ROOT_ID}.lock`);
    fs.writeFileSync(lock, '');
    const options = { platform: 'darwin' as const, run: async () => lsof(lock) };
    const first = await inspectCodexOpenRootSession(123, root, options);
    expect(first).toMatchObject({ sessionId: ROOT_ID, file: fs.realpathSync(file), ownership: {
      file: fs.realpathSync(lock), fd: '40',
    } });
    fs.renameSync(lock, `${lock}.old`);
    fs.writeFileSync(lock, '');
    const replaced = await inspectCodexOpenRootSession(123, root, options);
    expect(first && replaced && sameCodexOpenSession(first, replaced)).toBe(false);
  });

  it('rejects writer locks without durable history, competing roots, duplicate UUID files and escaped locks', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    fs.mkdirSync(root);
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, `${ROOT_ID}.lock`);
    fs.writeFileSync(lock, '');
    const inspect = (...files: string[]) => inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => lsof(...files),
    });
    await expect(inspect(lock)).resolves.toBeNull();
    const file = rollout(root, ROOT_ID);
    const second = rollout(root, OTHER_ID);
    await expect(inspect(lock, second)).resolves.toBeNull();
    const duplicate = path.join(root, `rollout-copy-${ROOT_ID}.jsonl`);
    fs.copyFileSync(file, duplicate);
    await expect(inspect(lock)).resolves.toBeNull();
    fs.unlinkSync(duplicate);
    fs.unlinkSync(lock);
    const outside = path.join(home, 'external.lock');
    fs.writeFileSync(outside, '');
    fs.symlinkSync(outside, lock);
    await expect(inspect(lock)).resolves.toBeNull();
  });

  it('rejects a lock whose recorded FD inode no longer matches its pathname and unreadable durable evidence', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    const file = rollout(root, ROOT_ID);
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, `${ROOT_ID}.lock`);
    fs.writeFileSync(lock, '');
    const recorded = lsof(lock);
    fs.renameSync(lock, `${lock}.old`);
    fs.writeFileSync(lock, '');
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => recorded,
    })).resolves.toBeNull();
    fs.writeFileSync(file, '{invalid metadata}\n');
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => lsof(lock),
    })).resolves.toBeNull();
  });

  it('uses the exact Linux lock FD stat and merges a matching held rollout with the same root', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    const file = rollout(root, ROOT_ID);
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, `${ROOT_ID}.lock`);
    fs.writeFileSync(lock, '');
    const linuxFs = {
      ...fsp,
      readdir: async (directory: string, options?: unknown) => directory === '/proc/123/fd'
        ? ['40', '41'] : fsp.readdir(directory, options as never),
      readlink: async (fd: string) => fd.endsWith('/40') ? file : lock,
      stat: async (filePath: string) => fsp.stat(filePath === '/proc/123/fd/41' ? lock
        : filePath === '/proc/123/fd/40' ? file : filePath),
    } as unknown as NonNullable<NonNullable<Parameters<typeof inspectCodexOpenRootSession>[2]>['fs']>;
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'linux', fs: linuxFs,
    })).resolves.toMatchObject({ sessionId: ROOT_ID, ownership: { fd: '41' } });
  });

  it('selects the one root TUI rollout while the same PID holds subagent rollouts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const main = rollout(root, ROOT_ID);
    const subagent = rollout(root, OTHER_ID, sessionMeta(OTHER_ID, {
      session_id: ROOT_ID,
      parent_thread_id: ROOT_ID,
      source: { subagent: { thread_spawn: { parent_thread_id: ROOT_ID } } },
      thread_source: 'subagent',
    }));
    const run = vi.fn(async () => lsof(main, subagent));

    await expect(inspectCodexOpenRootSession(123, root, { platform: 'darwin', run }))
      .resolves.toMatchObject({
        sessionId: ROOT_ID, file: fs.realpathSync(main), cwd: '/repo', fd: '40',
      });
    expect(run).toHaveBeenCalledWith('lsof', ['-a', '-p', '123', '-FfinD']);
  });

  it('binds two same-cwd native processes to their own open root rollout', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const first = rollout(root, ROOT_ID);
    const second = rollout(root, OTHER_ID);
    const run = vi.fn(async (_command: string, args: string[]) => (
      args.includes('101') ? lsof(first) : lsof(second)
    ));

    await expect(inspectCodexOpenRootSession(101, root, { platform: 'darwin', run }))
      .resolves.toMatchObject({ sessionId: ROOT_ID });
    await expect(inspectCodexOpenRootSession(202, root, { platform: 'darwin', run }))
      .resolves.toMatchObject({ sessionId: OTHER_ID });
  });

  it('accepts a Handmux/editor-born root rollout held by a native codex resume process', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const resumed = rollout(root, ROOT_ID, sessionMeta(ROOT_ID, {
      originator: 'handmux',
      source: 'vscode',
    }));

    await expect(inspectCodexOpenRootSession(2048, root, {
      platform: 'darwin', run: async () => lsof(resumed),
    })).resolves.toMatchObject({
      sessionId: ROOT_ID,
      file: fs.realpathSync(resumed),
      cwd: '/repo',
      fd: '40',
    });
  });

  it('fails closed for zero roots, multiple roots, empty files, and lsof failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const first = rollout(root, ROOT_ID);
    const second = rollout(root, OTHER_ID);
    const empty = rollout(root, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '');

    await expect(inspectCodexOpenRootSession(1, root, {
      platform: 'darwin', run: async () => '',
    })).resolves.toBeNull();
    await expect(inspectCodexOpenRootSession(1, root, {
      platform: 'darwin', run: async () => lsof(first, second),
    })).resolves.toBeNull();
    await expect(inspectCodexOpenRootSession(1, root, {
      platform: 'darwin', run: async () => lsof(empty),
    })).resolves.toBeNull();
    await expect(inspectCodexOpenRootSession(1, root, {
      platform: 'darwin', run: async () => { throw new Error('unavailable'); },
    })).resolves.toBeNull();
  });

  it.each(['', '{invalid metadata}\n'])('rejects a valid root alongside unknown rollout evidence %j', async (content) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const first = rollout(root, ROOT_ID);
    const unknown = rollout(root, OTHER_ID, content);
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => lsof(first, unknown),
    })).resolves.toBeNull();
  });

  it('rejects a held rollout when its recorded FD inode differs from the current pathname', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const file = rollout(root, ROOT_ID);
    const recorded = lsof(file);
    fs.renameSync(file, `${file}.old`);
    fs.writeFileSync(file, sessionMeta(ROOT_ID));
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => recorded,
    })).resolves.toBeNull();
  });

  it.each(['missing', 'escaped'])('rejects a valid root alongside a %s UUID writer lock', async (mode) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    const file = rollout(root, ROOT_ID);
    const locks = path.join(home, 'thread-writer-locks');
    fs.mkdirSync(locks);
    const lock = path.join(locks, `${OTHER_ID}.lock`);
    fs.writeFileSync(lock, '');
    const recorded = lsof(file, lock);
    fs.unlinkSync(lock);
    if (mode === 'escaped') {
      const outside = path.join(home, 'outside.lock');
      fs.writeFileSync(outside, '');
      fs.symlinkSync(outside, lock);
    }
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'darwin', run: async () => recorded,
    })).resolves.toBeNull();
  });

  it.each(['rollout', 'lock'])('rejects a valid root alongside a deleted Linux %s descriptor', async (kind) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lock-'));
    const root = path.join(home, 'sessions');
    const file = rollout(root, ROOT_ID);
    const deleted = kind === 'rollout' ? rollout(root, OTHER_ID)
      : path.join(home, 'thread-writer-locks', `${OTHER_ID}.lock`);
    const linuxFs = {
      ...fsp,
      readdir: async () => ['40', '41'],
      readlink: async (fd: string) => fd.endsWith('/40') ? file : `${deleted} (deleted)`,
      stat: async (filePath: string) => fsp.stat(filePath === '/proc/123/fd/40' ? file : filePath),
    } as unknown as NonNullable<NonNullable<Parameters<typeof inspectCodexOpenRootSession>[2]>['fs']>;
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'linux', fs: linuxFs,
    })).resolves.toBeNull();
  });

  it('rejects a Linux rollout FD referring to an inode replaced at its pathname', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const file = rollout(root, ROOT_ID);
    const previous = `${file}.old`;
    fs.renameSync(file, previous);
    fs.writeFileSync(file, sessionMeta(ROOT_ID));
    const linuxFs = {
      ...fsp,
      readdir: async () => ['42'],
      readlink: async () => file,
      stat: async (filePath: string) => fsp.stat(filePath === '/proc/123/fd/42' ? previous : filePath),
    } as unknown as NonNullable<NonNullable<Parameters<typeof inspectCodexOpenRootSession>[2]>['fs']>;
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'linux', fs: linuxFs,
    })).resolves.toBeNull();
  });

  it('rejects files outside the canonical sessions root and non-root metadata', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-other-'));
    const outside = rollout(other, ROOT_ID);
    const child = rollout(root, OTHER_ID, sessionMeta(OTHER_ID, { parent_thread_id: ROOT_ID }));

    await expect(inspectCodexOpenRootSession(1, root, {
      platform: 'darwin', run: async () => lsof(outside, child),
    })).resolves.toBeNull();
  });

  it('uses /proc fd links on Linux and fails closed when proc enumeration is unavailable', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-open-'));
    const main = rollout(root, ROOT_ID);
    const linuxFs = {
      ...fsp,
      readdir: vi.fn(async () => ['42']),
      readlink: vi.fn(async () => main),
      stat: async (filePath: string) => fsp.stat(filePath === '/proc/123/fd/42' ? main : filePath),
    } as unknown as Parameters<typeof inspectCodexOpenRootSession>[2] extends { fs?: infer T } ? T : never;
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'linux', fs: linuxFs,
    })).resolves.toMatchObject({ sessionId: ROOT_ID, fd: '42' });

    const failedFs = {
      ...fsp,
      readdir: vi.fn(async () => { throw new Error('no proc'); }),
    } as unknown as typeof linuxFs;
    await expect(inspectCodexOpenRootSession(123, root, {
      platform: 'linux', fs: failedFs,
    })).resolves.toBeNull();
  });
});
