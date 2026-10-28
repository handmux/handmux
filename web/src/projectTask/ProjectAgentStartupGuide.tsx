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
  const launching = starting;
  const checking = !error && !unsupported && !launching && (loading || connecting || !runtime
    || runtime.status === 'starting' || (runtime.status === 'running' && !onTerminal));
  // Carrier/Conversation discovery is not a startup decision. Keep the existing
  // shell quiet until its real surface can own first-frame loading.
  if (checking) return null;
  // An explicit launch still reports progress without replacing the page with
  // the large startup guide used for actionable stopped/error states.
  if (launching) return <div className="workspace-load-error" role="status">{t('project.agent.starting')}</div>;
  const canStart = !error && !unsupported && runtime?.canStart === true;
  const canRetry = !canStart && (!unsupported || !!error);
  const title = canStart ? t('project.agent.guideTitle') : t('project.agent.notReadyTitle');
  const hint = error || (unsupported ? t('project.agent.unsupported')
    : canStart ? t('project.agent.newConversation') : t('project.agent.runtimeUnavailable'));

  return <AgentStartupGuide title={title} hint={hint}
    primaryAction={canStart ? {label:t('project.agent.start'),onClick:onStart}
      : canRetry ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={onTerminal ? {label:t('chat.activation.terminal'),onClick:onTerminal} : null} />;
}
