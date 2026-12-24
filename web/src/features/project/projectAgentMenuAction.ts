import type { ProjectAgentRuntimeState } from '../../projectTask/contracts.js';

interface MenuIdentity {
  openedEpoch: number;
  role: { version: number };
}

export function projectAgentMenuAction(menu: MenuIdentity, state: ProjectAgentRuntimeState, epoch: number) {
  // Stopping uses the live run identity. Starting additionally requires the original selection and role version.
  if (state.canStop && state.operationId && state.run?.runId) {
    return {
      stopChoice: { expectedOperationId: state.operationId, expectedRunId: state.run.runId },
      stopEpoch: epoch,
    };
  }
  if (menu.openedEpoch !== epoch || menu.role.version !== state.roleVersion) return null;
  const mode =
    state.canResume && state.operationId
      ? 'resume'
      : state.canStart && (state.neverStarted || (!state.operationId && state.status === 'stopped'))
        ? 'new'
        : null;
  return mode ? { launchChoice: { mode, runtime: state, epoch } as const } : null;
}
