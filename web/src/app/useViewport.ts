import { useState } from 'react';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import { useWorkspaceViewport } from '../hooks/useWorkspaceViewport.js';
import { usePageScrollLock } from '../hooks/usePageScrollLock.js';
import type { useInput } from './useInput.js';
import type { useSettings } from './useSettings.js';

interface Inputs {
  input: Pick<ReturnType<typeof useInput>, 'workspaceEditor'>;
  settings: Pick<ReturnType<typeof useSettings>, 'serverReloadRequired' | 'serverReloadDialogDismissed'>;
}

export function useViewport({ input, settings }: Inputs) {
  const { workspaceEditor } = input;
  const { serverReloadRequired, serverReloadDialogDismissed } = settings;

  usePageScrollLock(); // keyboard-up: stop the browser panning the whole page (see hook) — also keeps inset honest
  const [softKeyboardVisible, setSoftKeyboardVisible] = useState(false);
  const inset = useKeyboardInset(setSoftKeyboardVisible);
  useWorkspaceViewport(workspaceEditor, inset);
  const editingWorkspace = softKeyboardVisible || (workspaceEditor !== null && workspaceEditor === document.activeElement);
  const showServerReloadDialog = serverReloadRequired && !serverReloadDialogDismissed && !editingWorkspace;

  return {
    showServerReloadDialog, editingWorkspace, inset,
  };
}
