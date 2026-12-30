import { useLayoutEffect, useRef } from 'react';

interface Anchor { x: number; y: number; trigger: HTMLElement | null }
let anchor: Anchor | null = null;
let clickTrigger: HTMLElement | null = null;
const menuOpeners = new WeakMap<Element, HTMLElement>();

// WebKit may focus the panel containing a clicked button, or body. Only
// prefer the button during this click, never for a later notification.
export function getDesktopMenuTrigger(opener: Element | null): Element | null {
  const target = opener === document.body || (clickTrigger && opener?.contains(clickTrigger)) ? clickTrigger : opener;
  // A form may replace its menu in one React commit. Its menu item has
  // already gone away, so restore the original button when the form closes.
  const menu = target?.closest('.action-sheet');
  return menu && !menu.isConnected ? menuOpeners.get(menu) ?? null : target;
}

export function useDesktopMenuAnchor(desktop: boolean) {
  useLayoutEffect(() => {
    if (!desktop) return;
    function remember(event: MouseEvent | KeyboardEvent) {
      const trigger = event.target instanceof Element
        ? event.target.closest<HTMLElement>('button,[role=button],[tabindex]') : null;
      if ('key' in event) {
        if (!['Enter', ' ', 'ContextMenu'].includes(event.key)) return;
        const box = trigger?.getBoundingClientRect();
        anchor = box ? { x: box.left, y: box.bottom, trigger } : null;
      } else {
        anchor = { x: event.clientX, y: event.clientY, trigger };
      }
    }
    let clearClick: number | undefined;
    function rememberClick(event: MouseEvent) {
      clickTrigger = event.target instanceof Element
        ? event.target.closest<HTMLElement>('button,[role=button],[tabindex]') : null;
      window.clearTimeout(clearClick);
      clearClick = window.setTimeout(() => { clickTrigger = null; }, 0);
    }
    document.addEventListener('click', rememberClick, true);
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('contextmenu', remember, true);
    document.addEventListener('keydown', remember, true);
    return () => {
      anchor = null;
      clickTrigger = null;
      window.clearTimeout(clearClick);
      document.removeEventListener('click', rememberClick, true);
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('contextmenu', remember, true);
      document.removeEventListener('keydown', remember, true);
    };
  }, [desktop]);
}

// offset* ignores entry animations. Let CSS resolve the native title bar,
// including env() and calc() values reported by an installed PWA.
export function placeDesktopMenu(panel: HTMLElement, x: number, y: number) {
  panel.style.left = Math.max(8, Math.min(x, window.innerWidth - panel.offsetWidth - 8)) + 'px';
  const top = Math.min(y, window.innerHeight - panel.offsetHeight - 8);
  panel.style.top = `max(calc(var(--system-height, 0px) + 8px), ${top}px)`;
}

export function useMenuPanel(open: boolean, centered: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel || !document.querySelector('.app[data-device="desktop"]')) return;
    const point = anchor;
    const trigger = getDesktopMenuTrigger(point?.trigger ?? null);
    if (trigger instanceof HTMLElement) menuOpeners.set(panel, trigger);
    function place() {
      if (!point || !panel) return;
      placeDesktopMenu(panel, point.x, point.y + 4);
      panel.style.transform = 'none';
    }
    if (!centered) place();
    const resize = !centered && typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    resize?.observe(panel);
    if (!centered) window.addEventListener('resize', place);
    if (!panel.contains(document.activeElement)) {
      panel.querySelector<HTMLElement>('button.sheet-action:not(:disabled):not(.danger),button.sheet-cancel')?.focus({preventScroll:true});
    }
    return () => {
      resize?.disconnect();
      window.removeEventListener('resize', place);
      queueMicrotask(() => {
        if (document.activeElement === document.body && trigger instanceof HTMLElement && trigger.isConnected)
          trigger.focus({preventScroll:true});
      });
    };
  }, [open, centered]);
  return ref;
}
