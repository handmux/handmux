import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitService } from './git.js';

const active = new Set<string>();
const invalid = (error: string, status = 400) => ({ error, status });
const ssh = 'ssh -F /dev/null -oBatchMode=yes -oStrictHostKeyChecking=yes -oForwardAgent=no -oClearAllForwardings=yes -oConnectTimeout=10';

interface Options {
  input?: string;
  objects?: string;
  network?: boolean;
  allowMissing?: boolean;
}

// A separate runner for the confirmed write path. No inherited Git overrides,
// prompts or helpers. Do not forward stderr (it can contain URLs and credentials).
function run(cwd: string, args: string[], signal: AbortSignal | null, options: Options = {}): Promise<string> {
  signal?.throwIfAborted();
  const env = {
    PATH: process.env.PATH, LC_ALL: 'C', HOME: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: options.network ? 'https:ssh' : '',
    GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'ssh', SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    ...(options.objects && { GIT_OBJECT_DIRECTORY: options.objects }),
  };
  return new Promise((resolve, reject) => {
    const child = spawn('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=',
      '-c', 'http.followRedirects=false', ...args,
    ], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    // Git can spawn transport and pack helpers. Cancel the process group, not just Git.
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    };
    signal?.addEventListener('abort', stop, { once: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 8 * 1024 * 1024) stop();
    });
    // Wait for close even on a broken pipe, so cleanup cannot race the child.
    let brokenPipe = false;
    child.stdin.on('error', () => { brokenPipe = true; });
    child.stdin.end(options.input);
    child.on('error', reject);
    child.on('close', code => {
      signal?.removeEventListener('abort', stop);
      if (!brokenPipe && (code === 0 || (options.allowMissing && code === 1))) resolve(output);
      else reject(new Error('git command failed'));
    });
  });
}

export async function configuredRemotes(cwd: string, signal = AbortSignal.timeout(7000)) {
  const output = await run(cwd, [
    'config', '--local', '--no-includes', '-z', '--get-regexp', '^remote\\..*\\.(url|fetch)$',
  ], signal, { allowMissing: true });
  const remotes = new Map<string, { url: string; refspecs: string[] }>();
  for (const entry of output.split('\0')) {
    const match = /^remote\.(.+)\.(url|fetch)\n(.*)$/s.exec(entry);
    if (!match?.[1]) continue;
    const remote = remotes.get(match[1]) ?? { url: '', refspecs: [] };
    if (match[2] === 'fetch') remote.refspecs.push(match[3] ?? '');
    else if (!remote.url) remote.url = match[3] ?? '';
    remotes.set(match[1], remote);
  }
  return remotes;
}

// Respect single-branch clones. Never widen an exclusion or apply a custom
// destination, especially mappings to local branches, tags or another remote.
function supportedRefspec(remote: string, specs: string[]) {
  const spec = specs[0];
  if (!spec || specs.length !== 1) return false;
  const branch = /^\+refs\/heads\/([^:]+):/.exec(spec)?.[1];
  return !!branch && (branch === '*' || !branch.includes('*'))
    && spec === '+refs/heads/' + branch + ':refs/remotes/' + remote + '/' + branch;
}

function supported(url: string) {
  // Avoid credential-bearing HTTP URLs, remote helpers, paths and command-like hosts.
  if (/[\s\\\x00-\x1f\x7f]/.test(url)) return false;
  if (/^https:\/\/[a-z0-9][a-z0-9.-]*(?::\d+)?\/[^?#]+$/i.test(url)) return true;
  return /^(?:ssh:\/\/(?:[\w.][\w.-]*@)?[a-z0-9][a-z0-9.-]*(?::\d+)?\/|[\w.][\w.-]*@[a-z0-9][a-z0-9.-]*:)[\w./+~-]+$/i.test(url);
}

// Git may otherwise follow directory symlinks into a different namespace. Check
// the actual destination paths, including nested branch and reflog directories.
async function checkDestinations(common: string, paths: Set<string>) {
  for (const path of paths) {
    const stat = await fs.lstat(join(common, path)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat?.isSymbolicLink()) throw new Error('unsafe git directory');
  }
}

async function refresh(cwd: string, common: string, remote: string, url: string, refspec: string, signal: AbortSignal) {
  const prefix = 'refs/remotes/' + remote + '/';
  const objects = join(common, 'objects');
  const format = (await run(cwd, ['rev-parse', '--show-object-format'], signal)).trim();
  if (format !== 'sha1' && format !== 'sha256') throw new Error('unsupported object format');
  const temp = await fs.mkdtemp(join(tmpdir(), 'handmux-fetch-'));
  try {
    // Never run a network-capable command with the source repository's config.
    // Share only objects. Seed negotiation with existing tips for incremental fetches.
    await run(temp, ['init', '--bare', '--template=', '--object-format=' + format], signal);
    const list = ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)'];
    const before = await run(cwd, [...list, prefix, 'refs/heads'], signal);
    const previous = new Map<string, string>();
    const tips = new Set<string>();
    for (const row of before.split('\n')) {
      const [name, oid, symbolic] = row.split('\t');
      if (!name || !oid || name === prefix + 'HEAD') continue;
      if (name.startsWith(prefix)) {
        if (symbolic) throw new Error('symbolic tracking branch');
        previous.set(name, oid);
      }
      tips.add(oid);
    }
    const seed = Array.from(tips, id => 'create refs/handmux/' + id + ' ' + id + '\n').join('');
    if (seed) await run(temp, ['update-ref', '--stdin'], signal, { objects, input: seed });
    await run(temp, [
      'fetch', '--atomic', '--no-tags', '--no-prune', '--no-recurse-submodules',
      '--no-write-fetch-head', '--no-auto-maintenance', '--', url, refspec,
    ], signal, { objects, network: true });
    const after = await run(temp, [...list, prefix], signal, { objects });
    const updates: string[] = [];
    const destinations = new Set<string>(['logs']);
    for (const row of after.split('\n')) {
      const [name, oid] = row.split('\t');
      if (!name?.startsWith(prefix) || !oid || name === prefix + 'HEAD') continue;
      const old = previous.get(name);
      if (old === oid) continue;
      let path = '';
      for (const part of name.split('/')) {
        path += (path ? '/' : '') + part;
        destinations.add(path);
        destinations.add('logs/' + path);
      }
      updates.push(old ? 'update ' + name + ' ' + oid + ' ' + old : 'create ' + name + ' ' + oid);
    }
    // Atomic compare-and-swap: respect external fetches and never follow symrefs.
    if (updates.length) {
      await checkDestinations(common, destinations);
      const current = (await configuredRemotes(cwd, signal)).get(remote);
      if (current?.url !== url || current.refspecs.length !== 1 || current.refspecs[0] !== refspec) {
        throw new Error('remote changed');
      }
      // Cancellation is safe until the local transaction starts. Killing Git while
      // publishing could leave stale lockfiles. Bound contention via Git's own locks.
      signal.throwIfAborted();
      await run(temp, ['--git-dir=' + common, '-c', 'core.filesRefLockTimeout=100',
        '-c', 'core.packedRefsTimeout=1000', 'update-ref', '--no-deref', '--stdin'], null,
        { input: updates.join('\n') + '\n' });
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

type Resolve = GitService['resolveRepo'];

export function createGitFetch(root: Resolve, resolve: Resolve): GitService['fetch'] {
  return async (repo, remote, confirmed, client) => {
    if (confirmed !== true) return invalid('confirmation required');
    if (typeof remote !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u.test(remote)
      || remote.includes('..') || remote.endsWith('.') || remote.endsWith('.lock')) return invalid('bad remote');
    const timeout = AbortSignal.timeout(45_000);
    const signal = client ? AbortSignal.any([timeout, client]) : timeout;
    const r = await root(repo);
    if ('error' in r) return r;
    try {
      const common = (await run(r.real, ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal)).replace(/\n$/, '');
      const dir = await resolve(common);
      if ('error' in dir || dir.real !== common || await fs.realpath(join(common, 'objects')) !== join(common, 'objects')) {
        return invalid('repository unavailable');
      }
      if (active.has(common) || active.size >= 2) return invalid('fetch busy', 409);
      active.add(common);
      try {
        const remotes = await configuredRemotes(r.real, signal);
        const entry = remotes.get(remote);
        if (!entry) return invalid('bad remote');
        if (!supported(entry.url) || !supportedRefspec(remote, entry.refspecs)
          || [...remotes.keys()].some(key => key.startsWith(remote + '/'))) return invalid('unsupported remote');
        const entries = await fs.readdir(join(common, 'objects'), { withFileTypes: true });
        if (entries.some(entry => entry.isSymbolicLink())) return invalid('repository unavailable');
        await refresh(r.real, common, remote, entry.url, entry.refspecs[0]!, signal);
        return { ok: true };
      } finally { active.delete(common); }
    } catch {
      if (timeout.aborted) return invalid('fetch timed out', 504);
      if (client?.aborted) return invalid('fetch cancelled', 499);
      return invalid('fetch failed', 502);
    }
  };
}
