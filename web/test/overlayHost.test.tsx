import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { useViewport } from '../src/app/useViewport.js';
import { useOverlayActivity } from '../src/hooks/useOverlayActivity.js';
import { createOverlayStackEntry, registerOverlayStackEntry } from '../src/overlays/overlayStack.js';
import { DesktopOverlayPortal, OverlayPortal, OverlayProvider, workspaceStyle } from '../src/overlays/OverlayHost.js';

afterEach(cleanup);

describe('OverlayHost', () => {
  it('defers a desktop reload notice across a menu-to-dialog handoff', () => {
    let remove = registerOverlayStackEntry(createOverlayStackEntry('escape', vi.fn()));
    const hook = renderHook(() => {
      const input = { workspaceEditor: null, terminalOverlayOpen: useOverlayActivity() };
      return useViewport({ desktop: true, input,
        settings: { serverReloadRequired: true, serverReloadDialogDismissed: false } });
    });
    try {
      expect(hook.result.current.showServerReloadDialog).toBe(false);
      act(() => {
        remove();
        remove = registerOverlayStackEntry(createOverlayStackEntry('history', vi.fn()));
      });
      expect(hook.result.current.showServerReloadDialog).toBe(false);
      act(() => remove());
      expect(hook.result.current.showServerReloadDialog).toBe(true);
      // The notice also owns an entry once shown. It must not hide itself.
      act(() => { remove = registerOverlayStackEntry(createOverlayStackEntry('escape', vi.fn())); });
      expect(hook.result.current.showServerReloadDialog).toBe(true);
    } finally {
      hook.unmount();
      remove();
    }
  });

  it.each(['desktop', 'tablet', 'mobile'] as const)('keeps the backdrop and dialog together in %s mode', device => {
    const host = document.createElement('div');
    const tree = (tone: string) => (
      <OverlayProvider device={device} host={host} chatTone={tone} className="project-ui">
        <div className="desktop-grid">
          <DesktopOverlayPortal className="example">
            <div className="backdrop" />
            <section role="dialog"><input defaultValue="draft" /></section>
          </DesktopOverlayPortal>
        </div>
      </OverlayProvider>
    );
    const { container, rerender } = render(tree('ink'));
    const grid = container.querySelector('.desktop-grid')!;
    const parent = device === 'desktop' ? host.querySelector('.overlay-layer.example.project-ui') : grid;
    expect(parent?.firstElementChild?.className).toBe('backdrop');
    expect(parent?.lastElementChild?.getAttribute('role')).toBe('dialog');
    expect((device === 'desktop' ? grid : host).childElementCount).toBe(0);
    const input = parent!.querySelector('input');
    rerender(tree('light'));
    expect(parent!.querySelector('input')).toBe(input);
    if (device === 'desktop') expect(parent!.getAttribute('data-chat-tone')).toBe('light');
  });

  it.each([true, false])('fits the same form area with projectHome=%s', projectHome => {
    const { container, rerender } = render(<div className="app" style={workspaceStyle(340, projectHome)} />);
    const style = (container.firstElementChild as HTMLElement).style;
    expect(style.getPropertyValue('--form-height')).toBe('calc(100dvh - 340px)');
    expect(style.getPropertyValue('--overlay-keyboard-inset')).toBe(projectHome ? '340px' : '0px');
    expect(style.getPropertyValue('--overlay-keyboard-center-shift')).toBe(projectHome ? '170px' : '-170px');
    rerender(<div className="app" style={workspaceStyle(0, projectHome)} />);
    expect(style.getPropertyValue('--form-height')).toBe('');
    expect(style.transform).toBe('');
    expect(style.height).toBe('');
  });

  it('portals one themed, keyboard-aware layer into the configured host', () => {
    const host = document.createElement('div');
    document.body.append(host);
    render(
      <OverlayProvider host={host} keyboardInset={280} chatTone="ink">
        <OverlayPortal><section role="dialog">Details</section></OverlayPortal>
      </OverlayProvider>,
    );

    const dialog = screen.getByRole('dialog');
    const layer = dialog.parentElement;
    expect(host.contains(dialog)).toBe(true);
    expect(layer?.classList.contains('overlay-layer')).toBe(true);
    expect(layer?.getAttribute('data-chat-tone')).toBe('ink');
    expect(layer?.style.getPropertyValue('--overlay-keyboard-inset')).toBe('280px');
    host.remove();
  });

  it('allows a layer to override the provider environment during migration', () => {
    const host = document.createElement('div');
    document.body.append(host);
    render(
      <OverlayProvider host={host} keyboardInset={120} chatTone="dusk">
        <OverlayPortal keyboardInset={36} chatTone="light">
          <section role="dialog">Details</section>
        </OverlayPortal>
      </OverlayProvider>,
    );

    const layer = screen.getByRole('dialog').parentElement;
    expect(layer?.getAttribute('data-chat-tone')).toBe('light');
    expect(layer?.style.getPropertyValue('--overlay-keyboard-inset')).toBe('36px');
    host.remove();
  });
});
