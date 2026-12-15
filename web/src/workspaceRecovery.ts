import type { WorkspaceRecoveryPlan } from '../../server/src/workspaceProtocol.js';

export {
  isWorkspaceRestoreTargetName,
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

export interface RestoreSelection {
  sessions: string[];
  targetNames?: Record<string, string>;
  confirmOnly?: string[];
  bind: boolean;
}

// A session name can be reused. Only offer direct navigation when the restore
// also returned the runtime id belonging to this logical session.
export function restoredSessionId(mapping: unknown, logicalId: string): string | null {
  const id = (mapping as { logical?: { sessions?: Record<string, unknown> } } | null)?.logical?.sessions?.[logicalId];
  return typeof id === 'string' && /^\$\d+$/.test(id) ? id : null;
}
