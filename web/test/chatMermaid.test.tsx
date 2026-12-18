import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantMarkdown, ConversationEntry } from '../src/components/ConversationEntry.js';
import { copyText } from '../src/clipboard.js';
import { t } from '../src/i18n/index.js';

const { draw, initialize } = vi.hoisted(() => ({
  draw: vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 800 150"></svg>' })),
  initialize: vi.fn(),
}));
vi.mock('mermaid', () => ({ default: { render: draw, initialize } }));
vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn(async () => true) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const source = 'flowchart LR\n A[会员经营洞察] --> B[营销策略制定]\n';
const fence = '```mermaid\n' + source + '```';
const view = (text: string) => <StrictMode><AssistantMarkdown copyId="reply" text={text} streaming /></StrictMode>;

describe('assistant Mermaid diagrams', () => {
  it('leaves user and system messages alone, rendering only assistant replies', async () => {
    const entry = (role: string) => <ConversationEntry message={{ type: 'text', role, text: fence }}
      running={false} renderTool={() => null} onOpenCompaction={() => {}} copyId="test" />;
    const { container, rerender } = render(entry('user'));
    expect(container.querySelector('.chat-me')?.textContent).toBe(fence);
    rerender(entry('system'));
    await act(async () => {});
    expect(draw).not.toHaveBeenCalled();
    rerender(entry('assistant'));
    await screen.findByRole('button', { name: t('doc.enlargeDiagram') });
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('requires real matching fences even for identical source and raw HTML', async () => {
    const raw = '<pre><code class="language-mermaid" data-chat-mermaid>' + source + '</code></pre>';
    const { container, rerender } = render(view([raw, source, '````mermaid\n' + source + '```'].join('\n\n')));
    await act(async () => {});
    expect(draw).not.toHaveBeenCalled();
    rerender(view([raw, fence, fence.slice(0, -3)].join('\n\n')));
    await screen.findByRole('button', { name: t('doc.enlargeDiagram') });
    expect(container.querySelectorAll('[data-chat-mermaid]')).toHaveLength(1);
    expect(draw).toHaveBeenCalledTimes(1);
    rerender(view(fence + '\n\n~~~mermaid\n' + source + '~~~~'));
    await waitFor(() => expect(container.querySelectorAll('.chat-mermaid-preview')).toHaveLength(2));
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('retains the diagram and source choice across deltas, copies code and opens the image viewer', async () => {
    const { container, rerender } = render(view(fence));
    const preview = await screen.findByRole('button', { name: t('doc.enlargeDiagram') });
    const image = preview.querySelector('img')!;
    const shell = preview.parentElement!;
    const records: MutationRecord[] = [];
    const observer = new MutationObserver(entries => records.push(...entries));
    observer.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'src'] });
    rerender(view(fence + '\n\nnext'));
    await act(async () => {});
    records.push(...observer.takeRecords());
    observer.disconnect();
    expect(container.querySelector('.chat-mermaid-preview')).toBe(preview);
    expect(preview.querySelector('img')).toBe(image);
    expect(records.some(entry => entry.type === 'attributes'
      || Array.from(entry.removedNodes).some(node => node.contains(image)))).toBe(false);
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict' }));
    expect(draw).toHaveBeenCalledWith(expect.any(String), source);
    expect(container.querySelector('.doc-code-scroll')?.hasAttribute('hidden')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: t('doc.copyCode') }));
    expect(copyText).toHaveBeenCalledWith(source);
    fireEvent.click(preview);
    const dialog = screen.getByRole('dialog');
    const svg = decodeURIComponent(dialog.querySelector('img')!.src);
    expect(svg).toContain('width="800"');
    expect(svg).toContain('height="150"');
    fireEvent.click(screen.getByRole('button', { name: t('imageviewer.zoomIn') }));
    expect(dialog.querySelector('img')!.style.transform).toContain('scale(1.5)');
    fireEvent.click(screen.getByRole('button', { name: t('common.close') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const toggle = screen.getByRole('button', { name: t('doc.viewSource') });
    expect(toggle.textContent).toBe('');
    const icon = toggle.querySelector('svg path')!.getAttribute('d');
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('');
    expect(toggle.querySelector('svg path')!.getAttribute('d')).not.toBe(icon);
    const scroller = container.querySelector('.doc-code-scroll')!;
    scroller.scrollLeft = 85;
    rerender(view(fence + '\n\nmore'));
    expect(container.querySelector('.doc-code-scroll')).toBe(scroller);
    expect(scroller.scrollLeft).toBe(85);
    expect(await screen.findByRole('button', { name: t('doc.viewDiagram') })).toBe(toggle);
    fireEvent.click(toggle);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.doc-code-scroll')?.hasAttribute('hidden')).toBe(true);
  });

  it('isolates fullscreen gestures from the conversation scroll and long-press handlers', async () => {
    const gesture = vi.fn();
    render(<div onPointerDown={gesture} onPointerMove={gesture} onPointerUp={gesture}
      onPointerCancel={gesture} onWheel={gesture}>{view(fence)}</div>);
    fireEvent.click(await screen.findByRole('button', { name: t('doc.enlargeDiagram') }));
    const image = screen.getByRole('dialog').querySelector('img')!;
    fireEvent.pointerDown(image);
    fireEvent.pointerMove(image);
    fireEvent.pointerUp(image);
    fireEvent.pointerCancel(image);
    fireEvent.wheel(image, { deltaY: -1 });
    expect(gesture).not.toHaveBeenCalled();
  });

  it('replaces a changed diagram and restores source when diagrams are disabled', async () => {
    const { container, rerender } = render(view(fence));
    const original = await screen.findByRole('button', { name: t('doc.enlargeDiagram') });
    const updated = fence.replace('LR', 'TD');
    rerender(view(updated));
    const next = await screen.findByRole('button', { name: t('doc.enlargeDiagram') });
    expect(next).not.toBe(original);
    expect(draw).toHaveBeenCalledTimes(2);
    fireEvent.error(original.querySelector('img')!);
    expect(container.querySelector('.md-mermaid-error')).toBeNull();
    rerender(<StrictMode><AssistantMarkdown copyId="reply" text={updated} streaming diagrams={false} /></StrictMode>);
    expect(container.querySelector('.chat-mermaid-preview, .chat-mermaid-toggle, .doc-code-scroll[hidden]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('doc.copyCode') }));
    expect(copyText).toHaveBeenCalledWith(source.replace('LR', 'TD'));
  });

  it('restores copyable source on render or image failure', async () => {
    draw.mockRejectedValueOnce(new Error('bad syntax'));
    const { container, rerender } = render(view(fence + '\n\n' + fence));
    await screen.findByText(/bad syntax/);
    const image = container.querySelector('.chat-mermaid-preview img')!;
    rerender(view(fence + '\n\n' + fence + '\n\nnext'));
    fireEvent.error(image);
    rerender(view(fence + '\n\n' + fence + '\n\nnext paragraph'));
    await act(async () => {});
    expect(container.querySelectorAll('.md-mermaid-error')).toHaveLength(2);
    expect(container.querySelectorAll('.doc-code-scroll[hidden]')).toHaveLength(0);
    expect(container.querySelectorAll('.doc-code-copy')).toHaveLength(2);
  });

  it('reuses a pending render and ignores late results for replaced content', async () => {
    let finish!: (result: { svg: string }) => void;
    draw.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { container, rerender } = render(view(fence));
    await waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
    rerender(view(fence + '\n\nextra'));
    await act(async () => {});
    expect(draw).toHaveBeenCalledTimes(1);
    rerender(view('replacement'));
    await act(async () => { finish({ svg: '<svg/>' }); });
    expect(container.textContent?.trim()).toBe('replacement');
  });
});
