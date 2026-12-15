import { expect, it, vi } from 'vitest';
import { gitFetch, gitBases, gitCompare, gitWatch, gitWorktrees } from '../src/gitReview.js';
import { requestJson } from '../src/apiRequest.js';

vi.mock('../src/apiRequest.js', () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);
const path = '/my repo + #1';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const worktree = { path, branch: 'main', main: true, locked: false, head, committedAt: 1735689600000 };

it('transmits exact paths, refs and cancellation, returning pinned comparisons and worktrees', async () => {
  const files = [{ path: 'index.ts', x: 'A', y: '', added: 1, removed: 0 }];
  const ref = '修复/+&';
  const bases = { refs: [ref], preferred: ref };
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce({ worktrees: [worktree] })
    .mockResolvedValueOnce(bases)
    .mockResolvedValueOnce({ base, head, commitCount: 2, files });
  await expect(gitWorktrees(path, signal)).resolves.toEqual([worktree]);
  await expect(gitBases(path, signal)).resolves.toEqual(bases);
  await expect(gitCompare(path, ref, signal)).resolves.toEqual({ base, head, commitCount: 2, files });
  expect(request).toHaveBeenLastCalledWith(
    '/api/git/compare?' + new URLSearchParams({ repo: path, ref }), expect.objectContaining({ signal }),
  );
});

it('rejects invalid commit counts', async () => {
  request.mockResolvedValueOnce({ base, head, commitCount: -1, files: [] });
  await expect(gitCompare(path, 'main')).rejects.toThrow('invalid response');
});

it('rejects malformed snapshots rather than silently mixing comparisons or repositories', async () => {
  request.mockResolvedValueOnce({ worktrees: [{ ...worktree, path: null }] })
    .mockResolvedValueOnce({ preferred: 'gone', refs: ['main'] })
    .mockResolvedValueOnce({ base: 'HEAD', head, commitCount: 2, files: [] })
    .mockResolvedValueOnce({ base, head, commitCount: 2, files: [{ x: 'A', y: '', path: null }] });
  await expect(gitWorktrees(path)).rejects.toThrow('invalid response');
  await expect(gitBases(path)).rejects.toThrow('invalid response');
  await expect(gitCompare(path, 'main')).rejects.toThrow('invalid response');
  await expect(gitCompare(path, 'main')).rejects.toThrow('invalid response');
});

it('watches a literal path with cancellation and validates the stamp', async () => {
  const file = '代码/1 +2#';
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce({ stamp: 'version' }).mockResolvedValueOnce({ stamp: '' });
  await expect(gitWatch(path, file, signal)).resolves.toBe('version');
  expect(request).toHaveBeenLastCalledWith(
    '/api/git/watch?' + new URLSearchParams({ repo: path, path: file }), expect.objectContaining({ signal }),
  );
  await expect(gitWatch(path, file)).rejects.toThrow('invalid response');
});

it('requires a confirmed POST for a single remote and validates the response', async () => {
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce({ok:true}).mockResolvedValueOnce({});
  await gitFetch(path, 'origin', signal);
  expect(request).toHaveBeenLastCalledWith('/api/git/fetch', expect.objectContaining({
    method: 'POST', body: JSON.stringify({repo:path,remote:'origin',confirmed:true}),signal,
  }));
  await expect(gitFetch(path, 'origin', signal)).rejects.toThrow('invalid response');
});
