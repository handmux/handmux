import { describe, expect, it } from 'vitest';
import { recoveryReasonKey } from './workspaceRecovery.js';

describe('workspace recovery reason', () => {
  it.each([
    ['boot-changed', 'workspace.bootDetected'],
    ['tmux-changed', 'workspace.tmuxDetected'],
  ])('selects accurate copy for %s', (changeReason, expected) => {
    expect(recoveryReasonKey({ changeReason })).toBe(expected);
  });
});
