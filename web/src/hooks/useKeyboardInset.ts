import { useEffect, useState } from 'react';
import { isStandalone } from '../push.js';

export const isIPhonePwa = () => /iPhone/.test(navigator.userAgent) && isStandalone();
// WebKit can report the last resize before committing the keyboard animation.
// Read once more after it settles, replacing the pending check on each resize.
export const KEYBOARD_SETTLE_MS = 450;

// True while the on-screen keyboard is up. `fullHeight` is the last keyboard-down viewport height:
// some mobile browsers shrink window.innerHeight together with visualViewport.height, so comparing only
// those two CURRENT values can incorrectly produce zero. offsetTop stays deliberately excluded because
// iOS focus scrolling changes it while the keyboard remains open.
export function softKeyboardUp(fullHeight = window.innerHeight): boolean {
  const viewport = window.visualViewport;
  if (!viewport) return false;
  return Math.max(fullHeight, window.innerHeight) - viewport.height > 120;
}

// Pixels the on-screen keyboard overlaps the layout viewport's bottom. iOS Safari shrinks the
// visual viewport (not the layout viewport) when the keyboard opens, leaving bottom-docked UI
// hidden behind it; we read that overlap so the caller can shrink the app to the visible area
// (height: calc(100% - inset)), lifting the whole column above the keyboard.
// Returns 0 when there's no keyboard or when visualViewport is unsupported (safe fallback).
export function useKeyboardInset(onVisibilityChange?: (visible: boolean) => void): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    // Keep a keyboard-down height for the lifetime of this viewport. iOS changes offsetTop while it
    // scrolls a focused textarea into view; that is page motion, not a new keyboard height. Recomputing
    // the app transform from every scroll event made hydration produce 368 -> 0 -> 368px and handed
    // focus back to Safari as if the keyboard had been dismissed.
    const baseline = {
      width: viewport.width,
      fullHeight: Math.max(window.innerHeight, viewport.height),
    };
    const update = (): void => {
      const layoutHeight = window.innerHeight;
      const visibleHeight = viewport.height;
      if (Math.abs(viewport.width - baseline.width) > 40) {
        baseline.width = viewport.width;
        baseline.fullHeight = Math.max(layoutHeight, visibleHeight);
      } else {
        baseline.fullHeight = Math.max(baseline.fullHeight, layoutHeight, visibleHeight);
      }
      const keyboardHeight = baseline.fullHeight - visibleHeight;
      const keyboardVisible = keyboardHeight > 120;
      // Browser chrome can leave the keyboard-down baseline taller than the current layout. Use
      // the baseline to detect the keyboard, and the current overlap to position the app.
      const overlap = layoutHeight - visibleHeight;
      // Android commonly shrinks both the layout and visual viewports together. In that case the page
      // already fits above the keyboard and applying the same height as a transform would double-lift it.
      const layoutAlreadyFits = baseline.fullHeight - layoutHeight > 120 && Math.abs(overlap) < 80;
      const next = keyboardVisible && !layoutAlreadyFits ? Math.max(0, Math.round(overlap)) : 0;
      setInset((current) => current === next ? current : next);
      onVisibilityChange?.(keyboardVisible);
    };
    update();
    let settle: number | undefined;
    const resize = isIPhonePwa() ? () => {
      update();
      window.clearTimeout(settle);
      settle = window.setTimeout(update, KEYBOARD_SETTLE_MS);
    } : update;
    viewport.addEventListener('resize', resize);
    // The layout viewport can resize after the visual viewport sends its final resize event.
    window.addEventListener('resize', resize);
    // Deliberately do not subscribe to visualViewport.scroll. offsetTop churn during focus scrolling
    // must not move the whole app or change keyboard geometry.
    return () => {
      window.clearTimeout(settle);
      viewport.removeEventListener('resize', resize);
      window.removeEventListener('resize', resize);
    };
  }, [onVisibilityChange]);
  return inset;
}
