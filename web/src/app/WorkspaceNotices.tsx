import { useToastVisible } from '../overlays/Toast.js';
import { t } from '../i18n';
import type { useRestartNotice } from '../features/conversation/useRestartNotice.js';
import type { useWorkspaceStatus } from '../workspace/useWorkspaceStatus.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';
import type { useExitGuard } from './useExitGuard.js';

interface Inputs {
  restartNotice: Pick<ReturnType<typeof useRestartNotice>, 'restartToast' | 'setRestartToast'>;
  workspaceStatus: Pick<ReturnType<typeof useWorkspaceStatus>, 'workspaceNoticeBlocked' | 'workspaceNotice'>;
  boundSessions: ReturnType<typeof useBoundSessions>;
  exitGuard: Pick<ReturnType<typeof useExitGuard>, 'exitHint'>;
}

export function WorkspaceNotices({ restartNotice, workspaceStatus, boundSessions, exitGuard }: Inputs) {
  const { restartToast, setRestartToast } = restartNotice;
  const { workspaceNoticeBlocked, workspaceNotice } = workspaceStatus;
  const toastVisible = useToastVisible();
  const { exitHint } = exitGuard;

  return (<>
      {restartToast && (
        <div className="doc-toast" role="alert" onClick={() => setRestartToast(null)}>{restartToast}</div>
      )}
      {!workspaceNoticeBlocked && workspaceNotice.notice && (
        <div className="doc-toast workspace-toast" role="alert">
          <span>{workspaceNotice.notice.message}</span>
          {workspaceNotice.notice.retry && <button type="button"
            onClick={() => { if (workspaceNotice.notice) void workspaceNotice.retry(workspaceNotice.notice); }}>
            {t('common.retry')}
          </button>}
        </div>
      )}
      {exitHint && (
        <div className={toastVisible ? 'exit-toast alongside-action' : 'exit-toast'} role="status">{t('app.backToExit')}</div>
      )}
    </>);
}
