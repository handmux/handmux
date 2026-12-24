import { backoffDelay } from '../../backoff.js';
import { useEffect, useState, useCallback, useRef } from 'react';
import { t } from '../../i18n';
import { workspaceNavigationMessage } from '../../workspace/navigationMessage.js';
import { projectReadOwner } from '../../workspace/projectReadOwner.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useAccessState } from '../../app/useAccessState.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useSessionLoader } from '../session/useSessionLoader.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { useConversationTarget } from '../conversation/useConversationTarget.js';
import type { useAuthentication } from '../../app/useAuthentication.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent' | 'projectSelectionRef'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'perspectiveRef' | 'windowSwitchRef' | 'currentRef' | 'setCurrent'
    | 'setBooting' | 'setProjectOpeningError'
  >;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'projectOpeningOwnerRef' | 'projectSurfaceNavigationKey' | 'setLensSelection'
  >;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'setProjectTopologyHealthy' | 'setProjectReadIssues'
  >;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>, 'restartChatOwner'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
}

export function useProjectOpening({ projects, workspace, access, surface, sessionLoader, discoveryState, conversationTarget,
  authentication }: Inputs) {
  const { projectAgent, projectSelectionRef } = projects;
  const { sessionSelectionRef, perspectiveRef, windowSwitchRef, currentRef, setCurrent, setBooting,
    setProjectOpeningError } = workspace;
  const { needToken } = access;
  const { projectOpeningOwnerRef, projectSurfaceNavigationKey, setLensSelection } = surface;
  const { openSession } = sessionLoader;
  const { setProjectTopologyHealthy, setProjectReadIssues } = discoveryState;
  const { restartChatOwner } = conversationTarget;
  const { handledAuth } = authentication;

  const roleTarget = projectAgent.runtime?.target;
  const roleSelectionKey = projectAgent.selection?.roleId ? `${projectAgent.selection.projectId}:${projectAgent.selection.roleId}` : null;
  const roleOpenedRef = useRef<string | null>(null);
  const roleOpenFailures = useRef({ key: '', count: 0 });
  const [roleOpenRetry, setRoleOpenRetry] = useState(0);
  // A rejected explicit terminal target leaves the original project selected. Restart only that
  // still-current role's cancelled opening; a late failure must not interrupt a newer navigation.
  const resumeProjectOpening=useCallback((epoch:number):void=>{
    if(epoch===sessionSelectionRef.current && perspectiveRef.current==='project' && projectSelectionRef.current?.roleId)
      setRoleOpenRetry(value=>value+1);
  },[]);
  useEffect(()=>{
    const opened=roleTarget ? `${roleSelectionKey}:${projectAgent.runtime?.operationId}:${roleTarget.paneId}` : null;
    // A prepared role/workspace is published in one batch. Do not tear that fresh Surface down again.
    if(opened && roleOpenedRef.current===opened)return;
    roleOpenedRef.current=null;
    if(projectAgent.selection){++windowSwitchRef.current;currentRef.current=null;setCurrent(null);}
  },[projectAgent.selection?.projectId,projectAgent.selection?.roleId]);
  useEffect(() => {
    if (needToken || !roleSelectionKey || perspectiveRef.current!=='project') { roleOpenedRef.current = null; return; }
    setBooting(false);
    const navigationEpoch=sessionSelectionRef.current;
    if (!roleTarget) return;
    const openingOwner = projectOpeningOwnerRef.current;
    const key = `${roleSelectionKey}:${projectAgent.runtime?.operationId}:${roleTarget.paneId}`;
    if (roleOpenedRef.current === key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retry = () => {
      if (cancelled || navigationEpoch !== sessionSelectionRef.current || perspectiveRef.current !== 'project') return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', retry, { once: true });
      } else setRoleOpenRetry(value => value + 1);
    };
    const cleanup = () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', retry);
    };
    if (document.hidden) { retry(); return cleanup; }
    const scheduleRetry = () => {
      if (cancelled) return;
      if (roleOpenFailures.current.key !== key) roleOpenFailures.current = { key, count: 0 };
      const failures = ++roleOpenFailures.current.count;
      timer = setTimeout(retry, failures === 1 ? 2000 : backoffDelay(failures, { base: 2000 }));
    };
    void openSession({id:roleTarget.sessionId,name:roleTarget.sessionName},
      {window:roleTarget.windowId,pane:roleTarget.paneId}, {privateTarget: true, isCancelled: () => cancelled || navigationEpoch!==sessionSelectionRef.current || perspectiveRef.current!=='project' || !projectSelectionRef.current})
      .then(opened => { if(opened && !cancelled && navigationEpoch===sessionSelectionRef.current) {
        roleOpenFailures.current.count = 0;
        roleOpenedRef.current=key;setProjectTopologyHealthy(true);
        const selected = projectSelectionRef.current;
        const owner = selected?.roleId ? projectReadOwner(selected, navigationEpoch) : null;
        setProjectReadIssues(issues => issues.topology?.owner === owner ? {...issues,topology:null} : issues);
        setProjectOpeningError(previous => previous?.key === openingOwner ? null : previous);
        const saved = localStorage.getItem('tw_lens_' + roleTarget.paneId);
        // A replacement can reuse a pane ID with an unrelated saved terminal preference.
        const returningToChat = restartChatOwner.current === projectSurfaceNavigationKey;
        restartChatOwner.current = null;
        const value = !returningToChat && saved === 'terminal' ? 'terminal' : 'chat';
        setLensSelection(previous => !returningToChat && previous.paneId === roleTarget.paneId
          ? previous : {paneId:roleTarget.paneId,value});
        if (saved !== value) localStorage.setItem('tw_lens_' + roleTarget.paneId, value);
      } else scheduleRetry(); })
      .catch(error => {
        if(cancelled || navigationEpoch!==sessionSelectionRef.current || handledAuth(error))return;
        setProjectOpeningError({
          key: openingOwner,
          message: workspaceNavigationMessage(error, t('project.restoreFailed')),
          retry: () => {
            if (navigationEpoch !== sessionSelectionRef.current || projectOpeningOwnerRef.current !== openingOwner) return;
            setProjectOpeningError(null);setRoleOpenRetry(value=>value+1);
          },
        });
        scheduleRetry();
      });
    return cleanup;
  }, [needToken,roleSelectionKey, projectAgent.runtime?.operationId, roleTarget?.sessionId, roleTarget?.sessionName, roleTarget?.windowId, roleTarget?.paneId, roleOpenRetry, openSession, handledAuth]);

  return {
    resumeProjectOpening, roleOpenedRef, roleTarget,
  };
}
