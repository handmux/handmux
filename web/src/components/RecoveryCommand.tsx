import { useCopyFeedback } from '../hooks/useCopyFeedback.js';
import { t } from '../i18n';
import { CheckIcon, CopyIcon } from './icons.jsx';

export default function RecoveryCommand({ command }: { command: string }) {
  const { copied, copy } = useCopyFeedback(command);
  const label = copied ? t('chat.status.copied') : t('chat.managedGuide.copyRecovery');
  return <div className="codex-managed-guide-command">
    <code>{command}</code>
    <button type="button" aria-label={label} title={label}
      onClick={() => { void copy(command); }}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  </div>;
}
