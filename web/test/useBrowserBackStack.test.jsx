import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useBrowserBackStack } from '../src/hooks/useBrowserBackStack.js';
import { useBackButton } from '../src/hooks/useBackButton.js';

const pop = () => act(async () => {
  await new Promise(resolve => {
    window.addEventListener('popstate', resolve, { once: true });
    window.history.back();
  });
});
let initialHistoryState;

beforeEach(() => {
  initialHistoryState = history.state;
  vi.spyOn(window.history, 'pushState');
  vi.spyOn(window.history, 'back');
  vi.spyOn(window.history, 'go');
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await waitFor(() => expect(history.state).toEqual(initialHistoryState));
});

describe('useBrowserBackStack', () => {
  it('returns from a page opened from History before closing Browser', async () => {
    const switchTab = vi.fn();
    const setOpen = vi.fn();
    const { rerender } = renderHook(
      ({ open, historyActive }) => useBrowserBackStack({
        open, historyActive, switchTab, setOpen,
      }),
      { initialProps: { open: true, historyActive: true } },
    );
    expect(window.history.pushState).toHaveBeenCalledTimes(1);

    rerender({ open: true, historyActive: false });
    expect(window.history.pushState).toHaveBeenCalledTimes(2);

    await pop();
    expect(switchTab).toHaveBeenCalledWith('history');
    expect(setOpen).not.toHaveBeenCalled();

    rerender({ open: true, historyActive: true });
    await pop();
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('consumes the page layer when History is selected on screen', async () => {
    const switchTab = vi.fn();
    const setOpen = vi.fn();
    const { rerender } = renderHook(
      ({ historyActive }) => useBrowserBackStack({
        open: true, historyActive, switchTab, setOpen,
      }),
      { initialProps: { historyActive: true } },
    );
    rerender({ historyActive: false });
    rerender({ historyActive: true });

    await waitFor(() => expect(window.history.go).toHaveBeenCalledWith(-1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(switchTab).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();

    await pop();
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('closes directly when Browser was opened straight into a page', async () => {
    const switchTab = vi.fn();
    const setOpen = vi.fn();
    renderHook(() => useBrowserBackStack({
      open: true, historyActive: false, switchTab, setOpen,
    }));

    expect(window.history.pushState).toHaveBeenCalledTimes(1);
    await pop();
    expect(switchTab).not.toHaveBeenCalled();
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('owns the top shared history layer without closing its parent', async () => {
    const closeParent = vi.fn();
    const setOpen = vi.fn();
    renderHook(() => {
      useBackButton(true, closeParent);
      useBrowserBackStack({
        open: true,
        historyActive: false,
        switchTab: vi.fn(),
        setOpen,
      });
    });

    await pop();

    expect(setOpen).toHaveBeenCalledWith(false);
    expect(closeParent).not.toHaveBeenCalled();
  });

  it('routes Escape through Browser history instead of broadcasting it', async () => {
    renderHook(() => useBrowserBackStack({
      open: true,
      historyActive: false,
      switchTab: vi.fn(),
      setOpen: vi.fn(),
    }));

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));

    expect(window.history.back).toHaveBeenCalledOnce();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  });

  it('does not let an old close traversal shut an immediately reopened Browser', async () => {
    window.history.back.mockRestore();
    window.history.go.mockRestore();
    const switchTab = vi.fn();
    const setOpen = vi.fn();
    const { rerender } = renderHook(
      ({ open, historyActive }) => useBrowserBackStack({
        open, historyActive, switchTab, setOpen,
      }),
      { initialProps: { open: true, historyActive: true } },
    );
    rerender({ open: true, historyActive: false });
    rerender({ open: false, historyActive: false });
    rerender({ open: true, historyActive: true });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(setOpen).not.toHaveBeenCalledWith(false);
  });
  it('cancels a queued page entry when History is selected during earlier overlay cleanup', async () => {
    window.history.back.mockRestore();
    window.history.go.mockRestore();
    const base = history.state;
    const old = renderHook(() => useBackButton(true, vi.fn()));
    old.unmount();
    const switchTab = vi.fn(); const setOpen = vi.fn();
    const { rerender } = renderHook(({ historyActive }) => useBrowserBackStack({
      open: true, historyActive, switchTab, setOpen,
    }), { initialProps: { historyActive: true } });
    rerender({ historyActive: false });
    rerender({ historyActive: true });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(setOpen).not.toHaveBeenCalled();
    expect(switchTab).not.toHaveBeenCalled();
    await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(switchTab).not.toHaveBeenCalled();
    expect(history.state).toEqual(base);
  });

});
