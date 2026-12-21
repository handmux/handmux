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
  launchStartedAt?: number | null;
  connecting?: boolean;
  error: string | null;
  onStart: () => void;
  onResume?: () => void;
  onRetry: () => void;
  onTerminal?: (() => void) | undefined;
}

export function projectResumeLabel(runtime: ProjectAgentRuntimeState): string {
  return t(runtime.pendingHistory ? 'project.agent.retryStart' : 'project.agent.resume');
}

// Project launch state is already authoritative; no live run or activation controller is fabricated.
export default function ProjectAgentStartupGuide({
  ownerKey, deadline, runtime, loading, starting, launchStartedAt = null, connecting = false, error, onStart, onResume, onRetry, onTerminal,
}: ProjectAgentStartupGuideProps) {
  const [elapsedWait, setElapsedWait] = useState<{ownerKey: string; deadline: number} | null>(null);
  const [hintedLaunch, setHintedLaunch] = useState<number | null>(null);
  useEffect(() => {
    // App retains the deadline when this guide moves between its two existing mounting locations.
    const timer = window.setTimeout(() => setElapsedWait({ownerKey, deadline}), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [ownerKey, deadline]);
  useEffect(() => {
    if (!starting || launchStartedAt === null) return;
    // The click time belongs to the hook, so operation/target changes and guide remounts cannot
    // extend an explicit launch's reminder budget.
    const timer = window.setTimeout(() => setHintedLaunch(launchStartedAt), Math.max(0, launchStartedAt + 30_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [starting, launchStartedAt]);
  const unsupported = runtime?.error === 'launch-unsupported';
  const launching = starting;
  const checking = !error && !unsupported && !launching && (loading || connecting || !runtime
    || runtime.status === 'starting' || (runtime.status === 'running' && !onTerminal));
  // Compare the owner during render so a prior role/operation's timeout cannot flash into the
  // new owner's first frame. Pending discovery uses the existing shared startup presentation.
  if (checking && !(elapsedWait?.ownerKey === ownerKey && elapsedWait.deadline === deadline)
    && Date.now() < deadline) return <AgentStartupGuide busy title={t('chat.managedGuide.connectingTitle')}
      hint={t('chat.managedGuide.connectingHint')}
      secondaryAction={onTerminal ? {label:t('chat.session.openTerminal'),onClick:onTerminal} : null} />;
  if (launching) return <AgentStartupGuide busy title={t('project.agent.starting')}
    hint={error || t('chat.managedGuide.connectingHint')}
    primaryAction={error ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={onTerminal ? {label:t('chat.session.openTerminal'),onClick:onTerminal} : null}>
    {launchStartedAt !== null && (hintedLaunch === launchStartedAt || Date.now() >= launchStartedAt + 30_000)
      && <p className="codex-managed-guide-note">{t('chat.restart.manualPromptHint')}</p>}
  </AgentStartupGuide>;
  const canStart = !checking && !error && !unsupported && runtime?.canStart === true;
  const canResume = !checking && !error && runtime?.canResume === true && !!onResume;
  const stopped = !checking && (runtime?.carrierDead || runtime?.canResume
    || (runtime?.status === 'interrupted' && !runtime.error && runtime.canStart));
  const canRetry = !canStart && !canResume && (!unsupported || !!error);
  const title = stopped ? t('project.agent.stopped') : canStart ? t('project.agent.guideTitle') : t('project.agent.notReadyTitle');
  const hint = error || (checking ? t('project.agent.connecting') : canResume ? t(runtime.pendingHistory ? 'agentHistory.retryHint' : canStart ? 'project.agent.resumeHint' : 'project.agent.resumeOnlyHint')
    : unsupported ? t('project.agent.unsupported') : canStart ? t('project.agent.newConversation') : t('project.agent.runtimeUnavailable'));

  return <AgentStartupGuide title={title} hint={hint}
    primaryAction={canResume ? {label:projectResumeLabel(runtime),onClick:onResume!} : canStart ? {label:t('project.agent.new'),onClick:onStart}
      : canRetry ? {label:t('common.retry'),onClick:onRetry} : null}
    secondaryAction={canResume && canStart ? {label:t('project.agent.new'),onClick:onStart}
      : onTerminal ? {label:t('chat.activation.terminal'),onClick:onTerminal} : null}>
    {canResume && canStart && onTerminal && <button type="button" className="codex-managed-guide-secondary" onClick={onTerminal}>{t('chat.activation.terminal')}</button>}
  </AgentStartupGuide>;
}
