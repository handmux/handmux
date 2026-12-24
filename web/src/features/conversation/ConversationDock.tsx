import AgentConversationComposer from '../../components/AgentConversationComposer.jsx';
import AgentInteractionLayer from '../../components/AgentInteractionLayer.jsx';
import AgentModelControl from '../../components/AgentModelControl.jsx';
import { AgentConversationActionControls, AgentConversationMilestoneControls,
  AgentConversationQueueControl } from '../../components/AgentConversationCapabilityControls.js';
import type { useConversationAccess } from './useConversationAccess.js';
import type { useConversationControls } from './useConversationControls.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useRecovery } from './useRecovery.js';
import type { useEntryRequests } from './useEntryRequests.js';
import type { useResources } from '../../app/useResources.js';
import type { useSettings } from '../../app/useSettings.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useConversationCommands } from './useConversationCommands.js';
import type { useViewport } from '../../app/useViewport.js';

interface Inputs {
  observationPaused?: boolean;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>,
    'composerIdentity' | 'currentAgentRun' | 'restartDeliveryPaused'
    | 'normalizedConversationIdentity' | 'conversationAccessReady' | 'currentAgentDescriptor'
  >;
  conversationControls: Pick<ReturnType<typeof useConversationControls>,
    'agentInteraction' | 'genericConversation' | 'conversationActivity' | 'projectedConversation'
    | 'conversationDisplayKey' | 'showConversationMilestones' | 'agentConversationControls'
    | 'conversationSendable' | 'conversationSubmissionProjection' | 'serverConversationActivity'
    | 'conversationControlCapabilities' | 'restartAction' | 'sessionControlRun'
    | 'agentSessionControl'
  >;
  surface: Pick<ReturnType<typeof useSurface>,
    'setLens' | 'displayWorkspace' | 'projectLiveReady' | 'projectConversationAccessKey'
  >;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'agentComposerRef' | 'setScheduledClock'>;
  preferences: Pick<ReturnType<typeof usePreferences>, 'desktopInput' | 'chatTone' | 'device'>;
  chatRecovery: Pick<ReturnType<typeof useRecovery>, 'currentKind'>;
  entryRequests: Pick<ReturnType<typeof useEntryRequests>, 'requestChatFollowLatest'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'currentPaneCwd'>;
  settings: Pick<ReturnType<typeof useSettings>, 'serverShortcuts' | 'micAvailable' | 'serverConfig'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  conversationCommands: Pick<ReturnType<typeof useConversationCommands>,
    'handleConversationSlash' | 'requestForCurrentConversation' | 'consumeGoalOpenRequest'
    | 'consumeModelOpenRequest'
  >;
  viewport: Pick<ReturnType<typeof useViewport>, 'inset'>;
}

export function ConversationDock({ observationPaused = false, conversationAccess, conversationControls, surface, handles, preferences, chatRecovery,
  entryRequests, toolsHost, settings, authentication, conversationCommands, viewport }: Inputs) {
  const { composerIdentity, currentAgentRun, restartDeliveryPaused, normalizedConversationIdentity,
    conversationAccessReady, currentAgentDescriptor } = conversationAccess;
  const { agentInteraction, genericConversation, conversationActivity, projectedConversation,
    conversationDisplayKey, showConversationMilestones, agentConversationControls,
    conversationSendable, conversationSubmissionProjection, serverConversationActivity,
    conversationControlCapabilities, restartAction, sessionControlRun, agentSessionControl } = conversationControls;
  const { setLens, displayWorkspace, projectLiveReady, projectConversationAccessKey } = surface;
  const { agentComposerRef, setScheduledClock } = handles;
  const { desktopInput, chatTone } = preferences;
  const { currentKind } = chatRecovery;
  const { requestChatFollowLatest } = entryRequests;
  const { currentPaneCwd } = toolsHost;
  const { serverShortcuts, micAvailable, serverConfig } = settings;
  const { onAuthFail } = authentication;
  const { handleConversationSlash, requestForCurrentConversation, consumeGoalOpenRequest,
    consumeModelOpenRequest } = conversationCommands;
  const { inset } = viewport;

  if (!displayWorkspace || !composerIdentity) return null;
  return (<>
      <AgentInteractionLayer desktop={desktopInput} controller={agentInteraction}
        onOpenTerminal={() => {
        setLens('terminal');
        localStorage.setItem(`tw_lens_${displayWorkspace.paneId}`, 'terminal');
      }} />
      <AgentConversationComposer
        ref={agentComposerRef}
        scheduledRun={currentAgentRun}
        observationPaused={observationPaused}
        onScheduledClock={setScheduledClock}
        {...(composerIdentity.paneId === displayWorkspace.paneId
          ? {tmuxSession: displayWorkspace.session.name, paneId: displayWorkspace.paneId} : {})}
        agentId={composerIdentity.agentId}
        sessionId={composerIdentity.sessionId}
        desktop={desktopInput}
        commandEnter={preferences.device === 'tablet'}
        busy={currentKind === 'working' || currentKind === 'permission'
          || currentKind === 'compacting'
          || genericConversation.items.some((item) => item.provisional)}
        activity={conversationActivity}
        conversation={projectedConversation}
        pendingTarget={composerIdentity.paneId !== displayWorkspace.paneId}
        deliveryPaused={!projectLiveReady || restartDeliveryPaused || !normalizedConversationIdentity}
        submissionScope={conversationDisplayKey}
        attachmentAccess={{key: projectConversationAccessKey, allowed: conversationAccessReady && !!normalizedConversationIdentity}}
        onSendStart={() => requestChatFollowLatest(displayWorkspace.paneId)}
        cwd={currentPaneCwd}
        shortcuts={serverShortcuts}
        micAvailable={!!micAvailable}
        voiceMode={serverConfig?.asrMode ?? 'streaming'}
        onAuthFail={onAuthFail}
        {...(projectLiveReady ? {onSlashCommand: handleConversationSlash} : {})}
        headerContent={<>
          {showConversationMilestones
            ? <AgentConversationMilestoneControls controller={agentConversationControls}
              goalOpenRequest={requestForCurrentConversation.goal}
              onGoalOpenRequestConsumed={consumeGoalOpenRequest}
              goalEditRequest={requestForCurrentConversation.goalEdit}
              chatTone={chatTone} keyboardInset={inset} /> : null}
        </>}
        queueContent={conversationSendable
          ? <AgentConversationQueueControl controller={agentConversationControls}
            conversation={projectedConversation}
            items={conversationSubmissionProjection.queue}
            activity={serverConversationActivity}
            chatTone={chatTone} keyboardInset={inset} /> : undefined}
        actionContent={normalizedConversationIdentity
          ? <AgentConversationActionControls controller={agentConversationControls}
            key={JSON.stringify([normalizedConversationIdentity.agentId, normalizedConversationIdentity.paneId, normalizedConversationIdentity.sessionId])}
            sessionId={normalizedConversationIdentity.sessionId}
            agentLabel={currentAgentDescriptor?.id === normalizedConversationIdentity.agentId ? currentAgentDescriptor.label : undefined}
            showPermission={conversationControlCapabilities && conversationControlCapabilities.conversationPermission === true}
            showContext={conversationControlCapabilities && (conversationControlCapabilities.conversationContext === true
              || conversationControlCapabilities.conversationCommands === true
              || conversationControlCapabilities.conversationRestart === true)}
            restartController={restartAction}
            restartEnabled={conversationControlCapabilities?.conversationRestart === true} /> : undefined}
        sessionControl={sessionControlRun || agentSessionControl.modelControl
          ? <AgentModelControl key={JSON.stringify([composerIdentity.agentId, composerIdentity.paneId, composerIdentity.sessionId])}
            control={agentSessionControl} runId={sessionControlRun?.runId} busy={currentKind === 'working'
            || currentKind === 'permission' || currentKind === 'compacting'
            || genericConversation.items.some((item) => item.provisional)}
            openRequest={requestForCurrentConversation.model}
            onOpenRequestConsumed={consumeModelOpenRequest} />
          : undefined}
        chatTone={chatTone}
        keyboardInset={inset}
      />
  </>);
}
