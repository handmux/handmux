// web/test/markdown.test.js — shared markdown pipeline (web/src/markdown.ts)
import { describe, it, expect, beforeEach } from 'vitest';
import { renderMarkdown } from '../src/markdown.js';
import { __resetImageCacheForTest } from '../src/markdownImageCache.js';

beforeEach(() => { __resetImageCacheForTest(); });

describe('renderMarkdown — frontmatter', () => {
  it('strips a valid frontmatter block', () => {
    const out = renderMarkdown('---\ntitle: x\n---\n\n# Head');
    expect(out).toContain('<h1');
    expect(out).not.toContain('title:');
  });
  it('keeps the source when the block never closes', () => {
    const out = renderMarkdown('---\ntitle: x\nno closer');
    expect(out).toContain('title: x');
  });
  it('does not touch a document that only starts with --- later', () => {
    const out = renderMarkdown('# Head\n\n---\n\nrule');
    expect(out).toContain('rule');
  });
});

describe('renderMarkdown — doc mode images (baseDir set)', () => {
  it('rewrites a relative image to an authenticated placeholder', () => {
    const out = renderMarkdown('![](pic.png)', { baseDir: '/Users/x/docs' });
    expect(out).toContain('data-handmux-src="/Users/x/docs/pic.png"');
    expect(out).not.toContain('src="pic.png"');
  });
  it('resolves ../ and keeps absolute paths', () => {
    expect(renderMarkdown('![](../img/a.png)', { baseDir: '/Users/x/docs' }))
      .toContain('data-handmux-src="/Users/x/img/a.png"');
    expect(renderMarkdown('![](/abs/a.png)', { baseDir: '/Users/x/docs' }))
      .toContain('data-handmux-src="/abs/a.png"');
  });
  it('keeps ~/ paths as-is for the loader', () => {
    expect(renderMarkdown('![](~/p/a.png)', { baseDir: '/Users/x/docs' }))
      .toContain('data-handmux-src="~/p/a.png"');
  });
  it('keeps an https image direct', () => {
    const out = renderMarkdown('![](https://e.com/a.png)', { baseDir: '/d' });
    expect(out).toContain('src="https://e.com/a.png"');
    expect(out).not.toContain('data-handmux-src');
  });
  it('strips a non-http(s) scheme image (data:, javascript:)', () => {
    const out = renderMarkdown('![alt](data:image/png;base64,AAAA)', { baseDir: '/d' });
    expect(out).not.toContain('<img');
    expect(out).toContain('alt');
  });
  it('covers raw inline HTML images, not just md syntax', () => {
    const out = renderMarkdown('<img src="pic.png" alt="p">', { baseDir: '/d' });
    expect(out).toContain('data-handmux-src="/d/pic.png"');
  });

  it('decodes percent-encoded non-ASCII and space destinations (marked encodes them)', () => {
    // `![x](assets/图片示例.png)` reaches us as `assets/%E5%9B%BE...png`; handing that to the loader
    // double-encodes it and the server looks for a file literally named `%E5%9B%BE...`.
    expect(renderMarkdown('![x](assets/图片示例.png)', { baseDir: '/repo' }))
      .toContain('data-handmux-src="/repo/assets/图片示例.png"');
    expect(renderMarkdown('![x](<assets/图片 示例.png>)', { baseDir: '/repo' }))
      .toContain('data-handmux-src="/repo/assets/图片 示例.png"');
    expect(renderMarkdown('![x](assets/图片%20示例.png)', { baseDir: '/repo' }))
      .toContain('data-handmux-src="/repo/assets/图片 示例.png"');
  });

  it('keeps an encoded #/% as part of the filename and survives a malformed escape', () => {
    expect(renderMarkdown('![x](a%23b.png)', { baseDir: '/r' }))
      .toContain('data-handmux-src="/r/a#b.png"'); // %23 is a filename char, not a fragment
    expect(renderMarkdown('![x](100%.png)', { baseDir: '/r' }))
      .toContain('data-handmux-src="/r/100%.png"'); // never throws mid-render
  });

  it('emits the image without a src, which is what the CSS paints as the loading skeleton', () => {
    const out = renderMarkdown('![x](a.png)', { baseDir: '/r' });
    expect(out).toContain('data-handmux-src="/r/a.png"');
    expect(out).not.toMatch(/<img[^>]*\ssrc=/); // no src until the loader assigns a blob URL
    expect(out).not.toContain('md-img-loading'); // no JS-toggled class to flash on a cache hit
  });
});

describe('renderMarkdown — bubble mode images (no baseDir)', () => {
  it('strips images but keeps alt text', () => {
    const out = renderMarkdown('![a diagram](diagram.png)', { assistant: true });
    expect(out).not.toContain('<img');
    expect(out).toContain('a diagram');
  });
  it('strips an image without alt entirely', () => {
    const out = renderMarkdown('before ![](x.png) after', { assistant: true });
    expect(out).not.toContain('<img');
    expect(out).toContain('before');
    expect(out).toContain('after');
  });
});

describe('renderMarkdown — table scroll hint', () => {
  it('wraps a table in its own scroll box (the box carries the edge fade)', () => {
    const out = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |', { baseDir: '/d' });
    expect(out).toContain('<div class="md-table-scroll"><table>');
  });

  it('wraps tables in bubble mode too, exactly once', () => {
    const out = renderMarkdown('| a |\n| --- |\n| 1 |', { assistant: true });
    expect(out.match(/md-table-scroll/g)).toHaveLength(1);
    expect(out).not.toContain('md-table-scroll"><div');
  });

  it('gives chat cells content-sized reading widths without involving document previews', () => {
    const source = '| 项目 | 日期 | 说明 |\n| --- | --- | --- |\n| **A** | 2026-12-16 | ' + '长'.repeat(60) + ' |';
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown(source, { assistant: true });
    const width = (selector) => root.querySelector(selector).style.getPropertyValue('--chat-cell-width');
    expect(width('th')).toBe('calc(2em + 0ch)');
    expect(width('td')).toBe('calc(0em + 1ch)');
    expect(width('td:nth-child(2)')).toBe('calc(0em + 10ch)');
    expect(width('td:last-child')).toBe('calc(12em + 0ch)');
    expect(renderMarkdown(source, { baseDir: '/d' })).not.toContain('--chat-cell-width');
  });
});

describe('renderMarkdown — sanitization still holds', () => {
  it('drops event handlers', () => {
    const out = renderMarkdown('<img src=x onerror=alert(1)>ok', { baseDir: '/d' });
    expect(out).not.toContain('onerror');
  });
  it('drops javascript: links', () => {
    const out = renderMarkdown('[x](javascript:alert(1))', { assistant: true });
    expect(out).not.toContain('javascript:');
  });
});

describe('renderMarkdown — linkify (bubble mode)', () => {
  it('wraps a bare doc path in an anchor', () => {
    const out = renderMarkdown('see /Users/x/notes.md please', { assistant: true });
    const anchor = /<a [^>]*data-handmux-output-link="doc"[^>]*>/.exec(out);
    expect(anchor).not.toBeNull();
    expect(out).toContain('/Users/x/notes.md');
  });
  it('wraps a bare URL in an anchor', () => {
    const out = renderMarkdown('docs at https://example.com/x ok', { assistant: true });
    // marked auto-links the URL; the DOM pass keeps the anchor only because it resolves to a real
    // output link (an anchor to nowhere would have been unwrapped).
    expect(out).toContain('<a href="https://example.com/x"');
  });
  it('doc mode does not linkify', () => {
    const out = renderMarkdown('see /Users/x/notes.md', { baseDir: '/d' });
    expect(out).not.toContain('data-handmux-output-link');
  });
});

describe('renderMarkdown — file citations', () => {
  it('shows just the filename for a workbook citation', () => {
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown('依据 :codex-file-citation{path="/uploads/！项目分析V18.xlsx" purpose="source" artifact_kind="workbook" sheet="01-刻度表" range="B2:H15"}', { assistant: true });
    expect(root.textContent.trim()).toBe('依据 ！项目分析V18.xlsx');
    expect(root.querySelector('a')).toBeNull();
  });

  it.each([
    ['a code example', '`' + ':codex-file-citation{path="/tmp/notes.md"}' + '`'],
    ['an incomplete citation', ':codex-file-citation{path="/tmp/notes.md"'],
    ['a URL scheme passed as a file path', ':codex-file-citation{path="javascript:/tmp/notes.md"}'],
    ['a live artifact ID', ':codex-file-citation{mode="live" path="notes.md"}'],
  ])('does not offer a file-opening action for %s', (_name, source) => {
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown(source, { assistant: true });
    expect(root.querySelector('a')).toBeNull();
  });
});
