import { listProjectTerminals, getProjectTerminal } from '../projectTask/api.js';
import type { ProjectTerminalSnapshot } from '../projectTask/contracts.js';
import type { Project, ProjectAgentRole } from '../projectTask/contracts.js';
import { getProject, getProjectAgent, getProjectAgentRuntime, listProjectAgents } from '../projectTask/api.js';
import { getLastProjectAgentSelection } from '../projectTask/useProjectAgentRuntime.js';
import { orderedProjectAgents } from '../projectTask/useProjectAgents.js';
import { useCallback } from 'react';
import { t } from '../i18n';
import { getLastSession, getLastSessionName, getBoundProjects, getBoundSessions } from '../storage.js';
import type { RootView } from '../storage.js';
import { getSessionTopology, ApiError } from '../api.js';
import { sessionCandidates } from '../features/session/sessionCandidates.js';
import type { useNavigationState } from './useNavigationState.js';
import type { useNavigation } from './useNavigation.js';
import type { useProjectSelection } from './useProjectSelection.js';
import type { useProjectEntry } from '../features/project/useProjectEntry.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';
import type { useSessionLoader } from '../features/session/useSessionLoader.js';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'perspectiveRef' | 'projectTargetRequestRef' | 'navigationRetryRef' | 'setSessionLoading'
    | 'sessionSelectionRef' | 'boundProjectRetryRef' | 'pendingBoundProjectRef'
    | 'pendingDrawerSelectionRef' | 'bindingRetryOwnerRef'
  >;
  navigation: Pick<ReturnType<typeof useNavigation>, 'beginNavigation' | 'reportNavigationError'>;
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectTerminals' | 'projectAgent' | 'projectTerminal' | 'projectSelectionRef'
  >;
  projectEntry: Pick<ReturnType<typeof useProjectEntry>, 'enterProjectTerminal' | 'enterProjectAgent'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'setBound'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'openSession'>;
}

export function useRestorePerspective({ workspace, navigation, projects, projectEntry, boundSessions, sessionLoader }: Inputs) {
  const { perspectiveRef, projectTargetRequestRef, navigationRetryRef, setSessionLoading,
    sessionSelectionRef, boundProjectRetryRef, pendingBoundProjectRef, pendingDrawerSelectionRef,
    bindingRetryOwnerRef } = workspace;
  const { beginNavigation, reportNavigationError } = navigation;
  const { projectTerminals, projectAgent, projectTerminal, projectSelectionRef } = projects;
  const { enterProjectTerminal, enterProjectAgent } = projectEntry;
  const { setBound } = boundSessions;
  const { openSession } = sessionLoader;

  const restorePerspective=useCallback(async(view:RootView,force=false,legacySession?:string,onlyTarget?:string):Promise<void>=>{
    if(!force && perspectiveRef.current===view)return;
    const epoch=beginNavigation(view,true);
    const request=projectTargetRequestRef.current;
    navigationRetryRef.current=()=>{void restorePerspective(view,true,legacySession);};
    setSessionLoading(true);
    history.replaceState(history.state,'','#');
    const cancelled=()=>epoch!==sessionSelectionRef.current || request!==projectTargetRequestRef.current || perspectiveRef.current!==view;
    try {
      if(view==='project'){
        const last=getLastProjectAgentSelection();
        const boundIds=getBoundProjects().filter(id=>!onlyTarget || id===onlyTarget);
        const ids=last && boundIds.includes(last.projectId)?[last.projectId,...boundIds.filter(id=>id!==last.projectId)]:boundIds;
        for(const id of ids){
          if(cancelled())return;
          const retry=()=>{if(getBoundProjects().includes(id))void restorePerspective(view,true,legacySession,id);};
          navigationRetryRef.current=retry;
          boundProjectRetryRef.current={projectId:id,retry};
          pendingBoundProjectRef.current={projectId:id,request};
          let project:Project;let roles:ProjectAgentRole[];let terminals:ProjectTerminalSnapshot[];
          if(last?.projectId===id){
            const terminalId=(last as {terminalId?:string}).terminalId;
            try {
              if(terminalId && !projectTerminals.isRemoved(terminalId)){
                const [freshProject,snapshot]=await Promise.all([getProject(id),getProjectTerminal(id,terminalId, 'fresh')]);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                if(snapshot.runtime.status!=='exited'){
                  await enterProjectTerminal(freshProject,snapshot,{keepDrawerOpen:true,requireBound:true,
                    preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId,value:snapshot}});return;
                }
                projectTerminals.remove(id,terminalId);
              }else if(last.roleId && !projectAgent.isRemoved(id,last.roleId)){
                const roleId=last.roleId;
                const [freshProject,role,runtime]=await Promise.all([getProject(id),getProjectAgent(id,roleId),getProjectAgentRuntime(id,roleId, 'fresh')]);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                await enterProjectAgent(freshProject,role,{keepDrawerOpen:true,requireBound:true,
                  preparedRuntime:{navigationEpoch:epoch,projectId:id,roleId,value:runtime}});return;
              }else if(!terminalId && last.roleId===null){
                const freshProject=await getProject(id);
                if(cancelled())return;
                if(freshProject.archivedAt)continue;
                projectTerminal.clear();projectSelectionRef.current={projectId:id,roleId:null};
                projectAgent.selectProject(freshProject);setSessionLoading(false);return;
              }
            }catch(error){
              if(cancelled())return;
              if(error instanceof ApiError && error.code==='PROJECT_NOT_FOUND')continue;
              if(!(error instanceof ApiError && ['PROJECT_AGENT_NOT_FOUND','PROJECT_TERMINAL_NOT_FOUND'].includes(error.code??'')))throw error;
            }
          }
          try {
            // Restoration may enter a terminal directly from this list. Verify
            // all candidates together so an exited first choice can be skipped.
            [project,roles,terminals]=await Promise.all([getProject(id),listProjectAgents(id),listProjectTerminals(id,'fresh')]);
            if(cancelled())return;
            if(project.archivedAt)continue;
          }catch(error){
            if(cancelled())return;
            if(error instanceof ApiError && error.code==='PROJECT_NOT_FOUND'){if(projectSelectionRef.current?.projectId===id){projectAgent.clear();projectSelectionRef.current=null;}continue;}
            throw error;
          }
          if(cancelled())return;
          if(!getBoundProjects().includes(id))continue;
          const savedTerminal=(last as {terminalId?:string}|null)?.terminalId;
          const visibleTerminals=terminals.filter(row=>row.runtime.status!=='exited'&&!projectTerminals.isRemoved(row.terminal.id));
          if(savedTerminal&&last?.projectId===id){const terminal=visibleTerminals.find(row=>row.terminal.id===savedTerminal);if(terminal){await enterProjectTerminal(project,terminal,{keepDrawerOpen:true,requireBound:true,
            preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId:terminal.terminal.id,value:terminal}});return;}}
          const available=orderedProjectAgents(id,roles.filter(role=>!projectAgent.isRemoved(id,role.id)));
          const role=last?.projectId===id && last.roleId===null ? undefined
            : (last?.projectId===id?available.find(role=>role.id===last.roleId):undefined)??available[0];
          if(role)await enterProjectAgent(project,role,{keepDrawerOpen:true,requireBound:true});
          else if(visibleTerminals.length && (last?.roleId!==null || !!savedTerminal)){await enterProjectTerminal(project,visibleTerminals[0]!,{keepDrawerOpen:true,requireBound:true,
            preparedSnapshot:{navigationEpoch:epoch,projectId:id,terminalId:visibleTerminals[0]!.terminal.id,value:visibleTerminals[0]!}});}
          else {
            projectTerminal.clear();projectSelectionRef.current={projectId:id,roleId:null};
            projectAgent.selectProject(project);setSessionLoading(false);
          }
          return;
        }
      }else{
        const allNames=getBoundSessions();setBound(allNames);
        const names=allNames.filter(name=>!onlyTarget || name===onlyTarget);
        // No bound destination exists to restore. The independent health read still discovers tmux;
        // avoid a second directory request and unrelated navigation errors for this empty perspective.
        if(!names.length)return;
        const savedName=getLastSessionName();
        const anticipated=onlyTarget??legacySession??savedName;
        if(anticipated&&names.includes(anticipated))pendingDrawerSelectionRef.current={name:anticipated,epoch};
        const rememberedId=!onlyTarget || onlyTarget===savedName ? getLastSession() : null;
        const ownSessionRetry=(name:string):void=>{
          const retry=()=>{if(getBoundSessions().includes(name))void restorePerspective(view,true,legacySession,name);};
          navigationRetryRef.current=retry;
          bindingRetryOwnerRef.current={name,retry,isOwner:()=>!cancelled()};
        };
        if(rememberedId && savedName && names.includes(savedName))ownSessionRetry(savedName);
        else if(names.length===1)ownSessionRetry(names[0]!);
        const rows=rememberedId?await getSessionTopology([rememberedId], { fresh: true }):null;
        const sessions=rows?rows.map(row=>row.session):await sessionCandidates(names);if(cancelled())return;
        const available=names.flatMap(name=>sessions.filter(session=>session.name===name && !session.projectOwned));
        // App-written legacy hashes are location preferences, so they only resolve inside bound items.
        const remembered=available.find(session=>session.name===legacySession)
          ??available.find(session=>session.name===getLastSessionName())??available.find(session=>session.id===getLastSession());
        const ordered=remembered?[remembered,...available.filter(session=>session.id!==remembered.id)]:available;
        for(const session of ordered){
          if(cancelled())return;
          if(!getBoundSessions().includes(session.name))continue;
          ownSessionRetry(session.name);
          try {
            pendingDrawerSelectionRef.current={name:session.name,epoch};
            if(await openSession(session,null,{isCancelled:()=>cancelled() || !getBoundSessions().includes(session.name),
              ...(rows&&rememberedId?{freshTopology:{sessionId:rememberedId,navigationEpoch:epoch,rows}}:{})}))return;
          }catch(error){
            if(cancelled())return;
            if(error instanceof ApiError && error.status===404)continue;
            throw error;
          }
        }
      }
    }catch(error){
      if(!cancelled())reportNavigationError(error, t(view==='project'?'project.restoreFailed':'app.workspaceOpenFailed'));
    }finally{
      if(!cancelled())setSessionLoading(false);
      if(pendingBoundProjectRef.current?.request===request)pendingBoundProjectRef.current=null;
      if(pendingDrawerSelectionRef.current?.epoch===epoch)pendingDrawerSelectionRef.current=null;
    }
  },[beginNavigation,enterProjectAgent,enterProjectTerminal,openSession,reportNavigationError,projectAgent.isRemoved,projectAgent.selectProject,projectAgent.clear,projectTerminal.clear,projectTerminals.isRemoved,projectTerminals.remove]);

  return {
    restorePerspective,
  };
}
