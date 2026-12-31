import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent, PointerEvent, RefObject } from 'react';
import type { BottomDockHandle } from '../components/BottomDock.jsx';
import type { WorkspaceLens } from '../components/LensSwitch.jsx';
import type { TerminalHandle } from '../components/Terminal.jsx';
import type { DeviceKind } from '../desktopInput.js';
import { topOverlayStackEntry } from '../overlays/overlayStack.js';
import { isDraftShortcut, shouldRouteTerminalPageKey } from '../terminalPageKeyboard.js';

type FocusOwner = 'terminal' | 'composer';
const WORKSPACE_EDITOR = '.chat-composer .cc-text, .bottom-dock .input-text, .bottom-dock .cmd-capture';

interface WorkspaceInput {
  device: DeviceKind;
  lens: WorkspaceLens;
  paneId: string | null | undefined;
  overlayOpen: boolean;
  previewingSidebar: boolean;
  termRef: RefObject<TerminalHandle>;
  dockRef: RefObject<BottomDockHandle>;
}

const chatEditor = () => document.querySelector<HTMLTextAreaElement>('.desktop-cell[data-active] .chat-composer textarea.cc-text')
  ?? document.querySelector<HTMLTextAreaElement>('.app > .conversation-page .chat-composer textarea.cc-text');

function dismissChatKeyboard() {
  const input = chatEditor();
  if (document.activeElement === input) input?.blur();
}

// Keep keyboard routing stable across window resizes. A tablet's hardware keyboard
// may open a draft, but only desktop input forwards ordinary keys to the terminal.
export function useWorkspaceInput({
  device, lens, paneId, overlayOpen, previewingSidebar, termRef, dockRef,
}: WorkspaceInput) {
  const desktop = device === 'desktop';
  const [workspaceEditor, setWorkspaceEditor] = useState<HTMLElement | null>(null);
  const [terminalFocused, setTerminalFocused] = useState(false);
  const terminalFocusedRef = useRef(false);
  terminalFocusedRef.current = terminalFocused;
  const pointerOwner = useRef<{ owner: FocusOwner | null; at: number } | null>(null);
  const restoreOwner = useRef<FocusOwner | null>(null);
  const wasOpen = useRef(false);

  const currentOwner = useCallback((): FocusOwner | null => {
    if (terminalFocusedRef.current) return 'terminal';
    return dockRef.current?.composerFocused?.() ? 'composer' : null;
  }, [dockRef]);

  const focusTerminal = useCallback(() => termRef.current?.focusInput?.(), [termRef]);
  const focusDraft = useCallback(() => {
    termRef.current?.blurInput?.();
    dockRef.current?.focusComposer?.();
  }, [termRef, dockRef]);

  const restoreTerminalOnClose = useCallback(() => {
    if (overlayOpen) restoreOwner.current = 'terminal';
  }, [overlayOpen]);

  const inputHandlers = {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      // A trackpad reports mouse even on a touch-first device. Update only the
      // surface under this pointer, before the browser starts its native range.
      if (event.target instanceof Element) {
        event.target.closest('.chat-scroll, .tool-sheet[role="dialog"]')
          ?.toggleAttribute('data-mouse-selection', event.pointerType === 'mouse');
      }
      // Focus can already be lost by the time the opening click reaches a button.
      if (desktop) pointerOwner.current = { owner: currentOwner(), at: Date.now() };
    },
    onFocusCapture({ target }: FocusEvent<HTMLElement>) {
      if (target.matches(WORKSPACE_EDITOR)) {
        setWorkspaceEditor(target);
      }
    },
    onBlurCapture({ target }: FocusEvent<HTMLElement>) {
      if (target === workspaceEditor) setWorkspaceEditor(null);
    },
  };

  useEffect(() => {
    const closed = wasOpen.current && !overlayOpen;
    const opened = !wasOpen.current && overlayOpen;
    wasOpen.current = overlayOpen;
    if (!desktop) return;
    if (overlayOpen) {
      if (opened) {
        const pointer = pointerOwner.current;
        restoreOwner.current = currentOwner() ?? (pointer && Date.now() - pointer.at < 1000 ? pointer.owner : null);
        pointerOwner.current = null;
      }
      termRef.current?.blurInput?.();
      dockRef.current?.hideKeyboard?.();
    } else if (closed && restoreOwner.current) {
      const owner = restoreOwner.current;
      restoreOwner.current = null;
      const raf = requestAnimationFrame(() => {
        if (lens !== 'terminal' || document.querySelector('.desktop-grid[data-unselected]')) return;
        // An explicit insertion can already have focused the draft on this frame.
        if (document.activeElement?.matches(WORKSPACE_EDITOR)) return;
        if (owner === 'terminal') focusTerminal();
        else dockRef.current?.focusComposer?.();
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [desktop, overlayOpen, paneId, lens, currentOwner, focusTerminal, termRef, dockRef]);

  useEffect(() => {
    if (device === 'mobile' || overlayOpen || !paneId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (previewingSidebar || topOverlayStackEntry('escape'))) return;
      if (desktop && document.querySelector('.desktop-grid[data-unselected]')) return;
      const draft = isDraftShortcut(event);
      // The hidden command input belongs to the terminal. Draft editors keep
      // their own Shift+Enter newline, including during IME composition.
      const commandShortcut = device === 'tablet' && lens === 'terminal' && draft && !event.defaultPrevented
        && event.target instanceof Element && event.target.matches('.cmd-capture');
      if (!commandShortcut && !shouldRouteTerminalPageKey(event)) return;
      if (draft) {
        const input = lens === 'chat' ? chatEditor() : null;
        if (lens === 'chat' && !input) return;
        event.preventDefault();
        event.stopPropagation();
        if (input) input.focus({ preventScroll: true });
        else focusDraft();
      } else if (desktop && lens === 'terminal' && termRef.current?.forwardPageKey?.(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [device, desktop, overlayOpen, paneId, lens, previewingSidebar, focusDraft, termRef]);

  return {
    inputHandlers, workspaceEditor, terminalFocused, setTerminalFocused,
    focusTerminal, focusDraft, restoreTerminalOnClose, dismissChatKeyboard,
  };
}
