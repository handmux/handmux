import DeviceLogoutDialog from '../components/DeviceLogoutDialog.js';
import WorkspaceRestoreDialog from '../components/WorkspaceRestoreDialog.jsx';
import type { useAccessState } from './useAccessState.js';
import type { useLogout } from './useLogout.js';
import type { useWorkspaceRecoveryDialog } from './useWorkspaceRecoveryDialog.js';
import type { useBoundSessions } from '../features/session/useBoundSessions.js';
import type { useBindings } from '../features/session/useBindings.js';

interface Inputs {
  access: Pick<ReturnType<typeof useAccessState>,
    'logoutConfirm' | 'logoutBusy' | 'logoutError' | 'setLogoutConfirm' | 'setLogoutError'
  >;
  account: Pick<ReturnType<typeof useLogout>, 'logout'>;
  workspaceRecoveryDialog: Pick<ReturnType<typeof useWorkspaceRecoveryDialog>,
    'recoveryDialogOpen' | 'recoveryTriggerRef' | 'recovery' | 'closeRecovery'
  >;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'bound'>;
  bindings: Pick<ReturnType<typeof useBindings>, 'openRestoredSession'>;
}

export function AccountDialogs({ access, account, workspaceRecoveryDialog, boundSessions, bindings }: Inputs) {
  const { logoutConfirm, logoutBusy, logoutError, setLogoutConfirm, setLogoutError } = access;
  const { logout } = account;
  const { recoveryDialogOpen, recoveryTriggerRef, recovery, closeRecovery } = workspaceRecoveryDialog;
  const { bound } = boundSessions;
  const { openRestoredSession } = bindings;

  return (<>
      {logoutConfirm && <DeviceLogoutDialog busy={logoutBusy} error={logoutError}
        onClose={() => { setLogoutConfirm(false); setLogoutError(''); }}
        onConfirm={() => { void logout(); }} />}
      <WorkspaceRestoreDialog
        open={recoveryDialogOpen}
        returnFocusRef={recoveryTriggerRef}
        checkpoints={recovery.checkpoints}
        selection={recovery.selection}
        loading={recovery.loading}
        readError={recovery.readError}
        onSelect={recovery.show}
        plan={recovery.plan}
        operation={recovery.operation}
        onRestore={recovery.restore}
        {...(recovery.pending && recovery.pending.checkpointId === recovery.plan?.checkpointId ? { onIgnore: recovery.ignore } : {})}
        onClose={closeRecovery}
        bound={bound}
        onOpenSession={openRestoredSession}
      />
    </>);
}
