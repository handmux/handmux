import type { WorkspaceRecoveryPlan } from '../../server/src/workspaceProtocol.js';

export {
  parseWorkspaceCheckpoints,
  parseWorkspaceProtectionStatus,
  parseWorkspaceRecoveryPlan,
  parseWorkspaceRestoreOperation,
  parseWorkspaceRestoreStart,
} from '../../server/src/workspaceProtocol.js';
export type {
  WorkspaceCheckpoint,
  WorkspaceCounts,
  WorkspacePlanSession,
  WorkspacePlanSummary,
  WorkspaceRecoveryPlan,
  WorkspaceRestoreOperation,
  WorkspaceRestoreResult,
} from '../../server/src/workspaceProtocol.js';

export function recoveryReasonKey(plan: Pick<WorkspaceRecoveryPlan, 'changeReason'> | null | undefined): string {
  return plan?.changeReason === 'boot-changed'
    ? 'workspace.bootDetected'
    : 'workspace.tmuxDetected';
}
