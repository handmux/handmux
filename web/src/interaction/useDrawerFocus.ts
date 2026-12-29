import { useEffect, useRef, useState } from 'react';
import { overlayStackActive } from '../overlays/overlayStack.js';

interface DrawerFocus {
  desktop: boolean;
  drawerOpen: boolean;
  blocked: boolean;
  paneId: string | undefined;
  writable: boolean;
  focusTerminal: () => void;
}

// Only a successful explicit navigation owns a focus request. Reselecting the
// same pane also counts, whereas polling and composer hydration never do.
export function useDrawerFocus({desktop, drawerOpen, blocked, paneId, writable, focusTerminal}: DrawerFocus) {
  const pending = useRef<AbortController | null>(null);
  const [ready, setReady] = useState<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [desktop]);

  useEffect(() => {
    if (!ready || ready.signal.aborted || drawerOpen) return;
    ready.abort();
    if (!desktop || blocked || overlayStackActive() || !paneId) return;
    // A pointer outside the grid clears data-active before the drawer click.
    // Focusing the selected cell restores its highlight through onFocusCapture.
    const page = document.querySelector<HTMLElement>('.app > .pane-surface-page');
    const target = page?.classList.contains('desktop-grid')
      ? page.querySelector<HTMLElement>(`.desktop-cell[data-pane="${CSS.escape(paneId)}"]:not([hidden])`)
      : page;
    if (target?.classList.contains('conversation-page')) {
      const editor = target.querySelector<HTMLTextAreaElement>('.chat-composer textarea.cc-text');
      if (!editor) return;
      editor.focus({preventScroll:true});
    } else if (writable && target?.classList.contains('terminal-page')) {
      focusTerminal();
    }
  }, [ready, desktop, drawerOpen, blocked, paneId, writable, focusTerminal]);

  return (selection: Promise<boolean>) => {
    if (!desktop) return selection;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const cancel = () => request.abort();
    const options = {capture:true, signal:request.signal};
    document.addEventListener('pointerdown', cancel, options);
    document.addEventListener('keydown', cancel, options);
    void selection.then(success => {
      if (success && !request.signal.aborted) setReady(request);
      else cancel();
    }, cancel);
    return selection;
  };
}
