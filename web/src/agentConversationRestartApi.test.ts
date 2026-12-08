import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestJson } from './apiRequest.js';
import type { AgentRunRef } from './agentCatalog.js';

vi.mock('./apiRequest.js', () => ({ requestJson: vi.fn() }));

const sessionId = '12345678-1234-1234-1234-123456789abc';
const receipt = {
  agentId: 'codex', paneId: '%8',
  operationId: 'a'.repeat(64),
  recovery: { kind: 'codex_resume' as const, sessionId,
    command: `handmux codex resume ${sessionId}` },
  phase: 'stopped' as const,
  state: 'current' as const,
  canResume: true,
};
const run: AgentRunRef = { agentId: 'codex', paneId: '%8', runId: 'run-8', sessionId };

afterEach(() => vi.clearAllMocks());

describe('conversation restart API', () => {
  it('reads a strict boolean availability for the exact current run', async () => {
    const api = await import('./agentConversationRestartApi.js');
    vi.mocked(requestJson).mockResolvedValue({ canRestart: false });
    await expect(api.getConversationRestartAvailability(run)).resolves.toBe(false);
    expect(requestJson).toHaveBeenCalledWith(
      expect.stringContaining('/api/agents/conversation-restart-availability?'),
      expect.objectContaining({ timeoutMs: 8_000 }),
    );
    const url = vi.mocked(requestJson).mock.calls[0]![0];
    const query = new URL(url, 'http://test').searchParams;
    expect(Object.fromEntries(query)).toEqual(run);
    vi.mocked(requestJson).mockResolvedValue({ canRestart: 'true' });
    await expect(api.getConversationRestartAvailability(run)).rejects.toThrow();
  });

  it('posts the confirmed run and parses the server receipt', async () => {
    const api = await import('./agentConversationRestartApi.js').catch(() => null);
    expect(api).not.toBeNull();
    if (!api) return;
    vi.mocked(requestJson).mockResolvedValue({ receipt });

    await expect(api.restartConversation(run)).resolves.toEqual(receipt);
    expect(requestJson).toHaveBeenCalledWith('/api/agents/conversation-restart', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ run }),
    }));
  });

  it('uses only the selected pane for durable recovery lookup', async () => {
    const api = await import('./agentConversationRestartApi.js').catch(() => null);
    expect(api).not.toBeNull();
    if (!api) return;
    vi.mocked(requestJson).mockResolvedValue({ receipt });

    await expect(api.getConversationRestartRecovery('%8')).resolves.toEqual(receipt);
    expect(requestJson).toHaveBeenCalledWith('/api/agents/conversation-restart-recovery?paneId=%258',
      expect.objectContaining({ timeoutMs: 8_000 }));
  });

  it('accepts a recovery for the selected Rex pane and rejects an invalid Rex address', async () => {
    const api = await import('./agentConversationRestartApi.js');
    const paneId = 'rex:p:instance:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:975efde3-0fa4-45df-bea1-364dc6d4b0e0:86db1c30-93fe-4b31-8fdd-4c562ffd2212';
    const rex = { ...receipt, paneId };
    vi.mocked(requestJson).mockResolvedValue({ receipt: rex });
    await expect(api.getConversationRestartRecovery(paneId)).resolves.toEqual(rex);
    expect(api.parseConversationRestartReceipt({ ...rex, paneId: 'rex:p:instance:invalid' })).toBeNull();
  });

  it('accepts a non-Codex recovery command but rejects mismatched pane identity and control characters', async () => {
    const api = await import('./agentConversationRestartApi.js');
    const other = { ...receipt, agentId: 'pi',
      recovery: { kind: 'resume_command', sessionId: 'session-1', command: 'pi resume session-1' } };
    expect(api.parseConversationRestartReceipt(other)).toEqual(other);
    expect(api.parseConversationRestartReceipt({ ...other, paneId: 'unsafe' })).toBeNull();
    expect(api.parseConversationRestartReceipt({ ...other,
      recovery: { ...other.recovery, command: 'pi resume session-1\nother command' },
    })).toBeNull();
  });
});
