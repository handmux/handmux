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
  onResume?: () => void;
  onRetry: () => void;
  onTerminal?: (() => void) | undefined;
}

// Project launch state is already authoritative; no live run or activation controller is fabricated.
export default function ProjectAgentStartupGuide({
  runtime, loading, starting, connecting = false, error, onStart, onResume, onRetry, onTerminal,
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
  const canResume = !error && runtime?.canResume === true && !!onResume;
  const stopped = runtime?.carrierDead || runtime?.canResume
    || (runtime?.status === 'interrupted' && !runtime.error && runtime.canStart);
  const canRetry = !canStart && !canResume && (!unsupported || !!error);
  const title = stopped ? t('project.agent.stopped') : canStart ? t('project.agent.guideTitle') : t('project.agent.notReadyTitle');
  const hint = error || (canResume ? t(canStart ? 'project.agent.resumeHint' : 'project.agent.resumeOnlyHint')
    : unsupported ? t('project.agent.unsupported') : canStart ? t('project.agent.newConversation') : t('project.agent.runtimeUnavailable'));

  return <AgentStartupGuide title={title} hint={hint}
    primaryAction={canResume ? {label:t('project.agent.resume'),onClick:onResume!} : canStart ? {label:t('project.agent.new'),onClick:onStart}
      : canRetry ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={canResume && canStart ? {label:t('project.agent.new'),onClick:onStart}
      : onTerminal ? {label:t('chat.activation.terminal'),onClick:onTerminal} : null}>
    {canResume && canStart && onTerminal && <button type="button" className="codex-managed-guide-secondary" onClick={onTerminal}>{t('chat.activation.terminal')}</button>}
  </AgentStartupGuide>;
}
