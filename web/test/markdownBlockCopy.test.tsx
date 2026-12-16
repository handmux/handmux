import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantMarkdown } from '../src/components/ConversationEntry.js';
import { copyText } from '../src/clipboard.js';
import { t } from '../src/i18n/index.js';
import { renderMarkdown } from '../src/markdown.js';

vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn(async () => true) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('assistant block copy', () => {
  it('skips hidden blocks and excludes hidden text from every copy action', () => {
    const text = [
      '> hi <span style="display:none">secret</span>',
      '<pre>echo ok<span style="opacity:0">secret</span></pre>',
      '<table style="display:none"><tr><td>secret</td></tr></table>',
      '<pre hidden>secret</pre>',
      '<blockquote style="visibility:hidden">secret</blockquote>',
      '| name |\n| --- |\n| ok<span class="hidden-by-css">secret</span> |',
    ].join('\n\n');
    const { container } = render(<><style>{'.hidden-by-css { display: none; }'}</style>
      <AssistantMarkdown copyId="visibility" text={text} /></>);
    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(3);
    buttons.forEach(button => fireEvent.click(button));
    expect(vi.mocked(copyText).mock.calls.map(([value]) => value.trim()))
      .toEqual(['hi', 'echo ok', '| name |\n| --- |\n| ok |']);
  });

  it('round-trips entity text and code with a literal backslash before a pipe without losing adjacent cells', () => {
    const text = '| literal | code | last |\n| --- | --- | --- |\n| &amp;lt; | <code>x&#92;&#124;y</code> | ok |';
    const { container } = render(<AssistantMarkdown copyId="round-trip" text={text} />);
    fireEvent.click(container.querySelector('button')!);
    const result = document.createElement('div');
    result.innerHTML = renderMarkdown(vi.mocked(copyText).mock.calls[0]![0], { assistant: true });
    expect(Array.from(result.querySelectorAll('td'), cell => cell.textContent)).toEqual(['&lt;', 'x\\|y', 'ok']);
    expect(result.querySelector('td code')?.textContent).toBe('x\\|y');
  });

  it('copies one readable Markdown table with alignment, formatting and safe links outside the scroller', async () => {
    const text = [
      '| 姓名 | 网址 | 备注 |',
      '| :--- | ---: | :---: |',
      '| **名字** | [文档](https://example.com/doc) | `x\\|y` |',
      '| 甲\\|乙 | [安全](javascript:alert) | <span hidden>secret</span>可见 |',
    ].join('\n');
    const { container } = render(<AssistantMarkdown copyId="table" text={text} />);
    const button = container.querySelector('button')!;
    expect(button.title).toBe(t('doc.copyTable'));
    expect(button.closest('.md-table-scroll')).toBeNull();
    expect(button.previousElementSibling?.matches('.md-table-scroll')).toBe(true);
    expect(button.classList.contains('chat-copy-ignore')).toBe(true);
    fireEvent.click(button);
    expect(copyText).toHaveBeenCalledWith(text.replace('[安全](javascript:alert)', '安全').replace('<span hidden>secret</span>', ''));
  });

  it('copies only the outer quote as text, with separate actions for blocks inside it', () => {
    const text = '> first\n>\n> - second\n>\n> > nested\n>\n>     echo ok\n>\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |';
    const { container } = render(<StrictMode><AssistantMarkdown copyId="quote" text={text} /></StrictMode>);
    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons.find(button => button.title === t('doc.copyQuote'))!);
    expect(vi.mocked(copyText).mock.calls[0]?.[0]).toMatch(/first\s+- second\s+nested\s+echo ok/);
  });

  it('resets feedback per button and ignores late clipboard replies after retries and streaming replacements', async () => {
    vi.useFakeTimers();
    const view = (value: string) => <AssistantMarkdown copyId="stream" streaming text={'    code\n\n| name |\n| --- |\n| ' + value + ' |'} />;
    const { container, rerender } = render(view('old'));
    const [code, table] = container.querySelectorAll('button');
    fireEvent.click(code!);
    await act(async () => {});
    vi.advanceTimersByTime(800);
    fireEvent.click(table!);
    await act(async () => {});
    vi.advanceTimersByTime(800);
    expect(code!.classList.contains('is-copied')).toBe(false);
    expect(table!.classList.contains('is-copied')).toBe(true);
    let complete!: (ok: boolean) => void;
    vi.mocked(copyText).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce(false);
    fireEvent.click(table!);
    fireEvent.click(table!);
    await act(async () => { complete(true); });
    expect(table!.title).toBe(t('common.copyFailed'));
    vi.mocked(copyText).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.click(table!);
    rerender(view('new'));
    await act(async () => { complete(true); });
    expect(table!.classList.contains('is-copied')).toBe(false);
    expect(container.querySelectorAll('button')).toHaveLength(2);
    fireEvent.click(container.querySelectorAll('button')[1]!);
    expect(copyText).toHaveBeenLastCalledWith('| name |\n| --- |\n| new |');
  });
});
