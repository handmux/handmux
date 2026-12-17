import { useLayoutEffect } from 'react';
import { recordKeyboardLayout } from '../diagnostics.js';
import { isIPhonePwa, KEYBOARD_SETTLE_MS } from './useKeyboardInset.js';

// WebKit can pan a standalone page to reveal the caret after the keyboard
// already lifted the workspace. Keep this physical pan separate from the
// keyboard inset, focus ownership and the layout transform they rely on.
export function useWorkspaceViewport(editor: HTMLElement | null, inset: number): void {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!editor || !inset || !viewport || !isIPhonePwa()) return;
    const app = editor.closest<HTMLElement>('.app');
    if (!app) return;

    const align = () => {
      // The full-height workspace starts at document y=0. Its lifted bottom
      // already matches the viewport height, so only the page origin is missing.
      const pan = Number.isFinite(viewport.pageTop) ? viewport.pageTop : window.scrollY + viewport.offsetTop;
      const shift = Math.max(0, Math.min(inset, Math.round(pan)));
      app.style.translate = shift ? `0 ${shift}px` : '';
    };
    // WebKit can commit a pan after the event, even several frames later.
    // Follow the next frame and recheck once after the last scroll or resize.
    let frame = 0;
    let settle: number | undefined;
    let sample = 0;
    const sync = () => {
      align();
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; align(); });
      window.clearTimeout(settle);
      cancelAnimationFrame(sample);
      settle = window.setTimeout(() => {
        align();
        sample = requestAnimationFrame(() => recordKeyboardLayout(editor, inset));
      }, KEYBOARD_SETTLE_MS);
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    window.addEventListener('scroll', sync);
    return () => {
      window.clearTimeout(settle);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(sample);
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      window.removeEventListener('scroll', sync);
      app.style.translate = '';
    };
  }, [editor, inset]);
}
