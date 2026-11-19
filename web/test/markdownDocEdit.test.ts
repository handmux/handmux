import { describe, expect, it } from 'vitest';
import { buildMarkdownDocEdit, encodeMarkdownDocEdit, markdownEditMatchesPreview } from '../src/markdownDocEdit.js';

describe('Markdown inline targets', () => {
  it('maps duplicate visible text to distinct source ranges, leaving rich and hidden content alone', () => {
    const source = '---\ntitle: Same\n---\n# Same\n\nSame\n\n- Same\n- **Same**\n\n`Same`\n\n    Same\n';
    const { html, targets } = buildMarkdownDocEdit(source, '/home/u');
    const root = document.createElement('div');
    root.innerHTML = html;
    const marked = [...root.querySelectorAll('[data-doc-edit-target]')];
    expect(marked.map((element) => element.parentElement?.tagName)).toEqual(['H1', 'P', 'LI']);
    const ranges = [...targets.values()];
    expect(ranges.map(({ start, end }) => source.slice(start, end))).toEqual(['Same', 'Same', 'Same']);
    expect(ranges.map(({ start }) => start)).toEqual([source.indexOf('# Same') + 2, source.indexOf('\n\nSame') + 2, source.indexOf('- Same') + 2]);
  });

  it('does not let pasted punctuation turn text into Markdown structure', () => {
    expect(encodeMarkdownDocEdit('# hello [a](b)')).toBe('\\# hello \\[a\\](b)');
    expect(encodeMarkdownDocEdit('1. **bold**')).toBe('1\\. \\*\\*bold\\*\\*');
  });

  it('keeps addresses as plain text and checks the rendered structure before saving', () => {
    const { html, targets } = buildMarkdownDocEdit('Before', null);
    const id = [...targets.keys()][0]!;
    const text = 'www.example.com https://example.com name@example.com';
    expect(markdownEditMatchesPreview(encodeMarkdownDocEdit(text), null, html, targets, { [id]: text })).toBe(true);
    expect(markdownEditMatchesPreview(text, null, html, targets, { [id]: text })).toBe(false);
  });
});
