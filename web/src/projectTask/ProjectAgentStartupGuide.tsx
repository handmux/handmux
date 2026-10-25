import AgentStartupGuide from '../components/AgentStartupGuide.js';
import { t } from '../i18n';
import type { ProjectAgentRuntimeState } from './contracts.js';

interface ProjectAgentStartupGuideProps {
  runtime: ProjectAgentRuntimeState | null;
  loading: boolean;
  starting: boolean;
  connecting?: boolean;
  error: string | null;
  onStart: () => void;
  onRetry: () => void;
  onTerminal?: (() => void) | undefined;
}

// Project launch state is already authoritative; no live run or activation controller is fabricated.
export default function ProjectAgentStartupGuide({
  runtime, loading, starting, connecting = false, error, onStart, onRetry, onTerminal,
}: ProjectAgentStartupGuideProps) {
  const unsupported = runtime?.error === 'launch-unsupported';
  const launching = starting || (!error && runtime?.status === 'starting');
  const checking = !error && !launching && (loading || connecting || !runtime
    || (runtime.status === 'running' && !onTerminal));
  const canStart = !launching && !checking && !error && !unsupported && runtime?.canStart === true;
  const canRetry = !launching && !checking && !canStart && (!unsupported || !!error);
  const title = launching ? t('project.agent.starting')
    : checking ? t(connecting ? 'chat.managedGuide.connectingTitle' : 'project.agent.checking')
      : canStart ? t('project.agent.guideTitle') : t('project.agent.notReadyTitle');
  const hint = error || (unsupported ? t('project.agent.unsupported')
    : launching || checking ? t('project.agent.connecting')
      : canStart ? t('project.agent.newConversation') : t('project.agent.runtimeUnavailable'));

  return <AgentStartupGuide title={title} hint={hint} busy={launching || checking}
    primaryAction={canStart ? {label:t('project.agent.start'),onClick:onStart}
      : canRetry ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={onTerminal ? {label:t('chat.activation.terminal'),onClick:onTerminal} : null} />;
}
