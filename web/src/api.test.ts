import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSessionTopology,
  getWorkspaceCheckpoints,
  getWorkspaceProtectionStatus,
  getWorkspaceRestoreOperation,
  getWorkspaceRestorePlan,
  startWorkspaceRestore,
} from './api.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const jsonRes = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
});

describe('workspace restore api', () => {
  it('gets the current workspace protection status', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonRes(200, { status: 'protected' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getWorkspaceProtectionStatus()).resolves.toEqual({ status: 'protected' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/status');
  });

  it('loads history separately and preserves historical scope through preview and restore', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonRes(200, [{ id: 'older', status: 'ok', sessionCount: 1 }]))
      .mockResolvedValueOnce(jsonRes(200, { checkpointId: 'older', historical: true, supportsRestoreChoices: true }))
      .mockResolvedValueOnce(jsonRes(202, { operationId: 'restore-older' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getWorkspaceCheckpoints()).resolves.toMatchObject([{ id: 'older', sessionCount: 1 }]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/checkpoints');
    await expect(getWorkspaceRestorePlan('older', true)).resolves.toMatchObject({ historical: true, supportsRestoreChoices: true });
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/workspace/restore-plan?checkpoint=older&historical=1');
    const request = { checkpointId: 'older', historical: true, sessions: ['a'], targetNames: { a: 'new-a' } };
    await startWorkspaceRestore(request);
    expect(fetchMock.mock.calls[2]?.[1].body).toBe(JSON.stringify(request));
  });

  it('requests fresh topology and preserves logical identity for direct entry', async () => {
    const session = { id: '$7', name: 'a', logicalId: 'abc' };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonRes(200, [{ session, windows: [] }]));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getSessionTopology(['$7'], { fresh: true })).resolves.toEqual([{ session, windows: [] }]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions/topology?session=%247&fresh=1');
  });

  it('gets the server-authored latest restore plan', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonRes(200, { checkpointId: 'checkpoint-a' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getWorkspaceRestorePlan()).resolves.toEqual({ checkpointId: 'checkpoint-a' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/workspace/restore-plan?checkpoint=latest',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('encodes an explicit checkpoint id in the restore-plan query', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonRes(200, { checkpointId: 'checkpoint a' }));
    vi.stubGlobal('fetch', fetchMock);
    await getWorkspaceRestorePlan('checkpoint a');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/restore-plan?checkpoint=checkpoint%20a');
  });

  it('starts a restore with a checkpoint-scoped JSON request', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonRes(202, { operationId: 'operation-a' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(startWorkspaceRestore({ checkpointId: 'checkpoint-a', sessions: ['api'] }))
      .resolves.toEqual({ operationId: 'operation-a' });
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/restore', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ checkpointId: 'checkpoint-a', sessions: ['api'] }),
    }));
  });

  it('gets an encoded restore operation id', async () => {
    const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) => jsonRes(200, { id: 'operation a', status: 'running' }));
    vi.stubGlobal('fetch', fetchMock);
    await getWorkspaceRestoreOperation('operation a');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/restore/operation%20a');
  });
});
