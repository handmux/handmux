import { useCallback } from 'react';
import { t } from '../../i18n';
import { markInboxSeen } from '../../storage.js';
import { getSessions, getWindows } from '../../api.js';
import { inboxRows } from '../../inbox.js';
import type { useInboxState } from './useInboxState.js';
import type { useProjectTargets } from '../project/useProjectTargets.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useEntryRequests } from '../conversation/useEntryRequests.js';
import type { useInbox } from './useInbox.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useSessionSelection } from '../session/useSessionSelection.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';

interface Inputs {
  inboxState: Pick<ReturnType<typeof useInboxState>, 'setInboxOpen' | 'setSeen'>;
  projectTargets: Pick<ReturnType<typeof useProjectTargets>,
    'openProjectTerminalTarget' | 'openProjectAgentTarget'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation' | 'reportNavigationError'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'projectTargetRequestRef' | 'sessionSelectionRef' | 'navigationRetryRef'
  >;
  entryRequests: Pick<ReturnType<typeof useEntryRequests>,
    'setCompletedChatEntry' | 'completedChatEntrySeqRef'
  >;
  inbox: Pick<ReturnType<typeof useInbox>, 'markCanonicalTerminalRead'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen'>;
  sessionSelection: Pick<ReturnType<typeof useSessionSelection>, 'selectCachedSession'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'resumeProjectOpening'>;
}

export function useOpenInboxRow({ inboxState, projectTargets, navigation, workspace, entryRequests, inbox, layout,
  sessionSelection, projectOpening }: Inputs) {
  const { setInboxOpen, setSeen } = inboxState;
  const { openProjectTerminalTarget, openProjectAgentTarget } = projectTargets;
  const { beginNavigation, reportNavigationError } = navigation;
  const { projectTargetRequestRef, sessionSelectionRef, navigationRetryRef } = workspace;
  const { setCompletedChatEntry, completedChatEntrySeqRef } = entryRequests;
  const { markCanonicalTerminalRead } = inbox;
  const { setOpen: setDrawerOpen } = layout;
  const { selectCachedSession } = sessionSelection;
  const { resumeProjectOpening } = projectOpening;

  // Tap an inbox row → mark it seen and deep-link to that pane (cross-session safe). Mirrors the
  // notification-tap resolver: resolve the live session by name, then openSession with the target.
  const openInboxRow = useCallback(async (
    row: ReturnType<typeof inboxRows>[number],
  ): Promise<boolean> => {
    if(row.projectTerminal){setInboxOpen(false);const opened=await openProjectTerminalTarget({...row.projectTerminal,...(row.terminalNotificationId?{terminalNotificationId:row.terminalNotificationId}:{})});if(opened&&!row.terminalNotificationId)setSeen(markInboxSeen(row.pane,row.ts));return opened;}
    if (row.projectAgent) {
      setInboxOpen(false);
      const opened=await openProjectAgentTarget({...row.projectAgent,...(row.terminalNotificationId?{terminalNotificationId:row.terminalNotificationId}:{})});
      if(opened && !row.terminalNotificationId)setSeen(markInboxSeen(row.pane,row.ts));
      return opened;
    }
    const selectionEpoch = beginNavigation(undefined, false, true);
    const request = projectTargetRequestRef.current;
    const isCurrent = () => selectionEpoch === sessionSelectionRef.current && request === projectTargetRequestRef.current;
    setInboxOpen(false);
    navigationRetryRef.current=()=>{void openInboxRow(row);};
    setCompletedChatEntry(null);
    try {
      const session = (await getSessions()).find((s) => s.name === row.session);
      if(!isCurrent())return false;
      if (!session || session.projectOwned){reportNavigationError(null,t('app.workspaceSessionGone'));return false;}
      // Resolve the window outline once, then use the same selector as Drawer taps. The selector fetches
      // a fresh pane snapshot and commits Session + Window + requested Pane together.
      const windows = await getWindows(session.id, { fresh: true });
      if (!isCurrent()) return false;
      const targetWindow = windows.find((candidate) => candidate.id === row.window);
      if (!targetWindow){reportNavigationError(null,t('app.workspaceTargetUnavailable'));return false;}
      setDrawerOpen(false);
      const opened = await selectCachedSession({ session, windows, window: targetWindow, paneId: row.pane });
      if (opened) {
        if (row.terminalNotificationId) void markCanonicalTerminalRead([row.terminalNotificationId]);
        else setSeen(markInboxSeen(row.pane, row.ts));
      }
      if (opened && row.view === 'done') {
        setCompletedChatEntry({
          paneId: row.pane,
          session: row.session,
          window: row.window,
          request: ++completedChatEntrySeqRef.current,
        });
      }
      return opened;
    } catch (e) {
      if(isCurrent())reportNavigationError(e);
      return false;
    } finally { resumeProjectOpening(selectionEpoch); }
  }, [getWindows, selectCachedSession, reportNavigationError, markCanonicalTerminalRead, openProjectAgentTarget,openProjectTerminalTarget, beginNavigation,resumeProjectOpening]);

  return {
    openInboxRow,
  };
}
