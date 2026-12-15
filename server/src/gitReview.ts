import type { GitChange, GitError, GitService } from './git.js';

type Git = (cwd: string, args: readonly string[]) => Promise<string>;
type Counts = { added: number; removed: number };

export function parseNumstat(raw: string): Map<string, Counts> {
  return parseCounts(raw.split('\0'), 0);
}

function parseCounts(fields: string[], start: number) {
  const counts = new Map<string, Counts>();
  for (let i = start; i < fields.length; i++) {
    const record = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i] ?? '');
    if (!record) continue;
    const [, added, removed, name] = record;
    // A rename has an empty path in the count record, then two separate paths.
    if (!name) i += 2;
    const path = name || fields[i];
    if (path && added !== '-' && removed !== '-') {
      counts.set(path, { added: Number(added), removed: Number(removed) });
    }
  }
  return counts;
}

// --raw and --numstat share rename detection and run against exactly the same two snapshots.
export async function readChangedFiles(git: Git, cwd: string, revisions: readonly string[]): Promise<GitChange[]> {
  const output = await git(cwd, [
    'diff-tree', '--no-commit-id', '--root', '-r', '-M', '--no-ext-diff', '--no-textconv',
    '--raw', '--numstat', '-z', ...revisions, '--',
  ]);
  const fields = output.split('\0');
  const files: GitChange[] = [];
  let i = 0;
  while (fields[i]?.startsWith(':')) {
    const x = fields[i++]?.split(' ').at(-1)?.[0];
    const first = fields[i++];
    const renamed = x === 'R' || x === 'C';
    const path = renamed ? fields[i++] : first;
    if (!x || !first || !path) throw new Error('invalid diff-tree output');
    files.push({ x, y: '', path, ...(renamed ? { oldPath: first } : {}) });
  }
  const counts = parseCounts(fields, i);
  return files.map(file => ({ ...file, ...counts.get(file.path) }));
}

interface Tree {
  path: string;
  branch: string;
  head: string;
  main: boolean;
  locked: boolean;
  committedAt?: number;
}

export interface GitReview {
  worktrees(repo: unknown): Promise<{ worktrees: Tree[] } | GitError>;
  bases(repo: unknown): Promise<{ refs: string[]; preferred: string | null } | GitError>;
  compare(repo: unknown, ref: unknown): Promise<{ base: string; head: string; commitCount: number; files: GitChange[] } | GitError>;
}

const invalid = (error: string): GitError => ({ error, status: 400 });

type Dependencies = {
  git: Git;
  resolveRepo: GitService['resolveRepo'];
  root: GitService['resolveRepo'];
};

export function createGitReview({ git, resolveRepo, root }: Dependencies): GitReview {
  async function worktrees(repo: unknown) {
    const r = await root(repo);
    if ('error' in r) return r;
    try {
      const common = await git(r.real, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      const listing = await git(r.real, ['worktree', 'list', '--porcelain', '-z']);
      const worktrees: Tree[] = [];
      for (const [index, record] of listing.split('\0\0').entries()) {
        const fields = record.split('\0');
        if (!fields[0]?.startsWith('worktree ') || fields.includes('bare')) continue;
        const dir = await resolveRepo(fields[0].slice('worktree '.length));
        if ('error' in dir) continue;
        // A stale registration may now point to another repository, or a subdirectory.
        // Compare raw output so even newlines in the worktree path are preserved.
        const actual = await git(dir.real, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'])
          .catch(() => '');
        if (actual !== common + dir.real + '\n') continue;
        const value = (prefix: string) => fields.find(f => f.startsWith(prefix))?.slice(prefix.length) ?? '';
        const head = value('HEAD ');
        worktrees.push({
          path: dir.real, branch: value('branch refs/heads/'), head: /^0+$/.test(head) ? '' : head,
          main: index === 0, locked: fields.some(f => f === 'locked' || f.startsWith('locked ')),
        });
      }
      if (worktrees.length > 1) {
        // Read each distinct tip once, including detached HEADs. No history walk
        // or per-directory status scan is needed to display the picker.
        const heads = [...new Set(worktrees.map(w => w.head).filter(h => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(h)))];
        const [primary, dates] = await Promise.all([
          targets(r.real).then(result => result.primaryBranch).catch(() => undefined),
          heads.length ? git(r.real, ['log', '--no-walk=unsorted', '--format=%H %ct', ...heads, '--']).catch(() => '') : '',
        ]);
        const times = new Map<string, number>();
        for (const line of dates.trim().split('\n')) {
          const [hash, seconds] = line.split(' ');
          const ms = Number(seconds) * 1000;
          if (hash && Number.isSafeInteger(ms) && ms > 0) times.set(hash, ms);
        }
        for (const tree of worktrees) {
          const time = times.get(tree.head);
          if (time) tree.committedAt = time;
        }
        const pinned = primary ? worktrees.find(w => w.branch === primary)
          : worktrees.find(w => w.branch === 'main') ?? worktrees.find(w => w.branch === 'master')
            ?? worktrees.find(w => w.main);
        worktrees.sort((a,b) => Number(b === pinned) - Number(a === pinned)
          || (b.committedAt ?? 0) - (a.committedAt ?? 0));
      }
      return { worktrees };
    } catch { return { error: 'worktrees unavailable', status: 500 }; }
  }

  async function targets(cwd: string) {
    const output = await git(cwd, [
      'for-each-ref', '--sort=refname', '--format=%(refname)%09%(refname:short)%09%(objectname)%09%(symref)%09%(HEAD)',
      'refs/heads', 'refs/remotes',
    ]);
    const commits = new Map<string, string>();
    const names = new Map<string, string>();
    const defaults = new Map<string, string>();
    let current = '';
    for (const line of output.split('\n')) {
      const [full, short, oid, target, marker] = line.split('\t');
      if (!full || !short || !oid) continue;
      if (target) {
        if (full.startsWith('refs/remotes/') && full.endsWith('/HEAD')) defaults.set(full, target);
      } else if (marker === '*') {
        current = full;
      } else {
        commits.set(short, oid);
        names.set(full, short);
      }
    }
    const primary = defaults.get('refs/remotes/origin/HEAD') ?? (defaults.size === 1 ? [...defaults.values()][0] : null);
    const preferred = primary && primary.replace(/^refs\/remotes\/[^/]+\//, 'refs/heads/') !== current
      ? names.get(primary) ?? null : null;
    const primaryBranch = primary?.replace(/^refs\/remotes\/[^/]+\//, '');
    return { commits, preferred, primaryBranch };
  }

  async function bases(repo: unknown) {
    const r = await root(repo);
    if ('error' in r) return r;
    try {
      const { commits, preferred } = await targets(r.real);
      return { refs: [...commits.keys()], preferred };
    } catch { return { error: 'branches unavailable', status: 500 }; }
  }

  async function compare(repo: unknown, ref: unknown) {
    const r = await root(repo);
    if ('error' in r) return r;
    if (typeof ref !== 'string' || !ref) return invalid('bad ref');
    try {
      // Never pass an arbitrary revision expression from the request to Git.
      const target = (await targets(r.real)).commits.get(ref);
      if (!target) return invalid('bad ref');
      const head = (await git(r.real, ['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => '')).trim();
      if (!head) return invalid('no commits');
      const result = await git(r.real, ['merge-base', '--all', target, head]).catch(error => {
        if (error?.code === 1) return '';
        throw error;
      });
      const [base, extra] = result.trim().split('\n');
      if (!base) return invalid('no common ancestor');
      if (extra) return invalid('ambiguous base');
      const [count, files] = await Promise.all([
        git(r.real, ['rev-list', '--count', `${target}..${head}`, '--']),
        readChangedFiles(git, r.real, [base, head]),
      ]);
      return { base, head, commitCount: Number(count), files };
    } catch { return { error: 'comparison unavailable', status: 500 }; }
  }

  return { worktrees, bases, compare };
}
