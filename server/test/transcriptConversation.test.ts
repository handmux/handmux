import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranscriptConversationAdapter } from '../src/agents/transcriptConversation.js';
import { createClaudeConversationAdapter } from '../src/agents/claudeConversation.js';
import { createCodeBuddyConversationAdapter } from '../src/agents/codebuddyConversation.js';
import type { TranscriptMessage } from '../src/transcriptParse.js';
import type { TranscriptReader } from '../src/transcriptReader.js';

const sessionId = '4442e3d0-8d46-4cce-9822-b86558f69922';
const ref = { agentId: 'example', sessionId, paneId: '%1', runId: 'test' };
const control = { sendPrompt: vi.fn(), interrupt: vi.fn() };
const findSessionFile = async () => '/tmp/example.jsonl';

function fixture() {
  const messages: TranscriptMessage[] = [{ i: 1, ts: undefined, type: 'text', role: 'user', text: 'hello' }];
  const source = { messages, version: 'same', generation: 1, changedFrom: null };
  const readSnapshot = vi.fn(async () => source);
  const reader: TranscriptReader = {
    read: vi.fn(async () => messages) as TranscriptReader['read'],
    readSnapshot: readSnapshot as NonNullable<TranscriptReader['readSnapshot']>,
    size: () => 1, clear() {},
  };
  const specialItem = vi.fn(() => undefined);
  const adapter = createTranscriptConversationAdapter({
    agentId: 'example', label: 'Example', projectsRoot: () => '/tmp',
    parser: () => ({ messages, push: () => [] }),
    acceptsBinding: (agent) => agent === 'example', specialItem, diff: () => undefined,
  }, {
    reader, findSessionFile, livePollMs: 10, control,
    sessions: { paneSession: () => ({ agent: 'example', sessionId }) },
  });
  return { source, readSnapshot, reader, specialItem, adapter };
}

afterEach(() => { vi.useRealTimers(); });

describe('transcript conversation profiles', () => {
  it('discovers an append-only profile without parsing or inventing steer support', async () => {
    const { reader, adapter } = fixture();
    const descriptor = await adapter.discoverNative(ref);
    expect(descriptor?.capabilities).toEqual({
      history: true, live: 'settled', sendable: true, send: ['prompt'], interrupt: true,
    });
    expect(adapter.dispatchSteer).toBeUndefined();
    expect(reader.read).not.toHaveBeenCalled();
    expect(reader.readSnapshot).not.toHaveBeenCalled();
    expect(await adapter.readNativePage(ref, { limit: 1 })).toMatchObject({
      sourceViewId: descriptor?.sourceViewId, items: [{ id: 'example:1:0:text', kind: 'message' }],
    });
  });

  it('skips unchanged projections, rechecks replacement generations and stops on revoke', async () => {
    vi.useFakeTimers();
    const { adapter, source, specialItem, readSnapshot } = fixture();
    const controller = new AbortController();
    const sink = vi.fn();
    const handle = await adapter.observeNative!({ ref, signal: controller.signal }, sink);
    await vi.advanceTimersByTimeAsync(30);
    expect(readSnapshot).toHaveBeenCalledTimes(4);
    expect(specialItem).toHaveBeenCalledTimes(1);
    source.version = 'new';
    await vi.advanceTimersByTimeAsync(10);
    expect(specialItem).toHaveBeenCalledTimes(2);
    expect(sink).not.toHaveBeenCalled();
    source.generation++;
    source.messages[0]!.text = 'replacement';
    await vi.advanceTimersByTimeAsync(10);
    const page = await adapter.readNativePage(ref, { limit: 1 });
    expect(sink).toHaveBeenCalledWith({
      type: 'history.committed', sourceSequence: 1,
      sourceViewId: page.sourceViewId, sourceHistoryToken: page.sourceHistoryToken,
    });
    controller.abort();
    await vi.advanceTimersByTimeAsync(50);
    expect(readSnapshot).toHaveBeenCalledTimes(6);
    await handle.close();
  });

  it('never delivers an in-flight read after close and never retries a failed stream in place', async () => {
    vi.useFakeTimers();
    const { adapter, readSnapshot, source } = fixture();
    const run = { ref, signal: new AbortController().signal };
    const sink = vi.fn();
    const handle = await adapter.observeNative!(run, sink);
    let finish!: (value: typeof source) => void;
    const pending = new Promise<typeof source>((resolve) => { finish = resolve; });
    readSnapshot.mockReturnValueOnce(pending);
    await vi.advanceTimersByTimeAsync(10);
    await handle.close();
    source.messages[0]!.text = 'late';
    finish({ ...source, version: 'late' });
    await vi.advanceTimersByTimeAsync(100);
    expect(sink).not.toHaveBeenCalled();
    await adapter.observeNative!(run, sink);
    readSnapshot.mockRejectedValueOnce(new Error('unavailable'));
    await vi.advanceTimersByTimeAsync(100);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith({ type: 'stream.gap', sourceSequence: 1, afterSourceSequence: 0 });
    expect(readSnapshot).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['claude', createClaudeConversationAdapter, false],
    ['codebuddy', createCodeBuddyConversationAdapter, true],
  ] as const)('preserves %s binding markers and rejects foreign bindings', async (agentId, create, acceptsNull) => {
    const { reader } = fixture();
    const binding = { sessionId, agent: null as string | null };
    const adapter = create({ reader, findSessionFile, sessions: { paneSession: () => binding } });
    expect(Boolean(await adapter.discoverNative({ ...ref, agentId }))).toBe(acceptsNull);
    binding.agent = 'foreign';
    expect(await adapter.discoverNative({ ...ref, agentId })).toBeNull();
  });
});
