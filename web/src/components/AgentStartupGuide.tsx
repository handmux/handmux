import type { ReactNode, Ref } from 'react';
import { BotIcon } from './icons.jsx';

interface GuideAction {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

interface AgentStartupGuideProps {
  title: string;
  hint: string;
  busy?: boolean;
  primaryAction?: GuideAction | null;
  secondaryAction?: GuideAction | null;
  details?: ReactNode;
  children?: ReactNode;
}

// Shared presentation only. Callers retain their own startup, activation and recovery contracts.
export default function AgentStartupGuide({
  title, hint, busy = false, primaryAction, secondaryAction, details, children,
}: AgentStartupGuideProps) {
  return (
    <div className="codex-managed-guide" aria-live="polite">
      <div className={`codex-managed-guide-icon ${busy ? 'starting' : ''}`} aria-hidden="true">
        <BotIcon />
      </div>
      <h2>{title}</h2>
      <p>{hint}</p>
      {details}
      {primaryAction && <button ref={primaryAction.ref} type="button" className="codex-managed-guide-primary"
        disabled={primaryAction.disabled} onClick={primaryAction.onClick}>{primaryAction.label}</button>}
      {secondaryAction && <button ref={secondaryAction.ref} type="button" className="codex-managed-guide-secondary"
        disabled={secondaryAction.disabled} onClick={secondaryAction.onClick}>{secondaryAction.label}</button>}
      {!primaryAction && !secondaryAction && <div className="codex-managed-guide-space" aria-hidden="true" />}
      {children}
    </div>
  );
}
