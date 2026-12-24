// web/test/imageViewer.test.jsx
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { createRoot } from 'react-dom/client';
import ImageViewer from '../src/components/ImageViewer.jsx';

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });
const render = (props) => act(() => root.render(<OverlayProvider><ImageViewer {...props} /></OverlayProvider>));
const click = (n) => act(() => n.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const btn = (label) => container.querySelector(`.doc-image-zoom button[aria-label="${label}"]`);
const img = () => container.querySelector('img.doc-image');

describe('ImageViewer', () => {
  it('offers a visible reset and an accessible image action menu', async () => {
    await render({url:'blob:x',name:'a.png'});
    click(btn('放大'));
    click(btn('重置'));
    expect(container.querySelector('.doc-image-zoom-val').textContent).toBe('100%');
    click(btn('更多操作'));
    expect(container.querySelectorAll('.sheet-action')).toHaveLength(2);
  });

  it.each(['AbortError', 'NotAllowedError'])('handles %s from sharing', async name => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('private', name));
    try {
      await render({ url: 'blob:x', name: 'a.png' });
      act(() => { img().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
      await act(() => vi.advanceTimersByTimeAsync(550));
      await act(async () => container.querySelectorAll('.sheet-action')[1].click());
      expect(!!container.querySelector('.sheet-action')).toBe(name !== 'AbortError');
      if (name !== 'AbortError') expect(container.textContent).toContain('分享失败');
    } finally { fetch.mockRestore(); vi.useRealTimers(); }
  });

  it('shows the failure message when there is no url', async () => {
    await render({ url: null, name: 'a.png' });
    expect(container.querySelector('.doc-image-msg')).toBeTruthy();
    expect(container.querySelector('img.doc-image')).toBeNull();
  });

  it('renders the image and a zoom pill (− disabled at 100%, scale 1)', async () => {
    await render({ url: 'blob:x', name: 'a.png' });
    expect(img().getAttribute('src')).toBe('blob:x');
    expect(img().style.transform).toContain('scale(1)');
    expect(btn('缩小').disabled).toBe(true);  // already fit-to-width
    expect(btn('放大').disabled).toBe(false);
    expect(container.querySelector('.doc-image-zoom-val').textContent).toBe('100%');
  });

  it('+ zooms the whole image (transform scale grows); − returns to fit and recenters', async () => {
    await render({ url: 'blob:x', name: 'a.png' });
    await click(btn('放大'));
    expect(img().style.transform).toContain('scale(1.5)');
    expect(container.querySelector('.doc-image-zoom-val').textContent).toBe('150%');
    expect(btn('缩小').disabled).toBe(false);
    await click(btn('缩小'));
    expect(img().style.transform).toBe('translate(0px, 0px) scale(1)'); // back to fit → centered
    expect(btn('缩小').disabled).toBe(true);
  });

  it('clamps zoom at the max (放大 disables, never exceeds 600%)', async () => {
    await render({ url: 'blob:x', name: 'a.png' });
    for (let i = 0; i < 8; i++) await click(btn('放大')); // 1.5^n would blow past MAX without the clamp
    expect(btn('放大').disabled).toBe(true);
    expect(container.querySelector('.doc-image-zoom-val').textContent).toBe('600%');
  });
});
