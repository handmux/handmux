import type { AgentHistoryRef } from '../../agentHistory.js';
import { getProjectTerminal } from '../../projectTask/api.js';
import type { ProjectTerminalSnapshot } from '../../projectTask/contracts.js';
import type { Project, ProjectAgentRole, ProjectAgentRuntimeState } from '../../projectTask/contracts.js';
import { getProjectAgentRuntime } from '../../projectTask/api.js';
import { useCallback } from 'react';
import { t } from '../../i18n';
import { getBoundProjects } from '../../storage.js';
import { getAgentDiscovery } from '../../api.js';
import type { CurrentWorkspace } from '../../workspace/types.js';
import type { AgentDiscoverySnapshot } from '../../agentCatalog.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useNavigation } from '../../workspace/useNavigation.js';
import type { useProjectOpening } from './useProjectOpening.js';
import type { useWorkspaceLayout } from '../../layout/useWorkspaceLayout.js';
import type { useSessionLoader } from '../session/useSessionLoader.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { useSurface } from '../../workspace/useSurface.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'sessionSelectionRef' | 'projectTargetRequestRef' | 'setSessionLoading' | 'perspectiveRef'
    | 'pendingBoundProjectRef' | 'navigationRetryRef' | 'boundProjectRetryRef'
    | 'windowSwitchRef' | 'currentRef' | 'setCurrent' | 'setBooting'
  >;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectAgent' | 'projectSelectionRef' | 'setOpeningProjectId' | 'projectTerminal'
    | 'projectRoles' | 'projectTerminals' | 'projectTerminalNavigationRef'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation' | 'reportNavigationError'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'resumeProjectOpening' | 'roleOpenedRef'>;
  layout: Pick<ReturnType<typeof useWorkspaceLayout>, 'setOpen'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'prepareSession' | 'publishSession'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>,
    'setProjectTopologyHealthy' | 'setProjectReadIssues' | 'discoveryReadSequence'
    | 'setAgentDiscovery' | 'setProjectDiscoveryHealthy'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'pendingProjectLensRef' | 'setLensSelection'>;
}

export function useProjectEntry({ workspace, projects, navigation, projectOpening, layout, sessionLoader, discoveryState,
  surface }: Inputs) {
  const { sessionSelectionRef, projectTargetRequestRef, setSessionLoading, perspectiveRef,
    pendingBoundProjectRef, navigationRetryRef, boundProjectRetryRef, windowSwitchRef, currentRef,
    setCurrent, setBooting } = workspace;
  const { projectAgent, projectSelectionRef, setOpeningProjectId, projectTerminal, projectRoles,
    projectTerminals, projectTerminalNavigationRef } = projects;
  const { beginNavigation, reportNavigationError } = navigation;
  const { resumeProjectOpening, roleOpenedRef } = projectOpening;
  const { setOpen: setDrawerOpen } = layout;
  const { prepareSession, publishSession } = sessionLoader;
  const { setProjectTopologyHealthy, setProjectReadIssues, discoveryReadSequence, setAgentDiscovery,
    setProjectDiscoveryHealthy } = discoveryState;
  const { pendingProjectLensRef, setLensSelection } = surface;

  const enterProjectAgent = useCallback(async(project:Project,role:ProjectAgentRole,options?:{keepDrawerOpen?:boolean;requireBound?:boolean;
      restore?: AgentHistoryRef; preparedRuntime?:{navigationEpoch:number;projectId:string;roleId:string;value:ProjectAgentRuntimeState;launchMode?:'new'|'resume'}}):Promise<boolean> => {
    const preparedRuntime=options?.preparedRuntime;
    if(preparedRuntime && (preparedRuntime.navigationEpoch!==sessionSelectionRef.current
      || preparedRuntime.projectId!==project.id || preparedRuntime.roleId!==role.id))return false;
    if(projectAgent.isRemoved(project.id,role.id))return false;
    const epoch=beginNavigation(undefined,false,true);
    const request=projectTargetRequestRef.current;
    const ownsRequest=()=>epoch===sessionSelectionRef.current && request===projectTargetRequestRef.current;
    const cancelled=()=>!ownsRequest() || projectAgent.isRemoved(project.id,role.id)
      || (options?.requireBound===true && !getBoundProjects().includes(project.id));
    if(cancelled()){if(ownsRequest())setSessionLoading(false);return false;}
    const sameRole = perspectiveRef.current === 'project'
      && projectSelectionRef.current?.projectId === project.id && projectSelectionRef.current.roleId === role.id;
    if(sameRole && !preparedRuntime?.launchMode){
      void projectAgent.refresh();resumeProjectOpening(epoch);
      if(!options?.keepDrawerOpen)setDrawerOpen(false);
      setSessionLoading(false);history.replaceState(history.state,'','#');return true;
    }
    if(options?.requireBound)pendingBoundProjectRef.current={projectId:project.id,request};
    const retry=()=>{if(!cancelled())void enterProjectAgent(project,role,{keepDrawerOpen:options?.keepDrawerOpen===true,requireBound:options?.requireBound===true});};
    navigationRetryRef.current=retry;
    if(options?.requireBound)boundProjectRetryRef.current={projectId:project.id,retry};
    const sameProject = projectSelectionRef.current?.projectId === project.id;
    if (!sameProject) setOpeningProjectId(project.id);
    try{
      const initial=preparedRuntime?.value ?? await getProjectAgentRuntime(project.id,role.id, 'fresh');
      if(cancelled())return false;
      const {target:_,run:__,...withoutOldTarget}=initial;
      const runtime:ProjectAgentRuntimeState=preparedRuntime?.launchMode?withoutOldTarget:initial;
      const target=runtime.target;
      let workspace:CurrentWorkspace|null=null;
      let discovery:AgentDiscoverySnapshot|null=null;
      if(target){
        const saved=localStorage.getItem('tw_lens_'+target.paneId);
        const needsConversation=saved!=='terminal' && !runtime.carrierDead && !runtime.canStart && !runtime.canResume
          && runtime.error!=='launch-unsupported';
        const prepared=await Promise.all([
          prepareSession({id:target.sessionId,name:target.sessionName},{window:target.windowId,pane:target.paneId},
            {privateTarget:true,isCancelled:cancelled}),
          needsConversation?getAgentDiscovery():Promise.resolve(null),
        ]);
        if(cancelled())return false;
        const [preparedSession,snapshot]=prepared;
        if(preparedSession && preparedSession.switchEpoch!==windowSwitchRef.current)return false;
        workspace=preparedSession?.workspace??null;discovery=snapshot;
        if(currentRef.current && needsConversation && runtime.run?.sessionId && !discovery?.runs.some(run=>
          run.agentId===runtime.run!.agentId && run.runId===runtime.run!.runId
          && run.paneId===target.paneId && run.sessionId===runtime.run!.sessionId))
          throw new Error(t('project.agent.runtimeReadFailed'));
        if(!workspace)throw new Error(t('api.loadFailed'));
      }
      // Selection, fresh runtime, topology, lens and discovery become visible together. Until here
      // the mounted role still owns its title, content and input; no B-labelled copy of A exists.
      beginNavigation('project');
      projectSelectionRef.current={projectId:project.id,roleId:role.id};
      roleOpenedRef.current=target?`${project.id}:${role.id}:${runtime.operationId}:${target.paneId}`:null;
      projectTerminal.clear();projectAgent.select(project,role,runtime);
      setProjectTopologyHealthy(true);setProjectReadIssues({discovery:null,topology:null});
      if(discovery){++discoveryReadSequence.current;setAgentDiscovery(discovery);setProjectDiscoveryHealthy(true);}
      if(workspace){
        const saved=localStorage.getItem('tw_lens_'+workspace.paneId);
        const value=saved==='terminal'?'terminal':'chat';
        pendingProjectLensRef.current=value;setLensSelection({paneId:workspace.paneId,value});
        publishSession(workspace,true);
      }else {currentRef.current=null;setCurrent(null);}
      if (sameProject) void projectRoles.refresh(project.id);
      setSessionLoading(false);setBooting(false);if(!options?.keepDrawerOpen)setDrawerOpen(false);
      history.replaceState(history.state,'','#');
      if(preparedRuntime?.launchMode)void projectAgent.launch(role,runtime,preparedRuntime.launchMode,true);
      else if(options?.restore && !runtime.target && !runtime.run && runtime.canResume && !runtime.canStart && runtime.operationId
        && runtime.roleVersion===role.version && runtime.pendingHistory?.agentId===options.restore.agentId
        && runtime.pendingHistory.sessionId===options.restore.sessionId) {
        void projectAgent.launch(role,runtime,'resume',true);
      }
      return true;
    }catch(error){
      if(!cancelled())reportNavigationError(error,t('project.restoreFailed'));
      return false;
    }finally{
      if(ownsRequest()){setOpeningProjectId(null);setSessionLoading(false);}
      if(pendingBoundProjectRef.current?.request===request)pendingBoundProjectRef.current=null;
    }
  },[beginNavigation,projectAgent.select,projectAgent.refresh,projectAgent.isRemoved,projectAgent.launch,projectRoles.refresh,
    prepareSession,publishSession,reportNavigationError,resumeProjectOpening,projectTerminal.clear]);

  const enterProjectTerminal = useCallback(async (
    project: Project, resource: ProjectTerminalSnapshot,
    options?: {keepDrawerOpen?: boolean; requireBound?: boolean;
      preparedSnapshot?: {navigationEpoch:number;projectId:string;terminalId:string;value:ProjectTerminalSnapshot}},
  ): Promise<boolean> => {
    const preparedSnapshot=options?.preparedSnapshot;
    if(preparedSnapshot && (preparedSnapshot.navigationEpoch!==sessionSelectionRef.current
      || preparedSnapshot.projectId!==project.id || preparedSnapshot.terminalId!==resource.terminal.id))return false;
    const epoch = beginNavigation(undefined, false, true);
    const request = projectTargetRequestRef.current;
    const owns = () => epoch === sessionSelectionRef.current && request === projectTargetRequestRef.current;
    const cancelled = () => !owns() || projectTerminals.isRemoved(resource.terminal.id)
      || (options?.requireBound === true && !getBoundProjects().includes(project.id));
    if (options?.requireBound) pendingBoundProjectRef.current = {projectId: project.id, request};
    const retry=()=>{if(!cancelled())void enterProjectTerminal(project,resource,{keepDrawerOpen:options?.keepDrawerOpen===true,requireBound:options?.requireBound===true});};
    navigationRetryRef.current=retry;
    if(options?.requireBound)boundProjectRetryRef.current={projectId:project.id,retry};
    try {
      if (cancelled()) return false;
      if (perspectiveRef.current === 'project' && projectSelectionRef.current?.terminalId === resource.terminal.id
        && projectSelectionRef.current.projectId === project.id) {
        projectTerminalNavigationRef.current = {id: resource.terminal.id, epoch};
        void projectTerminal.refresh();
        setSessionLoading(false);
        if (!options?.keepDrawerOpen) setDrawerOpen(false);
        return true;
      }
      const sameProject = projectSelectionRef.current?.projectId === project.id;
      if (!sameProject) setOpeningProjectId(project.id);
      const snapshot = preparedSnapshot?.value ?? await getProjectTerminal(project.id, resource.terminal.id, 'fresh');
      if (cancelled()) return false;
      if (snapshot.runtime.status === 'exited') {
        projectTerminals.remove(project.id, resource.terminal.id);
        return false;
      }
      const target = snapshot.runtime.target;
      const prepared = target ? await prepareSession(
        {id: target.sessionId, name: target.sessionName},
        {window: target.windowId, pane: target.paneId},
        {privateTarget: true, isCancelled: cancelled},
      ) : null;
      if (cancelled() || (prepared && prepared.switchEpoch !== windowSwitchRef.current)) return false;
      if (target && !prepared) throw Error(t('api.loadFailed'));
      const publishedEpoch = beginNavigation('project');
      projectTerminalNavigationRef.current = {id: snapshot.terminal.id, epoch: publishedEpoch};
      projectAgent.clear();
      projectSelectionRef.current = {projectId: project.id, roleId: null, terminalId: snapshot.terminal.id};
      projectTerminal.select(project, snapshot);
      setProjectTopologyHealthy(true);
      setProjectReadIssues({discovery: null, topology: null});
      if (prepared) {
        const saved = localStorage.getItem('tw_lens_' + prepared.workspace.paneId);
        setLensSelection({paneId: prepared.workspace.paneId, value: saved === 'chat' ? 'chat' : 'terminal'});
        publishSession(prepared.workspace, true);
      } else {
        currentRef.current = null;
        setCurrent(null);
      }
      projectTerminals.record(snapshot);
      if (sameProject) {
        void projectRoles.refresh(project.id);
        void projectTerminals.refresh(project.id);
      }
      setSessionLoading(false);
      setBooting(false);
      if (!options?.keepDrawerOpen) setDrawerOpen(false);
      history.replaceState(history.state, '', '#');
      return true;
    } catch (error) {
      if (!cancelled()) reportNavigationError(error,t('project.restoreFailed'));
      return false;
    } finally {
      if (owns()) { setOpeningProjectId(null); setSessionLoading(false); }
      if (pendingBoundProjectRef.current?.request === request) pendingBoundProjectRef.current = null;
    }
  }, [beginNavigation, prepareSession, publishSession, reportNavigationError, projectAgent.clear, projectTerminal.select,
    projectTerminal.refresh, projectTerminals.remove, projectTerminals.record, projectTerminals.refresh,
    projectTerminals.isRemoved, projectRoles.refresh]);

  return {
    enterProjectAgent, enterProjectTerminal,
  };
}
