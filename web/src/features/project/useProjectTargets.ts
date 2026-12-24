import { getProjectTerminal } from '../../projectTask/api.js';
import { getProject, getProjectAgent } from '../../projectTask/api.js';
import { useCallback } from 'react';
import { t } from '../../i18n';
import { getBoundProjects } from '../../storage.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useProjectEntry } from './useProjectEntry.js';
import type { useInbox } from '../inbox/useInbox.js';
import type { useProjectOpening } from './useProjectOpening.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation' | 'reportNavigationError'>;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'projectTargetRequestRef' | 'sessionSelectionRef' | 'navigationRetryRef' | 'boundProjectRetryRef'
    | 'setSessionLoading'
  >;
  projectEntry: Pick<ReturnType<typeof useProjectEntry>, 'enterProjectAgent' | 'enterProjectTerminal'>;
  inbox: Pick<ReturnType<typeof useInbox>, 'markCanonicalTerminalRead'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'resumeProjectOpening'>;
}

export function useProjectTargets({ projects, navigation, workspace, projectEntry, inbox, projectOpening }: Inputs) {
  const { projectAgent } = projects;
  const { beginNavigation, reportNavigationError } = navigation;
  const { projectTargetRequestRef, sessionSelectionRef, navigationRetryRef, boundProjectRetryRef,
    setSessionLoading } = workspace;
  const { enterProjectAgent, enterProjectTerminal } = projectEntry;
  const { markCanonicalTerminalRead } = inbox;
  const { resumeProjectOpening } = projectOpening;

  const openProjectAgentTarget = useCallback(async (target:{projectId:string;roleId:string;terminalNotificationId?:string}) => {
    if(projectAgent.isRemoved(target.projectId,target.roleId))return false;
    // Explicit intent cancels every older navigation, including perspective restores and terminal
    // lookups. Keep the mounted Surface owner until the validated target actually changes.
    const epoch=beginNavigation(undefined,false,true);
    const request=projectTargetRequestRef.current;
    const isCurrent=()=>epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current;
    const retry=()=>{void openProjectAgentTarget(target);};
    navigationRetryRef.current=retry;
    if(getBoundProjects().includes(target.projectId))boundProjectRetryRef.current={projectId:target.projectId,retry};
    setSessionLoading(true);
    try {
      const [project,role]=await Promise.all([getProject(target.projectId),getProjectAgent(target.projectId,target.roleId)]);
      if(!isCurrent() || projectAgent.isRemoved(target.projectId,target.roleId))return false;
      const opened=await enterProjectAgent(project,role);
      if(!opened)return false;
      if(target.terminalNotificationId)void markCanonicalTerminalRead([target.terminalNotificationId]);
      return true;
    }catch(error){if(isCurrent())reportNavigationError(error,t('project.restoreFailed'));return false;}
    finally{if(isCurrent()){setSessionLoading(false);resumeProjectOpening(epoch);}}
  },[beginNavigation,enterProjectAgent,markCanonicalTerminalRead,reportNavigationError,projectAgent.isRemoved,resumeProjectOpening]);

  const openProjectTerminalTarget=useCallback(async(target:{projectId:string;terminalId:string;terminalNotificationId?:string})=>{
    const epoch=beginNavigation(undefined,false,true);const request=projectTargetRequestRef.current;
    const retry=()=>{void openProjectTerminalTarget(target);};
    navigationRetryRef.current=retry;
    if(getBoundProjects().includes(target.projectId))boundProjectRetryRef.current={projectId:target.projectId,retry};
    setSessionLoading(true);
    try{const [project,snapshot]=await Promise.all([getProject(target.projectId),getProjectTerminal(target.projectId,target.terminalId, 'fresh')]);
      if(epoch!==sessionSelectionRef.current||request!==projectTargetRequestRef.current)return false;
      const opened=await enterProjectTerminal(project,snapshot);if(opened&&target.terminalNotificationId)void markCanonicalTerminalRead([target.terminalNotificationId]);return opened;
    }catch(error){if(epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current)reportNavigationError(error,t('project.restoreFailed'));return false;}
    finally{if(epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current)setSessionLoading(false);}
  },[beginNavigation,enterProjectTerminal,markCanonicalTerminalRead,reportNavigationError]);

  return {
    openProjectTerminalTarget, openProjectAgentTarget,
  };
}
