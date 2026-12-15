import { getLangCode, t } from '../i18n';
import type { WorkspaceRestoreOperation } from '../workspaceRecovery.js';

export function formatCheckpointTime(value: unknown): string {
  if (typeof value !== 'string') return t('workspace.unknownTime');
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return t('workspace.unknownTime');
  try {
    return new Intl.DateTimeFormat(getLangCode(), {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(time));
  } catch {
    return new Date(time).toLocaleString();
  }
}

export default function WorkspaceRecoveryCard({
  pending, operation, onOpen,
}: {
  pending: boolean;
  operation?: WorkspaceRestoreOperation | null;
  onOpen: () => void;
}) {
  const busy = operation?.status === 'pending' || operation?.status === 'running';
  return (
    <button type="button" className="workspace-recovery-card" onClick={onOpen}>
      <strong>{t('workspace.title')}</strong>
      {busy ? <span>{t('workspace.progress', {
        completed: operation.progress?.completed || 0, total: operation.progress?.total || 0,
      })}</span> : pending && <span>{t('workspace.available')}</span>}
    </button>
  );
}
