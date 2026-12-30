import { useEffect, useRef, useState } from 'react';
import type { AgentRunRef } from '../agentCatalog.js';
import type { AgentConversationActivationController } from '../hooks/useAgentConversationActivation.js';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { DesktopOverlayPortal, useDesktopOverlay } from '../overlays/OverlayHost.js';
import { t } from '../i18n';
import AgentStartupGuide from './AgentStartupGuide.js';
import RecoveryCommand from './RecoveryCommand.js';

const TERMINAL_HINT_MS = 30_000;

interface AgentConversationActivationGuideProps {
  run: AgentRunRef;
  controller: AgentConversationActivationController;
  onTerminal: () => void;
  onActivationChange: (run: AgentRunRef, takingOver: boolean) => void;
}

export default function AgentConversationActivationGuide({
  run, controller, onTerminal, onActivationChange,
}: AgentConversationActivationGuideProps) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const desktop = useDesktopOverlay();
  useModalFocusTrap({
    active: desktop && confirming, dialogRef, initialFocusRef: cancel,
    returnFocusRef: trigger, onClose: () => setConfirming(false),
  });
  const [showTerminalHint, setShowTerminalHint] = useState(false);
  const submittingRef = useRef(false);
  const runRef = useRef(run);
  runRef.current = run;
  const timedOut = controller.error === 'discovery_timeout';
  const connecting = controller.status === 'loading' || controller.status === 'idle';
  const connectionTimedOut = controller.error === 'connection_timeout';
  const starting = (controller.status === 'activating' || controller.status === 'waiting') && !timedOut;

  useEffect(() => {
    setConfirming(false);
    setShowTerminalHint(false);
    submittingRef.current = false;
  }, [run.agentId, run.paneId, run.runId]);

  useEffect(() => {
    if (!starting) { setShowTerminalHint(false); return undefined; }
    const timer = window.setTimeout(() => setShowTerminalHint(true), TERMINAL_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [starting]);

  useEffect(() => {
    if (controller.status === 'error' && !timedOut) {
      onActivationChange(runRef.current, false);
    }
  }, [controller.status, onActivationChange, timedOut]);
  const start = async (): Promise<void> => {
    if (submittingRef.current || starting || !controller.descriptor) return;
    submittingRef.current = true;
    setConfirming(false);
    onActivationChange(runRef.current, true);
    try { await controller.activate(); }
    finally { submittingRef.current = false; }
  };

  const unavailable = controller.status === 'unavailable';
  const paneGone = controller.error === 'stale_run';
  const title = connecting ? t('chat.managedGuide.connectingTitle')
    : connectionTimedOut ? t('chat.managedGuide.connectionTimeoutTitle')
    : starting ? t('chat.managedGuide.startingTitle')
    : timedOut ? t('chat.managedGuide.timeoutTitle')
      : unavailable ? t('chat.managedGuide.unavailableTitle')
        : paneGone ? t('chat.managedGuide.goneTitle')
          : t('chat.managedGuide.title');
  const hint = connecting ? t('chat.managedGuide.connectingHint')
    : connectionTimedOut ? t('chat.managedGuide.connectionTimeoutHint')
    : starting
    ? (showTerminalHint ? t('chat.managedGuide.terminalHint') : t('chat.managedGuide.startingHint'))
    : timedOut ? t('chat.managedGuide.timeoutHint')
      : unavailable ? t('chat.managedGuide.unavailableHint')
        : paneGone ? t('chat.managedGuide.goneHint')
          : controller.error ? t('chat.managedGuide.failedHint')
            : t('chat.managedGuide.hint');

  return (
    <AgentStartupGuide title={title} hint={hint} busy={starting || connecting}
      details={(controller.error === 'activation_failed' || controller.error === 'discovery_timeout')
        && controller.recovery ? (
        <div className="codex-managed-guide-recovery">
          <span>{t('chat.managedGuide.recoveryHint')}</span>
          <RecoveryCommand command={controller.recovery.command} />
        </div>
      ) : null}
      primaryAction={!starting && !connecting && !timedOut && !paneGone ? {
        ref: trigger,
        disabled: controller.status === 'loading',
        onClick: () => {
          if (controller.descriptor) setConfirming(true);
          else controller.retry();
        },
        label: controller.status === 'loading' ? t('chat.managedGuide.submitting')
          : !controller.descriptor ? t('common.retry') : t('chat.managedGuide.start'),
      } : null}
      secondaryAction={{label:t('chat.session.openTerminal'),onClick:onTerminal}}>
      {confirming && <DesktopOverlayPortal>
        <div className="settings-confirm-backdrop" onClick={() => setConfirming(false)}>
          <div ref={dialogRef} className="settings-confirm" role="alertdialog" aria-modal="true"
            aria-labelledby="conversation-takeover-title" aria-describedby="conversation-takeover-hint"
            onClick={(event) => event.stopPropagation()}>
            <h2 id="conversation-takeover-title">{t('chat.managedGuide.confirmTitle')}</h2>
            <p id="conversation-takeover-hint">{t('chat.managedGuide.confirmHint')}</p>
            <div className="settings-confirm-actions">
              <button ref={cancel} type="button" autoFocus onClick={() => setConfirming(false)}>{t('common.cancel')}</button>
              <button type="button" className="danger" onClick={() => { void start(); }}>
                {t('chat.managedGuide.confirmAction')}
              </button>
            </div>
          </div>
        </div>
      </DesktopOverlayPortal>}
    </AgentStartupGuide>
  );
}
