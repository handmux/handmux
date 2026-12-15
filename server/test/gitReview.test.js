import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';
import request from 'supertest';
import { createGit } from '../src/git.js';
import { gitRoutes } from '../src/routes/git.js';

const run = promisify(execFile);
let root, home, repo, app;

async function git(...args) {
  const { stdout } = await run('git', ['-C', repo, ...args]);
  return stdout.trim();
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'hm-review-')));
  home = join(root, 'home');
  repo = join(home, 'project');
  await fs.mkdir(repo, { recursive: true });
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.email', 'test@example.org');
  await git('config', 'user.name', 'T');
  app = express().use('/api', gitRoutes({ git: createGit({ home }) }));
});

afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const query = (endpoint, params = {}) => request(app).get('/api/git/' + endpoint).query({ repo, ...params });

describe('Git worktree discovery', () => {
  it('does not fall back to the parent when a linked directory loses its worktree', async () => {
    await git('commit', '--allow-empty', '-qm', 'base');
    const dir = join(repo, '.worktrees', 'feature');
    await git('worktree', 'add', '-b', 'feature', dir);
    await query('status', { repo: dir }).expect(200);
    await git('worktree', 'remove', dir);
    await fs.mkdir(dir, { recursive: true });
    const { body } = await query('worktree', { dir }).expect(200);
    expect(body.worktree.path).toBe(repo);
    for (const endpoint of ['status', 'stats', 'watch', 'diff', 'branches', 'log', 'commit', 'worktrees', 'compare', 'bases']) {
      await query(endpoint, { repo: dir }).expect(409);
    }
  });

  it('pins the default branch even outside the main directory, then sorts by committer time', async () => {
    const commit = async (dir, date) => {
      await run('git', ['-C', dir, 'commit', '--allow-empty', '-qm', 'change'], {
        env: { ...process.env, GIT_COMMITTER_DATE: date },
      });
    };
    await commit(repo, '2025-01-01T00:00:00Z');
    const trunk = join(home, 'trunk');
    const newer = join(home, 'z');
    await git('worktree', 'add', '-b', 'trunk', trunk);
    await git('update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    await git('worktree', 'add', '--detach', newer);
    await commit(repo, '2025-01-02T00:00:00Z');
    await commit(newer, '2025-01-03T00:00:00Z');
    const { body } = await query('worktrees').expect(200);
    expect(body.worktrees.map(w => w.path)).toEqual([trunk, newer, repo]);
    expect(body.worktrees.map(w => w.committedAt)).toEqual([1,3,2].map(day => Date.UTC(2025,0,day)));
    await git('update-ref', 'refs/remotes/origin/other', 'HEAD');
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other');
    const absent = await query('worktrees').expect(200);
    expect(absent.body.worktrees.map(w => w.path)).toEqual([newer, repo, trunk]);
    await git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    const fallback = await query('worktrees').expect(200);
    expect(fallback.body.worktrees.map(w => w.path)).toEqual([repo, newer, trunk]);
  });

  it('reports an unborn branch without pretending to have a commit', async () => {
    const { body } = await query('worktrees').expect(200);
    expect(body.worktrees).toEqual([{ path: repo, branch: 'main', main: true, locked: false, head: '' }]);
  });

  it('rejects nested directories when the enclosing repository itself is out of bounds', async () => {
    const inside = join(repo, 'allowed');
    await fs.mkdir(inside);
    app = express().use('/api', gitRoutes({ git: createGit({ home: inside }) }));
    for (const endpoint of ['worktrees', 'bases', 'compare']) {
      await query(endpoint, { repo: inside, ref: 'main' }).expect(400, { error: 'outside home' });
    }
  });

  it('matches linked directories to their real repository and hides unavailable and unauthorized paths', async () => {
    await git('commit', '--allow-empty', '-qm', 'init');
    const head = await git('rev-parse', 'HEAD');
    const linked = join(home, '新 目录');
    const detached = join(home, 'review');
    const moved = join(home, 'moved');
    await git('worktree', 'add', '-b', 'feature/功能', linked);
    await git('worktree', 'add', '--detach', detached);
    await git('worktree', 'lock', '--reason', 'test', detached);
    await git('worktree', 'add', '-b', 'secret', join(root, 'private'));
    await git('worktree', 'add', '-b', 'old', moved);
    await fs.rename(moved, moved + '-renamed');
    await git('init', '-q', moved);
    const { body } = await query('worktrees', { repo: linked }).expect(200);
    expect(body.worktrees.map(({ committedAt, ...tree }) => tree)).toEqual(expect.arrayContaining([
      { path: repo, head, branch: 'main', main: true, locked: false },
      { path: linked, head, branch: 'feature/功能', main: false, locked: false },
      { path: detached, head, branch: '', main: false, locked: true },
    ]));
    expect(body.worktrees).toHaveLength(3);
    await query('worktrees', { repo: join(root, 'private') }).expect(400);
  });
});

describe('Git branch review', () => {
  it('uses local remote HEAD, not the feature upstream, and only compares enumerated refs', async () => {
    await git('commit', '--allow-empty', '-qm', 'first');
    await git('switch', '-q', '-c', 'feature');
    await git('remote', 'add', 'origin', 'https://invalid.example.org/repo');
    for (const branch of ['feature', 'main']) await git('update-ref', 'refs/remotes/origin/' + branch, 'HEAD');
    await git('branch', '--set-upstream-to', 'origin/feature');
    expect((await query('bases').expect(200)).body).toEqual({
      refs: ['main', 'origin/feature', 'origin/main'], preferred: null,
    });
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect((await query('bases').expect(200)).body.preferred).toBe('origin/main');
    await query('compare', { ref: 'origin/main' }).expect(200);
    for (const ref of ['HEAD~1', '--help', 'main...HEAD', 'unknown']) {
      await query('compare', { ref }).expect(400);
    }
    await git('switch', '-q', 'main');
    expect((await query('bases').expect(200)).body.preferred).toBeNull();
  });

  it('pins the fork point and tip while excluding base-only commits and working files', async () => {
    const oldPath = '原名\tfile';
    const path = '新名\nfile';
    await fs.writeFile(join(repo, oldPath), 'unchanged\n');
    await git('add', '.');
    await git('commit', '-qm', 'initial');
    const base = await git('rev-parse', 'HEAD');
    await git('branch', 'feature');
    await fs.writeFile(join(repo, 'base-only'), 'later');
    await git('add', '.');
    await git('commit', '-qm', 'other side');
    await git('switch', '-q', 'feature');
    await git('mv', oldPath, path);
    await git('commit', '-qm', 'rename');
    await fs.writeFile(join(repo, 'file'), 'new\n');
    await fs.writeFile(join(repo, 'binary'), Buffer.from([0, 1]));
    await git('add', '.');
    await git('commit', '-qm', 'new file');
    const head = await git('rev-parse', 'HEAD');
    await fs.writeFile(join(repo, 'file'), 'uncommitted\n');
    const index = await fs.readFile(join(repo, '.git', 'index'));
    const { body } = await query('compare', { ref: 'main' }).expect(200);
    expect(body).toEqual({ base, head, commitCount: 2, files: expect.arrayContaining([
      { x: 'R', y: '', oldPath, path, added: 0, removed: 0 },
      { x: 'A', y: '', path: 'file', added: 1, removed: 0 },
      { x: 'A', y: '', path: 'binary' },
    ]) });
    expect(body.files).toHaveLength(3);
    expect(await fs.readFile(join(repo, '.git', 'index'))).toEqual(index);
    await git('commit', '-qam', 'next version');
    const { diff, stamp } = (await query('diff', { base, head, path: 'file' }).expect(200)).body;
    expect(stamp).toBeUndefined();
    expect(diff).toContain('+new');
    expect(diff).not.toContain('uncommitted');
    expect(await git('branch', '--show-current')).toBe('feature');
  });

  it('counts empty commits even if the two trees match', async () => {
    await git('commit', '--allow-empty', '-qm', 'first');
    await git('switch', '-qc', 'topic');
    await git('commit', '--allow-empty', '-qm', 'second');
    expect((await query('compare', { ref: 'main' }).expect(200)).body).toMatchObject({ commitCount: 1, files: [] });
  });

  it('explains unrelated histories rather than returning a misleading clean state', async () => {
    await git('commit', '--allow-empty', '-qm', 'first');
    await git('switch', '--orphan', 'new-root');
    await query('compare', { ref: 'main' }).expect(400, { error: 'no commits' });
    await git('commit', '--allow-empty', '-qm', 'other root');
    await query('compare', { ref: 'main' }).expect(400, { error: 'no common ancestor' });
  });
});

describe('live Git review', () => {
  it('detects file, index and HEAD changes without refreshing immutable snapshots', async () => {
    const path = '目录/new + #1';
    await fs.mkdir(join(repo, '目录'));
    const file = join(repo, path);
    const watch = async () => (await query('watch', { path }).expect(200)).body.stamp;
    await fs.writeFile(file, 'first\n');
    const initial = await watch();
    expect(initial).toMatch(/^[a-f0-9]{64}$/);
    expect((await query('diff', { path, untracked: 1 }).expect(200)).body.stamp).toEqual(initial);
    await fs.appendFile(file, 'next\n');
    const edited = await watch();
    expect(edited).not.toBe(initial);
    await git('add', path);
    const staged = await watch();
    expect(staged).not.toBe(edited);
    expect((await query('diff', { path, staged: 1 }).expect(200)).body.stamp).toBe(staged);
    await fs.writeFile(join(repo, 'other'), 'other');
    await git('add', 'other');
    expect(await watch()).toBe(staged);
    await git('commit', '-qm', 'save');
    const committed = await watch();
    expect(committed).not.toBe(staged);
    const commit = await git('rev-parse', 'HEAD');
    expect((await query('diff', { path, commit }).expect(200)).body).not.toHaveProperty('stamp');
    await fs.unlink(file);
    const removed = await watch();
    expect(removed).not.toBe(committed);
    expect((await query('diff', { path, unstaged: 1 }).expect(200)).body.stamp).toBe(removed);
  });

  it('does not traverse symlink parents or report ignored file edits', async () => {
    await fs.symlink(root, join(repo, 'link'));
    for (const path of ['../file', '/tmp/file', 'link/file', '.git/config']) {
      await query('watch', { path }).expect(400);
    }
    await query('watch', { repo: root, path: 'file' }).expect(400);
    await fs.writeFile(join(repo, '.gitignore'), 'hidden\n');
    const before = (await query('watch', { path: 'hidden' }).expect(200)).body;
    await fs.writeFile(join(repo, 'hidden'), 'secret');
    await query('watch', { path: 'hidden' }).expect(200, before);
  });
});
