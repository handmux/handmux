import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCheckpointer, createGracefulShutdown, createWorkspaceBackground } from '../src/workspace/checkpointer.js';

const oldEnvironment = { id: 'env-old', bootIdentity: 'boot-old', tmuxServerId: 'tmux-old' };
const newEnvironment = { id: 'env-new', bootIdentity: 'boot-new', tmuxServerId: 'tmux-new' };

function snapshot(environment, capturedAt = '2026-07-20T10:00:00.000Z', empty = false) {
  if (empty) return {
    schemaVersion: 1, capturedAt, environment, tmuxVersion: '3.6a', active: null, sessions: [], windows: [],
  };
  return {
    schemaVersion: 1,
    capturedAt,
    environment,
    tmuxVersion: '3.6a',
    active: { sessionId: 's-a', windowId: 'w-a', paneId: 'p-a' },
    sessions: [{ id: 's-a', runtimeId: '$1', name: 'dev', windowLinks: [{ windowId: 'w-a', index: 0 }], activeWindowId: 'w-a' }],
    windows: [{ id: 'w-a', runtimeId: '@1', name: 'main', index: 0, layout: 'layout', activePaneId: 'p-a', panes: [{ id: 'p-a', runtimeId: '%1', index: 0, cwd: '/work', agent: null }] }],
  };
}

function deps(overrides = {}) {
  const release = vi.fn(async () => {});
  return {
    store: {
      readLive: vi.fn(async () => ({ status: 'empty' })),
      writeLive: vi.fn(async () => {}),
      archiveEnvironment: vi.fn(async () => ({ status: 'ok' })),
    },
    capture: vi.fn(async (environment) => ({ status: 'ok', snapshot: snapshot(environment) })),
    observeEnvironment: vi.fn(async () => newEnvironment),
    lock: { tryAcquire: vi.fn(async () => ({ owner: {}, release })) },
    now: () => Date.parse('2026-07-20T12:00:00.000Z'),
    setInterval: vi.fn(() => ({ kind: 'interval' })),
    clearInterval: vi.fn(),
    setTimeout: vi.fn(() => ({ kind: 'timeout' })),
    clearTimeout: vi.fn(),
    ...overrides,
  };
}

describe('workspace checkpointer', () => {
  it.each([
    ['disconnected', {}, true],
    ['rejected', { throws: true }, true],
    ['unreadable socket directory', { unreadable: true }, true],
    ['unreadable socket directory after a restart', { unreadable: true, tmuxServerId: 'replacement' }, false],
    ['unmanaged', { managed: false }, false],
    ['no thread', { managed: true }, false],
    ['socket gone', { missing: true }, false],
    ['different logical pane', { id: 'p-b' }, false],
    ['different runtime pane', { runtimeId: '%2' }, false],
    ['different tmux server', { tmuxServerId: 'replacement' }, false],
    ['different boot', { bootIdentity: 'replacement' }, false],
    ['different agent', { agentId: 'claude' }, false],
  ])('scopes the last confirmed Codex recovery binding when %s', async (_, scenario, keep) => {
    const old = snapshot(newEnvironment);
    const agent = { id: scenario.agentId ?? 'codex', sessionId: '10000000-0000-4000-8000-000000000002', transcriptPath: '/saved.jsonl' };
    old.windows[0].panes[0].agent = agent;
    const env = { ...newEnvironment, tmuxServerId: scenario.tmuxServerId ?? newEnvironment.tmuxServerId,
      bootIdentity: scenario.bootIdentity ?? newEnvironment.bootIdentity };
    const current = snapshot(env);
    const pane = current.windows[0].panes[0];
    pane.id = current.active.paneId = current.windows[0].activePaneId = scenario.id ?? pane.id;
    pane.runtimeId = scenario.runtimeId ?? pane.runtimeId;
    pane.cwd = '/changed';
    const store = { readLive: async () => ({ status: 'ok', value: old }),
      writeLive: vi.fn(), archiveEnvironment: async () => ({ status: 'ok' }) };
    const background = createWorkspaceBackground({
      store, lock: deps().lock, stateFile: '/dev/null',
      observeEnvironment: async () => ({ status: 'present', ...env }),
      tmux: { captureTopology: async () => current },
      getCodexApp: () => ({
        managedTmuxCandidates: () => {
          if (scenario.unreadable) throw new Error('EACCES');
          return new Set(scenario.missing ? [] : [pane.runtimeId]);
        },
        discover: async () => {
          if (scenario.unreadable) return { managed: false };
          if (scenario.throws) throw new Error('disconnected');
          return { managed: scenario.managed ?? null, threadId: null };
        },
      }),
    });
    expect((await background.reconcile('timer')).status).toBe('written');
    expect(store.writeLive.mock.calls[0][0].windows[0].panes[0]).toMatchObject({
      cwd: '/changed', agent: keep ? agent : null,
    });
    expect(background.health().status).toBe('ready');
  });

  it('starts with an immediate reconcile and a 60 second interval', async () => {
    const d = deps({ capture: vi.fn(async () => ({ status: 'unknown' })) });
    const checkpointer = createCheckpointer(d);

    await checkpointer.start();

    expect(d.setInterval).toHaveBeenCalledWith(expect.any(Function), 60_000);
    expect(d.capture).toHaveBeenCalledOnce();
  });

  it('debounces mutation and hook events for 2 seconds', () => {
    const d = deps();
    const checkpointer = createCheckpointer(d);

    checkpointer.requestReconcile();
    checkpointer.requestReconcile();

    expect(d.clearTimeout).toHaveBeenCalledTimes(2);
    expect(d.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 2_000);
  });

  describe('pending changes during capture', () => {
    afterEach(() => vi.useRealTimers());

    function setup() {
      vi.useFakeTimers();
      const d = deps({ setTimeout, clearTimeout });
      return { d, checkpointer: createCheckpointer(d) };
    }

    it('captures the latest change once after a slow save even when the debounce has expired', async () => {
      const { d, checkpointer } = setup();
      d.observeEnvironment.mockResolvedValueOnce(oldEnvironment);
      let finish;
      d.capture.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const saving = checkpointer.reconcile();
      await vi.advanceTimersByTimeAsync(0);
      checkpointer.requestReconcile();
      checkpointer.requestReconcile();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(d.capture).toHaveBeenCalledOnce();
      finish({ status: 'ok', snapshot: snapshot(oldEnvironment) });
      await saving;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(d.store.writeLive.mock.calls.map(([value]) => value.environment)).toEqual([oldEnvironment, newEnvironment]);
    });

    it('keeps the newer debounce when another change arrives during the periodic save', async () => {
      const { d, checkpointer } = setup();
      checkpointer.requestReconcile();
      const saving = checkpointer.reconcile();
      checkpointer.requestReconcile();
      await saving;
      await vi.advanceTimersByTimeAsync(1_999);
      expect(d.capture).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(d.capture).toHaveBeenCalledTimes(2);
    });

    it('consumes a waiting change when a periodic save already captured it', async () => {
      const { d, checkpointer } = setup();
      checkpointer.requestReconcile();
      await checkpointer.reconcile();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(d.capture).toHaveBeenCalledOnce();
    });

    it.each(['locked', 'failed', 'changed-during-capture'])('keeps a waiting change after a %s save', async status => {
      const { d, checkpointer } = setup();
      if (status === 'locked') d.lock.tryAcquire.mockResolvedValueOnce(null);
      else if (status === 'failed') d.capture.mockRejectedValueOnce(new Error('read failed'));
      else d.capture.mockResolvedValueOnce({ status });
      checkpointer.requestReconcile();
      await checkpointer.reconcile().catch(() => {});
      await vi.advanceTimersByTimeAsync(4_000);
      expect(d.store.writeLive).toHaveBeenCalledOnce();
      expect(d.lock.tryAcquire).toHaveBeenCalledTimes(2);
    });

    it.each(['confirmed-empty', 'shutdown'])('lets %s cover expired changes without a third capture', async cause => {
      const { d, checkpointer } = setup();
      let finish;
      d.capture.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const saving = checkpointer.reconcile();
      await vi.advanceTimersByTimeAsync(0);
      checkpointer.requestReconcile();
      await vi.advanceTimersByTimeAsync(2_000);
      const confirmation = cause === 'shutdown' ? checkpointer.stop() : checkpointer.confirmEmpty();
      finish({ status: 'unknown' });
      await Promise.all([saving, confirmation]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(d.lock.tryAcquire.mock.calls.map(([args]) => args.operationId)).toEqual(['checkpointer:timer', `checkpointer:${cause}`]);
    });
  });

  it('queues confirmed-empty behind a running reconcile and resolves only after the confirmation run', async () => {
    let finishTimer;
    let finishConfirmation;
    const timerCapture = new Promise((resolve) => { finishTimer = resolve; });
    const confirmationCapture = new Promise((resolve) => { finishConfirmation = resolve; });
    const emptyEnvironment = { id: 'env-empty', bootIdentity: 'boot-new', tmuxServerId: null };
    const empty = snapshot(emptyEnvironment, '2026-07-20T12:00:00.000Z', true);
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'empty' })),
        writeLive: vi.fn(async () => {}),
        archiveEnvironment: vi.fn(),
      },
      observeEnvironment: vi.fn()
        .mockResolvedValueOnce({ ...newEnvironment, status: 'present' })
        .mockResolvedValueOnce({ ...emptyEnvironment, status: 'absent' }),
      capture: vi.fn()
        .mockImplementationOnce(() => timerCapture)
        .mockImplementationOnce(() => confirmationCapture),
    });
    const checkpointer = createCheckpointer(d);
    const timerRun = checkpointer.reconcile('timer');
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));

    let confirmationSettled = false;
    const confirmation = checkpointer.confirmEmpty().finally(() => { confirmationSettled = true; });
    finishTimer({ status: 'unknown' });
    await timerRun;
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(2));
    expect(confirmationSettled).toBe(false);
    finishConfirmation({ status: 'empty', snapshot: empty });

    await expect(confirmation).resolves.toMatchObject({ status: 'written' });
    expect(d.store.writeLive).toHaveBeenCalledWith(empty);
  });

  it('queues a new confirmed-empty behind an already running confirmed-empty', async () => {
    let finishFirst;
    let finishSecond;
    const firstCapture = new Promise((resolve) => { finishFirst = resolve; });
    const secondCapture = new Promise((resolve) => { finishSecond = resolve; });
    const emptyEnvironment = { id: 'env-empty', bootIdentity: 'boot-new', tmuxServerId: null };
    const empty = snapshot(emptyEnvironment, '2026-07-20T12:00:00.000Z', true);
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'empty' })),
        writeLive: vi.fn(async () => {}),
        archiveEnvironment: vi.fn(),
      },
      observeEnvironment: vi.fn(async () => ({ ...emptyEnvironment, status: 'absent' })),
      capture: vi.fn()
        .mockImplementationOnce(() => firstCapture)
        .mockImplementationOnce(() => secondCapture),
    });
    const checkpointer = createCheckpointer(d);
    const first = checkpointer.confirmEmpty();
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));

    let secondSettled = false;
    const second = checkpointer.confirmEmpty().finally(() => { secondSettled = true; });
    finishFirst({ status: 'empty', snapshot: empty });
    await first;
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(2));
    expect(secondSettled).toBe(false);
    finishSecond({ status: 'empty', snapshot: empty });

    await expect(second).resolves.toMatchObject({ status: 'written' });
    expect(d.store.writeLive).toHaveBeenCalledTimes(2);
  });

  it('stop blocks retries, event timers, and confirmations while the final reconcile settles', async () => {
    let finishCapture;
    const capture = new Promise((resolve) => { finishCapture = resolve; });
    const d = deps({ capture: vi.fn(() => capture) });
    const checkpointer = createCheckpointer(d);

    const stopping = checkpointer.stop();
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledOnce());
    checkpointer.requestReconcile();
    await expect(checkpointer.confirmEmpty()).resolves.toEqual({ status: 'stopped' });
    finishCapture({ status: 'changed-during-capture' });
    await stopping;
    checkpointer.requestReconcile();
    await expect(checkpointer.confirmEmpty()).resolves.toEqual({ status: 'stopped' });

    expect(d.setTimeout).not.toHaveBeenCalled();
    expect(d.capture).toHaveBeenCalledOnce();
  });

  it('does zero writes when the canonical fingerprint is unchanged', async () => {
    const before = snapshot(newEnvironment, '2026-07-20T10:00:00.000Z');
    const after = snapshot(newEnvironment, '2026-07-20T12:00:00.000Z');
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: before })),
        writeLive: vi.fn(),
        archiveEnvironment: vi.fn(),
      },
      capture: vi.fn(async () => ({ status: 'ok', snapshot: after })),
    });

    await createCheckpointer(d).reconcile('timer');

    expect(d.store.writeLive).not.toHaveBeenCalled();
    expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
  });

  it('projects a present observation before capture so status never changes the persisted fingerprint', async () => {
    let live = { status: 'empty' };
    const store = {
      readLive: vi.fn(async () => live),
      writeLive: vi.fn(async (value) => { live = { status: 'ok', value }; }),
      archiveEnvironment: vi.fn(),
    };
    const capture = vi.fn(async (environment) => ({ status: 'ok', snapshot: snapshot(environment) }));
    const d = deps({
      store,
      capture,
      observeEnvironment: vi.fn(async () => ({ ...newEnvironment, status: 'present' })),
    });
    const checkpointer = createCheckpointer(d);

    await checkpointer.reconcile('timer');
    await checkpointer.reconcile('timer');

    expect(capture).toHaveBeenNthCalledWith(1, newEnvironment, undefined);
    expect(capture).toHaveBeenNthCalledWith(2, newEnvironment, live.value);
    expect(store.writeLive).toHaveBeenCalledTimes(1);
    expect(live.value.environment).toEqual(newEnvironment);
    expect(live.value.environment).not.toHaveProperty('status');
  });

  it('never overwrites live state when environment observation or capture is unknown', async () => {
    const live = snapshot(oldEnvironment);
    for (const failed of ['observe', 'capture']) {
      const d = deps({
        store: {
          readLive: vi.fn(async () => ({ status: 'ok', value: live })),
          writeLive: vi.fn(),
          archiveEnvironment: vi.fn(),
        },
        observeEnvironment: vi.fn(async () => failed === 'observe' ? { status: 'unknown' } : oldEnvironment),
        capture: vi.fn(async () => ({ status: failed === 'capture' ? 'unknown' : 'ok', snapshot: live })),
      });
      await createCheckpointer(d).reconcile('timer');
      expect(d.store.writeLive).not.toHaveBeenCalled();
      expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
    }
  });

  it.each(['missing', 'empty'])('stays ready without a tmux server when live state is %s', async (state) => {
    const environment = { id: 'env-empty', bootIdentity: oldEnvironment.bootIdentity, tmuxServerId: null };
    const d = deps({ observeEnvironment: vi.fn(async () => ({ ...environment, status: 'absent' })) });
    if (state === 'empty') {
      d.store.readLive.mockResolvedValue({ status: 'ok', value: snapshot(environment, undefined, true) });
    }
    const checkpointer = createCheckpointer(d);

    await checkpointer.start();
    expect(checkpointer.health()).toEqual({ status: 'ready', detail: null });
    await checkpointer.reconcile('timer');
    expect(checkpointer.health()).toEqual({ status: 'ready', detail: null });
    expect(d.capture).not.toHaveBeenCalled();
    expect(d.store.writeLive).not.toHaveBeenCalled();
    expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
  });

  it('writes explicit empty only when a handmux deletion confirms tmux is empty', async () => {
    const emptyEnvironment = { id: 'env-empty', bootIdentity: oldEnvironment.bootIdentity, tmuxServerId: null };
    const empty = snapshot(emptyEnvironment, '2026-07-20T12:00:00.000Z', true);
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        writeLive: vi.fn(async () => {}),
        archiveEnvironment: vi.fn(),
      },
      observeEnvironment: vi.fn(async () => ({ ...emptyEnvironment, status: 'absent' })),
      capture: vi.fn(async () => ({ status: 'empty', snapshot: empty })),
    });

    await createCheckpointer(d).confirmEmpty();

    expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
    expect(d.store.writeLive).toHaveBeenCalledWith(empty);
  });

  it('archives old live state when its tmux server disappears on the same boot', async () => {
    const emptyEnvironment = { id: 'env-empty', bootIdentity: oldEnvironment.bootIdentity, tmuxServerId: null };
    const empty = snapshot(emptyEnvironment, '2026-07-20T12:00:00.000Z', true);
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        archiveEnvironment: vi.fn(async () => ({ status: 'ok' })),
        writeLive: vi.fn(async () => {}),
      },
      observeEnvironment: vi.fn(async () => ({ ...emptyEnvironment, status: 'absent' })),
      capture: vi.fn(async () => ({ status: 'empty', snapshot: empty })),
    });

    await expect(createCheckpointer(d).reconcile('start')).resolves.toMatchObject({ status: 'written', snapshot: empty });

    expect(d.store.archiveEnvironment).toHaveBeenCalledWith({
      endedReason: 'tmux-changed',
      detectedAt: '2026-07-20T12:00:00.000Z',
    });
    expect(d.store.writeLive).toHaveBeenCalledWith(empty);
  });

  it('archives the old live state when a boot change finds no tmux server yet', async () => {
    const emptyEnvironment = { id: 'env-new-empty', bootIdentity: newEnvironment.bootIdentity, tmuxServerId: null };
    const empty = snapshot(emptyEnvironment, '2026-07-20T12:00:00.000Z', true);
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        archiveEnvironment: vi.fn(async () => ({ status: 'ok' })),
        writeLive: vi.fn(async () => {}),
      },
      observeEnvironment: vi.fn(async () => ({ ...emptyEnvironment, status: 'absent' })),
      capture: vi.fn(async () => ({ status: 'empty', snapshot: empty })),
    });

    await expect(createCheckpointer(d).reconcile('timer')).resolves.toMatchObject({ status: 'written', snapshot: empty });

    expect(d.store.archiveEnvironment).toHaveBeenCalledWith({
      endedReason: 'boot-changed',
      detectedAt: '2026-07-20T12:00:00.000Z',
    });
    expect(d.store.writeLive).toHaveBeenCalledWith(empty);
  });

  it('archives the old environment successfully before initializing the new live state', async () => {
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        archiveEnvironment: vi.fn(async () => ({ status: 'ok' })),
        writeLive: vi.fn(async () => {}),
      },
    });

    await createCheckpointer(d).reconcile('timer');

    expect(d.store.archiveEnvironment).toHaveBeenCalledWith({
      endedReason: 'boot-changed',
      detectedAt: '2026-07-20T12:00:00.000Z',
    });
    expect(d.capture.mock.invocationCallOrder[0]).toBeLessThan(d.store.archiveEnvironment.mock.invocationCallOrder[0]);
    expect(d.store.archiveEnvironment.mock.invocationCallOrder[0]).toBeLessThan(d.store.writeLive.mock.invocationCallOrder[0]);
    expect(d.store.writeLive).toHaveBeenCalledWith(expect.objectContaining({ environment: newEnvironment }));
  });

  it.each(['unknown', 'changed-during-capture'])('does not archive a replaced environment when new capture is %s', async (status) => {
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        archiveEnvironment: vi.fn(),
        writeLive: vi.fn(),
      },
      observeEnvironment: vi.fn(async () => ({ ...newEnvironment, status: 'present' })),
      capture: vi.fn(async () => ({ status })),
    });

    await createCheckpointer(d).reconcile('timer');

    expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
    expect(d.store.writeLive).not.toHaveBeenCalled();
  });

  it('keeps old live untouched if archiving the replaced environment fails', async () => {
    const archiveError = new Error('disk full');
    const d = deps({
      store: {
        readLive: vi.fn(async () => ({ status: 'ok', value: snapshot(oldEnvironment) })),
        archiveEnvironment: vi.fn(async () => { throw archiveError; }),
        writeLive: vi.fn(),
      },
    });

    await expect(createCheckpointer(d).reconcile('timer')).rejects.toThrow('disk full');
    expect(d.store.writeLive).not.toHaveBeenCalled();
  });

  it('skips immediately when restore owns the writer lock', async () => {
    const d = deps({ lock: { tryAcquire: vi.fn(async () => null) } });
    const checkpointer = createCheckpointer(d);

    await expect(checkpointer.reconcile('timer')).resolves.toEqual({ status: 'locked', owner: null });
    expect(d.observeEnvironment).not.toHaveBeenCalled();
    expect(d.capture).not.toHaveBeenCalled();
  });

  it('names who holds the writer lock, and for how long, while it cannot reconcile', async () => {
    let clock = Date.parse('2026-07-20T12:00:00.000Z');
    const d = deps({
      now: () => clock,
      lock: {
        tryAcquire: vi.fn(async () => null),
        readOwner: vi.fn(async () => ({ operationId: 'restore-abc', pid: 123 })),
      },
    });
    const checkpointer = createCheckpointer(d);

    await checkpointer.reconcile('timer');
    const since = checkpointer.blocked();
    expect(since).toEqual({ since: clock, owner: 'restore-abc (pid 123)' });
    // Ready, because a restore is allowed to hold this lock — but the detail says who and how long, which is
    // what makes a lock that never clears diagnosable from the outside.
    expect(checkpointer.health()).toEqual({
      status: 'ready',
      detail: 'workspace-writer-locked: restore-abc (pid 123) for 0s',
    });

    clock += 42_000;
    await checkpointer.reconcile('timer');
    expect(checkpointer.blocked()).toEqual({ since: since.since, owner: 'restore-abc (pid 123)' });
    expect(checkpointer.health().detail).toBe('workspace-writer-locked: restore-abc (pid 123) for 42s');
  });

  it('forgets the blocked writer as soon as reconciliation can run again', async () => {
    const release = vi.fn(async () => {});
    const d = deps({
      lock: {
        tryAcquire: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue({ owner: {}, release }),
      },
    });
    const checkpointer = createCheckpointer(d);

    await checkpointer.reconcile('timer');
    expect(checkpointer.blocked()).not.toBeNull();

    await checkpointer.reconcile('timer');
    expect(checkpointer.blocked()).toBeNull();
    expect(checkpointer.health()).toEqual({ status: 'ready', detail: null });
  });

  it('reports the latest reconciliation result as a stable health state', async () => {
    const healthy = createCheckpointer(deps());
    expect(healthy.health()).toEqual({
      status: 'starting', detail: 'workspace-reconcile-starting',
    });
    await healthy.reconcile('start');
    expect(healthy.health()).toEqual({ status: 'ready', detail: null });

    const unknown = createCheckpointer(deps({
      capture: vi.fn(async () => ({ status: 'unknown' })),
    }));
    await unknown.reconcile('start');
    expect(unknown.health()).toEqual({ status: 'degraded', detail: 'workspace-unknown' });

    const failed = createCheckpointer(deps({
      observeEnvironment: vi.fn(async () => { throw new Error('tmux unavailable'); }),
    }));
    await expect(failed.reconcile('start')).rejects.toThrow('tmux unavailable');
    expect(failed.health()).toEqual({ status: 'degraded', detail: 'workspace-reconcile-failed' });
  });
});

describe('workspace graceful shutdown', () => {
  it('runs events, workspace, browser and HTTP shutdown once and in order', async () => {
    const order = [];
    const shutdown = createGracefulShutdown({
      events: { stop: vi.fn(() => { order.push('events'); }) },
      workspace: { stop: vi.fn(async () => { order.push('workspace'); }) },
      browser: { close: vi.fn(async () => { order.push('browser'); await Promise.resolve(); }) },
      server: { close: vi.fn(() => { order.push('server'); }) },
    });

    await Promise.all([shutdown(), shutdown()]);

    expect(order).toEqual(['events', 'workspace', 'browser', 'server']);
  });
});


it('migrates a legacy macOS boot identity by capturing live state without archiving the surviving tmux', async () => {
  const previous = { id: 'legacy', bootIdentity: '1788200737', tmuxServerId: 'same-tmux' };
  const observed = { status: 'present', id: 'stable', bootIdentity: 'darwin:54b3288f-f346-4849-b503-eb5a1d433dbb', tmuxServerId: 'same-tmux' };
  const d = deps({ observeEnvironment: async () => observed });
  d.store.readLive.mockResolvedValue({ status: 'ok', value: snapshot(previous) });
  expect(await createCheckpointer(d).reconcile()).toMatchObject({ status: 'written' });
  expect(d.store.archiveEnvironment).not.toHaveBeenCalled();
  expect(d.store.writeLive).toHaveBeenCalledWith(expect.objectContaining({ environment: {
    id: observed.id, bootIdentity: observed.bootIdentity, tmuxServerId: observed.tmuxServerId,
  } }));
});
