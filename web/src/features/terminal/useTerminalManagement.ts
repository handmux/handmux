import { useWindowManagement } from './useWindowManagement.js';
import { usePaneManagement } from './usePaneManagement.js';
import { useGridResize } from './useGridResize.js';
import type { useManagementState } from './useManagementState.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useBoundSessions } from '../session/useBoundSessions.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useTopologyUpdates } from '../../workspace/useTopologyUpdates.js';
import type { useWindowSelection } from '../session/useWindowSelection.js';
import type { useSessionSelection } from '../session/useSessionSelection.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useConversationTarget } from '../conversation/useConversationTarget.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useSessionLoader } from '../session/useSessionLoader.js';
import type { usePaneRequests } from '../../workspace/usePaneRequests.js';

interface Inputs {
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
  paneRequests: Pick<ReturnType<typeof usePaneRequests>, 'pendingWindowPaneRef'>;
  management: ReturnType<typeof useManagementState>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'current' | 'currentRef' | 'sessionSelectionRef' | 'setCurrent' | 'windowSwitchRef'
    | 'perspectiveRef' | 'setControlsRevision'
  >;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setDrawerWindowOrderVersion' | 'forgetDeletedSession' | 'bound'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  topologyUpdates: Pick<ReturnType<typeof useTopologyUpdates>, 'refreshPanes' | 'refreshWindows'>;
  windowSelection: Pick<ReturnType<typeof useWindowSelection>, 'selectWindow' | 'selectPane'>;
  sessionSelection: Pick<ReturnType<typeof useSessionSelection>, 'selectSession'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen' | 'device'>;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>, 'forgetPaneAgent'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef'>;
}

export function useTerminalManagement({ management, workspace, boundSessions, authentication, topologyUpdates, windowSelection,
  sessionSelection, sessionLoader, paneRequests, layout, conversationTarget, handles }: Inputs) {
  const { current, currentRef, sessionSelectionRef, setCurrent, windowSwitchRef, perspectiveRef,
    setControlsRevision } = workspace;
  const { setDrawerWindowOrderVersion, forgetDeletedSession } = boundSessions;
  const { handledAuth } = authentication;
  const { refreshPanes, refreshWindows } = topologyUpdates;
  const { selectWindow, selectPane } = windowSelection;
  const { selectSession } = sessionSelection;
  const { setOpen: setDrawerOpen } = layout;
  const { forgetPaneAgent } = conversationTarget;
  const { termRef } = handles;

  const managementContext = { management, current, currentRef, sessionSelectionRef,
    setCurrent, setDrawerWindowOrderVersion, handledAuth };
  const navigation = { windowSwitchRef, perspectiveRef };
  const windowManagement = useWindowManagement({ ...managementContext, ...navigation, forgetDeletedSession,
    openSession: sessionLoader.openSession, pendingWindowPaneRef: paneRequests.pendingWindowPaneRef });
  const paneManagement = usePaneManagement({ ...managementContext, ...navigation,
    refreshPanes, selectWindow, selectPane, selectSession, setDrawerOpen, forgetPaneAgent, setControlsRevision });
  const gridResize = useGridResize({ ...managementContext, refreshWindows, refreshPanes, termRef });
  const { windowSizeControls } = gridResize;

  return {
    windowManagement: { ...windowManagement, bound: boundSessions.bound, desktop: layout.device === 'desktop' },
    paneManagement, windowSizeControls, gridResize,
  };
}
