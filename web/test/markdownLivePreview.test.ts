import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markdownLivePreview } from '../src/markdownLivePreview.js';

let editor: EditorView | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; });

function setup(doc: string) {
  editor = new EditorView({ doc, parent: document.body, extensions: [markdown({ base: markdownLanguage }), markdownLivePreview] });
  return editor;
}

describe('Markdown live preview', () => {
  it('reveals the cursor line, not hovered text, and renders it again as the cursor moves', async () => {
    const view = setup('# **Title**\n- [label](https://example.test)\n*Italic*');
    const lines = () => Array.from(view.contentDOM.querySelectorAll('.cm-line'));
    await vi.waitFor(() => expect(lines().map(line => line.textContent)).toEqual(['Title', '• label', 'Italic']));
    lines()[1]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(lines()[1]?.textContent).toBe('• label');
    view.focus();
    await vi.waitFor(() => expect(lines()[0]?.textContent).toBe('# **Title**'));
    expect(lines()[1]?.textContent).toBe('• label');
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 4 } });
    expect(lines()[0]?.querySelector('strong')?.textContent).toBe('Title');
    expect(lines()[1]?.textContent).toBe('- [label](https://example.test)');
    view.contentDOM.blur();
    await vi.waitFor(() => expect(lines()[1]?.textContent).toBe('• label'));
  });

  it('renders a table until tapped, then reveals the whole editable Markdown block', async () => {
    const view = setup('# Heading\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n**End**');
    const table = view.contentDOM.querySelector('.doc-live-table');
    expect(table?.querySelector('tbody td')?.textContent).toBe('1');
    table?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(view.contentDOM.querySelector('table')).toBeNull());
    expect(view.contentDOM.textContent).toContain('| --- | --- |');
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(view.contentDOM.querySelector('tbody td')?.textContent).toBe('1');
  });

  it('shows code content without the fence when the cursor is outside the block', async () => {
    const view = setup('```sh\necho hi\n```\n\n# Heading');
    const code = view.contentDOM.querySelector('pre');
    expect(code?.textContent?.trim()).toBe('echo hi');
    code?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(view.contentDOM.querySelector('pre')).toBeNull());
    expect(view.contentDOM.textContent).toContain('```sh');
  });
});
