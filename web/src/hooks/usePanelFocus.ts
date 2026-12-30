import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { wrapModalTab } from './useModalFocusTrap.js';
import { useDesktopOverlay } from '../overlays/OverlayHost.js';
import { getDesktopMenuTrigger } from '../overlays/desktopMenu.js';

export function usePanelFocus<T extends HTMLElement>(open = true, page?: string | number, ref?: RefObject<T>) {
  const ownRef = useRef<T>(null);
  const active = useRef(false);
  const panel = ref ?? ownRef;
  const desktop = useDesktopOverlay();
  const opener = typeof document === 'undefined' ? null : document.activeElement;
  useLayoutEffect(() => {
    const node = panel.current;
    if (!open || !node) return;
    // Capture the original trigger once, not a control on an intermediate page.
    const trigger = desktop ? getDesktopMenuTrigger(opener) : opener;
    active.current = true;
    return () => {
      active.current = false;
      if (!(trigger instanceof HTMLElement) || trigger === document.body) return;
      if (!desktop && !(trigger instanceof HTMLButtonElement)) return;
      // A disappearing portal can leave focus on body before React cleans up.
      // Let any replacement dialog or draft claim focus first.
      const restore = () => {
        if (!active.current && trigger.isConnected && (node.contains(document.activeElement)
          || (desktop && document.activeElement === document.body))) trigger.focus({ preventScroll: true });
      };
      if (desktop) queueMicrotask(restore);
      else restore();
    };
  }, [open, panel, desktop]);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!open || !node || (page === undefined && node.contains(document.activeElement))) return;
    const target = (desktop ? node.querySelector<HTMLElement>('.bind-sheet-page-new input.bind-input:enabled') : null)
      ?? node.querySelector<HTMLElement>('.cmd-close:enabled, .settings-close:enabled, .settings-confirm-actions button:enabled, .file-min:enabled')
      ?? (desktop ? node.querySelector<HTMLElement>('button:enabled, input:enabled, textarea:enabled') : null);
    (target ?? (desktop ? node : null))?.focus({ preventScroll: true });
  }, [open, page, panel, desktop]);

  // Nested portals bubble through React. Only the panel containing the
  // focused DOM element should handle this Tab.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    wrapModalTab(event.currentTarget, event, { navigateWithin: desktop });
  };
  return { ref: panel, tabIndex: open && desktop ? -1 : undefined, onKeyDown: open ? onKeyDown : undefined };
}

export function useDesktopPanelFocus<T extends HTMLElement>(open = true, page?: string | number, ref?: RefObject<T>) {
  const desktop = useDesktopOverlay();
  return usePanelFocus<T>(desktop && open, page, ref);
}
