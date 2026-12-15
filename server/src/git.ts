import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { isUnder } from './docPath.js';
import { createGitReview, parseNumstat, readChangedFiles, type GitReview } from './gitReview.js';
import { defaultExtraRoots } from './docs.js';

// 只读子命令白名单：命令层硬过滤，杜绝任何写操作混入。
const READONLY = new Set(['rev-parse', 'status', 'log', 'for-each-ref', 'diff', 'show', 'diff-tree', 'ls-files', 'merge-base', 'rev-list']);
const MAX_BUFFER = 8 * 1024 * 1024;

export interface GitError {
  error: string;
  status: number;
}

export interface GitRepo {
  name: string;
  path: string;
  branch: string;
  dirty: boolean;
}

export interface GitWorktree {
  path: string;
}

export interface GitChange {
  x: string;
  y: string;
  path: string;
  oldPath?: string;
  added?: number;
  removed?: number;
  stagedAdded?: number;
  stagedRemoved?: number;
}

type GitStats = Omit<GitChange, 'x' | 'y' | 'oldPath'>;

interface GitStatistics {
  stats: GitStats[];
  summary: { added: number; removed: number } | null;
}

export interface GitCommitSummary {
  hash: string;
  short: string;
  subject: string;
  author: string;
  relDate: string;
}

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  upstreamGone?: boolean;
  ahead: number;
  behind: number;
}

export interface GitDiffOptions {
  path?: unknown;
  commit?: unknown;
  staged?: unknown;
  untracked?: unknown;
  unstaged?: unknown;
  oldPath?: unknown;
  base?: unknown;
  head?: unknown;
}

interface GitDiffResult {
  stamp?: string;
  diff: string;
  truncated: boolean;
  kind?: 'binary' | 'empty' | 'metadata' | 'missing' | 'link' | 'conflict' | 'large';
}

export interface GitService extends GitReview {
  resolveRepo(rawPath: unknown): Promise<{ real: string } | GitError>;
  isRepo(dir: string): Promise<boolean>;
  worktree(rawDir: unknown): Promise<{ worktree: GitWorktree | null } | GitError>;
  detectRepos(rawDir: unknown): Promise<{ repos: GitRepo[] } | GitError>;
  status(rawRepo: unknown, directory?: string): Promise<{ changes: GitChange[] } | GitError>;
  stats(rawRepo: unknown): Promise<GitStatistics | GitError>;
  log(rawRepo: unknown, limit?: unknown, ref?: unknown): Promise<{ commits: GitCommitSummary[] } | GitError>;
  branches(rawRepo: unknown): Promise<{ branches: GitBranch[] } | GitError>;
  watch(rawRepo: unknown, path: unknown): Promise<{ stamp: string } | GitError>;
  diff(rawRepo: unknown, options?: GitDiffOptions): Promise<GitDiffResult | GitError>;
  commit(rawRepo: unknown, hash: unknown): Promise<{ message: string; merge?: boolean; files: GitChange[] } | GitError>;
}

interface CreateGitOptions {
  home?: string;
  extraRoots?: readonly unknown[];
}

export function createGit({ home = homedir(), extraRoots = [] }: CreateGitOptions = {}): GitService {
  const realHomeP = fs.realpath(home);
  // Same multi-root allow-list as createDocs: $HOME plus a few roots OUTSIDE it (/tmp, $TMPDIR) so a repo
  // an agent is working in under /tmp is reachable from the phone. Resolved once — realpath'd, deduped,
  // missing ones skipped, extras already inside home dropped (home covers them). Keeps git browsing in
  // lock-step with the file/doc browser; git.js used to be home-only, which rejected legit repos under
  // /tmp with a red "outside home".
  const rootsP = (async () => {
    const rh = await realHomeP;
    const out = [rh];
    for (const root of extraRoots) {
      if (typeof root !== 'string' || !root) continue;
      let real: string;
      try { real = await fs.realpath(root); } catch { continue; } // not present on this host → skip
      if (isUnder(real, rh) || out.includes(real)) continue;   // already covered by home / dup
      out.push(real);
    }
    return out;
  })();
  // The allowed root that contains `real` (longest match wins should roots ever nest), or null.
  const rootOf = (real: string, roots: readonly string[]): string | null => {
    let best: string | null = null;
    for (const root of roots) if (isUnder(real, root) && (!best || root.length > best.length)) best = root;
    return best;
  };

  function git(cwd: string, args: readonly string[]): Promise<string> {
    const sub = args[0];
    const listingWorktrees = sub === 'worktree' && args[1] === 'list';
    if (!sub || (!READONLY.has(sub) && !listingWorktrees)) {
      return Promise.reject(new Error(`blocked subcommand: ${sub}`));
    }
    // The branch parser matches Git's ahead, behind, and gone markers.
    const env = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
    return new Promise((resolve, reject) => {
      const command = ['-C', cwd, '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args];
      execFile('git', command, { maxBuffer: MAX_BUFFER, timeout: 7000, encoding: 'utf8', env }, (err, stdout) => {
        if (err) reject(err); else resolve(stdout);
      });
    });
  }

  async function resolveRepo(rawPath: unknown): Promise<{ real: string } | GitError> {
    if (typeof rawPath !== 'string' || !isAbsolute(rawPath)) return { error: 'not absolute', status: 400 };
    let real: string;
    try { real = await fs.realpath(rawPath); } catch { return { error: 'not found', status: 404 }; }
    if (!rootOf(real, await rootsP)) return { error: 'outside home', status: 400 };
    return { real };
  }

  async function isRepo(dir: string): Promise<boolean> {
    try { return (await git(dir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; }
    catch { return false; }
  }

  async function topLevel(real: string): Promise<{ worktree: GitWorktree | null } | GitError> {
    try {
      const path = (await git(real, ['rev-parse', '--show-toplevel'])).replace(/\n$/, '');
      const top = await resolveRepo(path);
      return 'error' in top ? top : { worktree: { path: top.real } };
    } catch {
      return { worktree: null };
    }
  }

  async function worktree(rawDir: unknown): Promise<{ worktree: GitWorktree | null } | GitError> {
    const r = await resolveRepo(rawDir);
    return 'error' in r ? r : topLevel(r.real);
  }

  // Discovery may start anywhere. Reads must still be in the chosen root, even if a
  // linked worktree was removed and Git would now fall back to its parent repository.
  async function repoRoot(rawRepo: unknown): Promise<{ real: string } | GitError> {
    const r = await resolveRepo(rawRepo);
    if ('error' in r) return r;
    const result = await topLevel(r.real);
    if ('error' in result) return result;
    if (!result.worktree) return { error: 'not a repo', status: 400 };
    if (result.worktree.path !== r.real) return { error: 'worktree changed', status: 409 };
    return r;
  }

  // `realDir` is used for git operations; `displayPath` is what we expose (the caller's original path,
  // avoiding macOS /private/var vs /var confusion when the caller passed a non-realpath'd path).
  async function repoMeta(realDir: string, displayPath?: string | null): Promise<GitRepo> {
    const p = displayPath ?? realDir;
    let branch = 'HEAD';
    try { branch = (await git(realDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { /* empty repo */ }
    let dirty = false;
    try { dirty = (await git(realDir, ['status', '--porcelain'])).trim().length > 0; } catch { /* ignore */ }
    return { name: basename(p), path: p, branch, dirty };
  }

  async function detectRepos(rawDir: unknown): Promise<{ repos: GitRepo[] } | GitError> {
    const r = await resolveRepo(rawDir);
    if ('error' in r) return r;
    const top = await topLevel(r.real);
    if ('error' in top) return top;
    if (top.worktree) {
      const path = top.worktree.path;
      return { repos: [await repoMeta(path, path === r.real ? rawDir as string : path)] };
    }
    const repos: GitRepo[] = [];
    let dirents: Dirent[] = [];
    try { dirents = await fs.readdir(r.real, { withFileTypes: true }); } catch { /* ignore */ }
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      const child = join(r.real, d.name);
      const childDisplay = join(rawDir as string, d.name);
      if (await isRepo(child)) repos.push(await repoMeta(child, childDisplay));
    }
    repos.sort((a, b) => a.name.localeCompare(b.name));
    return { repos };
  }

  async function status(rawRepo: unknown, directory?: string): Promise<{ changes: GitChange[] } | GitError> {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    try {
      if (directory) {
        if (!directory.endsWith('/') || !safeRelPath(directory.slice(0, -1))) return { error: 'bad path', status: 400 };
        // --directory collapses the requested directory itself. Group Git's non-ignored
        // results by the next path component instead, preserving the exact paths Git emits.
        const files = await git(r.real, ['ls-files', '-z', '--others', '--exclude-standard', '--', directory]);
        const children = new Set<string>();
        for (const file of files.split('\0')) {
          if (!file.startsWith(directory)) continue;
          const slash = file.indexOf('/', directory.length);
          if (file !== directory) children.add(slash < 0 ? file : file.slice(0, slash + 1));
        }
        return { changes: Array.from(children, path => ({ path, x: '?', y: '?' })) };
      }
      const fields = (await git(r.real, ['status', '--porcelain', '-z', '--untracked-files=normal', '--renames'])).split('\0');
      const changes: GitChange[] = [];
      for (let i = 0; i < fields.length; i++) {
        const record = fields[i];
        if (!record) continue;
        const change: GitChange = { x: record.charAt(0).trim(), y: record.charAt(1).trim(), path: record.slice(3) };
        if (/[RC]/.test(record.slice(0, 2))) change.oldPath = fields[++i]!;
        changes.push(change);
      }
      return { changes };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return { error: 'too many changes', status: 413 };
      }
      return { error: 'git error', status: 500 };
    }
  }

  const diffFlags = ['--no-ext-diff', '--no-textconv', '--no-color', '-M'];

  // Statistics are optional and use a separate request, so large diffs cannot delay the list.
  async function stats(rawRepo: unknown): Promise<GitStatistics | GitError> {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    try {
      const args = ['diff', ...diffFlags, '--numstat', '-z'];
      const [workingRaw, stagedRaw] = await Promise.all([
        git(r.real, [...args, '--']),
        git(r.real, [...args, '--staged', '--']),
      ]);
      const working = parseNumstat(workingRaw);
      const staged = parseNumstat(stagedRaw);
      const stats = [...new Set([...working.keys(), ...staged.keys()])].map(path => {
        const index = staged.get(path);
        return { path, ...working.get(path),
          ...(index && { stagedAdded: index.added, stagedRemoved: index.removed }) };
      });
      // Index and working changes can undo each other. Reuse a single side only
      // when the other diff is empty (including binary changes). No untracked reads.
      const net = !stagedRaw ? working : !workingRaw ? staged
        : await git(r.real, [...args, 'HEAD', '--']).then(parseNumstat).catch(() => null);
      const summary = net && { added: 0, removed: 0 };
      if (net && summary) {
        for (const counts of net.values()) {
          summary.added += counts.added;
          summary.removed += counts.removed;
        }
      }
      return { stats, summary };
    } catch { return { error: 'statistics unavailable', status: 500 }; }
  }

  const SEP = '\x1f';

  // 分支 / ref 名校验:挡选项注入(开头 '-')、路径穿越('..')、NUL,并限定到安全字符子集。
  // 只读 git log 用,失败时 git 自己会再拒一次。
  function safeRef(ref: unknown): string | null {
    if (typeof ref !== 'string' || !ref) return null;
    if (ref[0] === '-' || ref.includes('..') || ref.includes('\0')) return null;
    if (!/^[\p{L}\p{M}\p{N}._/-]+$/u.test(ref)) return null;
    return ref;
  }

  async function log(rawRepo: unknown, limit: unknown = 50, ref?: unknown): Promise<{ commits: GitCommitSummary[] } | GitError> {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    const n = Math.max(1, Math.min(500, Number(limit) || 50));
    const safeR = ref == null || ref === '' ? null : safeRef(ref);
    if (ref && !safeR) return { error: 'bad ref', status: 400 };
    const args = ['log', `-n${n}`, `--pretty=format:%H${SEP}%h${SEP}%s${SEP}%an${SEP}%ar`];
    if (safeR) args.push(safeR); // git log <ref> …(指定分支只读看历史,不动工作树)
    args.push('--');
    let out = '';
    try { out = await git(r.real, args); }
    catch {
      // Only an absent ref (including an unborn HEAD) is an empty history.
      // A timeout, broken object database or truncated process output is a read error.
      try { await git(r.real, ['rev-parse', '--verify', '--quiet', safeR || 'HEAD']); }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 1) return { commits: [] };
      }
      return { error: 'history unavailable', status: 500 };
    }
    const commits = out.split('\n').filter(Boolean).map((line) => {
      const [hash = '', short = '', subject = '', author = '', relDate = ''] = line.split(SEP);
      return { hash, short, subject, author, relDate };
    });
    return { commits };
  }

  async function branches(rawRepo: unknown): Promise<{ branches: GitBranch[] } | GitError> {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    const fmt = ['%(refname:short)', '%(HEAD)', '%(upstream:short)', '%(upstream:track)'].join(SEP);
    let out: string;
    try { out = await git(r.real, ['for-each-ref', `--format=${fmt}`, 'refs/heads']); }
    catch { return { error: 'branches unavailable', status: 500 }; }
    const branches = out.split('\n').filter(Boolean).map((line) => {
      const [name = '', head = '', upstream = '', track = ''] = line.split(SEP);
      const ahead = Number((track.match(/ahead (\d+)/) || [])[1] || 0);
      const behind = Number((track.match(/behind (\d+)/) || [])[1] || 0);
      return { name, current: head === '*', upstream: upstream || null, ahead, behind,
        ...(track === '[gone]' ? { upstreamGone: true } : {}) };
    });
    return { branches };
  }

  // 文件路径校验:用 -- 分隔选项，按字面量匹配仓库内相对路径。
  function safeRelPath(p: unknown): string | null {
    if (typeof p !== 'string' || !p || p.startsWith('--') || isAbsolute(p)) return null;
    if (p.includes('\0') || p.split('/').some((seg) => seg === '..' || seg === '.' || !seg)) return null;
    return p;
  }

  // Poll only metadata. Avoid reading blobs or invalidating a review just because
  // another file was staged. Git resolves the right index and HEAD for linked trees.
  async function fileStamp(root: string, path: string): Promise<{ stamp: string } | GitError> {
    const parts = path.split('/');
    const invalid = { error: 'bad path', status: 400 };
    if (parts.some(part => part.toLowerCase() === '.git')) return invalid;
    try {
      let full = root;
      let state = '';
      for (const [i, part] of parts.entries()) {
        full = join(full, part);
        const st = await fs.lstat(full, { bigint: true }).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (!st) break;
        if (i < parts.length - 1) {
          if (!st.isDirectory()) return invalid; // never follow a symlink parent
        } else {
          if (!st.isFile() && !st.isSymbolicLink()) return invalid;
          state = [st.dev, st.ino, st.mode, st.size, st.mtimeNs, st.ctimeNs].join(':');
        }
      }
      const [index, head] = await Promise.all([
        git(root, ['ls-files', '--stage', '--others', '--exclude-standard', '-z', '--', path]),
        git(root, ['rev-parse', '--verify', '-q', 'HEAD']).catch(error => {
          if (error.code === 1) return ''; // unborn branch
          throw error;
        }),
      ]);
      // Ignored files and missing paths without an index entry are indistinguishable.
      return { stamp: createHash('sha256').update(head).update(index).update(index ? state : '').digest('hex') };
    } catch { return { error: 'file state unavailable', status: 500 }; }
  }

  async function watch(rawRepo: unknown, path: unknown) {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    const rel = safeRelPath(path);
    if (!rel) return { error: 'bad path', status: 400 };
    return fileStamp(r.real, rel);
  }

  const MAX_DIFF_BYTES = 512 * 1024;
  function cap(text: string): { diff: string; truncated: boolean } {
    if (Buffer.byteLength(text) <= MAX_DIFF_BYTES) return { diff: text, truncated: false };
    return { diff: Buffer.from(text).subarray(0, MAX_DIFF_BYTES).toString('utf8'), truncated: true };
  }

  async function untrackedDiff(root: string, path: string): Promise<GitDiffResult | GitError> {
    const notice = (kind: NonNullable<GitDiffResult['kind']>) => ({ diff: '', truncated: false, kind });
    const full = join(root, path);
    try {
      // Never use the client-supplied flag to authorize reading an arbitrary file.
      const files = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', path]);
      if (files !== path + '\0') return notice('missing');
      const before = await fs.lstat(full);
      if (before.isSymbolicLink()) return notice('link');
      if (!before.isFile() || await fs.realpath(full) !== full) return notice('missing');
      const handle = await fs.open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (stat.dev !== before.dev || stat.ino !== before.ino || await fs.realpath(full) !== full) return notice('missing');
        if (stat.size > MAX_DIFF_BYTES) return notice('large');
        if (!stat.size) return notice('empty');
        const data = Buffer.alloc(stat.size);
        const { bytesRead } = await handle.read(data);
        if (bytesRead !== data.length) return notice('missing');
        if (data.includes(0)) return notice('binary');
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
        catch { return notice('binary'); }
        const lines = text.replace(/\n$/, '').split('\n');
        const name = path.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
        const header = 'diff --git a/' + name + ' b/' + name + '\n@@ -0,0 +1,' + lines.length + ' @@\n';
        return cap(header + '+' + lines.join('\n+') + '\n');
      } finally { await handle.close(); }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return notice('missing');
      return { error: 'preview failed', status: 500 };
    }
  }

  const hashPattern = /^(?:[0-9a-f]{4,40}|[0-9a-f]{64})$/i;
  const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

  // A merge and its file list are both reviewed against its first parent. Root commits
  // have no parent and use diff-tree --root, including in SHA-256 repositories.
  async function commitInfo(cwd: string, hash: string) {
    const info = await git(cwd, ['show', '-s', '--format=%H %P%x00%B', hash, '--']);
    const [id, ...parents] = info.slice(0, info.indexOf('\0')).trim().split(' ');
    if (!id || !fullHash.test(id)) throw new Error('missing commit');
    const revisions = parents[0] ? [parents[0], id] : [id];
    return { revisions, message: info.slice(info.indexOf('\0') + 1).trim(), merge: parents.length > 1 };
  }

  async function diff(rawRepo: unknown, options: GitDiffOptions = {}): Promise<GitDiffResult | GitError> {
    const { path, commit, staged, unstaged, untracked, oldPath, base, head } = options;
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    const rel = safeRelPath(path);
    const previous = oldPath === undefined ? undefined : safeRelPath(oldPath);
    if (!rel || previous === null) return { error: 'bad path', status: 400 };
    // Capture before reading so an edit during diff generation is observable on the next poll.
    const state = untracked || (!commit && base === undefined && head === undefined)
      ? await fileStamp(r.real, rel) : null;
    const marker = state && 'stamp' in state ? state : {};
    if (untracked) return { ...await untrackedDiff(r.real, rel), ...marker };
    try {
      const paths = previous ? [previous, rel] : [rel];
      let args: string[];
      if (base !== undefined || head !== undefined) {
        if (typeof base !== 'string' || typeof head !== 'string' || !fullHash.test(base) || !fullHash.test(head)) {
          return { error: 'bad comparison', status: 400 };
        }
        args = ['diff', ...diffFlags, base, head];
      } else if (commit) {
        if (typeof commit !== 'string' || !hashPattern.test(commit)) return { error: 'bad commit', status: 400 };
        const { revisions } = await commitInfo(r.real, commit);
        args = ['diff-tree', '--no-commit-id', '--root', '-r', '-p', ...diffFlags, ...revisions];
      } else {
        // Keep legacy path-only requests relative to HEAD; new clients choose the index explicitly.
        args = ['diff', ...diffFlags, ...(staged ? ['--staged'] : unstaged ? [] : ['HEAD'])];
      }
      const out = await git(r.real, [...args, '--', ...paths]);
      const result: GitDiffResult = { ...cap(out), ...marker };
      if (!out) result.kind = 'missing';
      else if (/^(?:diff --(?:cc|combined) |Unmerged path |\* Unmerged path )/m.test(out)) result.kind = 'conflict';
      else if (/^Binary files /m.test(out)) result.kind = 'binary';
      else if (!/^@@ /m.test(out)) result.kind = 'metadata';
      return result;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return { diff: '', kind: 'large', truncated: false, ...marker };
      }
      return { error: 'diff failed', status: 500 };
    }
  }

  async function commit(rawRepo: unknown, hash: unknown) {
    const r = await repoRoot(rawRepo);
    if ('error' in r) return r;
    if (typeof hash !== 'string' || !hashPattern.test(hash)) return { error: 'bad commit', status: 400 };
    try {
      const { revisions, message, merge } = await commitInfo(r.real, hash);
      const files = await readChangedFiles(git, r.real, revisions);
      return { message, files, merge };
    } catch { return { error: 'git error', status: 500 }; }
  }

  return { resolveRepo, isRepo, worktree, detectRepos, status, stats, log, branches, diff, watch, commit,
    ...createGitReview({ git, resolveRepo, root: repoRoot }) };
}

export const defaultGit = createGit({ home: homedir(), extraRoots: defaultExtraRoots() });
