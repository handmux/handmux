import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conversationQueueAction,
  readConversationControls,
} from '../agentConversationControlsApi.js';
import type { ConversationControlsSnapshot } from '../agentConversationControlsApi.js';
import { UnauthorizedError } from '../apiErrors.js';
import { useAgentConversationControls } from './useAgentConversationControls.js';

vi.mock('../agentConversationControlsApi.js', () => ({
  readConversationControls: vi.fn(),
  conversationContextAction: vi.fn(),
  conversationGoalAction: vi.fn(),
  conversationQueueAction: vi.fn(),
  executeConversationCommand: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  Reflect.deleteProperty(document, 'hidden');
});

const run = { agentId: 'future-agent', paneId: '%1', runId: 'run-1', sessionId: 's1' };
const queue = (...ids: string[]): NonNullable<ConversationControlsSnapshot['queue']> => ({
  items: ids.map((id) => ({ id, text: id, createdAt: 1, state: 'queued' })),
  canSteer: false, canEdit: true, canRemove: true,
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const flush = () => advance(0);
const visibility = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('useAgentConversationControls', () => {
  it('retains the displayed snapshot across a run gap without granting write authority', async () => {
    const initial = { queue: queue('initial') };
    const next = { queue: queue('next') };
    let finishRead!: (snapshot: ConversationControlsSnapshot) => void;
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce(initial)
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }))
      .mockResolvedValue(next);
    vi.mocked(conversationQueueAction).mockResolvedValue(null);
    const initialProps: { target: typeof run | null; display: typeof run | null } = { target: run, display: run };
    const { result, rerender } = renderHook(
      ({ target, display }) => useAgentConversationControls(target, !!target, undefined, display), { initialProps },
    );
    await act(async () => {});
    expect(result.current.snapshot).toEqual(initial);
    rerender({ target: null, display: run });
    expect(result.current.snapshot).toEqual(initial);
    await expect(result.current.queueAction('remove', 'initial')).rejects.toThrow('unavailable');
    const replacement = { ...run, runId: 'run-2' };
    rerender({ target: replacement, display: run });
    expect(result.current.snapshot).toEqual(initial);
    await expect(result.current.queueAction('remove', 'initial')).rejects.toThrow('unavailable');
    expect(conversationQueueAction).not.toHaveBeenCalled();
    await act(async () => { finishRead(next); });

    expect(result.current.snapshot).toEqual(next);
    await act(async () => { await result.current.queueAction('remove', 'next'); });
    expect(conversationQueueAction).toHaveBeenCalledWith(replacement, { action: 'remove', itemId: 'next' });
    rerender({ target: null, display: { ...run, sessionId: 's2' } });
    expect(result.current.snapshot).toBeNull();
  });

  it('clears a retained snapshot on auth failure', async () => {
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce({ queue: queue('initial') })
      .mockRejectedValueOnce(new UnauthorizedError());
    const onAuthFail = vi.fn();
    const initialProps: { target: typeof run | null } = { target: run };
    const { result, rerender } = renderHook(
      ({ target }) => useAgentConversationControls(target, !!target, onAuthFail, run), { initialProps },
    );
    await act(async () => {});
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('initial');
    await act(async () => result.current.refresh());
    expect(onAuthFail).toHaveBeenCalledOnce();
    expect(result.current.snapshot).toBeNull();
    rerender({ target: null });
    expect(result.current.snapshot).toBeNull();
    await expect(result.current.queueAction('remove', 'initial')).rejects.toThrow('unavailable');
    expect(conversationQueueAction).not.toHaveBeenCalled();
  });

  it('waits five seconds after each settled idle read', async () => {
    vi.useFakeTimers();
    let finishRead!: (snapshot: ConversationControlsSnapshot) => void;
    vi.mocked(readConversationControls)
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }))
      .mockResolvedValue({ activity: 'idle', queue: queue() });
    renderHook(() => useAgentConversationControls(run, true));
    expect(readConversationControls).toHaveBeenCalledTimes(1);
    await advance(10_000);
    expect(readConversationControls).toHaveBeenCalledTimes(1);
    await act(async () => { finishRead({ activity: 'idle', queue: queue() }); });
    await advance(4_999);
    expect(readConversationControls).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(readConversationControls).toHaveBeenCalledTimes(3);
  });

  it.each([
    { activity: 'working' as const, items: queue() },
    { activity: 'idle' as const, items: queue('next') },
  ])('uses a bounded burst when first observing $activity with queue $items.items', async ({ activity, items }) => {
    vi.useFakeTimers();
    let usedTokens = 0;
    vi.mocked(readConversationControls).mockImplementation(async () => {
      usedTokens += 1;
      const observed = usedTokens === 2 && activity === 'working' ? 'unknown' : activity;
      return { activity: observed, queue: items, context: { activity: observed, usedTokens } };
    });
    renderHook(() => useAgentConversationControls(run, true));
    await flush();
    for (const [delay, calls] of [[2_000, 2], [3_000, 3], [5_000, 4], [5_000, 5]] as const) {
      await advance(delay - 1);
      expect(readConversationControls).toHaveBeenCalledTimes(calls - 1);
      await advance(1);
      expect(readConversationControls).toHaveBeenCalledTimes(calls);
    }
  });

  it('returns to a short cadence when pending queue work changes', async () => {
    vi.useFakeTimers();
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce({ activity: 'idle', queue: queue() })
      .mockResolvedValueOnce({ activity: 'idle', queue: queue('next') })
      .mockResolvedValue({ activity: 'idle', queue: queue('following') });
    renderHook(() => useAgentConversationControls(run, true));
    await flush();
    await advance(5_000);
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await advance(2_000);
    expect(readConversationControls).toHaveBeenCalledTimes(3);
    await advance(2_000);
    expect(readConversationControls).toHaveBeenCalledTimes(4);
    await advance(3_000);
    expect(readConversationControls).toHaveBeenCalledTimes(5);
  });

  it('aborts a suspended read, wakes on foreground and online, and stops when disabled or unmounted', async () => {
    vi.useFakeTimers();
    let finishRead!: (snapshot: ConversationControlsSnapshot) => void;
    vi.mocked(readConversationControls)
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }))
      .mockResolvedValue({ queue: queue('current') });
    const { result, rerender, unmount } = renderHook(
      ({ enabled }) => useAgentConversationControls(run, enabled), { initialProps: { enabled: true } },
    );
    act(() => visibility(true));
    expect(vi.mocked(readConversationControls).mock.calls[0]?.[1]?.aborted).toBe(true);
    window.dispatchEvent(new Event('online'));
    await advance(30_000);
    expect(readConversationControls).toHaveBeenCalledTimes(1);

    await act(async () => {
      visibility(false);
      window.dispatchEvent(new Event('focus'));
    });
    await advance(40);
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await act(async () => { finishRead({ queue: queue('stale') }); });
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('current');

    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(readConversationControls).toHaveBeenCalledTimes(3);
    await act(async () => { visibility(true); visibility(false); });
    expect(readConversationControls).toHaveBeenCalledTimes(4);
    rerender({ enabled: false });
    await advance(30_000);
    expect(readConversationControls).toHaveBeenCalledTimes(4);
    rerender({ enabled: true });
    await flush();
    expect(readConversationControls).toHaveBeenCalledTimes(5);
    unmount();
    await advance(30_000);
    expect(readConversationControls).toHaveBeenCalledTimes(5);
  });

  it('aborts pre-mutation polling and never applies its late snapshot', async () => {
    vi.useFakeTimers();
    let finishRead!: (snapshot: ConversationControlsSnapshot) => void;
    vi.mocked(readConversationControls)
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }))
      .mockResolvedValue({ activity: 'idle', queue: queue() });
    vi.mocked(conversationQueueAction).mockResolvedValue(null);
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await act(async () => { await result.current.queueAction('remove', 'older'); });
    expect(vi.mocked(readConversationControls).mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await act(async () => { finishRead({ queue: queue('stale') }); });
    expect(result.current.snapshot?.queue?.items).toEqual([]);
    await advance(1_999);
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(readConversationControls).toHaveBeenCalledTimes(3);
  });

  it('defers a hidden mutation readback until foreground and keeps its short follow-up', async () => {
    vi.useFakeTimers();
    let finishMutation!: () => void;
    vi.mocked(conversationQueueAction).mockImplementation(() => new Promise((resolve) => {
      finishMutation = () => resolve(null);
    }));
    vi.mocked(readConversationControls).mockResolvedValue({ activity: 'idle', queue: queue() });
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await flush();
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.queueAction('remove', 'older'); });
    act(() => visibility(true));
    await act(async () => { finishMutation(); await pending; });
    await advance(10_000);
    expect(readConversationControls).toHaveBeenCalledTimes(1);
    await act(async () => { visibility(false); });
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await advance(2_000);
    expect(readConversationControls).toHaveBeenCalledTimes(3);
  });

  it.each(['send', 'online'])('keeps a mutation busy during readback and follows it with a later %s read', async (trigger) => {
    vi.useFakeTimers();
    let finishReadback!: (snapshot: ConversationControlsSnapshot) => void;
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce({ queue: queue('older') })
      .mockImplementationOnce(() => new Promise((resolve) => { finishReadback = resolve; }))
      .mockResolvedValue({ queue: queue('latest') });
    vi.mocked(conversationQueueAction).mockResolvedValue(null);
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await flush();
    let pending!: Promise<unknown>;
    await act(async () => { pending = result.current.queueAction('remove', 'older'); });
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(true);
    await advance(101);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => {
      if (trigger === 'send') await result.current.refresh();
      else window.dispatchEvent(new Event('online'));
    });
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    expect(vi.mocked(readConversationControls).mock.calls[1]?.[1]?.aborted).toBe(false);
    expect(result.current.busy).toBe(true);
    await act(async () => { finishReadback({ queue: queue() }); await pending; });
    expect(result.current.busy).toBe(false);
    expect(readConversationControls).toHaveBeenCalledTimes(3);
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('latest');
  });

  it('uses the normal interval after a failed read and retains the last good snapshot', async () => {
    vi.useFakeTimers();
    const initial = { activity: 'working' as const, queue: queue('next') };
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce(initial)
      .mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await flush();
    await advance(2_000);
    expect(result.current.status).toBe('degraded');
    expect(result.current.snapshot).toEqual(initial);
    await advance(4_999);
    expect(readConversationControls).toHaveBeenCalledTimes(2);
    await advance(5_001);
    expect(readConversationControls).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe('error');
    expect(result.current.snapshot).toEqual(initial);
  });

  it('refreshes the snapshot immediately after a mutation completes', async () => {
    vi.useFakeTimers();
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce({
        queue: { items: [{ id: 'q1', text: 'before', createdAt: 1 }],
          canSteer: true, canEdit: false, canRemove: true },
      })
      .mockResolvedValueOnce({
        queue: { items: [{ id: 'q2', text: 'after', createdAt: 2 }],
          canSteer: true, canEdit: false, canRemove: true },
      });
    vi.mocked(conversationQueueAction).mockResolvedValue(null);
    const run = { agentId: 'future-agent', paneId: '%1', runId: 'run-1', sessionId: 's1' };
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('q1');

    await act(async () => { await result.current.queueAction('remove', 'q1'); });

    expect(readConversationControls).toHaveBeenCalledTimes(2);
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('q2');
  });

  it('does not refresh a new attachment or a revisited attachment when an older mutation settles', async () => {
    vi.useFakeTimers();
    let finishMutation!: () => void;
    vi.mocked(conversationQueueAction).mockImplementation(() => new Promise((resolve) => {
      finishMutation = () => resolve(null);
    }));
    vi.mocked(readConversationControls).mockImplementation(async (active) => ({
      queue: queue(active.paneId),
    }));
    const first = run;
    const second = { ...first, paneId: '%2' };
    const { result, rerender } = renderHook(
      ({ run }) => useAgentConversationControls(run, true),
      { initialProps: { run: first } },
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('%1');

    let pending!: Promise<unknown>;
    act(() => { pending = result.current.queueAction('remove', '%1'); });
    rerender({ run: second });
    expect(result.current.snapshot).toBeNull();
    await flush();
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('%2');
    rerender({ run: first });
    await flush();
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('%1');

    finishMutation();
    await act(async () => { await pending; });
    expect(readConversationControls).toHaveBeenCalledTimes(3);
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('%1');
  });

  it('keeps the last good failed slot while healthy slots continue updating', async () => {
    vi.useFakeTimers();
    vi.mocked(readConversationControls)
      .mockResolvedValueOnce({
        queue: { items: [], canSteer: true, canEdit: false, canRemove: false },
        plan: { steps: [{ step: 'first', status: 'inProgress' }] },
        context: { activity: 'working', branch: 'main' },
      })
      .mockResolvedValueOnce({
        queue: { items: [{ id: 'q2', text: 'next', createdAt: 2 }], canSteer: true,
          canEdit: false, canRemove: false },
        context: { activity: 'working', branch: 'feature' },
        slotErrors: { plan: 'temporarily unavailable' },
      });
    const run = { agentId: 'future-agent', paneId: '%1', runId: 'run-1', sessionId: 's1' };
    const { result } = renderHook(() => useAgentConversationControls(run, true));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.snapshot?.plan?.steps[0]?.step).toBe('first');
    await advance(2_000);
    expect(result.current.status).toBe('degraded');
    expect(result.current.snapshot?.plan?.steps[0]?.step).toBe('first');
    expect(result.current.snapshot?.queue?.items[0]?.id).toBe('q2');
    expect(result.current.snapshot?.context?.branch).toBe('feature');
  });
});
