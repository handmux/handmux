import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AssistantMarkdown } from '../src/components/ConversationEntry.js';
import { renderMarkdown } from '../src/markdown.js';
import { enhanceMath } from '../src/markdownMath.js';

afterEach(cleanup);

function parse(text: string, assistant = false) {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(text, { assistant, baseDir: assistant ? null : '/tmp' });
  return root;
}

describe('shared Markdown math', () => {
  it('typesets Chinese labels, fractions and degrees in documents and replies', async () => {
    const text = String.raw`$$
临界楼间距=\frac{酒店高度-住宅窗台高度}{\tan(太阳高度角)}
$$

三楼计算结果：
$$
D=\frac{30-7}{\tan26.5°}\approx46.1米
$$`;
    for (const assistant of [true, false]) {
      const root = parse(text, assistant);
      expect(root.querySelectorAll('[data-md-math=display]')).toHaveLength(2);
      await enhanceMath(root);
      expect(root.querySelectorAll('.katex-display .mfrac')).toHaveLength(2);
      expect(root.textContent).toContain('临界楼间距');
      expect(root.textContent).toContain('°');
    }
  });

  it('captures TeX before Markdown links, emphasis, escapes and file citations', async () => {
    const text = String.raw`有 $x_1 + x_2$ 及 \(x < y\)，见 :codex-file-citation{path="/tmp/a.ts"}
\[
a_i = \frac{1}{2}
\]
结束`;
    const root = parse(text, true);
    expect(root.querySelectorAll('[data-md-math=inline]')).toHaveLength(2);
    expect(root.querySelector('[data-handmux-file-citation]')?.textContent).toBe('a.ts');
    await enhanceMath(root);
    expect(root.querySelectorAll('.katex')).toHaveLength(3);
    expect(root.querySelector('.katex-display .mfrac')).toBeTruthy();
  });

  it.each([
    'echo $HOME/bin:$PATH',
    '${HOME}/${USER}',
    '`$x$`\n\n~~~tex\n$$x$$\n~~~',
    '价格 $5 到 $10，$12.50 和 $19.99，$1-$2。',
    'literal \\$x\\$ or $ y $',
    '未完成 $$x_1',
    '$$x_1$',
    '$$' + 'x'.repeat(5000) + '$$',
    '<span data-md-math="inline" data-md-source="$x$">fake</span>',
    '<code>$x$</code>',
  ])('skips %s', text => {
    expect(parse(text, true).querySelector('[data-md-math]')).toBeNull();
  });

  it('keeps ordinary math next to shell paths and surrounding prose', () => {
    const root = parse('echo $HOME/bin:$PATH 然后 $x$$y$ 和 $x/y$米', true);
    expect(Array.from(root.querySelectorAll('[data-md-math]'), node => node.textContent))
      .toEqual(['$x$', '$y$', '$x/y$']);
  });

  it('retains malformed TeX as text, without HTML injection or external links', async () => {
    const text = String.raw`$$\badCommand{<img src=x onerror=alert(1)>}$$`;
    const root = parse(text + '\n\n' + String.raw`$\href{https://example.org}{click}$`, true);
    await enhanceMath(root);
    expect(root.querySelector('[data-md-math]')?.textContent).toBe(text);
    expect(root.querySelector('img, a')).toBeNull();
  });

  it('waits for closing delimiters, retains rendered nodes and scroll while streaming, and accepts corrections', async () => {
    const view = (text: string) => <AssistantMarkdown text={text} copyId="math" streaming />;
    const { container, rerender } = render(view('$$\nx'));
    expect(container.querySelector('[data-md-math]')).toBeNull();
    const text = '$$\nx\n$$\n\n还有 $y$';
    rerender(view(text));
    await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(2));
    const display = container.querySelector('[data-md-math=display]')!;
    display.scrollLeft = 30;
    const formulas = Array.from(container.querySelectorAll('.katex'));
    rerender(view(text + ' 更多'));
    expect(container.querySelector('[data-md-math=display]')).toBe(display);
    expect(display.scrollLeft).toBe(30);
    formulas.forEach(node => expect(node.isConnected).toBe(true));
    rerender(view(text.replace('x', 'z')));
    await waitFor(() => expect(container.querySelector('.katex-display')?.textContent).toContain('z'));
  });
});
