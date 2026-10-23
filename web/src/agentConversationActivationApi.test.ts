import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestJson } from './apiRequest.js';
import {
  getConversationActivationRecovery,
  recoverConversationActivation,
  describeConversationActivation,
} from './agentConversationActivationApi.js';

vi.mock('./apiRequest.js', () => ({ requestJson: vi.fn() }));

const recovery = {
  kind: 'codex_resume' as const,
  sessionId: '12345678-1234-1234-1234-123456789abc',
  command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
};

afterEach(() => vi.clearAllMocks());

describe('Conversation activation recovery API', () => {
  it('accepts pending and explicit unsafe preparation without accepting provider errors', async () => {
    const run = { agentId: 'future-agent', paneId: '%1', runId: 'new-run' };
    vi.mocked(requestJson).mockResolvedValue({ descriptor: { state: 'pending' } });
    await expect(describeConversationActivation(run)).resolves.toEqual({ state: 'pending' });
    vi.mocked(requestJson).mockResolvedValue({ descriptor: { state: 'unavailable', reason: 'session_unidentified' } });
    await expect(describeConversationActivation(run)).resolves.toEqual({ state: 'unavailable', reason: 'session_unidentified' });
    vi.mocked(requestJson).mockResolvedValue({ descriptor: { state: 'unavailable', reason: '/private/provider-error' } });
    await expect(describeConversationActivation(run)).rejects.toThrow(/invalid descriptor/);
  });
  it('accepts null, current, and stale recovery receipts', async () => {
    vi.mocked(requestJson)
      .mockResolvedValueOnce({ receipt: null })
      .mockResolvedValueOnce({ receipt: {
        operationId: 'a'.repeat(64), recovery, phase: 'interrupted',
        state: 'current', canResume: true,
      } })
      .mockResolvedValueOnce({ receipt: {
        operationId: 'b'.repeat(64), recovery, phase: 'prepared',
        state: 'stale', canResume: false,
      } });
    await expect(getConversationActivationRecovery('%1')).resolves.toBeNull();
    await expect(getConversationActivationRecovery('%1')).resolves.toMatchObject({
      state: 'current', canResume: true,
    });
    await expect(getConversationActivationRecovery('%1')).resolves.toMatchObject({
      state: 'stale', canResume: false,
    });
  });

  it('rejects malformed or unsafe receipts', async () => {
    vi.mocked(requestJson).mockResolvedValue({ receipt: {
      operationId: 'a'.repeat(64), recovery, phase: 'resuming',
      state: 'current', canResume: true,
    } });
    await expect(getConversationActivationRecovery('%1')).rejects.toThrow(/invalid recovery receipt/);
  });

  it('requires accepted recovery with the exact typed command', async () => {
    vi.mocked(requestJson).mockResolvedValue({ accepted: true, recovery });
    await expect(recoverConversationActivation('%1', 'a'.repeat(64))).resolves.toEqual(recovery);
    expect(requestJson).toHaveBeenCalledWith('/api/agents/conversation-activation-recovery',
      expect.objectContaining({ method: 'POST' }));
  });
});
