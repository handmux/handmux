import { useEffect, useState } from 'react';
import AgentStartupGuide from '../components/AgentStartupGuide.js';
import { t } from '../i18n';
import type { ProjectAgentRuntimeState } from './contracts.js';

interface ProjectAgentStartupGuideProps {
  ownerKey: string;
  deadline: number;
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
  ownerKey, deadline, runtime, loading, starting, connecting = false, error, onStart, onResume, onRetry, onTerminal,
}: ProjectAgentStartupGuideProps) {
  const [elapsedWait, setElapsedWait] = useState<{ownerKey: string; deadline: number} | null>(null);
  useEffect(() => {
    // App retains the deadline when this guide moves between its two existing mounting locations.
    const timer = window.setTimeout(() => setElapsedWait({ownerKey, deadline}), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [ownerKey, deadline]);
  const unsupported = runtime?.error === 'launch-unsupported';
  const launching = starting;
  const checking = !error && !unsupported && !launching && (loading || connecting || !runtime
    || runtime.status === 'starting' || (runtime.status === 'running' && !onTerminal));
  // Use the existing lightweight progress row while discovery is pending. Compare the owner during
  // render so a prior role/operation's timeout cannot flash into the new owner's first frame.
  if (checking && !(elapsedWait?.ownerKey === ownerKey && elapsedWait.deadline === deadline)
    && Date.now() < deadline) return <div className="workspace-load-error" role="status">
      <span>{t('chat.managedGuide.connectingTitle')}</span>
      {onTerminal && <button type="button" onClick={onTerminal}>{t('chat.session.openTerminal')}</button>}
    </div>;
  // An explicit launch still reports progress without replacing the page with
  // the large startup guide used for actionable stopped/error states.
  if (launching) return <div className="workspace-load-error" role="status">{t('project.agent.starting')}</div>;
  const canStart = !checking && !error && !unsupported && runtime?.canStart === true;
  const canResume = !checking && !error && runtime?.canResume === true && !!onResume;
  const stopped = !checking && (runtime?.carrierDead || runtime?.canResume
    || (runtime?.status === 'interrupted' && !runtime.error && runtime.canStart));
  const canRetry = !canStart && !canResume && (!unsupported || !!error);
  const title = stopped ? t('project.agent.stopped') : canStart ? t('project.agent.guideTitle') : t('project.agent.notReadyTitle');
  const hint = error || (checking ? t('project.agent.connecting') : canResume ? t(canStart ? 'project.agent.resumeHint' : 'project.agent.resumeOnlyHint')
    : unsupported ? t('project.agent.unsupported') : canStart ? t('project.agent.newConversation') : t('project.agent.runtimeUnavailable'));

  return <AgentStartupGuide title={title} hint={hint}
    primaryAction={canResume ? {label:t('project.agent.resume'),onClick:onResume!} : canStart ? {label:t('project.agent.new'),onClick:onStart}
      : canRetry ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={canResume && canStart ? {label:t('project.agent.new'),onClick:onStart}
      : onTerminal ? {label:t('chat.activation.terminal'),onClick:onTerminal} : null}>
    {canResume && canStart && onTerminal && <button type="button" className="codex-managed-guide-secondary" onClick={onTerminal}>{t('chat.activation.terminal')}</button>}
  </AgentStartupGuide>;
}
