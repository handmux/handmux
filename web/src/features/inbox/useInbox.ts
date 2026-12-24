import { useToast } from '../../overlays/Toast.js';
import { t } from '../../i18n';
import { useEffect, useCallback } from 'react';
import { getInboxSeen, markInboxSeen, setInboxReadTs } from '../../storage.js';
import { markAgentTerminalNotificationsRead } from '../../api.js';
import { applyTerminalReads, inboxRows, topView, sessionInboxViews, projectInboxViews, paneInboxViews,
  maxTs, visibleCurrentPaneState } from '../../inbox.js';
import { clearPaneNotification } from '../../push.js';
import { inboxReconnectNeeded } from '../../agentCatalog.js';
import type { useInboxState } from './useInboxState.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useInput } from '../../app/useInput.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';

interface Inputs {
  inboxState: Pick<ReturnType<typeof useInboxState>,
    'setStates' | 'states' | 'seen' | 'readTs' | 'setReadTs' | 'setSeen'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'setProjectResourceRefresh'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
  input: Pick<ReturnType<typeof useInput>, 'terminalOverlayOpen'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current' | 'rootView'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'agentDiscovery'>;
}

export function useInbox({ inboxState, projects, authentication, input, workspace, discoveryState }: Inputs) {
  const { setStates, states, seen, readTs, setReadTs, setSeen } = inboxState;
  const { setProjectResourceRefresh } = projects;
  const { handledAuth } = authentication;
  const { terminalOverlayOpen } = input;
  const { current, rootView } = workspace;
  const { agentDiscovery } = discoveryState;

  const toast = useToast();
  const markCanonicalTerminalRead = useCallback(async (notificationIds: readonly string[], manual = false) => {
    // Auto-read while watching a pane stays silent. A manual clear reports any unconfirmed batch.
    try {
      for (let index = 0; index < notificationIds.length; index += 256) {
        const batch = notificationIds.slice(index, index + 256);
        await markAgentTerminalNotificationsRead(batch);
        const ids = new Set(batch);
        setStates((currentStates) => applyTerminalReads(currentStates, ids));
        setProjectResourceRefresh((value) => value + 1);
      }
    } catch (error) {
      if (!handledAuth(error) && manual) toast.error(t('inbox.clearUnconfirmed'));
    }
  }, [handledAuth, toast]);

  const markAllRead = useCallback(() => {
    const canonicalIds = inboxRows(states, seen, readTs == null ? Infinity : readTs)
      .flatMap((row) => row.terminalNotificationId ? [row.terminalNotificationId] : []);
    if (canonicalIds.length) void markCanonicalTerminalRead(canonicalIds, true);
    const m = maxTs(states);
    try { setInboxReadTs(m); setReadTs(m); }
    catch { toast.error(t('inbox.clearUnconfirmed')); }
  }, [states, seen, readTs, markCanonicalTerminalRead, toast]);
  // Seeing a pane clears its pending notification (you've arrived; the alert has done its job).
  useEffect(() => {
    // Both perspectives share the visible workspace. Full-screen tools obscure it, so completion
    // behind Files/Git/Browser/Settings remains unread until the user returns to the pane.
    if (!terminalOverlayOpen && current?.paneId) {
      clearPaneNotification(current.paneId);
    }
  }, [rootView, terminalOverlayOpen, current?.paneId]);

  // While a pane is open, keep it marked "seen" as new events land — you're watching it live. New Core
  // terminal events use the service-level read ledger; only an older Server falls back to device-local ts.
  useEffect(() => {
    // A project role uses the same visible Surface and read ledger as an ordinary terminal.
    const pane = current?.paneId;
    if (!pane || terminalOverlayOpen) return;
    const state = visibleCurrentPaneState('session', pane, states);
    if (!state) return;
    if (state?.terminalUnread && state.terminalNotificationId) {
      void markCanonicalTerminalRead([state.terminalNotificationId]);
      return;
    }
    const ts = state?.ts;
    if (ts != null && getInboxSeen()[pane] !== ts) setSeen(markInboxSeen(pane, ts));
  }, [rootView, terminalOverlayOpen, current?.paneId, states, markCanonicalTerminalRead]);

  const inboxList = inboxRows(states, seen, readTs == null ? Infinity : readTs);
  const inboxTop = topView(inboxList);
  const sessionInbox = sessionInboxViews(inboxList);
  const projectInbox = projectInboxViews(inboxList);
  const paneInbox = paneInboxViews(inboxList);
  const inboxReconnecting = inboxReconnectNeeded(agentDiscovery);

  return {
    markCanonicalTerminalRead, inboxList, inboxTop, markAllRead, inboxReconnecting, paneInbox,
    sessionInbox, projectInbox,
  };
}
