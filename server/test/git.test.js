import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { gitRoutes } from '../src/routes/git.js';
import { createGit } from '../src/git.js';

const run = promisify(execFile);
let home, repo, sub, clean, git;

async function gitC(cwd, ...args) { await run('git', ['-C', cwd, ...args]); }

beforeAll(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'gitviewer-'));
  repo = join(home, 'proj');
  await fs.mkdir(repo);
  await gitC(repo, 'init', '-q', '-b', 'main');
  await gitC(repo, 'config', 'user.email', 't@t');
  await gitC(repo, 'config', 'user.name', 'T');
  await fs.writeFile(join(repo, 'a.txt'), 'hello\n');
  await gitC(repo, 'add', '.');
  await gitC(repo, 'commit', '-qm', 'first');
  await fs.writeFile(join(repo, 'a.txt'), 'hello world\n');   // working-tree change
  await fs.writeFile(join(repo, 'b.txt'), 'new\n');           // untracked
  // clean repo (nothing uncommitted)
  clean = join(home, 'clean');
  await fs.mkdir(clean);
  await gitC(clean, 'init', '-q', '-b', 'main');
  await gitC(clean, 'config', 'user.email', 't@t');
  await gitC(clean, 'config', 'user.name', 'T');
  await fs.writeFile(join(clean, 'c.txt'), 'clean\n');
  await gitC(clean, 'add', '.');
  await gitC(clean, 'commit', '-qm', 'init');
  // monorepo sibling
  sub = join(home, 'mono');
  await fs.mkdir(sub);
  for (const name of ['fe', 'be']) {
    const d = join(sub, name);
    await fs.mkdir(d);
    await gitC(d, 'init', '-q', '-b', 'main');
  }
  git = createGit({ home });
});

afterAll(async () => { await fs.rm(home, { recursive: true, force: true }); });

describe('detectRepos', () => {
  it('treats a repo dir as a single repo', async () => {
    const out = await git.detectRepos(repo);
    expect(out.repos.map((r) => r.path)).toEqual([repo]);
    expect(out.repos[0].branch).toBe('main');
    expect(out.repos[0].dirty).toBe(true);
  });
  it('expands a parent one level down into child repos', async () => {
    const out = await git.detectRepos(sub);
    expect(out.repos.map((r) => r.name).sort()).toEqual(['be', 'fe']);
  });
  it('rejects a path outside home', async () => {
    expect((await git.detectRepos('/etc')).error).toBe('outside home');
  });
  it('accepts a repo under an extra root outside home', async () => {
    // A second temp tree, NOT under `home`, handed in as an extra root — mirrors the /tmp allow-list the
    // default git shares with the file/doc browser. Without extraRoots this same repo is 'outside home'.
    const alt = await fs.mkdtemp(join(tmpdir(), 'gitviewer-alt-'));
    try {
      const r = join(alt, 'proj');
      await fs.mkdir(r);
      await gitC(r, 'init', '-q', '-b', 'main');
      const gated = createGit({ home });
      expect((await gated.detectRepos(r)).error).toBe('outside home');
      const opened = createGit({ home, extraRoots: [alt] });
      const out = await opened.detectRepos(r);
      expect(out.error).toBeUndefined();
      expect(out.repos.map((x) => x.path)).toEqual([r]);
    } finally {
      await fs.rm(alt, { recursive: true, force: true });
    }
  });
});

describe('worktree', () => {
  it('resolves a nested cwd to its Git worktree root', async () => {
    const nested = join(repo, 'src', 'feature');
    await fs.mkdir(nested, { recursive: true });
    const realRepo = await fs.realpath(repo);
    await expect(git.worktree(nested)).resolves.toEqual({
      worktree: { path: realRepo },
    });
  });

  it('returns null for a non-Git directory', async () => {
    await expect(git.worktree(home)).resolves.toEqual({ worktree: null });
  });

  it('keeps the existing path boundary', async () => {
    expect((await git.worktree('/etc')).error).toBe('outside home');
  });
});

describe('status', () => {
  it('lists working-tree + untracked changes with XY codes', async () => {
    const out = await git.status(repo);
    const byPath = Object.fromEntries(out.changes.map((c) => [c.path, c]));
    expect(byPath['a.txt'].y).toBe('M');
    expect(byPath['b.txt'].x).toBe('?');
  });
  it('returns empty changes for a clean repo', async () => {
    const out = await git.status(clean);
    expect(out.changes).toEqual([]);
  });
  it('rejects a non-repo dir', async () => {
    expect((await git.status(home)).error).toBe('not a repo');
  });
});

describe('log', () => {
  it('returns commits newest-first with parsed fields', async () => {
    const out = await git.log(repo, 10);
    expect(out.commits[0].subject).toBe('first');
    expect(out.commits[0].short).toHaveLength(7);
    expect(out.commits[0].hash).toHaveLength(40);
    expect(out.commits[0].author).toBe('T');
    expect(typeof out.commits[0].relDate).toBe('string');
  });
  it('reads a named branch read-only (no checkout)', async () => {
    await gitC(repo, 'branch', 'feature');   // points at HEAD; never switches the work tree
    const out = await git.log(repo, 10, 'feature');
    expect(out.commits[0].subject).toBe('first');
  });
  it('rejects an option-injection ref', async () => {
    expect((await git.log(repo, 10, '--output=/tmp/x')).error).toBe('bad ref');
    expect((await git.log(repo, 10, '../evil')).error).toBe('bad ref');
  });
  it('distinguishes an unborn HEAD from unreadable refs', async () => {
    const dir = join(home, 'unborn');
    await gitC(home, 'init', '-q', '-b', 'main', dir);
    expect(await git.log(dir)).toEqual({ commits: [] });
    expect(await git.branches(dir)).toEqual({ branches: [], remoteBranches: [], remotes: [] });
    await fs.writeFile(join(dir, '.git/packed-refs'), 'invalid\n');
    expect(await git.log(dir)).toMatchObject({ status: 500 });
    expect(await git.branches(dir)).toMatchObject({ status: 500 });
  });
  it('returns empty commits for a nonexistent ref', async () => {
    expect((await git.log(repo, 10, 'no-such-branch')).commits).toEqual([]);
  });
});

describe('branches', () => {
  it('marks the current branch', async () => {
    const out = await git.branches(repo);
    const main = out.branches.find((b) => b.name === 'main');
    expect(main.current).toBe(true);
  });
  it('reports divergence and distinguishes a deleted upstream from a synchronized branch', async () => {
    const tracking = join(home, 'tracking');
    await gitC(home, 'clone', '-q', clean, tracking);
    await gitC(tracking, 'config', 'user.email', 't@t');
    await gitC(tracking, 'config', 'user.name', 'T');
    await gitC(tracking, 'commit', '--allow-empty', '-qm', 'local change');
    await gitC(tracking, 'switch', '--detach', 'origin/main');
    await gitC(tracking, 'commit', '--allow-empty', '-qm', 'remote change');
    await gitC(tracking, 'commit', '--allow-empty', '-qm', 'second remote change');
    await gitC(tracking, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await gitC(tracking, 'switch', 'main');

    const divergence = await git.branches(tracking);
    expect(divergence.branches.find(branch => branch.current)).toMatchObject({
      name: 'main', upstream: 'origin/main', ahead: 1, behind: 2,
    });

    await gitC(tracking, 'update-ref', '-d', 'refs/remotes/origin/main');
    const gone = await git.branches(tracking);
    expect(gone.branches.find(branch => branch.current)).toMatchObject({
      upstream: 'origin/main', upstreamGone: true,
    });
  });
});

describe('diff', () => {
  it('returns unified diff for a working-tree change', async () => {
    const out = await git.diff(repo, { path: 'a.txt' });
    expect(out.diff).toContain('-hello');
    expect(out.diff).toContain('+hello world');
    expect(out.truncated).toBe(false);
  });
  it('rejects an option-injection path', async () => {
    expect((await git.diff(repo, { path: '--output=/tmp/x' })).error).toBe('bad path');
  });
});

describe('commit', () => {
  it('returns message + changed files for a hash', async () => {
    const hash = (await git.log(repo, 1)).commits[0].hash;
    const out = await git.commit(repo, hash);
    expect(out.message).toContain('first');
    expect(out.files.map((f) => f.path)).toContain('a.txt');
  });
  it('returns { error: "git error" } for a well-formed but nonexistent hash', async () => {
    const out = await git.commit(repo, 'deadbeef');
    expect(out.error).toBe('git error');
    expect(out.status).toBe(500);
  });
});

describe('untracked files', () => {
  let project;
  const css = 'devtools/console/css/';
  const path = css + '主题 -> a\n.css';
  const preview = (path) => git.diff(project, { path, untracked: true });

  beforeAll(async () => {
    project = join(home, 'untracked');
    await gitC(home, 'init', '-q', project);
    await fs.mkdir(join(project, css, 'assets'), { recursive: true });
    await fs.writeFile(join(project, '.gitignore'), '*.ignored\n');
    await fs.writeFile(join(project, 'devtools/console/index.html'), '');
    await gitC(project, 'add', '.');
    await fs.writeFile(join(project, css, 'secret.ignored'), 'hidden\n');
    await fs.writeFile(join(project, path), 'body {\n  color: red;\n}');
    await fs.writeFile(join(project, css, 'assets/example'), 'ok');
  });

  it('expands exactly one level, respects ignore rules and leaves index intact', async () => {
    const index = join(project, '.git/index');
    const before = await fs.readFile(index);
    expect((await git.status(project)).changes).toContainEqual({ x: '?', y: '?', path: css });
    expect((await git.status(project, css)).changes.map(c => c.path).sort()).toEqual([css + 'assets/', path].sort());
    expect((await git.status(project, css + 'assets/')).changes.map(c => c.path)).toEqual([css + 'assets/example']);
    const result = await preview(path);
    expect(result.diff).toContain('@@ -0,0 +1,3 @@\n+body {\n+  color: red;\n+}\n');
    expect(result.diff.match(/^diff --git/gm)).toHaveLength(1);
    expect(await fs.readFile(index)).toEqual(before);
  });

  it('exposes only the requested directory, file and reason via the read-only routes', async () => {
    const app = express().use('/api', gitRoutes({ git }));
    const status = await request(app).get('/api/git/status').query({ repo: project, directory: css }).expect(200);
    expect(status.body.changes).toHaveLength(2);
    const query = path => request(app).get('/api/git/diff').query({ repo: project, path, untracked: 1 }).expect(200);
    expect((await query(path)).body.diff).toContain('+body {');
    expect((await query('not-here')).body.kind).toBe('missing');
  });

  it('does not serve tracked, ignored or stale files, pathspecs or symlink targets', async () => {
    for (const path of ['.gitignore', css + 'secret.ignored', css + '*', 'missing']) {
      expect(await preview(path)).toMatchObject({ diff: '', kind: 'missing' });
    }
    expect((await preview('../clean/c.txt')).status).toBe(400);
    expect((await git.status(project, '../clean/')).status).toBe(400);
    await fs.symlink(clean, join(project, 'other'));
    expect(await preview('other')).toMatchObject({ diff: '', kind: 'link' });
    expect((await preview('other/c.txt')).diff || '').toBe('');
  });

  it('distinguishes non-text and oversized files before first commit', async () => {
    for (const [kind, content] of [['binary', 'x\0y'], ['empty', ''], ['large', '字'.repeat(180_000)]]) {
      await fs.writeFile(join(project, kind), content);
      expect(await preview(kind)).toMatchObject({ diff: '', kind });
    }
  });
});

describe('file review', () => {
  let project;
  const name = '中 文\t-> 新\nfile';
  const query = (route, params = {}) => {
    const app = express().use('/api', gitRoutes({ git }));
    return request(app).get('/api/git/' + route).query({ repo: project, ...params }).expect(200).then(res => res.body);
  };

  beforeEach(async () => {
    project = await fs.mkdtemp(join(home, 'review-'));
    await gitC(home, 'clone', '-q', clean, project);
    await gitC(project, 'config', 'user.email', 't@t');
    await gitC(project, 'config', 'user.name', 'T');
  });

  it('counts the net change against HEAD, excluding untracked text and binary content', async () => {
    const file = join(project, 'c.txt');
    const original = await fs.readFile(file);
    await fs.writeFile(file, 'temporary\n');
    await fs.writeFile(join(project, 'bin'), Buffer.from([0, 1]));
    await gitC(project, 'add', '.');
    await fs.writeFile(join(project, 'untracked'), 'hello\n');
    await fs.writeFile(file, original);
    expect((await query('stats')).summary).toEqual({ added: 0, removed: 0 });
    await fs.writeFile(file, 'net\nchange\n');
    expect((await query('stats')).summary).toEqual({ added: 2, removed: 1 });
  });

  it('separates staged from further modifications in both counts and diff', async () => {
    const file = join(project, 'c.txt');
    await fs.writeFile(file, 'staged\n');
    await gitC(project, 'add', '.');
    await fs.appendFile(file, 'unstaged\n');
    expect((await query('status')).changes).toEqual([{ x: 'M', y: 'M', path: 'c.txt' }]);
    expect((await query('stats')).stats).toEqual([{ path: 'c.txt', stagedAdded: 1, stagedRemoved: 1, added: 1, removed: 0 }]);
    const { diff } = await query('diff', { path: 'c.txt', staged: 1 });
    expect(diff).toContain('+staged');
    expect(diff).not.toContain('unstaged');
    const working = await query('diff', { path: 'c.txt', unstaged: 1 });
    expect(working.diff).toContain('+unstaged');
    expect(working.diff).not.toContain('+staged');
  });

  it('keeps the context marker for blank lines so copied line numbers stay exact', async () => {
    await gitC(project, 'config', 'diff.suppressBlankEmpty', 'true');
    const file = join(project, 'c.txt');
    await fs.writeFile(file, 'first\n\nold\n');
    await gitC(project, 'commit', '-qam', 'before');
    await fs.writeFile(file, 'first\n\nnew\n');
    expect((await query('diff', { path: 'c.txt', unstaged: 1 })).diff).toContain(' first\n \n-old\n+new');
    await gitC(project, 'commit', '-qam', 'after');
    const [head, base] = (await query('log')).commits;
    for (const selector of [{ commit: head.hash }, { base: base.hash, head: head.hash }]) {
      expect((await query('diff', { path: 'c.txt', ...selector })).diff).toContain(' first\n \n-old\n+new');
    }
  });

  it('keeps both names and metadata for staged and committed renames', async () => {
    await gitC(project, 'mv', 'c.txt', name);
    const rename = { path: name, oldPath: 'c.txt' };
    expect((await query('status')).changes).toEqual([{ x: 'R', y: '', ...rename }]);
    expect((await query('diff', { ...rename, staged: 1 })).kind).toBe('metadata');
    await gitC(project, 'commit', '-qm', 'rename');
    const hash = (await query('log')).commits[0].hash;
    expect((await query('commit', { hash })).files).toEqual([{ x: 'R', y: '', ...rename, added: 0, removed: 0 }]);
    const detail = await query('diff', { ...rename, commit: hash });
    expect(detail.kind).toBe('metadata');
    expect(detail.diff).toContain('rename from c.txt');
    expect((await git.diff(project, { ...rename, oldPath: '../other' })).status).toBe(400);
    expect((await git.diff(project, { path: name, base: '--help', head: hash })).status).toBe(400);
  });

  it('reads root and merge commits, including first-parent files, with a Chinese ref', async () => {
    // With equal timestamps, git log can list the side commit after the root.
    const { stdout: root } = await run('git', ['-C', project, 'rev-parse', 'HEAD']);
    await gitC(project, 'switch', '-qc', 'feature/查看');
    await fs.writeFile(join(project, 'side'), 'merged\n');
    await gitC(project, 'add', '.');
    await gitC(project, 'commit', '-qm', 'side');
    await gitC(project, 'switch', '-q', 'main');
    await gitC(project, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature/查看');
    expect((await query('log', { ref: 'feature/查看' })).commits[0].subject).toBe('side');
    const { commits } = await query('log');
    const hash = commits[0].hash;
    expect(await query('commit', { hash })).toMatchObject({ merge: true, files: [{ path: 'side' }] });
    expect((await query('diff', { path: 'side', commit: hash })).diff).toContain('+merged');
    expect((await query('diff', { path: 'c.txt', commit: root.trim() })).diff).toContain('+clean');
  });

  it('reports executable changes, binary content, literal pathspecs and deleted files', async () => {
    await gitC(project, 'update-index', '--chmod=+x', 'c.txt');
    const mode = await query('diff', { path: 'c.txt', staged: 1 });
    expect(mode.kind).toBe('metadata');
    expect(mode.diff).toContain('new mode 100755');
    await fs.writeFile(join(project, 'c.txt'), Buffer.from([65, 0]));
    expect((await query('diff', { path: 'c.txt', unstaged: 1 })).kind).toBe('binary');
    expect((await query('diff', { path: '*', unstaged: 1 })).kind).toBe('missing');
    await fs.unlink(join(project, 'c.txt'));
    expect((await query('diff', { path: 'c.txt', unstaged: 1 })).diff).toContain('-clean');
  });

  it('uses the authorized top-level from a subdirectory and never returns a parent outside it', async () => {
    const nested = join(project, 'nested');
    await fs.mkdir(nested);
    expect((await git.detectRepos(nested)).repos[0].path).toBe(await fs.realpath(project));
    const limited = createGit({ home: nested });
    for (const lookup of [limited.status, limited.worktree, limited.log, limited.detectRepos]) {
      expect((await lookup(nested)).error).toBe('outside home');
    }
  });
});
