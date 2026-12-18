// web/test/dirPicker.test.jsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// fetchDir echoes the requested path back so the confirm button reports the seeded dir.
vi.mock('../src/api.js', () => ({
  UnauthorizedError: class extends Error {},
  fetchDir: vi.fn(async (p) => {
    const path = p || '/home/u';
    return { path, home: '/home/u', parent: path === '/home/u' ? null : '/home/u', entries: [{ name: 'sub', type: 'dir' }] };
  }),
  downloadFile: vi.fn(async () => {}),
  uploadFile: vi.fn(async () => ({ name: 'x', size: 1 })),
}));

import { OverlayPortal, OverlayProvider } from '../src/overlays/OverlayHost.js';
import DirPicker from '../src/components/DirPicker.jsx';
import { fetchDir } from '../src/api.js';

let container, root, initialHistoryState;
beforeEach(() => {
  initialHistoryState = history.state;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  act(() => root.unmount()); container.remove(); vi.clearAllMocks();
  await vi.waitFor(() => expect(history.state).toEqual(initialHistoryState));
});

const render = (props) => act(async () => root.render(<DirPicker onPick={vi.fn()} onClose={vi.fn()} {...props} />));
const settle = async () => { await act(async () => {}); await act(async () => {}); };

describe('DirPicker', () => {
  it('seeds the browser to seedCwd and confirms it', async () => {
    const onPick = vi.fn();
    await render({ open: true, seedCwd: '/home/u/proj', onPick });
    // fetchDir may not have '/home/u/proj' in the standard mock so it echoes p back as path
    await settle();
    container.querySelector('.browse-pick-confirm').click();
    expect(onPick).toHaveBeenCalledWith('/home/u/proj');
  });

  it('renders nothing when closed', async () => {
    await render({ open: false, seedCwd: null });
    expect(container.querySelector('.dirpick-card')).toBeNull();
  });

  it('renders the overlay card and title when open', async () => {
    await render({ open: true, seedCwd: null });
    await settle();
    expect(container.querySelector('.dirpick-card')).not.toBeNull();
    expect(container.querySelector('.settings-title').textContent).toBe('选择目录');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('clicking the backdrop calls onClose', async () => {
    const onClose = vi.fn();
    await render({ open: true, seedCwd: null, onClose });
    act(() => {
      container.querySelector('.settings-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('clicking the close button calls onClose', async () => {
    const onClose = vi.fn();
    await render({ open: true, seedCwd: null, onClose });
    act(() => {
      container.querySelector('.settings-close').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('owns one browser Back level while open', async () => {
    const onClose = vi.fn();
    await render({ open: true, seedCwd: null, onClose });
    act(() => window.history.back());
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('re-arms its Back level instead of closing during a busy mutation', async () => {
    const onClose = vi.fn();
    await render({ open: true, seedCwd: null, busy: true, onClose });
    const entry = history.state;
    const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    act(() => window.history.back());
    await act(async () => { await popped; });
    await vi.waitFor(() => expect(window.history.state).toEqual(entry));
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('.dirpick-card')).not.toBeNull();
  });

  it('keeps the picker open and disables confirmation while its mutation is busy', async () => {
    const onClose = vi.fn();
    const onPick = vi.fn();
    await render({ open: true, seedCwd: '/home/u/proj', busy: true, onClose, onPick });
    await settle();
    const close = container.querySelector('.settings-close');
    const confirm = container.querySelector('.browse-pick-confirm');
    expect(close.disabled).toBe(true);
    expect(confirm.disabled).toBe(true);
    act(() => {
      container.querySelector('.settings-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      close.click();
      confirm.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]').getAttribute('aria-busy')).toBe('true');
  });

  it('uses the portal geometry without applying a workspace lift inside Git', async () => {
    await act(async () => root.render(<OverlayProvider keyboardInset={320}>
      <OverlayPortal><div className="file-sheet git-sheet open">
        <DirPicker open onPick={vi.fn()} onClose={vi.fn()} />
      </div></OverlayPortal>
    </OverlayProvider>));
    const card = document.querySelector('.dirpick-card');
    expect(card.style.transform).toBe('');
    expect(card.closest('.overlay-layer').style.getPropertyValue('--overlay-keyboard-center-shift')).toBe('160px');
  });

  it('re-seeding on reopen navigates to the new seedCwd', async () => {
    const onPick = vi.fn();
    // open with first seed
    await render({ open: true, seedCwd: '/home/u/proj', onPick });
    await settle();
    // close and reopen with a different seed
    await render({ open: false, seedCwd: '/home/u/other', onPick });
    await render({ open: true, seedCwd: '/home/u/other', onPick });
    await settle();
    container.querySelector('.browse-pick-confirm').click();
    expect(onPick).toHaveBeenCalledWith('/home/u/other');
  });

  it('uses a default directory that arrives after opening', async () => {
    const onPick = vi.fn();
    await render({ open: true, onPick });
    await render({ open: true, seedCwd: '/home/u/proj', onPick });

    expect(onPick).not.toHaveBeenCalled();
    container.querySelector('.browse-pick-confirm').click();
    expect(onPick).toHaveBeenCalledWith('/home/u/proj');
  });

  it('keeps a folder the user tapped while its listing and the default directory are still loading', async () => {
    const onPick = vi.fn();
    await render({ open: true, onPick });
    let finish;
    fetchDir.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => container.querySelector('.browse-entry').click());
    await render({ open: true, seedCwd: '/home/u/proj', onPick });
    await act(async () => finish({ path: '/home/u/sub', home: '/home/u', parent: '/home/u', entries: [] }));

    container.querySelector('.browse-pick-confirm').click();
    expect(onPick).toHaveBeenCalledWith('/home/u/sub');
  });
});
