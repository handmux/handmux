import ProjectAgentStartupGuide from '../../projectTask/ProjectAgentStartupGuide.js';
import { t } from '../../i18n';
import AgentConversationView from '../../components/AgentConversationView.jsx';
import LensBoot from '../../components/LensBoot.jsx';
import AgentConversationActivationGuide from '../../components/AgentConversationActivationGuide.jsx';
import ConversationRecoveryGuide from '../../components/ConversationRecoveryGuide.jsx';
import type { AgentRunRef } from '../../agentCatalog.js';
import type { useRecovery } from './useRecovery.js';
import type { useConversationTarget } from './useConversationTarget.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useConversationAccess } from './useConversationAccess.js';
import type { useConversationControls } from './useConversationControls.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useInput } from '../../app/useInput.js';
import type { useResources } from '../../app/useResources.js';
import type { useEntryRequests } from './useEntryRequests.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useProjectOpening } from '../project/useProjectOpening.js';

interface Inputs {
  chatRecovery: Pick<ReturnType<typeof useRecovery>,
    'durableConversationRecovery' | 'conversationRestartInProgress' | 'restartRecoveryGuideVisible'
    | 'conversationRestart' | 'conversationRecovery'
  >;
  conversationTarget: Pick<ReturnType<typeof useConversationTarget>,
    'clearConversationActivation' | 'setConversationActivationPending'
  >;
  surface: Pick<ReturnType<typeof useSurface>,
    'setLens' | 'displayWorkspace' | 'projectLiveReady' | 'projectPendingOwnerKey'
    | 'projectPendingDeadline'
  >;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'normalizedConversationIdentity' | 'conversationAccessReady' | 'activationRun'
    | 'currentAgentDescriptor' | 'conversationActivation'
  >;
  conversationControls: Pick<ReturnType<typeof useConversationControls>,
    'projectedConversation' | 'agentConversationControls' | 'conversationActivity'
  >;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  input: Pick<ReturnType<typeof useInput>, 'dismissChatKeyboard'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'onDocLinkTap'>;
  entryRequests: Pick<ReturnType<typeof useEntryRequests>,
    'completedEntryRequest' | 'consumeCompletedChatEntry' | 'chatFollowLatest'
  >;
  preferences: Pick<ReturnType<typeof usePreferences>, 'conversationFontSize' | 'desktopInput'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'scheduledClock' | 'agentComposerRef'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  projectOpening: Pick<ReturnType<typeof useProjectOpening>, 'roleTarget'>;
}

export function ConversationPane({ chatRecovery, conversationTarget, surface, conversationAccess, conversationControls,
  authentication, input, toolsHost, entryRequests, preferences, handles, projects, projectOpening }: Inputs) {
  const { durableConversationRecovery, conversationRestartInProgress, restartRecoveryGuideVisible,
    conversationRestart, conversationRecovery } = chatRecovery;
  const { clearConversationActivation, setConversationActivationPending } = conversationTarget;
  const { setLens, displayWorkspace, projectLiveReady, projectPendingOwnerKey, projectPendingDeadline } = surface;
  const { normalizedConversationIdentity, conversationAccessReady, activationRun, currentAgentDescriptor,
    conversationActivation } = conversationAccess;
  const { projectedConversation, agentConversationControls, conversationActivity } = conversationControls;
  const { onAuthFail } = authentication;
  const { dismissChatKeyboard } = input;
  const { onDocLinkTap } = toolsHost;
  const { completedEntryRequest, consumeCompletedChatEntry, chatFollowLatest } = entryRequests;
  const { conversationFontSize } = preferences;
  const { scheduledClock, agentComposerRef } = handles;
  const { projectAgent } = projects;
  const { roleTarget } = projectOpening;

  if (!displayWorkspace) return null;
  return (<>
    {durableConversationRecovery || conversationRestartInProgress ? (
        <ConversationRecoveryGuide operation={restartRecoveryGuideVisible ? 'restart' : 'activation'}
          controller={restartRecoveryGuideVisible ? conversationRestart : conversationRecovery}
          onTerminal={() => {
            clearConversationActivation();
            setLens('terminal');
            localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
          }} />
      ) : normalizedConversationIdentity ? (
        <AgentConversationView desktop={preferences.desktopInput}
          key={`conversation-view\0${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}`}
          conversation={projectedConversation}
          queueItems={agentConversationControls.snapshot?.queue?.items ?? []}
          displayOnly={!conversationAccessReady}
          onAuthFail={onAuthFail}
          onOpenTool={dismissChatKeyboard}
          working={conversationActivity === 'working'}
          activity={conversationActivity}
          {...(projectLiveReady ? {onDocLinkTap} : {})}
          completedEntryRequest={completedEntryRequest}
          onCompletedEntryConsumed={consumeCompletedChatEntry}
          followLatestRequest={chatFollowLatest.paneId === displayWorkspace.paneId
            ? chatFollowLatest.request : 0}
          conversationFontSize={conversationFontSize}
          {...(scheduledClock?.key === JSON.stringify([displayWorkspace.session.name, displayWorkspace.paneId, normalizedConversationIdentity.agentId, normalizedConversationIdentity.sessionId]) && scheduledClock.now !== undefined ? { scheduledClock } : {})}
          {...(projectLiveReady ? {onScheduleRecovery: (recovery: import('../../agentConversationTypes.js').ConversationRecovery) => agentComposerRef.current?.openScheduledRecovery({
            agentId: normalizedConversationIdentity.agentId, sessionId: normalizedConversationIdentity.sessionId,
            tmuxSession: displayWorkspace.session.name, paneId: displayWorkspace.paneId, recovery,
          })} : {})}
          onAddToComposer={(text: string) => agentComposerRef.current?.fill(text)}
          {...(projectLiveReady ? {
            onRestoreRevertedPrompt: (run: AgentRunRef, text: string) =>
              agentComposerRef.current?.restoreRevertedPrompt(run, text) ?? false,
          } : {})} />
      ) : activationRun
        && currentAgentDescriptor?.capabilities.conversationActivation === true ? (
        <AgentConversationActivationGuide run={activationRun}
          controller={conversationActivation}
          onActivationChange={setConversationActivationPending}
          onTerminal={() => {
            clearConversationActivation();
            setLens('terminal');
            localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
          }} />
      ) : projectAgent.selection ? (
        <div className="chat-view">
          <ProjectAgentStartupGuide ownerKey={projectPendingOwnerKey} deadline={projectPendingDeadline} runtime={projectAgent.runtime} loading={projectAgent.loading}
            starting={projectAgent.starting} launchStartedAt={projectAgent.launchStartedAt} connecting error={projectAgent.error}
            onStart={() => void projectAgent.start()} onRetry={() => void projectAgent.refresh()}
            onResume={() => void projectAgent.start('resume')}
            onTerminal={roleTarget && displayWorkspace.paneId===roleTarget.paneId ? () => {setLens('terminal');localStorage.setItem('tw_lens_' + roleTarget.paneId,'terminal');} : undefined} />
        </div>
      ) : (
        <div className="chat-view">
          <div className="agent-conversation-state">
            <LensBoot hint={t('common.loading')} />
          </div>
        </div>
      )}
    </>);
}
