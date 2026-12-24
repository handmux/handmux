import { useCallback } from 'react';
import { useOverlayActivity } from '../hooks/useOverlayActivity.js';
import { setDeviceMode, type DeviceMode } from '../desktopInput.js';
import { useWorkspaceInput } from '../interaction/useWorkspaceInput.js';
import type { useResources } from './useResources.js';
import type { usePreferences } from './usePreferences.js';
import type { useSurface } from '../workspace/useSurface.js';
import type { useNavigationState } from '../workspace/useNavigationState.js';
import type { useWorkspaceLayout } from '../layout/useWorkspaceLayout.js';
import type { useWorkspaceRefs } from './useWorkspaceRefs.js';

interface Inputs {
  toolsHost: Pick<ReturnType<typeof useResources>, 'toolExpanded'>;
  preferences: Pick<ReturnType<typeof usePreferences>, 'device' | 'detectedDevice' | 'setDeviceModeState'>;
  surface: Pick<ReturnType<typeof useSurface>, 'lens'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  layout: ReturnType<typeof useWorkspaceLayout>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef' | 'dockRef'>;
}

export function useInput({ toolsHost, preferences, surface, workspace, layout, handles }: Inputs) {
  const { toolExpanded } = toolsHost;
  const { device, detectedDevice, setDeviceModeState } = preferences;
  const { lens } = surface;
  const { current } = workspace;
  const { termRef, dockRef } = handles;

  // Every visible layer registers with the shared Overlay Stack. That stack is the single focus/keyboard
  // ownership signal, so a component-internal Overlay cannot be forgotten in a hand-maintained App list.
  const terminalOverlayOpen = useOverlayActivity() || toolExpanded;
  const {
    inputHandlers, workspaceEditor, terminalFocused, setTerminalFocused,
    focusTerminal, focusDraft, restoreTerminalOnClose, dismissChatKeyboard,
  } = useWorkspaceInput({
    device, lens, paneId: current?.paneId, overlayOpen: terminalOverlayOpen,
    previewingSidebar: layout.mode === 'peek', termRef, dockRef,
  });
  const chooseDeviceMode = useCallback((mode: DeviceMode) => {
    setDeviceMode(mode);
    if ((mode === 'auto' ? detectedDevice : mode) === 'desktop') restoreTerminalOnClose();
    setDeviceModeState(mode);
  }, [detectedDevice, restoreTerminalOnClose]);

  return {
    workspaceEditor, terminalOverlayOpen, terminalFocused, focusTerminal, dismissChatKeyboard,
    setTerminalFocused, focusDraft, chooseDeviceMode, inputHandlers,
  };
}
