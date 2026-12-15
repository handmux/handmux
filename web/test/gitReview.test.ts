import { expect, it, vi } from 'vitest';
import { gitBases, gitCompare, gitWorktrees } from '../src/gitReview.js';
import { requestJson } from '../src/apiRequest.js';

vi.mock('../src/apiRequest.js', () => ({ requestJson: vi.fn() }));
const request = vi.mocked(requestJson);
const path = '/my repo + #1';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const worktree = { path, branch: 'main', main: true, locked: false, head };

it('transmits exact paths, refs and cancellation, returning pinned comparisons and worktrees', async () => {
  const files = [{ path: 'index.ts', x: 'A', y: '', added: 1, removed: 0 }];
  const ref = '修复/+&';
  const bases = { refs: [ref], preferred: ref };
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce({ worktrees: [worktree] })
    .mockResolvedValueOnce(bases)
    .mockResolvedValueOnce({ base, head, files });
  await expect(gitWorktrees(path, signal)).resolves.toEqual([worktree]);
  await expect(gitBases(path, signal)).resolves.toEqual(bases);
  await expect(gitCompare(path, ref, signal)).resolves.toEqual({ base, head, files });
  expect(request).toHaveBeenLastCalledWith(
    '/api/git/compare?' + new URLSearchParams({ repo: path, ref }), expect.objectContaining({ signal }),
  );
});

it('rejects malformed snapshots rather than silently mixing comparisons or repositories', async () => {
  request.mockResolvedValueOnce({ worktrees: [{ ...worktree, path: null }] })
    .mockResolvedValueOnce({ preferred: 'gone', refs: ['main'] })
    .mockResolvedValueOnce({ base: 'HEAD', head, files: [] })
    .mockResolvedValueOnce({ base, head, files: [{ x: 'A', y: '', path: null }] });
  await expect(gitWorktrees(path)).rejects.toThrow('invalid response');
  await expect(gitBases(path)).rejects.toThrow('invalid response');
  await expect(gitCompare(path, 'main')).rejects.toThrow('invalid response');
  await expect(gitCompare(path, 'main')).rejects.toThrow('invalid response');
});
