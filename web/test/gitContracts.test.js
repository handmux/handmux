import { describe, expect, it } from 'vitest';
import {
  parseGitBranches,
  parseGitCommit,
  parseGitDiff,
  parseGitLog,
  parseGitRepos,
  parseGitStatus,
  parseGitStats,
  parseGitSummary,
} from '../src/gitContracts.js';

describe('git runtime contracts', () => {
  it('parses every Git API response shape', () => {
    expect(parseGitRepos({ repos: [{ name: 'p', path: '/p', branch: 'main', dirty: false }] })[0].path).toBe('/p');
    expect(parseGitStatus({ changes: [{ x: 'M', y: '', path: 'a.ts' }] })[0].x).toBe('M');
    expect(parseGitLog({ commits: [{ hash: 'abc', short: 'abc', subject: 's', author: 'a', relDate: '1d' }] })[0].hash).toBe('abc');
    expect(parseGitBranches({ branches: [{ name: 'main', current: true, upstream: null, ahead: 0, behind: 0 }] })[0].current).toBe(true);
    expect(parseGitDiff({ diff: 'x', truncated: false })).toEqual({ diff: 'x', truncated: false });
    expect(parseGitCommit({ message: 'm', files: [{ x: 'A', y: '', path: 'a.ts' }] }).files[0].path).toBe('a.ts');
    expect(parseGitRepos({ repos: [{ path: '/legacy' }] })[0]).toMatchObject({ branch: 'HEAD', dirty: false });
    expect(parseGitBranches({ branches: [{ name: 'legacy', current: false }] })[0]).toMatchObject({ upstream: null, ahead: 0, behind: 0 });
  });

  it('keeps review metadata, validates both index and working counts', () => {
    const stats = { path: 'new', stagedAdded: 2, stagedRemoved: 1, added: 4, removed: 0 };
    const commit = { message: 'merge', merge: true, files: [{ ...stats, x: 'R', y: '', oldPath: 'old' }] };
    expect(parseGitStats({ stats: [stats] })).toEqual([stats]);
    expect(parseGitCommit(commit)).toEqual(commit);
    expect(parseGitDiff({ diff: '', kind: 'link', truncated: false }).kind).toBe('link');
    expect(() => parseGitStatus({ changes: [{ ...commit.files[0], added: -1 }] })).toThrow('invalid response');
    expect(() => parseGitDiff({ diff: '', kind: 'maybe', truncated: false })).toThrow('invalid response');
  });

  it('keeps optional net totals and file stamps separate from legacy responses', () => {
    const summary = { added: 0, removed: 1 };
    expect(parseGitSummary({ stats: [] })).toBeNull();
    expect(parseGitSummary({ summary, stats: [] })).toEqual(summary);
    expect(() => parseGitSummary({ summary: { added: 1, removed: -2 } })).toThrow('invalid response');
    const diff = { diff: '', truncated: false, stamp: 'new' };
    expect(parseGitDiff(diff)).toEqual(diff);
    expect(() => parseGitDiff({ ...diff, stamp: null })).toThrow('invalid response');
  });

  it('rejects malformed nested data instead of leaking it into the view', () => {
    expect(() => parseGitRepos({ repos: [{ path: 7 }] })).toThrow('invalid response');
    expect(() => parseGitBranches({ branches: [{ name: 'main', current: 'yes' }] })).toThrow('invalid response');
    expect(() => parseGitCommit({ message: 'm', files: [{ x: 'A', y: '', path: 7 }] })).toThrow('invalid response');
    expect(() => parseGitDiff({ diff: null, truncated: false })).toThrow('invalid response');
  });
});
