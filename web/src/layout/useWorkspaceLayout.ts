import type { DeviceKind } from '../desktopInput.js';
import { overlayStackActive } from '../overlays/overlayStack.js';
import { useEffect, useRef, useState } from 'react';

const preference = 'tw_desktop_sidebar_pinned';
const splitQuery = '(min-width: 735px)';
const wideQuery = '(min-width: 1024px)';

function initialPin(): boolean | null {
  try {
    const value = localStorage.getItem(preference);
    if (value === '1' || value === '0') return value === '1';
  } catch { /* Use the device default. */ }
  return null;
}

// Only temporary drawers participate in back navigation. Pinning is a local layout
// preference and must never block project loading or consume a browser history entry.
export function useWorkspaceLayout(device: DeviceKind) {
  const [media] = useState(() => window.matchMedia?.(wideQuery));
  const [roomForSidebar, setWide] = useState(!!media?.matches);
  const [toolsMedia] = useState(() => window.matchMedia?.(splitQuery));
  const [split, setSplit] = useState(!!toolsMedia?.matches);
  useEffect(() => {
    const resize = () => setSplit(!!toolsMedia?.matches);
    toolsMedia?.addEventListener?.('change', resize);
    return () => toolsMedia?.removeEventListener?.('change', resize);
  }, [toolsMedia]);
  const wide = device !== 'mobile' && roomForSidebar;
  const [pinOverride, setPinned] = useState(initialPin);
  const pinned = pinOverride ?? device === 'desktop';
  const [open, setOpen] = useState(false);
  const timer = useRef<number>();
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => {
    if (!media) return;
    const resize = () => {
      cancel();
      setOpen(false);
      setWide(media.matches);
    };
    media.addEventListener?.('change', resize);
    return () => {
      cancel();
      media.removeEventListener?.('change', resize);
    };
  }, [media]);

  useEffect(() => {
    cancel();
    setOpen(false);
  }, [device]);

  const mode = !wide ? undefined : pinned ? 'pinned' : open ? 'peek' : 'closed';
  useEffect(() => {
    if (mode !== 'peek') return;
    const outside = (event: Event) => {
      if (overlayStackActive()) return;
      if (event.target instanceof Element && event.target.closest(
        '#session-drawer, .desktop-sidebar-toggle, #overlay-root, .drawer-pane-menu, [role=dialog], .settings-backdrop',
      )) return;
      cancel();
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !overlayStackActive()) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [mode]);
  const drawerMenuRef = useRef<HTMLButtonElement | null>(null);
  const drawerVisible = open || mode === 'pinned';
  const openDrawer = (): void => {
    if (mode === 'pinned') {
      (document.querySelector<HTMLElement>('#session-drawer [aria-current=page]:not([tabindex="-1"])')
        ?? drawerMenuRef.current)?.focus();
      return;
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setOpen(true);
  };
  const toggle = () => {
    cancel();
    setOpen(false);
    setPinned(!pinned);
    try { localStorage.setItem(preference, pinned ? '0' : '1'); }
    catch { /* Keep the preference in memory when storage is unavailable. */ }
  };
  const enter = () => {
    cancel();
    if (mode === 'closed') timer.current = window.setTimeout(() => {
      if (!overlayStackActive()) setOpen(true);
    }, 150);
  };
  const leave = () => {
    cancel();
    if (mode === 'peek') timer.current = window.setTimeout(() => {
      if (!document.activeElement?.closest('#session-drawer')) setOpen(false);
    }, 220);
  };
  return {
    device, wide, tools: wide || (device !== 'mobile' && split),
    mode, open, setOpen, toggle, enter, leave, drawerMenuRef, drawerVisible, openDrawer,
  } as const;
}
