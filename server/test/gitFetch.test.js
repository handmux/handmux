import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import express from 'express';
import request from 'supertest';
import { createGit } from '../src/git.js';
import { gitRoutes } from '../src/routes/git.js';

const exec = promisify(execFile);
let root, repo, origin, app, service;
const git = async (cwd, ...args) => (await exec('git', ['-C', cwd, ...args])).stdout.trim();
const query = (path, params = {}) => request(app).get('/git/' + path).query({ repo, ...params });
const fetchRemote = (options = {}) => request(app).post('/git/fetch').send({ repo, remote: 'origin', confirmed: true, ...options });
const read = name => fs.readFile(join(root, name), 'utf8');

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'hm-remote-')));
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'xdg'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
  vi.stubEnv('SSH_AUTH_SOCK', join(root, 'agent'));
  repo = join(root, 'home', 'project');
  origin = join(root, 'source');
  for (const cwd of [repo, origin]) {
    await fs.mkdir(cwd, { recursive: true });
    await git(cwd, 'init', '-qb', 'main');
    await git(cwd, 'config', 'user.email', 'test@example.org');
    await git(cwd, 'config', 'user.name', 'Test');
    await git(cwd, 'commit', '--allow-empty', '-qm', cwd === repo ? 'local' : 'remote');
  }
  // Only the transport is replaced. The peer executes a real, local git-upload-pack.
  await fs.writeFile(join(root, 'ssh'), [
    '#!/bin/sh',
    'dir=$(dirname "$0")',
    'echo "$@" >>"$dir/calls"',
    'echo "$HOME|$SSH_AUTH_SOCK|$SSH_ASKPASS_REQUIRE" >"$dir/environment"',
    'if test -f "$dir/change"; then git config --file "$dir/home/project/.git/config" remote.origin.url git@example.invalid:new; fi',
    'if test -f "$dir/hang"; then sleep 30; exit 1; fi',
    'if test -f "$dir/error"; then cat "$dir/error" >&2; exit 1; fi',
    'exec git upload-pack "$dir/source"',
  ].join('\n'), { mode: 0o755 });
  vi.stubEnv('PATH', root + ':' + process.env.PATH);
  await git(repo, 'remote', 'add', 'origin', 'git@example.invalid:team/project.git');
  service = createGit({ home: join(root, 'home') });
  app = express().use(gitRoutes({ git: service }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

it('lists unfetched remotes, exact local and remote names and resolves only real branch histories', async () => {
  await git(repo, 'remote', 'add', 'new', 'https://example.invalid/repo');
  expect((await query('branches').expect(200)).body).toMatchObject({ remotes: ['new', 'origin'], remoteBranches: [] });
  const name = 'origin/修复/+&;abc';
  await git(repo, 'branch', name);
  await git(repo, 'commit', '--allow-empty', '-qm', 'next');
  await git(repo, 'update-ref', 'refs/remotes/' + name, 'HEAD');
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/' + name);
  const { body } = await query('branches').expect(200);
  expect(body.branches.map(branch => branch.name)).toEqual(['main', name]);
  expect(body.remoteBranches).toEqual([name]);
  const subject = async ref => (await query('log', { ref }).expect(200)).body.commits[0].subject;
  expect(await subject(name)).toBe('local');
  expect(await subject('refs/heads/' + name)).toBe('local');
  expect(await subject('refs/remotes/' + name)).toBe('next');
  for (const ref of ['origin/main~1', 'HEAD^', 'HEAD@{0}', 'main..main', '--all', 'refs/remotes/origin/*']) {
    await query('log', { ref }).expect(400);
  }
  await expect(read('calls')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('refuses unconfirmed requests, paths outside the selected root, and unconfigured or unsafe remotes', async () => {
  for (const confirmed of [undefined, false, 'true', 1]) await fetchRemote({ confirmed }).expect(400, { error: 'confirmation required' });
  await fetchRemote({ repo: origin }).expect(400);
  await fs.mkdir(join(repo, 'child'));
  await fetchRemote({ repo: join(repo, 'child') }).expect(409);
  for (const remote of ['--all', 'other', '../outside', 'origin:main', 'origin;id', ['origin']]) {
    await fetchRemote({ remote }).expect(400, { error: 'bad remote' });
  }
  for (const url of [origin, 'file://' + origin, 'git://example.invalid/project', 'ext::anything',
    'https://user:secret@example.invalid/x', 'ssh://-oProxyCommand=bad/x']) {
    await git(repo, 'config', 'remote.origin.url', url);
    await fetchRemote().expect(400, { error: 'unsupported remote' });
  }
  await expect(read('calls')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('fetches incrementally from a linked worktree, isolating config, hooks, tags, local refs and files', async () => {
  const tree = join(root, 'home', 'linked');
  await git(repo, 'worktree', 'add', '-qb', 'topic', tree);
  await git(origin, 'tag', 'release');
  await git(origin, 'branch', 'new');
  await git(repo, 'update-ref', 'refs/remotes/other/main', 'HEAD');
  await git(repo, 'update-ref', 'refs/remotes/origin/old', 'HEAD');
  const local = await git(repo, 'rev-parse', 'HEAD');
  await fs.writeFile(join(tree, 'pending'), 'mine');
  await git(tree, 'add', 'pending');
  const status = await git(tree, 'status', '--porcelain');
  const marker = join(root, 'unsafe');
  await fs.writeFile(join(repo, '.git/hooks/reference-transaction'), '#!/bin/sh\ntouch "' + marker + '"\nexit 1\n', { mode: 0o755 });
  await git(repo, 'config', 'remote.origin.mirror', 'true');
  await git(repo, 'config', 'core.sshCommand', 'touch "' + marker + '"');
  await git(repo, 'config', 'credential.helper', '!touch "' + marker + '"');
  await git(repo, 'config', 'url.file:///bad.insteadOf', 'git@example.invalid:');
  await fetchRemote({ repo: tree }).expect(200, { ok: true });
  expect(await git(repo, 'rev-parse', 'refs/remotes/origin/new')).toBe(await git(origin, 'rev-parse', 'HEAD'));
  await git(origin, 'commit', '--allow-empty', '-qm', 'next');
  await fetchRemote().expect(200, { ok: true });
  expect(await git(repo, 'rev-parse', 'origin/main')).toBe(await git(origin, 'rev-parse', 'HEAD'));
  expect(await git(repo, 'log', '-1', '--format=%s', 'origin/main')).toBe('next');
  for (const ref of ['main', 'topic', 'other/main', 'origin/old']) expect(await git(repo, 'rev-parse', ref)).toBe(local);
  expect(await git(repo, 'tag')).toBe('');
  expect(await git(tree, 'status', '--porcelain')).toBe(status);
  expect(await fs.readFile(join(tree, 'pending'), 'utf8')).toBe('mine');
  await expect(read('unsafe')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(join(repo, '.git/FETCH_HEAD'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await read('calls')).toContain('BatchMode=yes');
});

it('does not publish into a replaced remote or through a symlinked remote namespace', async () => {
  await fs.writeFile(join(root, 'change'), '');
  await fetchRemote().expect(502, { error: 'fetch failed' });
  await fs.unlink(join(root, 'change'));
  expect((await query('branches')).body.remoteBranches).toEqual([]);
  await fs.mkdir(join(repo, '.git/refs/remotes'), { recursive: true });
  await fs.symlink(join(repo, '.git/refs/heads'), join(repo, '.git/refs/remotes/origin'));
  const local = await git(repo, 'rev-parse', 'HEAD');
  await fetchRemote().expect(502, { error: 'fetch failed' });
  expect(await git(repo, 'rev-parse', 'HEAD')).toBe(local);
});

it('honors single-branch clones and rejects broader, excluded and redirected mappings', async () => {
  await git(origin, 'branch', 'other');
  await git(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  await fetchRemote().expect(200, { ok: true });
  expect((await query('branches')).body.remoteBranches).toEqual(['origin/main']);
  await git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*');
  await fetchRemote().expect(400, { error: 'unsupported remote' });
  await git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  await git(repo, 'config', '--add', 'remote.origin.fetch', '^refs/heads/other');
  await fetchRemote().expect(400, { error: 'unsupported remote' });
  expect((await query('branches')).body.remoteBranches).toEqual(['origin/main']);
});

it('serializes concurrent worktree fetches, cancels the transport and redacts errors', async () => {
  const tree = join(root, 'home', 'linked');
  await git(repo, 'worktree', 'add', '-qb', 'topic', tree);
  await fs.writeFile(join(root, 'hang'), '');
  const controller = new AbortController();
  const pending = service.fetch(repo, 'origin', true, controller.signal);
  try {
    await vi.waitFor(async () => expect(await read('calls')).toContain('example.invalid'), { timeout: 3000 });
    await fetchRemote({ repo: tree }).expect(409, { error: 'fetch busy' });
  } finally { controller.abort(); }
  await expect(pending).resolves.toEqual({ error: 'fetch cancelled', status: 499 });
  await fs.unlink(join(root, 'hang'));
  await fs.writeFile(join(root, 'error'), '');
  await fetchRemote().expect(502, { error: 'fetch failed' });
  expect((await query('branches')).body.remoteBranches).toEqual([]);
});

it('uses global SSH identity, user configuration and agent with no interactive prompts or repository overrides', async () => {
  await git(repo, 'config', '--global', 'core.sshCommand', 'ssh -i "$HOME/custom key"');
  await git(repo, 'config', '--global', 'url.file:///bad.insteadOf', 'git@example.invalid:');
  await git(repo, 'config', 'core.sshCommand', 'false');
  await fetchRemote().expect(200, { ok: true });
  const call = await read('calls');
  expect(call).toContain('-i ' + join(root, 'home', 'custom key'));
  expect(call).not.toContain('-F /dev/null');
  expect(call).toContain('StrictHostKeyChecking=yes');
  expect(call).toContain('BatchMode=yes');
  expect((await read('environment')).trim()).toBe(join(root, 'home') + '|' + join(root, 'agent') + '|never');
});

it('resolves global includeIf.gitdir for the original repository without applying local SSH commands', async () => {
  const include = join(root, 'home', 'team.gitconfig');
  await git(repo, 'config', '--file', include, 'core.sshCommand', 'ssh -i "$HOME/team-key"');
  await git(repo, 'config', '--global', 'includeIf.gitdir:' + repo + '/.git.path', include);
  await git(repo, 'config', 'core.sshCommand', 'false');
  await expect(service.fetch(repo, 'origin', true)).resolves.toEqual({ ok: true });
  expect(await read('calls')).toContain('-i ' + join(root, 'home', 'team-key'));
});

it('uses only trusted HTTPS helpers in the isolated network step and redacts their output', async () => {
  const realGit = (await exec('which', ['git'])).stdout.trim();
  await git(repo, 'config', 'remote.origin.url', 'https://example.invalid/project');
  await git(repo, 'config', '--global', 'credential.https://example.invalid.helper', '!f() { echo global >"$HOME/helper"; echo username=user; echo password=fake; }; f');
  await git(repo, 'config', 'credential.helper', '!echo unsafe >"$HOME/unsafe"');
  // Intercept HTTPS fetch before any socket opens. Exercise the real credential machinery.
  await fs.writeFile(join(root, 'git'), [
    '#!/bin/sh',
    'case " $* " in',
    '  *" fetch "*)',
    '    printf "protocol=https\\nhost=example.invalid\\n\\n" | "' + realGit + '" credential fill >&2',
    '    echo "fatal: Authentication failed for secret" >&2; exit 1 ;;',
    'esac',
    'exec "' + realGit + '" "$@"',
  ].join('\n'), { mode: 0o755 });
  await fetchRemote().expect(502, { error: 'fetch auth' });
  expect(await read('home/helper')).toBe('global\n');
  await expect(read('home/unsafe')).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([
  ['Permission denied (publickey)', 'fetch auth'],
  ['ssh: Could not resolve hostname', 'fetch network'],
  ['ERROR: Repository not found.', 'fetch access'],
  ['The requested URL returned error: 403', 'fetch access'],
  ['Host key verification failed.', 'fetch host key'],
  ['Connection timed out', 'fetch timed out'],
])('maps %s without forwarding raw messages', async (message, error) => {
  await fs.writeFile(join(root, 'error'), message + ' secret\n');
  await fetchRemote().expect(error === 'fetch timed out' ? 504 : 502, { error });
});
