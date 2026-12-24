import { useEffect } from 'react';
import { readRoute, writeSessionHash } from '../hashRoute.js';
import { recordOf } from '../app/recordOf.js';
import type { useAccessState } from '../app/useAccessState.js';
import type { useSessionSelection } from '../features/session/useSessionSelection.js';
import type { useProjectTargets } from '../features/project/useProjectTargets.js';
import type { usePushInbox } from '../features/inbox/usePushInbox.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useRestorePerspective } from './useRestorePerspective.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  sessionSelection: Pick<ReturnType<typeof useSessionSelection>, 'selectSession'>;
  projectTargets: Pick<ReturnType<typeof useProjectTargets>,
    'openProjectTerminalTarget' | 'openProjectAgentTarget'
  >;
  pushInbox: Pick<ReturnType<typeof usePushInbox>, 'setNotifInboxOpen' | 'setPendingNotifDetail'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'currentRef' | 'setBooting' | 'sessionSelectionRef' | 'windowSwitchRef'
  >;
  restoration: Pick<ReturnType<typeof useRestorePerspective>, 'restorePerspective'>;
}

export function useDeepLinks({ access, sessionSelection, projectTargets, pushInbox, workspace, restoration }: Inputs) {
  const { needToken } = access;
  const { selectSession } = sessionSelection;
  const { openProjectTerminalTarget, openProjectAgentTarget } = projectTargets;
  const { setNotifInboxOpen, setPendingNotifDetail } = pushInbox;
  const { perspectiveRef, currentRef, setBooting, sessionSelectionRef, windowSwitchRef } = workspace;
  const { restorePerspective } = restoration;

  // A notification tap deep-links here. Two delivery paths converge on one resolver:
  //  • SW WindowClient.navigate() changes our hash → 'hashchange' (live app), or reloads → boot effect.
  //  • SW postMessage({type:'navigate'}) — fallback for engines without navigate().
  // openSession's own writeSessionHash uses replaceState (no hashchange), so this can't self-loop.
  useEffect(() => {
    if (needToken) return;
    const go=({session,window,pane}:{session?:string|null;window?:string|null;pane?:string|null})=>{
      if(session)void selectSession(session,window??undefined,pane??undefined);
    };
    const onMsg = (event: MessageEvent<unknown>) => {
      const data = recordOf(event.data);
      if (!data) return;
      if(data.type==='navigate-project-terminal'&&typeof data.projectId==='string'&&typeof data.terminalId==='string')void openProjectTerminalTarget({projectId:data.projectId,terminalId:data.terminalId,...(typeof data.terminalNotificationId==='string'?{terminalNotificationId:data.terminalNotificationId}:{})});
      else if(data.type==='navigate-project-agent' && typeof data.projectId==='string' && typeof data.roleId==='string')void openProjectAgentTarget({projectId:data.projectId,roleId:data.roleId,...(typeof data.terminalNotificationId==='string'?{terminalNotificationId:data.terminalNotificationId}:{})});
      else if (data.type === 'navigate') void go({
        session: typeof data.session === 'string' ? data.session : null,
        window: typeof data.window === 'string' ? data.window : null,
        pane: typeof data.pane === 'string' ? data.pane : null,
      });
      else if (data.type === 'navigate-inbox' && typeof data.id === 'string') {
        setNotifInboxOpen(true); setPendingNotifDetail(data.id);
      }
    };
    const onHash = (event?:Event) => {
      const r=readRoute();
      const state=history.state;
      if(event && (state?.exitRoot || state?.exitGuard || state?.overlay || state?.fileOverlay || state?.gitOverlay)){
        const session=perspectiveRef.current==='session'?currentRef.current?.session:null;
        if(session && !session.projectOwned)writeSessionHash(session.name);
        else history.replaceState(history.state,'','#');
        return;
      }
      if(r.projectId&&r.terminalId)void openProjectTerminalTarget({projectId:r.projectId,terminalId:r.terminalId,...(r.terminalNotificationId?{terminalNotificationId:r.terminalNotificationId}:{})});
      else if(r.projectId && r.roleId)void openProjectAgentTarget({projectId:r.projectId,roleId:r.roleId,...(r.terminalNotificationId?{terminalNotificationId:r.terminalNotificationId}:{})});
      else if(r.session && (r.window!==null || r.pane!==null))go(r);
      // Cold legacy hashes are handled by initial restore below. Overlay/exit-guard traversal can
      // reveal an older App-written hash: it closes a history layer, not a new workspace selection.
      else if(r.session && event){
        // A new legacy hash still uses bound restoration; structured/SW targets stay explicit.
        void restorePerspective('session',true,r.session);
      }
    };
    onHash();
    navigator.serviceWorker?.addEventListener('message', onMsg);
    window.addEventListener('hashchange', onHash);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onMsg);
      window.removeEventListener('hashchange', onHash);
    };
  }, [needToken, selectSession, openProjectAgentTarget,openProjectTerminalTarget,restorePerspective]);

  // Cold-launch deep-link: a notification tap opened `/#/inbox/<id>`. Open the page+detail, mark read, then
  // clean the hash (replaceState) so the back-button/exit-guard state machines aren't left on an inbox URL.
  useEffect(() => {
    if (needToken) return;
    const r = readRoute();
    if (r.inbox) {
      setNotifInboxOpen(true);
      if (r.inboxId) setPendingNotifDetail(r.inboxId);
      history.replaceState(history.state, '', '#');
    }
  }, [needToken]); // eslint-disable-line react-hooks/exhaustive-deps -- launch-time deep-link, run once

  // Explicit hash/notification navigation owns its target; otherwise restore only the active perspective.
  useEffect(()=>{
    if(needToken)return;
    const route=readRoute();
    if(route.projectId || (route.session && (route.window!==null || route.pane!==null))){setBooting(false);return;}
    void restorePerspective(route.session?'session':perspectiveRef.current,true,route.session??undefined);
    return()=>{++sessionSelectionRef.current;++windowSwitchRef.current;};
  },[needToken,restorePerspective]);
}
