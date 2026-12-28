import { useLayoutEffect, useRef } from 'react';

interface Anchor { x: number; y: number; trigger: HTMLElement | null }
let anchor: Anchor | null = null;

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
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('contextmenu', remember, true);
    document.addEventListener('keydown', remember, true);
    return () => {
      anchor = null;
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('contextmenu', remember, true);
      document.removeEventListener('keydown', remember, true);
    };
  }, [desktop]);
}

export function useMenuPanel(open: boolean, centered: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel || !document.querySelector('.app[data-device="desktop"]')) return;
    const point = anchor;
    function place() {
      if (!point || !panel) return;
      const { width, height } = panel.getBoundingClientRect();
      panel.style.left = Math.max(8, Math.min(point.x, window.innerWidth - width - 8)) + 'px';
      panel.style.top = Math.max(8, Math.min(point.y + 4, window.innerHeight - height - 8)) + 'px';
      panel.style.transform = 'none';
    }
    if (!centered) place();
    const resize = !centered && typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    resize?.observe(panel);
    if (!centered) window.addEventListener('resize', place);
    panel.querySelector<HTMLElement>('button.sheet-action:not(:disabled):not(.danger),button.sheet-cancel')?.focus({preventScroll:true});
    return () => {
      resize?.disconnect();
      window.removeEventListener('resize', place);
      queueMicrotask(() => {
        if (document.activeElement === document.body && point?.trigger?.isConnected)
          point.trigger.focus({preventScroll:true});
      });
    };
  }, [open, centered]);
  return ref;
}
