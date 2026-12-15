import { requestJson } from './apiRequest.js';
import { parseGitStatus, type GitChange } from './gitContracts.js';

export interface GitWorktree {
  path: string;
  branch: string;
  head: string;
  main: boolean;
  locked: boolean;
  committedAt?: number;
}

function invalid(endpoint: string): never {
  throw new Error(`git/${endpoint} returned an invalid response`);
}

async function read(endpoint: string, params: Record<string, string>, signal?: AbortSignal) {
  const response = await requestJson(`/api/git/${endpoint}?${new URLSearchParams(params)}`, {
    timeoutMs: 15_000, ...(signal ? { signal } : {}),
  });
  if (!response || typeof response !== 'object') return invalid(endpoint);
  return response as Record<string, unknown>;
}

export async function gitWorktrees(repo: string, signal?: AbortSignal): Promise<GitWorktree[]> {
  const { worktrees } = await read('worktrees', { repo }, signal);
  if (!Array.isArray(worktrees)) return invalid('worktrees');
  return worktrees.map((item: unknown) => {
    if (!item || typeof item !== 'object') return invalid('worktrees');
    const { path, branch, head, main, locked, committedAt } = item as Record<string, unknown>;
    if (typeof path !== 'string' || !path || typeof branch !== 'string' || typeof head !== 'string'
      || typeof main !== 'boolean' || typeof locked !== 'boolean') return invalid('worktrees');
    if (committedAt !== undefined && (typeof committedAt !== 'number' || !Number.isSafeInteger(committedAt)
      || committedAt <= 0)) return invalid('worktrees');
    return { path, branch, head, main, locked, ...(committedAt !== undefined && { committedAt }) };
  });
}

export async function gitBases(repo: string, signal?: AbortSignal): Promise<{ refs: string[]; preferred: string | null }> {
  const { refs, preferred } = await read('bases', { repo }, signal);
  if (!Array.isArray(refs) || !refs.every(ref => typeof ref === 'string' && ref)
    || !(preferred === null || (typeof preferred === 'string' && refs.includes(preferred)))) return invalid('bases');
  return { refs, preferred };
}

export async function gitCompare(repo: string, ref: string, signal?: AbortSignal): Promise<{
  base: string; head: string; commitCount: number; files: GitChange[];
}> {
  const { base, head, commitCount, files } = await read('compare', { repo, ref }, signal);
  const oid = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
  if (typeof base !== 'string' || !oid.test(base) || typeof head !== 'string' || !oid.test(head)
    || typeof commitCount !== 'number' || !Number.isSafeInteger(commitCount) || commitCount < 0
    || !Array.isArray(files)) return invalid('compare');
  return { base, head, commitCount, files: parseGitStatus({ changes: files }) };
}

export async function gitWatch(repo: string, path: string, signal?: AbortSignal): Promise<string> {
  const { stamp } = await read('watch', { repo, path }, signal);
  if (typeof stamp !== 'string' || !stamp) return invalid('watch');
  return stamp;
}

// Deliberately separate from all read/refresh requests. Only the confirmation
// action supplies this call, and the server resolves the named remote itself.
export async function gitFetch(repo: string, remote: string, signal: AbortSignal): Promise<void> {
  const result = await requestJson('/api/git/fetch', {
    method: 'POST', body: JSON.stringify({repo, remote, confirmed: true}), signal, timeoutMs: 50_000,
  });
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) invalid('fetch');
}
