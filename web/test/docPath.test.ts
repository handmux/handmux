import { describe, it, expect } from 'vitest';
import { findDocLinks, isAbsolute, joinPath } from '../src/docPath.js';

describe('findDocLinks', () => {
  it('finds an absolute md path with correct offsets', () => {
    const line = 'wrote /home/runner/docs/foo.md done';
    expect(findDocLinks(line)).toEqual([{ start: 6, end: 30, path: '/home/runner/docs/foo.md' }]);
  });
  it('finds relative and ./ paths, and html', () => {
    expect(findDocLinks('see ./notes.md and bar/baz.html').map((l) => l.path))
      .toEqual(['./notes.md', 'bar/baz.html']);
  });
  it('strips trailing prose punctuation via lookahead', () => {
    expect(findDocLinks('open report.html.').map((l) => l.path)).toEqual(['report.html']);
    expect(findDocLinks('(see /x/y.md)').map((l) => l.path)).toEqual(['/x/y.md']);
  });
  it('requires path evidence for arbitrary extensions but keeps common bare filenames', () => {
    expect(findDocLinks('archive.mdx, data.bin, artifacts/data.bin and ./raw.unknown').map((l) => l.path))
      .toEqual(['archive.mdx', 'artifacts/data.bin', './raw.unknown']);
    expect(findDocLinks('no links here')).toEqual([]);
  });
  it('links source names even when the response omits their directories', () => {
    const names = ['Main.java', 'app.dart', 'build.gradle.kts', 'init.lua', 'setup.ps1', 'start.bash', 'tsconfig.jsonc'];
    expect(findDocLinks(names.join(' ')).map(link => link.path)).toEqual(names);
  });
  it('does not mistake period-joined prose for a bare filename', () => {
    expect(findDocLinks('已经完成.接下来继续')).toEqual([]);
    expect(findDocLinks('finished.Next comes prose; e.g. this')).toEqual([]);
  });
  it('finds config, dotfile, and extensionless paths', () => {
    expect(findDocLinks('edit config.toml, .env and ./NOTICE').map((l) => l.path))
      .toEqual(['config.toml', '.env', './NOTICE']);
    expect(findDocLinks('open /work/Dockerfile now').map((l) => l.path))
      .toEqual(['/work/Dockerfile']);
  });
  it('does not mistake ordinary slash-separated prose for file paths', () => {
    expect(findDocLinks('开始/暂停、设置/清除、iOS/Android、read/write、2026/08/10、/goal、/clear')).toEqual([]);
    expect(findDocLinks('scripts/build is ambiguous, but docs/README is a named file').map((l) => l.path))
      .toEqual(['docs/README']);
  });
  it('keeps explicitly rooted extensionless paths tappable', () => {
    expect(findDocLinks('run /work/bin/task ./scripts/build ../bin/check ~/bin/tool').map((l) => l.path))
      .toEqual(['/work/bin/task', './scripts/build', '../bin/check', '~/bin/tool']);
  });
  it('does not turn version numbers or bare email addresses into file links', () => {
    expect(findDocLinks('released v1.2.3; mail test@example.com')).toEqual([]);
  });
  it('splits a trailing #anchor off a path, keeping the whole token in the span', () => {
    const line = 'see docs/notes.md#小节-a for details';
    const link = findDocLinks(line)[0];
    expect(link?.path).toBe('docs/notes.md');
    expect(link?.anchor).toBe('小节-a');
    expect(line.slice(link?.start, link?.end)).toBe('docs/notes.md#小节-a'); // highlight covers both
  });
  it('handles an anchor on an extensionless named file, and leaves real # filenames alone', () => {
    expect(findDocLinks('open /work/README#install').map((l) => [l.path, l.anchor]))
      .toEqual([['/work/README', 'install']]);
    // `#` followed by something that is not slug-shaped stays part of the path (never truncated)
    const odd = findDocLinks('open docs/a.md#has+plus')[0];
    expect(odd?.anchor).toBeUndefined();
    expect(odd?.path).toBe('docs/a.md#has+plus');
    const empty = findDocLinks('open docs/a.md#')[0];
    expect(empty?.anchor).toBeUndefined();
    expect(empty?.path).toBe('docs/a.md#');
  });
  it('finds plain-text paths (txt/log/sh) so they are tappable', () => {
    expect(findDocLinks('tail app.log and ./run.sh, notes.txt').map((l) => l.path))
      .toEqual(['app.log', './run.sh', 'notes.txt']);
  });
  it('also finds image paths (png/jpg/gif/webp/svg…) so terminal images are tappable', () => {
    expect(findDocLinks('saved /tmp/out/chart.png ok').map((l) => l.path)).toEqual(['/tmp/out/chart.png']);
    expect(findDocLinks('see ./demo.gif and a/b.jpeg, c.webp').map((l) => l.path))
      .toEqual(['./demo.gif', 'a/b.jpeg', 'c.webp']);
    expect(findDocLinks('图：截图.png，').map((l) => l.path)).toEqual(['截图.png']);
  });
  it('finds a CJK filename bounded by full-width punctuation', () => {
    // CC output: a Chinese filename wrapped in full-width colon/comma — the ASCII-only delimiter
    // set used to drop it entirely.
    expect(findDocLinks('纯口播稿好了：口播稿-纯配音版.md，').map((l) => l.path)).toEqual(['口播稿-纯配音版.md']);
    expect(findDocLinks('看 报告.md').map((l) => l.path)).toEqual(['报告.md']);
  });
  it('does not match a bare extension with no name before it', () => {
    expect(findDocLinks('type: .md')).toEqual([]);
    expect(findDocLinks('foo(.html)')).toEqual([]);
  });

  // Real CC output clings decorators to a path that the ASCII/CJK delimiter set used to swallow into
  // the name, so the file couldn't be found.
  it("strips Claude Code's trailing truncation ellipsis (…)", () => {
    expect(findDocLinks('git add docs/adp-integration/overview.md…)').map((l) => l.path))
      .toEqual(['docs/adp-integration/overview.md']);
  });
  it('drops leading/surrounding markdown asterisks', () => {
    expect(findDocLinks('*note.md and more').map((l) => l.path)).toEqual(['note.md']);
    expect(findDocLinks('**foo.md** bold').map((l) => l.path)).toEqual(['foo.md']);
  });
  it('splits a label:path joined by a colon with no space, keeping only the path', () => {
    expect(findDocLinks('参考:docs/plan.md 下一步').map((l) => l.path)).toEqual(['docs/plan.md']);
    expect(findDocLinks('Referenced:CHANGELOG.md').map((l) => l.path)).toEqual(['CHANGELOG.md']);
  });
  it('keeps a file:line[:col] suffix out of the path (colon is a boundary)', () => {
    expect(findDocLinks('/home/u/file.md:12:5 error').map((l) => l.path)).toEqual(['/home/u/file.md']);
  });
  it("strips a leading @ (Claude Code's @file mention) but keeps an internal @", () => {
    const link = findDocLinks('see @src/notes.md mention');
    expect(link.map((l) => l.path)).toEqual(['src/notes.md']);
    expect(link[0]?.start).toBe(5); // offset advances past the '@' so the underline lands on the path
    expect(findDocLinks('open node_modules/@types/x.md here').map((l) => l.path))
      .toEqual(['node_modules/@types/x.md']);
  });
  it('does not fuse a path with a box-drawing border', () => {
    expect(findDocLinks('│ report.md │').map((l) => l.path)).toEqual(['report.md']);
  });
});

describe('isAbsolute', () => {
  it('treats absolute and home-abbreviated paths as rooted', () => {
    expect(isAbsolute('/a/b.md')).toBe(true);
    expect(isAbsolute('~/a/b.md')).toBe(true);
    expect(isAbsolute('a/b.md')).toBe(false);
    expect(isAbsolute('./a.md')).toBe(false);
  });
});

describe('joinPath', () => {
  it('joins relative against base', () => {
    expect(joinPath('/home/u/proj', 'docs/a.md')).toBe('/home/u/proj/docs/a.md');
  });
  it('resolves . and ..', () => {
    expect(joinPath('/home/u/proj', './a.md')).toBe('/home/u/proj/a.md');
    expect(joinPath('/home/u/proj/sub', '../a.md')).toBe('/home/u/proj/a.md');
  });
  it('ignores base when rel is absolute, and tolerates a trailing slash on base', () => {
    expect(joinPath('/home/u', '/abs/x.md')).toBe('/abs/x.md');
    expect(joinPath('/home/u/', 'a.md')).toBe('/home/u/a.md');
  });
  it('clamps .. past root without throwing', () => {
    expect(joinPath('/a', '../../evil')).toBe('/evil');
  });
});
