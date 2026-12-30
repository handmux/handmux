import { useEffect, useState } from 'react';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import { useWorkspaceViewport } from '../hooks/useWorkspaceViewport.js';
import { usePageScrollLock } from '../hooks/usePageScrollLock.js';
import type { useInput } from './useInput.js';
import type { useSettings } from './useSettings.js';

interface Inputs {
  desktop: boolean;
  input: Pick<ReturnType<typeof useInput>, 'workspaceEditor' | 'terminalOverlayOpen'>;
  settings: Pick<ReturnType<typeof useSettings>, 'serverReloadRequired' | 'serverReloadDialogDismissed'>;
}

export function useViewport({ input, settings, desktop }: Inputs) {
  const { workspaceEditor, terminalOverlayOpen } = input;
  const { serverReloadRequired, serverReloadDialogDismissed } = settings;

  usePageScrollLock(); // keyboard-up: stop the browser panning the whole page (see hook) — also keeps inset honest
  const [softKeyboardVisible, setSoftKeyboardVisible] = useState(false);
  const inset = useKeyboardInset(setSoftKeyboardVisible);
  useWorkspaceViewport(workspaceEditor, inset);
  const editingWorkspace = softKeyboardVisible || (workspaceEditor !== null && workspaceEditor === document.activeElement);
  const requested = serverReloadRequired && !serverReloadDialogDismissed && !editingWorkspace;
  // A background version event must not take focus or Back from the active dialog.
  // Sample the committed state, not a transient empty stack while one panel
  // replaces another. Once shown, the notice owns a history layer itself.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!desktop || !requested) setReady(false);
    else if (!terminalOverlayOpen) setReady(true);
  }, [desktop, requested, terminalOverlayOpen]);
  const showServerReloadDialog = requested && (!desktop || ready);

  return {
    showServerReloadDialog, editingWorkspace, inset,
  };
}
