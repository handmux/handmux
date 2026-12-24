import { describe, expect, it } from 'vitest';
import { projectAgentMenuAction } from '../src/features/project/projectAgentMenuAction.js';
import type { ProjectAgentRuntimeState } from '../src/projectTask/contracts.js';

const menu = { openedEpoch: 3, role: { version: 2 } };
const stopped: ProjectAgentRuntimeState = {
  status: 'stopped',
  canStart: true,
  agentId: 'test',
  roleVersion: 2,
  continuity: 'new',
};

describe('project Agent management menu', () => {
  it('offers a fresh start only for the matching selection and role revision', () => {
    expect(projectAgentMenuAction(menu, stopped, 3)?.launchChoice?.mode).toBe('new');
    expect(projectAgentMenuAction(menu, stopped, 4)).toBeNull();
    expect(projectAgentMenuAction(menu, { ...stopped, roleVersion: 3 }, 3)).toBeNull();
  });

  it('does not treat a prior operation as a fresh start and requires explicit resume capability', () => {
    const prior = { ...stopped, operationId: 'op' };
    expect(projectAgentMenuAction(menu, prior, 3)).toBeNull();
    expect(projectAgentMenuAction(menu, { ...prior, canResume: true }, 3)?.launchChoice?.mode).toBe('resume');
  });

  it('binds stop confirmation to both the exact operation and run', () => {
    const running: ProjectAgentRuntimeState = { ...stopped, status: 'running', canStart: false, canStop: true };
    const run = { runId: 'run', agentId: 'test', paneId: '%1' };
    expect(projectAgentMenuAction(menu, { ...running, run }, 3)).toBeNull();
    expect(projectAgentMenuAction(menu, { ...running, operationId: 'op' }, 3)).toBeNull();
    expect(projectAgentMenuAction(menu, { ...running, operationId: 'op', run }, 3)).toEqual({
      stopEpoch: 3,
      stopChoice: { expectedOperationId: 'op', expectedRunId: 'run' },
    });
  });
});
