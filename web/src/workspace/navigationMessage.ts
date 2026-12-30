import { t } from '../i18n';
import { ApiError } from '../api.js';

export function workspaceNavigationMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'TMUX_RESTARTED') return t('app.windowTargetChanged');
    if (error.status === 404) return t('app.workspaceTargetUnavailable');
    if (error.status >= 500) return t('app.workspaceServiceUnavailable');
  }
  return fallback;
}
