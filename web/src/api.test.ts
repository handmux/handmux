import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSessionTopology,
  getPanes,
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

describe('current layout API', () => {
  it('pins shared layout reads to session and window and isolates fresh action reads', async () => {
    const panes = [{ id: '%1', agent: 'pi' }];
    const windows = [{ id: '@1', name: 'current', panes: 1 }];
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonRes(200, { panes, windows }))
      .mockResolvedValueOnce(jsonRes(200, { panes, windows }))
      .mockResolvedValueOnce(jsonRes(200, panes));
    vi.stubGlobal('fetch', fetch);
    const read = () => getPanes('@1', { includeWindows: '$0' });
    const result = await Promise.all([read(), read(), getPanes('@1', { includeWindows: '$1' }), getPanes('@1', { fresh: true })]);
    expect(result).toEqual([{ panes, windows }, { panes, windows }, { panes, windows }, panes]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/panes?window=%401&session=%240&include=windows',
      '/api/panes?window=%401&session=%241&include=windows',
      '/api/panes?window=%401&fresh=1',
    ]);
  });

  it('accepts legacy pane arrays without treating partial or mismatched layouts as complete', async () => {
    const panes = [{ id: '%1' }];
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonRes(200, panes))
      .mockResolvedValueOnce(jsonRes(200, { panes }))
      .mockResolvedValueOnce(jsonRes(200, { panes, windows: [{ id: '@2' }] }));
    vi.stubGlobal('fetch', fetch);
    const read = () => getPanes('@1', { includeWindows: '$0' });
    await expect(read()).resolves.toEqual(panes);
    await expect(read()).rejects.toThrow();
    await expect(read()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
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

  it('distinguishes a missing session from an invalid fresh roster', async () => {
    for (const body of [{}, [{ session: null, windows: [] }], [{ session: { id: '$7', name: 'a' } }]]) {
      vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, body)));
      await expect(getSessionTopology(['$7'], { fresh: true })).rejects.toThrow('session topology');
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, [])));
    await expect(getSessionTopology(['$7'], { fresh: true })).resolves.toEqual([]);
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
