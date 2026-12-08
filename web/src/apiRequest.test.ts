import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './apiErrors.js';
import { requestJson } from './apiRequest.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const rexTopology = '/api/sessions/topology?session=rex%3As%3Afixture%3A9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';

describe('requestJson', () => {
  it('omits Rex targets from synthesized gateway errors and leaves tmux errors intact', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })));

    await expect(requestJson(rexTopology)).rejects.toMatchObject({
      name: 'ApiError', message: '/api/sessions/topology -> 502', status: 502, code: null,
    });
    await expect(requestJson('/api/sessions/topology?session=%241')).rejects.toMatchObject({
      message: '/api/sessions/topology?session=%241 -> 502', status: 502,
    });
  });

  it('omits Rex targets on timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_path, { signal }: RequestInit) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    })));
    const timedOut = requestJson(rexTopology, { timeoutMs: 50 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(50);
    expect(await timedOut).toMatchObject({ message: '/api/sessions/topology -> timeout' });
  });

  it('passes through the Rex server message and code when present', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      error: 'Rex Server restarted; reopen the pane', code: 'REX_RESTARTED', requestId: 'req-fixture',
    }, { status: 409 })));

    await expect(requestJson(rexTopology)).rejects.toMatchObject({
      message: 'Rex Server restarted; reopen the pane', status: 409, code: 'REX_RESTARTED', requestId: 'req-fixture',
    });
  });

  it('preserves structured recovery receipts returned with restart errors', async () => {
    const receipt = {
      operationId: 'a'.repeat(64),
      recovery: {
        kind: 'codex_resume',
        sessionId: '12345678-1234-1234-1234-123456789abc',
        command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
      },
      phase: 'prepared',
      state: 'current',
      canResume: false,
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'Codex could not be safely restarted', code: 'unavailable', recovery: receipt,
    }), { status: 503, headers: { 'Content-Type': 'application/json' } })));

    const error = await requestJson('/api/agents/conversation-restart', {
      method: 'POST', body: JSON.stringify({ run: {} }),
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).recoveryPayload).toEqual(receipt);
  });
});
