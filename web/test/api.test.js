import { describe, it, expect, vi, afterEach } from 'vitest';
import { getHistory, getPanes, getStates, getWindows, createSession, createWindow, renameSession, deleteSession, getSessions, renameWindow, deleteWindow, swapWindows, createDir, UnauthorizedError, ApiError, fetchDoc, fetchDir, signAsr, createAsrSession, recognizeSentence, sendInput, getAgentCatalog, getAgentDiscovery, markAgentTerminalNotificationsRead, gitWorktree } from '../src/api.js';
import { getOrphans, takeoverOrphan, createPreview, getPreviews, deletePreview, previewUrl, fetchImageUrl, resizeRexGrid } from '../src/api.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

it('only accepts a complete manual handoff preview for the requested process', async () => {
  const preview = { manual: true, pid: 321, cwd: '/proj', processStart: 100, agent: 'future', agentLabel: 'Future',
    sessionId: null, state: 'unknown' };
  vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, [
    preview, ...[{ agent: false }, { pid: 322 }, { sessionId: 'guess' }, { state: 'busy' }, { processStart: 0 }]
      .map(changes => ({ ...preview, ...changes })),
  ])));
  await expect(getOrphans(321)).resolves.toEqual([preview]);
  await expect(getOrphans()).resolves.toEqual([]);
});

it.each([true, false, undefined])('preserves confirmed takeover termination only for true (%s)', async killed => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { session: '$1', killed })));
  await expect(takeoverOrphan({})).resolves.toEqual({ session: '$1', killed: killed === true });
});

it('forwards a cancelled handoff to the pending HTTP request', async () => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  })));
  const request = takeoverOrphan({ pid: 100 }, controller.signal);
  controller.abort();
  await expect(request).rejects.toMatchObject({ name: 'AbortError' });
});

describe('Agent capability catalog', () => {
  it('validates descriptors at the network boundary and deduplicates ids', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { adapters: [
      {
        id: 'claude', label: 'Claude Code', iconId: 'claude',
        capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: true },
      },
      { id: 'bad id', label: 'Bad', capabilities: {} },
      {
        id: 'missing-usage', label: 'Missing usage capability',
        capabilities: { inbox: true, conversation: true, interaction: false },
      },
      {
        id: 'claude', label: 'Latest Claude',
        capabilities: { inbox: true, conversation: false, interaction: false, subscriptionUsage: true },
      },
      {
        id: 'pi', label: 'Pi',
        capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: false },
      },
    ] })));
    await expect(getAgentCatalog()).resolves.toEqual([{
      id: 'pi', label: 'Pi',
      capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: false },
    }]);
  });

  it('keeps only known, unambiguous pane attachments for capability control', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, {
      adapters: [
        { id: 'pi', label: 'Pi', capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: false } },
        { id: 'codex', label: 'Codex', capabilities: {
          inbox: true, conversation: true, conversationActivation: true, conversationRestart: true,
          conversationQueue: true,
          interaction: true, subscriptionUsage: true,
        }, capabilityMetadata: { conversation: { experimental: false } } },
      ],
      runs: [
        { agentId: 'pi', paneId: '%1', runId: 'pi-run', sessionId: 'pi-session' },
        { agentId: 'unknown', paneId: '%2', runId: 'unknown-run' },
        { agentId: 'codex', paneId: '%3', runId: 'codex-a', sessionId: 'thread-a' },
        { agentId: 'codex', paneId: '%3', runId: 'codex-b', sessionId: 'thread-b' },
      ],
      health: [
        { adapterId: 'codex', capability: 'inbox', availability: 'degraded', message: 'reconnecting' },
        { adapterId: 'unknown', capability: 'inbox', availability: 'unavailable' },
        { adapterId: 'pi', capability: 'inbox', availability: 'invalid' },
      ],
    })));

    await expect(getAgentDiscovery()).resolves.toEqual({
      descriptors: [
        { id: 'pi', label: 'Pi', capabilities: { inbox: true, conversation: true, interaction: false, subscriptionUsage: false } },
        { id: 'codex', label: 'Codex', capabilities: {
          inbox: true, conversation: true, conversationActivation: true, conversationRestart: true,
          interaction: true, subscriptionUsage: true,
        }, capabilityMetadata: { conversation: { experimental: false } } },
      ],
      runs: [{ agentId: 'pi', paneId: '%1', runId: 'pi-run', sessionId: 'pi-session' }],
      health: [{
        adapterId: 'codex', capability: 'inbox', availability: 'degraded', message: 'reconnecting',
      }],
    });
  });
});

describe('Agent Inbox read ledger', () => {
  it('keeps the window and its foreground label separate through the inbox decoder', async () => {
    const { inboxRows } = await import('../src/inbox.js');
    const state = { windowName: 'Window 472b6fbe', windowAutoName: 'node', kind: 'working', agent: 'codex' };
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { pane: state })));
    const rows = inboxRows(await getStates(), {}, 0);
    expect(rows[0]).toMatchObject({ windowName: state.windowName, windowAutoName: 'node', agent: 'codex' });
  });
  it('preserves both project ownership identities through the real states decoder and rejects incomplete terminal identity',async()=>{
    const projectAgent={projectId:'p1',roleId:'same-id',projectName:'Same name',roleName:'Same member'};
    const projectTerminal={projectId:'p2',terminalId:'same-id',projectName:'Same name',terminalName:'Same member'};
    const fetch=vi.fn(async()=>jsonRes(200,{
      '%1':{session:'private-a',kind:'error',terminalUnread:true,terminalNotificationId:'n1',projectAgent},
      '%2':{session:'private-t',kind:'done',terminalUnread:true,terminalNotificationId:'n2',projectTerminal},
      '%3':{kind:'working',projectTerminal:{projectId:'p2',terminalId:'missing-labels'}},
    }));vi.stubGlobal('fetch',fetch);
    const states=await getStates(['ordinary'],['p1','p2']);
    expect(fetch).toHaveBeenLastCalledWith('/api/states?sessions=ordinary&projects=p1%2Cp2',expect.anything());
    expect(states['%1']).toMatchObject({projectAgent,terminalNotificationId:'n1'});
    expect(states['%2']).toMatchObject({projectTerminal,terminalUnread:true,terminalNotificationId:'n2'});
    expect(states['%3']).not.toHaveProperty('projectTerminal');
  });
  it('marks bounded canonical terminal notification ids and parses the receipt', async () => {
    const fetch = vi.fn(async () => jsonRes(200, {
      serviceEpoch: 'epoch', revision: 2, markedIds: ['notification-1'], readAt: 2_000,
    }));
    vi.stubGlobal('fetch', fetch);
    await expect(markAgentTerminalNotificationsRead(['notification-1'])).resolves.toEqual({
      markedIds: ['notification-1'], readAt: 2_000,
    });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ notificationIds: ['notification-1'] });
    await expect(markAgentTerminalNotificationsRead([])).rejects.toBeInstanceOf(TypeError);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('Git worktree lookup', () => {
  it('parses the worktree identity from a cwd without retaining client state', async () => {
    const fetch = vi.fn(async () => jsonRes(200, {
      worktree: { path: '/repo/.worktrees/agent-runtime-v1' },
    }));
    vi.stubGlobal('fetch', fetch);

    await expect(gitWorktree('/repo/.worktrees/agent-runtime-v1/web')).resolves.toEqual({
      path: '/repo/.worktrees/agent-runtime-v1',
    });
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/git/worktree?dir=%2Frepo%2F.worktrees%2Fagent-runtime-v1%2Fweb',
    );
  });

  it('treats a null or malformed result as no worktree', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { worktree: { path: null } })));
    await expect(gitWorktree('/repo')).resolves.toBeNull();
  });
});

describe('api request timeout', () => {
  it('aborts getHistory after its timeout and rejects with a non-auth error', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((url, opts) => new Promise((_, reject) => {
      opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));
    const p = getHistory('%1').catch((e) => e); // capture the rejection
    await vi.advanceTimersByTimeAsync(8000);    // fire the abort timer
    const err = await p;
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnauthorizedError);
  });

  it('also times out the pane lookup used during window switching', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, opts) => new Promise((_, reject) => {
      opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));
    const p = getPanes('@1').catch((e) => e);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await p).toBeInstanceOf(Error);
  });

  it('preserves the tmux epoch in an extended layout and accepts older responses', async () => {
    const panes = [{id:'%1',active:true}];
    const windows = [{id:'@1',name:'main',active:true,panes:1}];
    const layout = {panes,windows,epoch:'100:200'};
    const fetch = vi.fn().mockResolvedValueOnce(jsonRes(200,layout))
      .mockResolvedValueOnce(jsonRes(200,{panes,windows})).mockResolvedValueOnce(jsonRes(200,panes));
    vi.stubGlobal('fetch',fetch);
    const read = () => getPanes('@1',{includeWindows:'$0'});
    await expect(read()).resolves.toEqual(layout);
    await expect(read()).resolves.toEqual({panes,windows});
    await expect(read()).resolves.toEqual(panes);
  });

  it('shares concurrent pane lookups for the same window', async () => {
    const resolvers = [];
    const fetch = vi.fn(() => new Promise((resolve) => { resolvers.push(resolve); }));
    vi.stubGlobal('fetch', fetch);
    const first = getPanes('@1');
    const second = getPanes('@1');
    expect(fetch).toHaveBeenCalledOnce();
    resolvers[0](jsonRes(200, [{ id: '%1', active: true }]));
    await expect(Promise.all([first, second])).resolves.toEqual([
      [{ id: '%1', active: true }], [{ id: '%1', active: true }],
    ]);
  });

  it('keeps a polling snapshot separate from an action reading the active pane', async () => {
    const fetch = vi.fn(async () => jsonRes(200, []));
    vi.stubGlobal('fetch', fetch);
    await Promise.all([getPanes('@1'), getPanes('@1', { fresh: true }), getWindows('$0'), getWindows('$0', { fresh: true })]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/panes?window=%401', '/api/panes?window=%401&fresh=1',
      '/api/windows?session=%240', '/api/windows?session=%240&fresh=1',
    ]);
  });

  it('can bypass an older in-flight pane lookup after a pane mutation', async () => {
    const resolvers = [];
    const fetch = vi.fn(() => new Promise((resolve) => { resolvers.push(resolve); }));
    vi.stubGlobal('fetch', fetch);
    const old = getPanes('@1');
    const fresh = getPanes('@1', { fresh: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    resolvers[1](jsonRes(200, [{ id: '%2', active: true }]));
    resolvers[0](jsonRes(200, [{ id: '%1', active: true }]));
    await expect(fresh).resolves.toEqual([{ id: '%2', active: true }]);
    await expect(old).resolves.toEqual([{ id: '%1', active: true }]);
  });

  it('returns the json on a normal response (timeout cleared, no abort)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { ansi: 'x', width: 80, height: 24 })));
    await expect(getHistory('%1')).resolves.toEqual({ ansi: 'x', width: 80, height: 24 });
  });

  it('still maps 401 to UnauthorizedError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(401, { error: 'unauthorized' })));
    await expect(getHistory('%1')).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('a non-2xx error carries the status + server token as structured fields (message stays the token)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(409, {
      error: 'exists', code: 'name_conflict', requestId: 'request-1',
    })));
    const err = await renameSession('$1', 'taken').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(err.serverError).toBe('exists');
    expect(err.code).toBe('name_conflict');
    expect(err.requestId).toBe('request-1');
    expect(err.message).toBe('exists'); // backward-compatible message
  });

  it('a non-2xx with no json body still carries the status (serverError null)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 500, ok: false, json: async () => { throw new Error('no body'); } })));
    const err = await deleteWindow('@1', 'window').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(500);
    expect(err.serverError).toBeNull();
  });

  it('treats a 204 response as an unchanged sentinel (never parses the body)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      status: 204, ok: true, json: async () => { throw new Error('must not parse a 204'); },
    })));
    await expect(getHistory('%1')).resolves.toEqual({ unchanged: true });
  });

  it('passes the last hash as ?since', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { ansi: 'x', width: 80, height: 24, hash: 'h2' }));
    vi.stubGlobal('fetch', fetchMock);
    await getHistory('%1', 100, 'h1');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('since=h1'), expect.any(Object));
  });

  it('createSession POSTs to /api/sessions with the name', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { id: '$7', name: 'new-sess' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createSession('new-sess')).resolves.toEqual({ id: '$7', name: 'new-sess' });
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'new-sess' }),
    }));
  });

  it('createSession uses the existing request for Rex and omits the explicit default backend', async () => {
    const created = { id: 'rex:s:fixture', name: 'new-sess', backend: 'rex', binding: 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f' };
    const fetchMock = vi.fn(async () => jsonRes(201, created));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createSession('new-sess', '/home/u/proj', 'echo hi', 'rex')).resolves.toEqual(created);
    expect(fetchMock).toHaveBeenLastCalledWith('/api/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'new-sess', cwd: '/home/u/proj', cmd: 'echo hi', backend: 'rex' }),
    }));
    await createSession('new-sess', undefined, undefined, 'tmux');
    expect(fetchMock).toHaveBeenLastCalledWith('/api/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'new-sess' }),
    }));
  });

  it('retains native Rex window labels and keeps missing labels unset for presentation', async () => {
    const session = 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const id = 'rex:w:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
    const name = 'Window 472b6fbe';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonRes(200, [{ id, name, autoName: 'zsh', panes: 1 }]))
      .mockResolvedValueOnce(jsonRes(200, [{ id, panes: 1 }]));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getWindows(session)).resolves.toEqual([{ id, name, autoName: 'zsh', panes: 1 }]);
    await expect(getWindows(session)).resolves.toEqual([{ id, name: '', panes: 1 }]);
    expect(fetchMock).toHaveBeenLastCalledWith(`/api/windows?session=${encodeURIComponent(session)}`, expect.any(Object));
  });

  it('carries the actual cell adjustment from the panes API into the shared resize endpoint', async () => {
    const suffix = 'fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
    const window = `rex:w:${suffix}`;
    const pane = `rex:p:${suffix}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`;
    const id = 'split:0cb0234e-28b5-4db3-90c8-87209d4e8760';
    const plan = {
      dividers: [{ id, ratio: .5, expectedRatio: .5625 }],
      layout: [{ id, signature: 'a'.repeat(64), ratio: .5625 }],
      sizes: [{ block: 'block:975efde3-0fa4-45df-bea1-364dc6d4b0e0', axis: 'width', size: 80, expectedSize: 90 }],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonRes(200, [{ id: pane, width: 80, height: 24, splitRatios: {
        width: { id, ratio: .5, beforeRatio: .5 }, height: { id, ratio: 1, beforeRatio: .5 },
      } }]))
      .mockResolvedValueOnce(jsonRes(200, plan));
    vi.stubGlobal('fetch', fetchMock);
    const [target] = await getPanes(window);
    expect(target.splitRatios).toEqual({ width: { id, ratio: .5, beforeRatio: .5 } });
    expect(target.width).toBe(80);
    const grid = { axis: 'width', id: target.splitRatios.width.id, delta: 10 };
    await expect(resizeRexGrid(pane, grid)).resolves.toEqual(plan);
    expect(fetchMock).toHaveBeenLastCalledWith('/api/resize', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ pane, grid }),
    }));
  });

  it('parses a Rex size owner when its client label is unavailable', async () => {
    const suffix = 'fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
    const window = `rex:w:${suffix}`;
    const pane = `rex:p:${suffix}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`;
    const id = 'split:0cb0234e-28b5-4db3-90c8-87209d4e8760';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes(200, [{ id: pane, splitSizeOwner: { dividerIds: [id] } }])));
    await expect(getPanes(window)).resolves.toEqual([{ id: pane, splitSizeOwner: { dividerIds: [id] } }]);
  });

  const expected = { id: '$0', name: 'work', epoch: '1:2' };
  it('createWindow POSTs to /api/windows with session + pane + name', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { id: '@9' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createWindow(expected, '%1', 'build-1')).resolves.toEqual({ id: '@9' });
    expect(fetchMock).toHaveBeenCalledWith('/api/windows', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ session: '$0', expected, pane: '%1', name: 'build-1' }),
    }));
  });

  it('createWindow drops name from the body when it is undefined (auto-name)', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { id: '@9' }));
    vi.stubGlobal('fetch', fetchMock);
    await createWindow(expected, '%1', undefined);
    expect(fetchMock).toHaveBeenCalledWith('/api/windows', expect.objectContaining({
      body: JSON.stringify({ session: '$0', expected, pane: '%1' }), // JSON.stringify omits undefined
    }));
  });

  it('createSession includes cwd in the body only when given', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { id: '$8', name: 'web' }));
    vi.stubGlobal('fetch', fetchMock);
    await createSession('web', '/home/u/proj');
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'web', cwd: '/home/u/proj' }),
    }));
    vi.unstubAllGlobals();
    const fetchMock2 = vi.fn(async () => jsonRes(201, { id: '$9', name: 'web' }));
    vi.stubGlobal('fetch', fetchMock2);
    await createSession('web');
    expect(fetchMock2).toHaveBeenCalledWith('/api/sessions', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'web' }),
    }));
  });

  it('createWindow includes cwd in the body only when given', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { id: '@10' }));
    vi.stubGlobal('fetch', fetchMock);
    await createWindow(expected, '%1', 'build', '/home/u/sub');
    expect(fetchMock).toHaveBeenCalledWith('/api/windows', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ session: '$0', expected, pane: '%1', name: 'build', cwd: '/home/u/sub' }),
    }));
    vi.unstubAllGlobals();
    const fetchMock2 = vi.fn(async () => jsonRes(201, { id: '@11' }));
    vi.stubGlobal('fetch', fetchMock2);
    await createWindow(expected, '%1', 'build');
    expect(fetchMock2).toHaveBeenCalledWith('/api/windows', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ session: '$0', expected, pane: '%1', name: 'build' }),
    }));
  });

  it('createDir posts dir and name', async () => {
    const fetchMock = vi.fn(async () => jsonRes(201, { path: '/home/u/proj/new' }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await createDir('/home/u/proj', 'new');
    expect(fetchMock).toHaveBeenCalledWith('/api/dir', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ dir: '/home/u/proj', name: 'new' }),
    }));
    expect(res.path).toBe('/home/u/proj/new');
  });

  it('sendInput POSTs pane plus hex bytes', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendInput('%1', '611b5b41')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/input', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ pane: '%1', hex: '611b5b41' }),
    }));
  });

  it('carries the original tmux identity through rename and deletion', async () => {
    const session = { id: '$0', name: 'main', epoch: '10:20', logicalId: 'logical' };
    const fetchMock = vi.fn(async () => jsonRes(200, [session]));
    vi.stubGlobal('fetch', fetchMock);
    const [expected] = await getSessions();
    await renameSession('$0', 'prod', expected);
    await deleteSession('$0', expected);
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ id: '$0', name: 'prod', expected: session }),
    }));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions?session=%240', expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ expected: session }),
    }));
  });

  it('renameSession PATCHes /api/sessions with id + name', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { id: '$0', name: 'prod' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(renameSession('$0', 'prod')).resolves.toEqual({ id: '$0', name: 'prod' });
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ id: '$0', name: 'prod' }),
    }));
  });

  it('renameWindow PATCHes /api/windows with id + name', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { id: '@1', name: 'build' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(renameWindow('@1', 'build')).resolves.toEqual({ id: '@1', name: 'build' });
    expect(fetchMock).toHaveBeenCalledWith('/api/windows', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ id: '@1', name: 'build' }),
    }));
  });

  it('swapWindows sends the expected tmux owner and preserves the Rex request', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const expected = { id: '$1', name: 'work', epoch: '1:101' };
    await expect(swapWindows('@1', '@2', expected)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/windows/swap', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ a: '@1', b: '@2', expected }),
    }));
    await swapWindows('rex:w:2', 'rex:w:1', { id: 'rex:s:1', name: 'rex:work', backend: 'rex' });
    expect(fetchMock).toHaveBeenLastCalledWith('/api/windows/swap', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ a: 'rex:w:2', b: 'rex:w:1' }),
    }));
  });

  it('deleteWindow DELETEs /api/windows with the id in the query (204 → unchanged sentinel)', async () => {
    const fetchMock = vi.fn(async () => ({ status: 204, ok: true, json: async () => { throw new Error('no body'); } }));
    vi.stubGlobal('fetch', fetchMock);
    const expected = { id: '$1', name: 'work', epoch: '1:101' };
    await expect(deleteWindow('@2', 'session', expected)).resolves.toEqual({ unchanged: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/windows?window=%402&scope=session', expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({expected}),
    }));
  });
});

describe('docs api', () => {
  it('fetchDoc requests /api/file with an encoded path', async () => {
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ name: 'a.md', type: 'markdown', content: '# x' }) }));
    const out = await fetchDoc('/home/u/a b.md');
    expect(global.fetch).toHaveBeenCalledWith('/api/file?path=%2Fhome%2Fu%2Fa%20b.md', expect.any(Object));
    expect(out).toEqual({ name: 'a.md', type: 'markdown', content: '# x' });
  });
  it('fetchDir omits the query when path is falsy', async () => {
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ entries: [] }) }));
    await fetchDir();
    expect(global.fetch).toHaveBeenCalledWith('/api/dir', expect.any(Object));
  });
  it('fetchDir adds an encoded path when given', async () => {
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ entries: [] }) }));
    await fetchDir('/home/u');
    expect(global.fetch).toHaveBeenCalledWith('/api/dir?path=%2Fhome%2Fu', expect.any(Object));
  });
});

describe('asr api', () => {
  it('createAsrSession accepts the selected Tencent streaming protocol', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, {
      provider: 'tencent', protocol: 'tencent-asr-v2', url: 'wss://asr.cloud.tencent.com/asr/v2/1',
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createAsrSession('high')).resolves.toEqual({
      provider: 'tencent', protocol: 'tencent-asr-v2', url: 'wss://asr.cloud.tencent.com/asr/v2/1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/asr/session?fillerFilter=high', expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('signAsr GETs /api/asr/sign and returns {url, appId}', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ url: 'wss://x/v2/iat?a=1', appId: 'A1' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await signAsr();
    expect(fetchMock).toHaveBeenCalledWith('/api/asr/sign', expect.objectContaining({ cache: 'no-store' }));
    expect(out).toEqual({ url: 'wss://x/v2/iat?a=1', appId: 'A1' });
  });

  it('recognizeSentence POSTs raw PCM without replacing its content type with JSON', async () => {
    const fetchMock = vi.fn(async () => jsonRes(200, { text: '整句话' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(recognizeSentence(Uint8Array.from([0, 1, 2]), 'low')).resolves.toBe('整句话');
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/asr/sentence?fillerFilter=low');
    expect(init).toMatchObject({ method: 'POST' });
    expect(init.headers['Content-Type']).toBe('application/octet-stream');
    expect([...new Uint8Array(init.body)]).toEqual([0, 1, 2]);
  });

  it.each(['', '  \n\t'])('recognizeSentence rejects an empty result (%j) with a stable code', async (text) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { text })));
    await expect(recognizeSentence(Uint8Array.from([0, 1, 2])))
      .rejects.toMatchObject({ code: 'speech_not_recognized' });
  });

  it('rejects a malformed ASR signature at the API boundary', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { url: 'wss://iat.example.test' })));

    await expect(signAsr()).rejects.toThrow('ASR sign returned an invalid response');
  });
});

describe('previews api', () => {
  it('previewUrl builds a static token-carrying path for a static entry', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'tok123' });
    expect(previewUrl({ name: 'main-build-3', url: '/preview/main-build-3/preview-only/' }))
      .toBe('/preview/main-build-3/preview-only/');
    expect(previewUrl({ name: 'main-build-3', kind: 'static' })).toBeNull();
  });
  it('createPreview POSTs {name,dir} for a static start', async () => {
    const fetch = vi.fn(async () => jsonRes(200, { name: 'foo', kind: 'static', url: '/preview/foo/preview-only/', expiresAt: 9 }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('localStorage', { getItem: () => 't' });
    await expect(createPreview('foo', { dir: '/home/u/site' })).resolves.toMatchObject({ name: 'foo' });
    const [, opts] = fetch.mock.calls[0];
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ name: 'foo', dir: '/home/u/site' });
  });
  it('getPreviews GETs the list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(200, { previews: [] })));
    vi.stubGlobal('localStorage', { getItem: () => 't' });
    await expect(getPreviews()).resolves.toEqual({ previews: [] });
  });
  it('deletePreview DELETEs by name (encoded)', async () => {
    const fetch = vi.fn(async () => jsonRes(204));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('localStorage', { getItem: () => 't' });
    await deletePreview('a b');
    expect(fetch.mock.calls[0][0]).toBe('/api/previews/a%20b');
    expect(fetch.mock.calls[0][1].method).toBe('DELETE');
  });
});

describe('fetchImageUrl', () => {
  it('GETs /api/download as a blob (Bearer) and resolves { url, mtimeMs } from X-Mtime', async () => {
    let inst;
    vi.stubGlobal('localStorage', { getItem: () => 'tok' });
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:img'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('XMLHttpRequest', vi.fn(function XHR() {
      inst = this;
      this.open = vi.fn(); this.setRequestHeader = vi.fn();
      this.getResponseHeader = vi.fn((h) => (h === 'X-Mtime' ? '1717' : null));
      this.send = vi.fn(() => { this.status = 200; this.response = new Blob(['x'], { type: 'image/png' }); this.onload(); });
    }));
    const res = await fetchImageUrl('/home/u/pics/a.png');
    expect(res).toEqual({ url: 'blob:img', mtimeMs: 1717 });
    expect(inst.open).toHaveBeenCalledWith('GET', '/api/download?path=%2Fhome%2Fu%2Fpics%2Fa.png');
    expect(inst.setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer tok');
    expect(inst.responseType).toBe('blob');
  });
  it('conditional: passes &mtime= and resolves { notModified } on 304 (no object URL created)', async () => {
    let inst;
    const createObjectURL = vi.fn(() => 'blob:should-not-be-used');
    vi.stubGlobal('localStorage', { getItem: () => 'tok' });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
    vi.stubGlobal('XMLHttpRequest', vi.fn(function XHR() {
      inst = this;
      this.open = vi.fn(); this.setRequestHeader = vi.fn(); this.getResponseHeader = vi.fn();
      this.send = vi.fn(() => { this.status = 304; this.onload(); });
    }));
    const res = await fetchImageUrl('/home/u/pics/a.png', 1717);
    expect(res).toEqual({ notModified: true });
    expect(inst.open).toHaveBeenCalledWith('GET', '/api/download?path=%2Fhome%2Fu%2Fpics%2Fa.png&mtime=1717');
    expect(createObjectURL).not.toHaveBeenCalled();
  });
  it('rejects with UnauthorizedError on 401', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '' });
    vi.stubGlobal('URL', { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() });
    vi.stubGlobal('XMLHttpRequest', vi.fn(function XHR() {
      this.open = vi.fn(); this.setRequestHeader = vi.fn();
      this.send = vi.fn(() => { this.status = 401; this.onload(); });
    }));
    await expect(fetchImageUrl('/home/u/a.png')).rejects.toBeInstanceOf(UnauthorizedError);
  });
});
