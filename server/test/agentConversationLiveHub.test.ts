import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationLiveHub } from '../src/agent-runtime/conversationLiveHub.js';
import type {
  ConversationEvent,
  ConversationEventSink,
  ConversationLiveHandle,
} from '../src/agent-runtime/conversationTypes.js';
import type { AgentRunLease } from '../src/agent-runtime/run.js';

function harness(openingDrained?: Promise<void>) {
  let sink: ConversationEventSink | undefined;
  const close = vi.fn();
  const open = vi.fn(async (
    _run: AgentRunLease,
    _request: unknown,
    next: ConversationEventSink,
  ): Promise<ConversationLiveHandle> => {
    sink = next;
    return {
      checkpoint: { viewId: 'view-1', historyVersion: 'history-1', streamSequence: 0 },
      ...(openingDrained && { openingDrained }),
      close,
    };
  });
  return {
    conversation: { open },
    open,
    close,
    emit(event: ConversationEvent) {
      if (!sink) throw new Error('not observing');
      return sink(event);
    },
  };
}

function run() {
  const abort = new AbortController();
  const lease: AgentRunLease = {
    ref: { agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' },
    signal: abort.signal,
  };
  return { lease, abort };
}

async function next(subscription: AsyncIterable<ConversationEvent>) {
  return subscription[Symbol.asyncIterator]().next();
}

const hubs: ConversationLiveHub[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
  vi.useRealTimers();
});

describe('ConversationLiveHub', () => {
  it('shares one Core observation across independent subscribers', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    const second = await hub.subscribe(lease);
    expect(h.open).toHaveBeenCalledOnce();
    expect(first.checkpoint).toEqual({
      viewId: 'view-1', historyVersion: 'history-1', streamSequence: 0,
    });
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'item-1',
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }] },
    });
    expect(await next(first)).toMatchObject({ value: { sequence: 1 }, done: false });
    expect(await next(second)).toMatchObject({ value: { sequence: 1 }, done: false });
  });

  it.each(['hub', 'run'])('releases concurrent opening subscribers on %s close', async (mode) => {
    const h = harness(new Promise(() => {}));
    const { lease, abort } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const pending = [hub.subscribe(lease), hub.subscribe(lease)];
    await h.open.mock.results[0]!.value;
    if (mode === 'hub') hub.close();
    else abort.abort();
    for (const subscriber of pending) await expect(subscriber).rejects.toMatchObject({ code: 'unavailable' });
    expect(h.open).toHaveBeenCalledOnce();
    expect(h.close).toHaveBeenCalledOnce();
  });

  it('closes the observation when opening replay fails', async () => {
    let fail!: (error: Error) => void;
    const h = harness(new Promise<void>((_, reject) => { fail = reject; }));
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const pending = hub.subscribe(lease);
    await h.open.mock.results[0]!.value;
    fail(new Error('opening replay failed'));
    await expect(pending).rejects.toThrow('opening replay failed');
    expect(h.close).toHaveBeenCalledOnce();
  });

  it('replays events since the shared observation baseline to a late subscriber', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'item-1',
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }] },
    });
    expect(await next(first)).toMatchObject({ value: { sequence: 1 } });

    const late = await hub.subscribe(lease);
    expect(late.checkpoint).toMatchObject({ streamSequence: 0, replayThroughSequence: 1 });
    expect(await next(late)).toMatchObject({
      value: { type: 'item.opened', sequence: 1, provisionalId: 'item-1' }, done: false,
    });
    expect(h.open).toHaveBeenCalledOnce();
  });

  it('keeps streaming past 2048 events and snapshots the exact prefix for a returning reader', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const reader = await hub.subscribe(lease);
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'reply',
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }] },
    });
    await next(reader);
    const append = (sequence: number, text: string) => h.emit({
      type: 'item.delta', sequence, provisionalId: 'reply',
      delta: { op: 'text.append', target: 'message.content', blockIndex: 0, text },
    });
    for (let i = 2; i <= 2050; i++) {
      await append(i, '字');
      const event = (await next(reader)).value;
      expect(event.type).toBe('item.delta');
      expect(event.sequence).toBe(i);
      expect(event.delta.text).toBe('字');
    }
    const late = await hub.subscribe(lease);
    await append(2051, '尾');
    expect(late.checkpoint).toMatchObject({ streamSequence: 0, replayThroughSequence: 2050 });
    expect(reader.checkpoint).not.toHaveProperty('replayThroughSequence');
    expect(await next(late)).toMatchObject({ value: { type: 'item.opened' } });
    expect(await next(late)).toMatchObject({ value: { sequence: 2050, delta: { text: '字'.repeat(2049) } } });
    expect(await next(late)).toMatchObject({ value: { sequence: 2051, delta: { text: '尾' } } });
    const padding = 'x'.repeat(8192 - 2050);
    await append(2052, padding);
    await append(2053, '下一段');
    const another = await hub.subscribe(lease);
    await next(another);
    expect(await next(another)).toMatchObject({
      value: { sequence: 2052, delta: { text: '字'.repeat(2049) + '尾' + padding } },
    });
    expect(await next(another)).toMatchObject({ value: { sequence: 2053, delta: { text: '下一段' } } });
    expect(h.close).not.toHaveBeenCalled();
  });

  it('resumes a long reply during grace and delivers new deltas after the full replay', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'reply',
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }, { type: 'text', text: '' }] },
    });
    await next(first);
    first.close();
    const append = (sequence: number) => h.emit({
      type: 'item.delta', sequence, provisionalId: 'reply',
      delta: { op: 'text.append', target: 'message.content', blockIndex: sequence % 2, text: String(sequence) },
    });
    for (let i = 2; i <= 513; i++) await append(i);
    const returning = await hub.subscribe(lease);
    await append(514);
    expect(await next(returning)).toMatchObject({ value: { type: 'item.opened', sequence: 1 } });
    for (let i = 2; i <= 514; i++) {
      expect(await next(returning)).toMatchObject({ value: { type: 'item.delta', sequence: i } });
    }
    const waiting = next(returning);
    await append(515);
    expect(await waiting).toMatchObject({ value: { type: 'item.delta', sequence: 515 } });
    expect(h.open).toHaveBeenCalledOnce();
  });

  it('discards unread replay on live overflow and reports the last sequence actually read', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation, maxBufferedEvents: 1 });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    const open = (sequence: number) => h.emit({
      type: 'item.opened', sequence, provisionalId: String(sequence),
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }] },
    });
    await open(1);
    await next(first);
    await open(2);
    const late = await hub.subscribe(lease);
    expect(await next(late)).toMatchObject({ value: { sequence: 1 } });
    await open(3);
    await open(4);
    expect(await next(late)).toEqual({
      value: { type: 'stream.gap', sequence: 4, afterSequence: 1 }, done: false,
    });
    expect(await next(late)).toEqual({ value: undefined, done: true });
  });

  it('drops only a slow subscriber with a precise gap', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation, maxBufferedEvents: 2 });
    hubs.push(hub);
    const fast = await hub.subscribe(lease);
    const slow = await hub.subscribe(lease);
    for (let sequence = 1; sequence <= 3; sequence += 1) {
      const waiting = next(fast);
      await h.emit({
        type: 'item.opened', sequence, provisionalId: `item-${sequence}`,
        draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }] },
      });
      expect(await waiting).toMatchObject({ value: { sequence }, done: false });
    }
    expect(await next(slow)).toEqual({
      value: { type: 'stream.gap', sequence: 3, afterSequence: 0 }, done: false,
    });
    expect(await next(slow)).toEqual({ value: undefined, done: true });

    const waiting = next(fast);
    await h.emit({
      type: 'item.cancelled', sequence: 4, provisionalId: 'item-3', reason: 'stream_reset',
    });
    expect(await waiting).toMatchObject({ value: { sequence: 4 }, done: false });
    expect(h.close).not.toHaveBeenCalled();
  });

  it('terminates the shared observation with a gap when replay memory is exhausted', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({
      conversation: h.conversation, maxBufferedEvents: 4, maxReplayEvents: 2,
    });
    hubs.push(hub);
    const subscription = await hub.subscribe(lease);
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'item-1',
      draft: { kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }, { type: 'text', text: '' }] },
    });
    await h.emit({
      type: 'item.delta', sequence: 2, provisionalId: 'item-1',
      delta: { op: 'text.append', target: 'message.content', blockIndex: 0, text: 'a' },
    });
    await h.emit({
      type: 'item.delta', sequence: 3, provisionalId: 'item-1',
      delta: { op: 'text.append', target: 'message.content', blockIndex: 1, text: 'b' },
    });
    expect(await next(subscription)).toMatchObject({ value: { sequence: 1 } });
    expect(await next(subscription)).toMatchObject({ value: { sequence: 2 } });
    expect(await next(subscription)).toEqual({
      value: { type: 'stream.gap', sequence: 3, afterSequence: 2 }, done: false,
    });
    expect(await next(subscription)).toEqual({ value: undefined, done: true });
    expect(h.close).toHaveBeenCalledOnce();
  });

  it('keeps the observation during grace and closes it after the last subscriber leaves', async () => {
    vi.useFakeTimers();
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation, idleGraceMs: 50 });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    first.close();
    await vi.advanceTimersByTimeAsync(25);
    const second = await hub.subscribe(lease);
    expect(h.open).toHaveBeenCalledOnce();
    second.close();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.close).toHaveBeenCalledOnce();
  });

  it('keeps subscribers across history barriers and ends them on run revoke', async () => {
    const h = harness();
    const { lease, abort } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    const first = await hub.subscribe(lease);
    const second = await hub.subscribe(lease);
    await h.emit({
      type: 'history.changed', sequence: 1, viewId: 'view-1', historyVersion: 'history-2',
    });
    expect(await next(first)).toMatchObject({
      value: { type: 'history.changed', historyVersion: 'history-2' }, done: false,
    });
    expect(await next(second)).toMatchObject({ value: { type: 'history.changed' }, done: false });
    expect(h.close).not.toHaveBeenCalled();

    const late = await hub.subscribe(lease);
    expect(late.checkpoint).toEqual({
      viewId: 'view-1', historyVersion: 'history-2', streamSequence: 1,
    });
    expect(h.open).toHaveBeenCalledOnce();
    const waiting = next(late);
    abort.abort('runtime_shutdown');
    expect(await waiting).toEqual({ value: undefined, done: true });
    expect(h.close).toHaveBeenCalledOnce();
  });

  it('retains an active provisional lifecycle across a history barrier for late subscribers', async () => {
    const h = harness();
    const { lease } = run();
    const hub = new ConversationLiveHub({ conversation: h.conversation });
    hubs.push(hub);
    await hub.subscribe(lease);
    await h.emit({
      type: 'item.opened', sequence: 1, provisionalId: 'tool-1',
      draft: { kind: 'tool_call', callId: 'call-1', name: 'shell' },
    });
    await h.emit({
      type: 'history.changed', sequence: 2, viewId: 'view-1', historyVersion: 'history-2',
    });
    await h.emit({
      type: 'item.delta', sequence: 3, provisionalId: 'tool-1',
      delta: {
        op: 'item.replace',
        draft: { kind: 'tool_call', callId: 'call-1', name: 'shell', summary: 'running' },
      },
    });

    const late = await hub.subscribe(lease);
    expect(late.checkpoint).toEqual({
      viewId: 'view-1', historyVersion: 'history-1', streamSequence: 0, replayThroughSequence: 3,
    });
    expect(await next(late)).toMatchObject({
      value: { type: 'item.opened', sequence: 1, provisionalId: 'tool-1' }, done: false,
    });
    expect(await next(late)).toMatchObject({
      value: { type: 'history.changed', sequence: 2, historyVersion: 'history-2' }, done: false,
    });
    expect(await next(late)).toMatchObject({
      value: { type: 'item.delta', sequence: 3, provisionalId: 'tool-1' }, done: false,
    });

    await h.emit({
      type: 'item.settled', sequence: 4, provisionalId: 'tool-1',
      item: {
        id: 'tool-1', sessionId: 'session-1', kind: 'tool_call', status: 'complete',
        callId: 'call-1', name: 'shell', summary: 'done',
      },
    });
    await h.emit({
      type: 'history.changed', sequence: 5, viewId: 'view-1', historyVersion: 'history-3',
    });
    const afterSettlement = await hub.subscribe(lease);
    expect(afterSettlement.checkpoint).toEqual({
      viewId: 'view-1', historyVersion: 'history-3', streamSequence: 5,
    });
  });
});
