// web/test/useBackButton.test.jsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, StrictMode, useEffect } from 'react';
import { waitFor } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { useBackButton, useHistoryLayer, unwindHistory } from '../src/hooks/useBackButton.js';
import { useExitConfirm } from '../src/hooks/useExitConfirm.js';

function Harness({ active, onClose, isLocked }) { useBackButton(active, onClose, false, isLocked); return null; }

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => {
  act(() => root.unmount()); container.remove(); vi.restoreAllMocks();
  // Restore real traversal to finish any cleanup back() deliberately stubbed by this test.
  await act(async () => {
    history.back();
    await new Promise(resolve => setTimeout(resolve, 30));
  });
});
const render = (props) => act(() => root.render(<Harness {...props} />));

describe('useBackButton', () => {
  it('pushes one history entry when activated', () => {
    const push = vi.spyOn(window.history, 'pushState');
    render({ active: true, onClose: vi.fn() });
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ overlay: true, overlayId: expect.any(Number) }), '');
  });

  it('does not touch history when inactive', () => {
    const push = vi.spyOn(window.history, 'pushState');
    render({ active: false, onClose: vi.fn() });
    expect(push).not.toHaveBeenCalled();
  });

  it('calls onClose when Back fires popstate', () => {
    const onClose = vi.fn();
    render({ active: true, onClose });
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(onClose).toHaveBeenCalled();
  });

  it('routes Escape through history Back', () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    render({ active: true, onClose: vi.fn() });
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('keeps consuming browser Back while closing is locked, then releases its history entry', async () => {
    const base = { page: 'locked-overlay-base' };
    history.replaceState(base, '');
    let locked = true;
    const onClose = vi.fn();
    const isLocked = () => locked;
    render({ active: true, onClose, isLocked });
    const entry = history.state;
    const back = vi.spyOn(history, 'back');
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })));
    expect(back).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(onClose).not.toHaveBeenCalled();
      expect(history.state).toEqual(entry);
    }
    locked = false;
    await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(onClose).toHaveBeenCalledTimes(1);
    render({ active: false, onClose, isLocked });
    expect(history.state).toEqual(base);
  });

  it('restores the exit guard beneath a locked overlay after Back skips the guard', async () => {
    history.replaceState({ page: 'locked-exit-guard-base' }, '');
    const onClose = vi.fn();
    const Guarded = () => {
      useExitConfirm(true);
      useBackButton(true, onClose, false, () => true);
      return null;
    };
    act(() => root.render(<Guarded />));
    const entry = history.state;
    await act(async () => { history.go(-2); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(history.state).toEqual(entry);
    const landed = vi.fn();
    window.addEventListener('popstate', (event) => landed(event.state), { once: true });
    await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(landed).toHaveBeenCalledWith({ exitGuard: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(history.state).toEqual(entry);
  });

  it('consumes its pushed entry when closed by other means (history stays balanced)', () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    render({ active: true, onClose: vi.fn() }); // pushes {overlay:true}
    render({ active: false, onClose: vi.fn() }); // cleanup → still our entry → history.back()
    expect(back).toHaveBeenCalled();
  });

  it('does not push again when re-rendered while still active (swap stays one entry)', () => {
    // A swap pair (manage↔rename) keeps `active` true across the swap while
    // swapping which onClose runs. Re-rendering active:true must NOT push a second history entry —
    // otherwise Back would need two presses and history could over-pop (the WebView race we hit before).
    const push = vi.spyOn(window.history, 'pushState');
    render({ active: true, onClose: vi.fn() });
    render({ active: true, onClose: vi.fn() }); // the "swap": same active, new handler
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('runs the latest onClose after a swap (Back closes the panel now on top)', () => {
    const first = vi.fn(); const second = vi.fn();
    render({ active: true, onClose: first });
    render({ active: true, onClose: second });
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stops closing after deactivation (listener removed)', () => {
    vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const onClose = vi.fn();
    render({ active: true, onClose });
    render({ active: false, onClose });
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes only the top history-backed layer on one popstate', () => {
    const first = vi.fn();
    const second = vi.fn();
    const Nested = ({ child }) => {
      useBackButton(true, first);
      useBackButton(child, second);
      return null;
    };
    act(() => root.render(<Nested child />));
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('does not close the parent when a nested layer is dismissed by its own control', () => {
    const parentClose = vi.fn();
    const childClose = vi.fn();
    const Nested = ({ child }) => {
      useBackButton(true, parentClose);
      useBackButton(child, childClose);
      return null;
    };
    vi.spyOn(window.history, 'back').mockImplementation(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    act(() => root.render(<Nested child />));
    act(() => root.render(<Nested child={false} />));
    expect(parentClose).not.toHaveBeenCalled();
  });

  it.each(['rapid reopen', 'StrictMode replay'])('keeps a hook open after %s while its previous cleanup pop arrives', async mode => {
    const onClose = vi.fn();
    history.replaceState({ page: 'reactivate-base' }, '');
    if (mode === 'StrictMode replay') act(() => root.render(<StrictMode><Harness active onClose={onClose} /></StrictMode>));
    else {
      render({ active: true, onClose });
      render({ active: false, onClose });
      render({ active: true, onClose });
    }
    const entry = history.state;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(onClose).not.toHaveBeenCalled();
    expect(history.state).toEqual(entry);
    await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps a rapidly reactivated child above its parent without consuming the next user Back', async () => {
    const parentClose = vi.fn(); const childClose = vi.fn();
    const Nested = ({ child }) => {
      useBackButton(true, parentClose);
      useBackButton(child, childClose);
      return null;
    };
    act(() => root.render(<Nested child={false} />));
    const parentEntry = history.state;
    act(() => root.render(<Nested child />));
    const childEntry = history.state;
    act(() => root.render(<Nested child={false} />));
    act(() => root.render(<Nested child />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(childClose).not.toHaveBeenCalled(); expect(parentClose).not.toHaveBeenCalled();
    expect(history.state).toEqual(childEntry);
    await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(childClose).toHaveBeenCalledTimes(1); expect(parentClose).not.toHaveBeenCalled();
    act(() => root.render(<Nested child={false} />));
    await waitFor(() => expect(history.state).toEqual(parentEntry));
  });

  it('reclaims three simultaneously unmounted nested entries even when no overlay remains', async () => {
    const baseState = { page: 'nested-unmount-base' };
    history.replaceState(baseState, '');
    const Nested = () => {
      useBackButton(true, () => {});
      useBackButton(true, () => {});
      useBackButton(true, () => {});
      return null;
    };
    act(() => root.render(<Nested />));
    act(() => root.render(null));
    await waitFor(() => expect(history.state).toEqual(baseState));
  });

  it('keeps a file preview open when the confirmation card cleanup arrives late', async () => {
    const base = { page: 'conversation' };
    history.replaceState(base, '');
    const closePreview = vi.fn();
    function Link({ preview }) {
      useBackButton(!preview, vi.fn());
      const layer = useHistoryLayer(preview, closePreview);
      useEffect(() => {
        if (preview) layer.push(() => history.pushState({ fileOverlay: true }, ''));
      }, [preview, layer]);
      return null;
    }
    act(() => root.render(<Link preview={false} />));
    const card = history.state;
    const back = vi.spyOn(history, 'back').mockImplementation(() => {});
    act(() => root.render(<Link preview />));
    expect(back).toHaveBeenCalledTimes(1);
    expect(history.state).toEqual(card);
    back.mockRestore();
    history.back();
    await waitFor(() => expect(history.state?.fileOverlay).toBe(true));
    expect(closePreview).not.toHaveBeenCalled();
    history.back();
    await waitFor(() => expect(closePreview).toHaveBeenCalledTimes(1));
    expect(history.state).toEqual(base);
  });

  it('lets a custom multi-level history owner sit above a normal parent layer', () => {
    const parentClose = vi.fn();
    const childBack = vi.fn();
    const Nested = () => {
      useBackButton(true, parentClose);
      useHistoryLayer(true, childBack);
      return null;
    };
    act(() => root.render(<Nested />));
    act(() => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(childBack).toHaveBeenCalledTimes(1);
    expect(parentClose).not.toHaveBeenCalled();
  });

  it('does not close the parent when a custom history owner unwinds on direct close', () => {
    const parentClose = vi.fn();
    const childBack = vi.fn();
    const Nested = ({ child }) => {
      useBackButton(true, parentClose);
      useHistoryLayer(child, childBack);
      useEffect(() => {
        if (!child) return undefined;
        return () => unwindHistory(1);
      }, [child]);
      return null;
    };
    vi.spyOn(window.history, 'go').mockImplementation(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    act(() => root.render(<Nested child />));
    act(() => root.render(<Nested child={false} />));
    expect(parentClose).not.toHaveBeenCalled();
    expect(childBack).not.toHaveBeenCalled();
  });
});
