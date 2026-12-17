import { useLayoutEffect } from 'react';
import { isStandalone } from '../push.js';

// WebKit can pan a standalone page to reveal the caret after the keyboard
// already lifted the workspace. Keep this physical pan separate from the
// keyboard inset, focus ownership and the layout transform they rely on.
export function useWorkspaceViewport(editor: HTMLElement | null, inset: number): void {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!editor || !inset || !viewport || !/iPhone/.test(navigator.userAgent) || !isStandalone()) return;
    const app = editor.closest<HTMLElement>('.app');
    if (!app) return;

    const align = () => {
      // The full-height workspace starts at document y=0. Its lifted bottom
      // already matches the viewport height, so only the page origin is missing.
      const pan = Number.isFinite(viewport.pageTop) ? viewport.pageTop : window.scrollY + viewport.offsetTop;
      const shift = Math.max(0, Math.min(inset, Math.round(pan)));
      app.style.translate = shift ? `0 ${shift}px` : '';
    };
    align();
    viewport.addEventListener('resize', align);
    viewport.addEventListener('scroll', align);
    window.addEventListener('scroll', align);
    return () => {
      viewport.removeEventListener('resize', align);
      viewport.removeEventListener('scroll', align);
      window.removeEventListener('scroll', align);
      app.style.translate = '';
    };
  }, [editor, inset]);
}
