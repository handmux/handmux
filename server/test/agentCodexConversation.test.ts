import { MemoryConversationStateStore } from '../src/agent-runtime/conversationStore.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { mkdtemp, writeFile, appendFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ConversationService } from '../src/agent-runtime/conversation.js';
import type { ConversationAdapterEvent, ConversationEvent } from '../src/agent-runtime/conversationTypes.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';
import { createCodexConversationAdapter } from '../src/agents/codexConversation.js';
import { codexQuestions } from '../src/agents/codexAsyncQuestions.js';
import type { CodexAnswerEntry, CodexQuestion } from '../src/agents/codexAsyncQuestions.js';
import type { CodexAnswerInfo } from '../src/codexAppServer.js';
import type { CodexTranscriptMessage } from '../src/codexTranscriptParse.js';
import type { TranscriptReader } from '../src/transcriptReader.js';
import { createTranscriptReader, transcriptReader } from '../src/transcriptReader.js';

function fakeReader(messages: CodexTranscriptMessage[]): TranscriptReader {
  return {
    read: vi.fn(async () => messages) as TranscriptReader['read'],
    readPrefix: vi.fn(async () => [...messages]) as NonNullable<TranscriptReader['readPrefix']>,
    clear: vi.fn(),
    size: () => 1,
  };
}

function appHarness() {
  let listener: ((event: unknown) => void) | undefined;
  const close = vi.fn();
  const app = {
    revertConversation: vi.fn(),
    conversationAnswerInfo: vi.fn(() => new Map<string, CodexAnswerInfo>()),
    discover: vi.fn(async () => ({ managed: true, threadId: 'thread-1' })),
    conversationHistoryMetadata: vi.fn(async (_pane?: string, _thread?: string, _refresh?: boolean):
      Promise<{ path: string; historyMode: 'paginated' } | null> => null),
    listConversationHistoryItems: vi.fn(async (_pane?: string, _thread?: string, _request?: { limit: number; cursor?: string }): Promise<{
      data: Array<{ turnId: string; item: Record<string, unknown>; startedAtMs?: number; completedAtMs?: number }>;
      nextCursor: string | null;
    }> => ({ data: [], nextCursor: null })),
    observeConversation: vi.fn(async (
      _pane: string,
      _threadId: string,
      next: (event: unknown) => void,
      _onQuestionAnswers?: (answers: CodexAnswerEntry[]) => void,
    ) => {
      listener = next;
      return { cursor: 20, close };
    }),
    compactorItemKeys: vi.fn(async (): Promise<string[]> => []),
    currentQuestion: vi.fn((_pane: string, _thread: string, _id: string, durable?: CodexQuestion) => durable),
    send: vi.fn(async (): Promise<unknown> => ({ turn: { id: 'turn-new' } })),
    dispatchPrompt: vi.fn(async (): Promise<unknown> => ({
      busy: false, result: { turn: { id: 'turn-new' } },
    })),
    dispatchSteer: vi.fn(async (): Promise<unknown> => ({
      busy: false, result: { turn: { id: 'turn-new' } },
    })),
    interrupt: vi.fn(async (): Promise<unknown> => ({ interrupted: true, turnId: 'turn-1' })),
  };
  return {
    app,
    close,
    emit(event: unknown) {
      if (!listener) throw new Error('not observing');
      listener(event);
    },
  };
}

async function setup(
  messages: CodexTranscriptMessage[] = [],
  durablePollMs = 10_000,
  reader: TranscriptReader = fakeReader(messages),
  durableSettleTimeoutMs = 15_000,
  rolloutSize: ((file: string) => Promise<number | null>) | null = async () => Number.MAX_SAFE_INTEGER,
  findRollout: (root: string, sessionId: string) => Promise<string | null>
    = async (_root, sessionId) => sessionId === 'thread-1' ? '/rollout.jsonl' : null,
) {
  const runtime = new AgentRunRuntime({ newRunId: () => 'run-1' });
  const controller = runtime.controller('codex', async () => true);
  const lease = await controller.attach({
    paneId: '%1', attachmentId: 'codex-app-server', sessionId: 'thread-1', process: { pid: 101 },
  });
  const harness = appHarness();
  const adapter = createCodexConversationAdapter({
    app: harness.app,
    sessionsRoot: '/codex/sessions',
    reader,
    findRollout,
    ...(rolloutSize ? { rolloutSize } : {}),
    durablePollMs,
    durableSettleTimeoutMs,
  });
  const service = new ConversationService({
    runs: runtime, adapters: { codex: adapter },
    activitySource: { read: async () => ({
      activity: 'idle', activeTurn: { state: 'none' }, revision: 1, epoch: 'run-1',
    }) },
  });
  return { runtime, controller, lease, harness, adapter, service, reader };
}

describe('Codex Conversation adapter', () => {
  it('adds App Server details by exact ID without modifying the history version or using rollout metadata', async () => {
    const { lease, service, harness: { app } } = await setup(['a', 'b'].map((itemId, i) => ({
      i, id: 'codex:t:' + itemId, itemId, turnId: 't', type: 'text', role: 'assistant', text: 'same', ts: undefined,
      phase: 'commentary', completedAtMs: 123,
    })));
    const before = await service.readPage(lease.ref, { limit: 10 });
    if (before.status !== 'ok') throw new Error('expected history');
    expect(before.page.items[1]).not.toHaveProperty('extensions');
    const info = { phase: 'final_answer', turnStartedAtMs: 1000, durationMs: 430, status: 'completed' } as const;
    app.conversationAnswerInfo.mockReturnValue(new Map([['codex:t:b', info]]));
    const after = await service.readPage(lease.ref, { limit: 10 });
    expect(app.conversationAnswerInfo).toHaveBeenCalledWith('thread-1', new Set(['t']));
    expect(after).toMatchObject({ page: { historyVersion: before.page.historyVersion, items: [
      { id: 'codex:t:a' }, { id: 'codex:t:b', extensions: { 'conversation.answerInfo': info } },
    ] } });
    if (after.status !== 'ok') throw new Error('expected history');
    expect(after.page.items[0]).not.toHaveProperty('extensions');
    expect(before.page.items[1]).not.toHaveProperty('extensions');
  });

  it('shares native history reads with revert checks only within the current page request', async () => {
    const { harness: { app }, lease, service } = await setup();
    const metadata = { path: '/fixture/replacement.jsonl', historyMode: 'paginated', revert: true } as const;
    app.conversationHistoryMetadata.mockResolvedValue(metadata);
    const data = Array.from({ length: 70 }, (_, i) => ({
      turnId: i < 53 ? 'prior' : 'latest',
      item: { id: 'msg-' + i, ...([1, 53, 59].includes(i)
        ? { type: 'userMessage', content: [{ type: 'text', text: 'prompt ' + i }] }
        : { type: 'agentMessage', text: 'reply ' + i }) },
    })).reverse();
    app.listConversationHistoryItems.mockImplementation(async (_pane, _thread, request) => {
      const start = Number(request?.cursor ?? 0);
      const end = start + request!.limit;
      return { data: data.slice(start, end), nextCursor: end < data.length ? String(end) : null };
    });
    for (const expectedReads of [2, 4]) {
      const result = await service.readPage(lease.ref, { limit: 50 });
      expect(result).toMatchObject({ page: { revertMessageIds: ['codex:latest:msg-53'] } });
      expect(app.listConversationHistoryItems).toHaveBeenCalledTimes(expectedReads);
    }
  });

  it('uses the current native history after Codex replaces the rollout for the same thread', async () => {
    const durable: CodexTranscriptMessage[] = ['retained', 'removed'].map((text, i) => ({
      i, id: `codex:${text}:${text}`, type: 'text', role: 'assistant', text, ts: undefined,
    }));
    const { service, lease, harness } = await setup(durable, 10);
    const originalMetadata = {
      path: `/sessions/rollout-2026-12-11T16-00-00-${lease.ref.sessionId}.jsonl`, historyMode: 'paginated',
    } as const;
    harness.app.conversationHistoryMetadata.mockResolvedValue(originalMetadata);
    const before = await service.readPage(lease.ref, { limit: 1 });
    if (before.status !== 'ok') throw new Error('expected original history');
    expect(before.page.items[0]?.id).toBe('codex:removed:removed');
    const replacementMetadata = {
      path: `/sessions/rollout-2026-12-11T17-00-00-${lease.ref.sessionId}_019b0a1e-a000-7000-8000-000000000002.jsonl`,
      historyMode: 'paginated',
    } as const;
    harness.app.conversationHistoryMetadata.mockImplementation(async (_pane, _thread, refresh) => {
      if (!refresh) return originalMetadata;
      harness.app.conversationHistoryMetadata.mockResolvedValue(replacementMetadata);
      return replacementMetadata;
    });
    harness.app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
      { turnId: 'new', startedAtMs: 1, completedAtMs: 9,
        item: { id: 'new-reply', type: 'agentMessage', text: 'new reply', phase: 'final_answer' } },
      { turnId: 'new', item: { id: 'command', type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: 'result' } },
      { turnId: 'new', item: { id: 'new-prompt', type: 'userMessage', content: [{ type: 'text', text: 'edited prompt' }] } },
      { turnId: 'retained', item: { id: 'retained', type: 'agentMessage', text: 'retained' } },
    ] });
    const stale = await service.readPage(lease.ref, { limit: 1, before: before.page.previousCursor! });
    const after = await service.readPage(lease.ref, { limit: 10 });
    if (after.status !== 'ok') throw new Error('expected replacement history');
    expect(after.page.items.map((item) => item.id)).toEqual([
      'codex:retained:retained', 'codex:new:new-prompt', 'codex:new:command:call',
      'codex:new:command:result', 'codex:new:new-reply',
    ]);
    expect(after.page.items.at(-1)?.extensions?.['conversation.answerInfo']).toEqual({ phase: 'final_answer', completedAtMs: 9 });
    expect(after.page.viewId).not.toBe(before.page.viewId);
    expect(stale).toMatchObject({
      status: 'stale', currentViewId: after.page.viewId,
    });
    const events: ConversationEvent[] = [];
    const live = await service.open(lease, { expectedViewId: after.page.viewId }, (event) => { events.push(event); });
    try {
      expect(await service.readPage(lease.ref, { limit: 2, expectedHistoryVersion: live.checkpoint.historyVersion }))
        .toMatchObject({ status: 'ok', page: { historyVersion: after.page.historyVersion } });
      const recent = await service.readPage(lease.ref, { limit: 2 });
      if (recent.status !== 'ok') throw new Error('expected recent native history');
      const older = await service.readPage(lease.ref, { limit: 2, before: recent.page.previousCursor! });
      expect(older).toMatchObject({ status: 'ok', page: { items: [
        { id: 'codex:new:new-prompt' }, { id: 'codex:new:command:call', kind: 'tool_call' },
      ] } });
      expect(recent.page.items[0]).toMatchObject({ kind: 'tool_result', content: [{ type: 'text', text: 'result' }] });

      const frontier = await harness.app.listConversationHistoryItems();
      harness.app.listConversationHistoryItems.mockResolvedValue({ ...frontier, data: [
        { turnId: 'later', item: { id: 'reply', type: 'agentMessage', text: 'latest reply' } }, ...frontier.data,
      ] });
      harness.emit({ type: 'goal', threadId: 'thread-1', turnId: 'later', event: 'set',
        goal: { objective: 'Keep sync', status: 'active', createdAt: 123 } });
      harness.emit({ type: 'completed', threadId: 'thread-1', turnId: 'later', itemId: 'reply', text: 'latest reply' });
      harness.emit({ type: 'turnCompleted', threadId: 'thread-1', turnId: 'later', status: 'completed' });
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain('history.changed'));

      harness.app.conversationHistoryMetadata.mockResolvedValue({ path:
        '/sessions/rollout-2026-12-11T17-00-00-019b0a1e-a000-7000-8000-000000000003.jsonl', historyMode: 'paginated' });
      harness.app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
        { turnId: 'retained', item: { id: 'retained', type: 'agentMessage', text: 'retained' } },
      ] });
      harness.emit({ type: 'cursorReset', threadId: 'thread-1', cursor: 21 });
      await vi.waitFor(() => expect(events.filter((event) => event.type === 'stream.gap')).toHaveLength(1));
      expect(await service.readPage(lease.ref, { limit: 2, before: recent.page.previousCursor! }))
        .toMatchObject({ status: 'stale' });
      const latest = await service.readPage(lease.ref, { limit: 2 });
      if (latest.status !== 'ok') throw new Error('expected newest replacement history');
      expect(latest.page.viewId).not.toBe(after.page.viewId);
      expect(latest.page.items.map((item) => item.id)).toEqual(['codex:retained:retained']);
    } finally {
      await live.close();
    }
  });

  it('keeps the retained compaction summary on the matching native item after a rollout replacement', async () => {
    const sessionsRoot = await mkdtemp(resolve(tmpdir(), 'handmux-codex-compact-'));
    const run = { agentId: 'codex', sessionId: 'thread-1', paneId: '%1', runId: 'run-1' };
    const { app } = appHarness();
    const adapter = createCodexConversationAdapter({ app, sessionsRoot });
    const event = (type: string, turn_id: string) => ({ type: 'event_msg', payload: { type, turn_id } });
    const compacted = (message: string) => ({ type: 'compacted', payload: { message, replacement_history: [
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'private replacement history' }] },
    ] } });
    const started = (turn_id: string, id: string) => ({ type: 'event_msg', payload: {
      type: 'item_started', thread_id: run.sessionId, turn_id, item: { type: 'ContextCompaction', id },
    } });
    const complete = (turn_id: string, id: string, thread_id = run.sessionId) => ({
      type: 'event_msg', payload: { type: 'item_completed', thread_id, turn_id, item: { type: 'ContextCompaction', id } },
    });
    const replaceRollout = async (filename: string, rows: unknown[]) => {
      const path = resolve(sessionsRoot, filename);
      await writeFile(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      app.conversationHistoryMetadata.mockResolvedValue({ path, historyMode: 'paginated' });
      return adapter.discoverNative(run, { freshHistory: true });
    };
    const summary = `Retained summary\n${'context '.repeat(580)}`;
    try {
      const prior = await replaceRollout('rollout-prior-branch.jsonl', [
        event('task_started', 'compacted-turn'), compacted('summary from the discarded rollout'),
        complete('compacted-turn', 'compact-1'), event('task_complete', 'compacted-turn'),
      ]);
      app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
        { turnId: 'compacted-turn', item: { type: 'contextCompaction', id: 'compact-1' } },
      ] });
      const oldPage = await adapter.readNativePage(run, { limit: 10 });

      const current = await replaceRollout('rollout-current-branch.jsonl', [
        event('task_started', 'compacted-turn'),
        { type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer',
          content: [{ type: 'output_text', text: 'compactor precursor' }],
          internal_chat_message_metadata_passthrough: { turn_id: 'compacted-turn' } } },
        event('token_usage_record', 'compacted-turn'),
        compacted(summary), { type: 'world_state', payload: {} },
        { type: 'turn_context', payload: { turn_id: 'compacted-turn' } }, event('token_count', 'compacted-turn'),
        complete('compacted-turn', 'compact-1'), event('task_complete', 'compacted-turn'),
        event('task_started', 'wrong-id'), compacted('wrong ID summary'),
        complete('wrong-id', 'another-item'), event('task_complete', 'wrong-id'),
        event('task_started', 'unrelated-turn'), compacted('wrong turn summary'),
        complete('wrong-turn', 'compact-3'), event('task_complete', 'unrelated-turn'),
        event('task_started', 'wrong-thread'), compacted('wrong thread summary'),
        complete('wrong-thread', 'compact-4', 'unrelated-thread'), event('task_complete', 'wrong-thread'),
        event('task_started', 'missing-summary'), compacted(''),
        complete('missing-summary', 'compact-5'), event('task_complete', 'missing-summary'),
        event('task_started', 'ambiguous'), compacted('first unpaired summary'), compacted('second unpaired summary'),
        complete('ambiguous', 'compact-6'), event('task_complete', 'ambiguous'),
        event('task_started', 'no-summary'), complete('no-summary', 'compact-7'), event('task_complete', 'no-summary'),
        event('task_started', 'new-start'), started('new-start', 'abandoned'), compacted('abandoned summary'),
        started('new-start', 'compact-8'), complete('new-start', 'compact-8'), event('task_complete', 'new-start'),
        event('task_started', 'wrong-start'), started('wrong-start', 'unrelated'), compacted('unrelated summary'),
        complete('wrong-start', 'compact-9'), event('task_complete', 'wrong-start'),
      ]);
      app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
        { turnId: 'wrong-start', item: { type: 'contextCompaction', id: 'compact-9' } },
        { turnId: 'new-start', item: { type: 'contextCompaction', id: 'compact-8' } },
        { turnId: 'no-summary', item: { type: 'contextCompaction', id: 'compact-7' } },
        { turnId: 'ambiguous', item: { type: 'contextCompaction', id: 'compact-6' } },
        { turnId: 'missing-summary', item: { type: 'contextCompaction', id: 'compact-5' } },
        { turnId: 'wrong-thread', item: { type: 'contextCompaction', id: 'compact-4' } },
        { turnId: 'wrong-turn', item: { type: 'contextCompaction', id: 'compact-3' } },
        { turnId: 'wrong-id', item: { type: 'contextCompaction', id: 'compact-2' } },
        { turnId: 'compacted-turn', item: { type: 'contextCompaction', id: 'compact-1' }, startedAtMs: 1_800_000_000_000 },
      ] });
      const newest = await adapter.readNativePage(run, { limit: 8 });
      expect(oldPage.sourceViewId).toBe(prior?.sourceViewId);
      expect(newest.sourceViewId).toBe(current?.sourceViewId);
      expect(newest.sourceViewId).not.toBe(oldPage.sourceViewId);
      expect(newest.items.map((item) => item.id)).toEqual([
        'codex:wrong-id:compact-2', 'codex:wrong-turn:compact-3', 'codex:wrong-thread:compact-4',
        'codex:missing-summary:compact-5', 'codex:ambiguous:compact-6', 'codex:no-summary:compact-7',
        'codex:new-start:compact-8', 'codex:wrong-start:compact-9',
      ]);
      expect(newest.items.every((item) => item.kind === 'compaction' && item.summary === undefined)).toBe(true);
      const older = await adapter.readNativePage(run, { limit: 6, beforeSourceCursor: newest.previousSourceCursor! });
      expect(older.items).toEqual([{
        id: 'codex:compacted-turn:compact-1', kind: 'compaction', groupingId: 'compacted-turn', sessionId: run.sessionId,
        status: 'complete', sourceCreatedAt: 1_800_000_000_000, summary,
      }]);

      await replaceRollout('rollout-later-branch.jsonl', [
        event('task_started', 'compacted-turn'), complete('compacted-turn', 'compact-1'),
        event('task_complete', 'compacted-turn'),
      ]);
      app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
        { turnId: 'compacted-turn', item: { type: 'contextCompaction', id: 'compact-1' } },
      ] });
      const later = await adapter.readNativePage(run, { limit: 6 });
      expect(later.sourceViewId).not.toBe(newest.sourceViewId);
      expect(later.items).toEqual([{
        id: 'codex:compacted-turn:compact-1', kind: 'compaction', groupingId: 'compacted-turn', sessionId: run.sessionId,
        status: 'complete',
      }]);
    } finally {
      await rm(sessionsRoot, { recursive: true, force: true });
    }
  });

  it('keeps a native compaction summary across rollout growth and discards it after an in-place rewrite', async () => {
    const sessionsRoot = await mkdtemp(resolve(tmpdir(), 'handmux-codex-compact-growth-'));
    const file = resolve(sessionsRoot, 'rollout-replacement.jsonl');
    const { app } = appHarness();
    const run = { agentId: 'codex', sessionId: 'thread-1', paneId: '%1', runId: 'run-1' };
    const adapter = createCodexConversationAdapter({ app, sessionsRoot });
    const retained = { turnId: 'turn-compact', item: { type: 'contextCompaction', id: 'compact-id' } };
    const expected = { kind: 'compaction', id: 'codex:turn-compact:compact-id', summary: 'Retained summary' };
    const line = (type: string, payload: object) => JSON.stringify({ type, payload }) + '\n';
    const event = (type: string, payload: object = {}) => line('event_msg', {
      type, turn_id: retained.turnId, ...payload,
    });
    const padding = line('world_state', { data: 'x'.repeat(1024 * 1024) });
    try {
      app.conversationHistoryMetadata.mockResolvedValue({ path: file, historyMode: 'paginated' });
      app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [retained] });
      await writeFile(file, event('task_started') + line('compacted', { message: 'Retained summary' })
        + event('item_completed', { thread_id: run.sessionId, item: { type: 'ContextCompaction', id: 'compact-id' } })
        + event('task_complete') + padding);
      await adapter.discoverNative(run);
      const initial = await adapter.readNativePage(run, { limit: 10 });
      expect.soft(initial.items).toMatchObject([expected]);

      // The compact item stays in the native page even when its raw proof ages out of the seek limit.
      await appendFile(file, padding.repeat(16));
      const afterGrowth = await adapter.readNativePage(run, { limit: 10 });
      expect.soft(afterGrowth.items).toMatchObject([expected]);
      expect(afterGrowth.sourceHistoryToken).toBe(initial.sourceHistoryToken);

      await appendFile(file, event('task_started') + line('compacted', { message: 'One candidate' })
        + line('compacted', { message: 'Another candidate' })
        + event('item_completed', { thread_id: run.sessionId, item: { type: 'ContextCompaction', id: 'compact-id' } })
        + event('task_complete') + padding.repeat(2));
      const ambiguous = await adapter.readNativePage(run, { limit: 10 });
      expect.soft(ambiguous.items[0]).not.toHaveProperty('summary');
      expect(ambiguous.sourceHistoryToken).toBe(initial.sourceHistoryToken);

      await writeFile(file, padding.repeat(20));
      const afterRewrite = await adapter.readNativePage(run, { limit: 10 });
      expect(afterRewrite.items[0]).toMatchObject({ kind: 'compaction', id: expected.id });
      expect(afterRewrite.items[0]).not.toHaveProperty('summary');
      expect(afterRewrite.sourceHistoryToken).toBe(initial.sourceHistoryToken);
    } finally {
      await rm(sessionsRoot, { recursive: true, force: true });
    }
  });

  it('keeps native answers across pages and rejects an answer to a reverted question', async () => {
    const prompt = [{ title: 'Which region?' }];
    const questions = codexQuestions('removed-question', prompt)!;
    const { service, lease, harness } = await setup([{
      i: 0, id: 'removed-question', type: 'text', role: 'assistant', questions, ts: undefined,
    }]);
    harness.app.conversationHistoryMetadata.mockResolvedValue({
      path: '/sessions/rollout-2026-12-11T17-00-00-019b0a1e-a000-7000-8000-000000000002.jsonl', historyMode: 'paginated',
    });
    const answer = '<send_user_message_question_reply>' + JSON.stringify([{
      questionItemId: '["request_user_input_async","retained-question",0]', question: prompt[0]!.title, answer: 'East',
    }]) + '</send_user_message_question_reply>';
    const native = [
      { turnId: 'latest', item: { id: 'answer', type: 'userMessage', content: [{ type: 'text', text: answer }] } },
      ...Array.from({ length: 50 }, (_, index) => ({
        turnId: 'later', item: { id: `reply-${index}`, type: 'agentMessage', text: 'reply' },
      })),
      { turnId: 'first', item: { id: 'retained-question', type: 'agentMessage', delivery: 'async', text: 'Which region?', questions: prompt } },
    ];
    harness.app.listConversationHistoryItems.mockImplementation(async (_pane, _thread, request) => {
      const offset = Number(request?.cursor ?? 0);
      const end = offset + (request?.limit ?? 50);
      return { data: native.slice(offset, end), nextCursor: end < native.length ? String(end) : null };
    });
    // Opening repairs the recent turn even when its question is on the previous page.
    harness.app.observeConversation.mockImplementationOnce(async (_pane, _thread, listener) => {
      listener({ type: 'completed', threadId: 'thread-1', turnId: 'first', itemId: 'retained-question',
        text: 'Which region?', delivery: 'async', questions: prompt, observationSnapshot: true });
      return { cursor: 20, close: harness.close };
    });
    const events: ConversationEvent[] = [];
    const handle = await service.open(lease, {}, event => { events.push(event); });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(events.filter(event => event.type.startsWith('item.'))).toEqual([]);
    } finally { await handle.close(); }
    const latest = await service.readPage(lease.ref, { limit: 50 });
    if (latest.status !== 'ok') throw new Error('expected latest page');
    const older = await service.readPage(lease.ref, { limit: 50, before: latest.page.previousCursor! });
    expect(older).toMatchObject({
      status: 'ok', page: { items: [{ questions: [{ answered: true }] }, { id: 'codex:later:reply-49' }] },
    });
    const first = older.status === 'ok' && older.page.items[0];
    if (!first || first.kind !== 'message' || !first.questions?.[0]) throw new Error('expected original question');
    expect(latest.page.items.at(-1)?.extensions?.['conversation.questionReplies']).toEqual([
      { questionId: first.questions[0].id, prompt: 'Which region?', answer: 'East' },
    ]);
    expect(await service.send(lease, {
      questionId: questions[0]!.id, clientRequestId: 'question-answer:' + questions[0]!.id, text: 'East', delivery: 'prompt',
    })).toMatchObject({ status: 'rejected', reason: 'conflict' });
    expect(harness.app.dispatchSteer).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'unknown'] as const)('can answer a retained question after reverting an %s answer', async (receipt) => {
    const { runtime, lease, harness } = await setup();
    const store = new MemoryConversationStateStore();
    const openService = () => new ConversationService({
      runs: runtime,
      adapters: { codex: createCodexConversationAdapter({ app: harness.app }) },
      store,
      activitySource: { read: async () => ({
        activity: 'working', activeTurn: { state: 'active', nativeTurnId: 'turn-new' },
        revision: 1, epoch: lease.ref.runId,
      }) },
    });
    let service = openService();
    const question = { turnId: 'retained', item: {
      id: 'question', type: 'agentMessage', delivery: 'async', text: 'Which region?',
      questions: [{ title: 'Which region?' }],
    } };
    const metadata = (name: string) => ({
      path: '/sessions/' + name + '.jsonl', historyMode: 'paginated' as const,
    });
    const readQuestion = async () => {
      const result = await service.readPage(lease.ref, { limit: 20 });
      if (result.status !== 'ok') throw new Error('expected current history');
      const item = result.page.items[0];
      if (item?.kind !== 'message' || !item.questions?.[0]) throw new Error('expected retained question');
      return { viewId: result.page.viewId, question: item.questions[0] };
    };
    const request = (id: string, text: string) => ({
      delivery: 'prompt' as const, clientRequestId: 'question-answer:' + id, questionId: id, text,
    });
    harness.app.conversationHistoryMetadata.mockResolvedValue(metadata('first-replacement'));
    harness.app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [question] });
    const before = await readQuestion();
    if (receipt === 'unknown') harness.app.dispatchSteer.mockRejectedValueOnce(new Error('lost native response'));
    const priorRequest = request(before.question.id, 'East');
    expect(await service.send(lease, priorRequest)).toMatchObject({ status: receipt });
    expect(await service.send(lease, priorRequest)).toMatchObject({ status: receipt });
    expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(1);

    service = openService();
    expect((await readQuestion()).question.id).toBe(before.question.id);
    expect(await service.send(lease, priorRequest)).toMatchObject({ status: receipt });
    expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(1);

    if (receipt === 'accepted') {
      const text = '<send_user_message_question_reply>\n' + JSON.stringify([{
        questionItemId: '["request_user_input_async","question",0]', question: 'Which region?', answer: 'East',
      }]) + '\n</send_user_message_question_reply>';
      harness.app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [
        { turnId: 'answer-turn', item: { id: 'answer', type: 'userMessage', clientId: priorRequest.clientRequestId,
          content: [{ type: 'text', text }] } }, question,
      ] });
      expect((await readQuestion()).question.answered).toBe(true);
    }

    service = openService();
    harness.app.conversationHistoryMetadata.mockResolvedValue(metadata('second-replacement'));
    harness.app.listConversationHistoryItems.mockResolvedValue({ nextCursor: null, data: [question] });
    const after = await readQuestion();
    expect(after.viewId).not.toBe(before.viewId);
    expect(after.question.answered).toBeUndefined();
    const previousReceipt = await service.send(lease, priorRequest);
    expect(previousReceipt.status).toBe(receipt);
    expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(1);
    expect(await service.send(lease, request(after.question.id, 'West'))).toMatchObject({ status: 'accepted' });
    expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(2);
  });

  it('binds each async answer to the native call identity and replays terminal answers as readable history', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-question-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>) => JSON.stringify({ type: 'response_item', payload }) + '\n';
    const nativeId = 'call_async_1';
    const questions = [{ title: 'Which region?', options: ['North', 'South'] }, { title: 'Why?' }];
    try {
      await writeFile(file, row({ type: 'function_call', id: 'fc_123', call_id: nativeId,
        name: 'request_user_input_async', arguments: JSON.stringify({ questions }) })
        + row({ type: 'function_call_output', call_id: nativeId, output: '{"accepted":true}' }));
      const { service, lease, harness } = await setup([], 25, createTranscriptReader(),
        15_000, null, async () => file);
      const read = async () => {
        const result = await service.readPage(lease.ref, { limit: 20 });
        if (result.status !== 'ok') throw new Error('no page');
        return result.page.items;
      };
      const [question] = await read();
      expect(question).toMatchObject({ kind: 'message', role: 'assistant', questions: [
        { prompt: 'Which region?', options: ['North', 'South'] }, { prompt: 'Why?' },
      ] });
      if (question?.kind !== 'message' || !question.questions) throw new Error('no questions');
      const [first, second] = question.questions;
      expect(first!.id).not.toBe(second!.id);
      const req = (id: string) => ({ delivery: 'prompt' as const, clientRequestId: 'question-answer:' + id,
        questionId: id, text: 'Near family' });
      expect(await service.send(lease, req('missing'))).toMatchObject({ status: 'rejected' });
      expect(await service.send(lease, { ...req(second!.id), text: '   ' })).toMatchObject({ status: 'rejected' });
      const envelope = '<send_user_message_question_reply>\n'
        + JSON.stringify([{ answer: 'Near family', question: 'Why?',
          questionItemId: '["request_user_input_async","call_async_1",1]' }])
        + '\n</send_user_message_question_reply>';
      expect(await service.send(lease, req(second!.id))).toMatchObject({ status: 'accepted' });
      expect(harness.app.dispatchSteer).toHaveBeenCalledWith('%1', 'thread-1', envelope,
        req(second!.id).clientRequestId, expect.objectContaining({kind: 'start-turn-fallback'}), expect.any(Object));
      const user = (text: string) => row({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
      await appendFile(file, user('Example: ' + envelope) + row({ type: 'message', role: 'user',
        content: [{ type: 'input_image', image_url: 'image' }, { type: 'input_text', text: envelope }] }));
      expect((await read())[0]).not.toHaveProperty('questions.1.answered');
      await appendFile(file, user(envelope));
      const history = await read();
      expect(history[0]).toMatchObject({ questions: [{ id: first!.id }, { id: second!.id, answered: true }] });
      expect(history[0]).not.toHaveProperty('questions.0.answered');
      expect(history.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'Near family' }] });
      expect(history.at(-1)?.extensions?.['conversation.questionReplies']).toEqual([
        { questionId: second!.id, prompt: 'Why?', answer: 'Near family' },
      ]);
      expect(history[1]?.extensions).toBeUndefined();
      // Older clients identify a whole message. Preserve order and embedded blank lines without guessing IDs.
      const replies = [{ questionItemId: nativeId, question: 'Which region?', answer: 'North' },
        { questionItemId: nativeId, question: 'Why?', answer: 'Free text\n\nsecond paragraph' }];
      await appendFile(file, user('<send_user_message_question_reply>' + JSON.stringify(replies)
        + '</send_user_message_question_reply>'));
      const legacy = (await read()).at(-1);
      expect(legacy?.extensions?.['conversation.questionReplies']).toEqual([
        { messageId: question.id, prompt: 'Which region?', answer: 'North' },
        { messageId: question.id, prompt: 'Why?', answer: 'Free text\n\nsecond paragraph' },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sends an answer immediately into the active turn while ordinary text stays queued', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-queued-answer-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>) => JSON.stringify({ type: 'response_item', payload }) + '\n';
    try {
      await writeFile(file, row({ type: 'function_call', call_id: 'call_q', name: 'request_user_input_async',
        arguments: '{"questions":[{"title":"Why?"}]}' })
        + row({ type: 'function_call_output', call_id: 'call_q', output: '{"accepted":true}' }));
      const { lease, runtime, adapter, harness } = await setup([], 25, createTranscriptReader(), 15_000, null, async () => file);
      const service = new ConversationService({ runs: runtime, adapters: { codex: adapter },
        activitySource: { read: async () => ({ activity: 'working', activeTurn: { state: 'active', nativeTurnId: 'turn' },
          revision: 1, epoch: 'epoch' }) } });
      const history = await service.readPage(lease.ref, { limit: 10 });
      const item = history.status === 'ok' && history.page.items[0];
      if (!item || item.kind !== 'message' || !item.questions) throw new Error('no question');
      const questionId = item.questions[0]!.id;
      const request = { questionId, text: 'my answer', delivery: 'prompt' as const,
        clientRequestId: 'question-answer:' + questionId };
      expect(await service.send(lease, { delivery: 'prompt', text: 'my answer', clientRequestId: 'ordinary' }))
        .toMatchObject({ status: 'queued' });
      const resume = await service.pauseSessionDelivery({ agentId: 'codex', sessionId: 'thread-1' });
      expect(await service.send(lease, request)).toMatchObject({ status: 'rejected', nativeMutation: false });
      resume();
      harness.app.dispatchSteer.mockResolvedValueOnce({busy: true});
      expect(await service.send(lease, request)).toMatchObject({status: 'rejected', nativeMutation: false});
      expect(await service.send(lease, request)).toMatchObject({ status: 'accepted' });
      expect(await service.send(lease, request)).toMatchObject({ status: 'accepted' });
      expect(await service.send(lease, {...request, text: 'changed'})).toMatchObject({ status: 'rejected', reason: 'conflict' });
      expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(2);
      expect(harness.app.dispatchSteer).toHaveBeenCalledWith('%1', 'thread-1',
        expect.stringContaining('my answer'), request.clientRequestId,
        expect.objectContaining({ kind: 'steer-active-turn', nativeTurnId: 'turn' }), expect.any(Object));
      expect((await service.queueSnapshot(lease)).items.map((entry) => entry.id)).toEqual(['ordinary']);
      const answer = { questionItemId: '["request_user_input_async","call_q",0]', question: 'Why?', answer: 'PC answer' };
      await appendFile(file, row({ type: 'message', role: 'user', content: [{ type: 'input_text',
        text: '# Context from my IDE setup:\nContext\n## My request for Codex:\n<send_user_message_question_reply>\n'
          + JSON.stringify(answer) + '\n</send_user_message_question_reply>' }] }));
      const updated = await service.readPage(lease.ref, { limit: 10 });
      expect(updated.status === 'ok' && updated.page.items[0]).toMatchObject({ questions: [{ answered: true }] });
      expect((await service.queueSnapshot(lease)).items.map((entry) => entry.id)).toEqual(['ordinary']);
      expect(harness.app.dispatchPrompt).not.toHaveBeenCalled();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('discards an unsent legacy queued answer and only submits after explicit reconfirmation', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-restore-answer-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>) => JSON.stringify({ type: 'response_item', payload }) + '\n';
    try {
      await writeFile(file, row({ type: 'function_call', call_id: 'call_restore', name: 'request_user_input_async',
        arguments: '{"questions":[{"title":"Proceed?"}]}' })
        + row({ type: 'function_call_output', call_id: 'call_restore', output: '{"accepted":true}' }));
      const { lease, runtime, adapter, harness } = await setup([], 25, createTranscriptReader(), 15_000, null, async () => file);
      const store = new MemoryConversationStateStore();
      const options = { runs: runtime, store, adapters: { codex: adapter },
        activitySource: { read: async () => ({ activity: 'idle' as const, activeTurn: { state: 'none' as const },
          revision: 1, epoch: 'epoch' }) } };
      const first = new ConversationService(options);
      await first.pauseSessionDelivery({ agentId: 'codex', sessionId: 'thread-1' });
      const page = await first.readPage(lease.ref, { limit: 5 });
      const item = page.status === 'ok' && page.page.items[0];
      if (!item || item.kind !== 'message' || !item.questions) throw new Error('no question');
      const questionId = item.questions[0]!.id;
      const request = { questionId, clientRequestId: 'question-answer:' + questionId, text: 'Yes', delivery: 'prompt' as const };
      const now = Date.now();
      store.save({ version: 2, ledgerRevision: 1, cycles: [
        { agentId: 'codex', sessionId: 'thread-1', state: 'awaiting_non_idle', revision: 1,
          ownerSubmissionId: request.clientRequestId, activityEpoch: 'epoch', baselineRevision: 1 },
      ], submissions: [
        { agentId: 'codex', sessionId: 'thread-1', questionId, clientRequestId: request.clientRequestId,
          text: 'Yes', payloadHash: createHash('sha256').update('Yes').digest('hex'), state: 'queued',
          revision: 1, queueOrderKey: 'old-question', createdAt: now, updatedAt: now },
      ] });
      const restored = new ConversationService(options);
      const nextStartup = new ConversationService(options);
      expect((await nextStartup.queueSnapshot(lease)).items).toEqual([]);
      expect(harness.app.dispatchSteer).not.toHaveBeenCalled();
      harness.app.dispatchSteer.mockRejectedValueOnce(new Error('RPC acknowledgement lost'));
      expect(await restored.send(lease, request)).toMatchObject({status: 'unknown'});
      const again = new ConversationService(options);
      expect(await again.send(lease, request)).toMatchObject({status: 'unknown'});
      expect((await again.queueSnapshot(lease)).items).toEqual([]);
      expect(harness.app.dispatchSteer).toHaveBeenCalledTimes(1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('reconciles one accepted question across a live item and a rollout without matching turn metadata', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-question-overlay-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>) => JSON.stringify({ type: 'response_item', payload }) + '\n';
    const questions = [{ title: 'Continue?' }];
    let stream: Awaited<ReturnType<ConversationService['open']>> | undefined;
    try {
      await writeFile(file, row({ type: 'function_call', id: 'fc', call_id: 'native', name: 'request_user_input_async',
        arguments: JSON.stringify({ questions }) }));
      const { service, lease, harness } = await setup([], 25, createTranscriptReader(), 15_000, null, async () => file);
      const events: ConversationEvent[] = [];
      stream = await service.open(lease, {}, (event) => { events.push(event); });
      const before = await service.readPage(lease.ref, { limit: 10 });
      expect(before.status === 'ok' && before.page.items).toEqual([]);
      harness.emit({ type: 'completed', threadId: 'thread-1', turnId: 'turn', itemId: 'native',
        text: 'Continue?', delivery: 'async', questions });
      await vi.waitFor(() => expect(events.some((e) => e.type === 'item.settled')).toBe(true));
      const settled = events.find((e) => e.type === 'item.settled');
      await appendFile(file, row({ type: 'function_call_output', call_id: 'native', output: '{"accepted":true}' }));
      await vi.waitFor(() => expect(events.some((e) => e.type === 'history.changed')).toBe(true));
      const page = await service.readPage(lease.ref, { limit: 10 });
      expect(page.status === 'ok' && page.page.items).toMatchObject([{ id: settled?.durableItemId,
        kind: 'message', questions: [{ prompt: 'Continue?' }] }]);
    } finally { await stream?.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it('shows accepted async messages in the conversation when the receipt arrives', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-async-message-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>): string => (
      `${JSON.stringify({ type: 'response_item', payload })}\n`
    );
    const message = '**进度**\n\n已完成第一步。';
    const call = (id: string, name: string, text: string): string => row({
      type: 'function_call', id, call_id: id, name, arguments: JSON.stringify({ message: text }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-1' },
    });
    const receipt = (id: string, accepted: boolean): string => row({
      type: 'function_call_output', call_id: id, output: JSON.stringify({ accepted }),
    });
    let handle: Awaited<ReturnType<ConversationService['open']>> | undefined;
    try {
      await writeFile(file, call('notification', 'send_message_to_user_async', message));
      const { service, lease } = await setup([], 25, createTranscriptReader(),
        15_000, null, async () => file);
      const events: ConversationEvent[] = [];
      handle = await service.open(lease, {}, (event) => { events.push(event); });
      const opening = await service.readPage(lease.ref, { limit: 20 });
      if (opening.status !== 'ok') throw new Error('expected opening history');
      const id = opening.page.items[0]?.id;
      expect(opening.page.items.map((item) => item.kind)).toEqual(['tool_call']);

      await appendFile(file, receipt('notification', true)
        + call('rejected', 'send_message_to_user_async', '未送达') + receipt('rejected', false)
        + call('ordinary', 'other_tool', '普通工具参数') + receipt('ordinary', true));
      await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
      const updated = await service.readPage(lease.ref, { limit: 20 });
      if (updated.status !== 'ok') throw new Error('expected updated history');
      expect(updated.page.items.map((item) => item.kind)).toEqual([
        'message', 'tool_call', 'tool_result', 'tool_call', 'tool_result',
      ]);
      expect(updated.page.items[0]).toMatchObject({
        id, kind: 'message', role: 'assistant', groupingId: 'turn-1',
        content: [{ type: 'text', text: message }],
      });
    } finally {
      await handle?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('opens the latest rollout page without a full read and fetches preceding items on demand', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-tail-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (index: number): string => `${JSON.stringify({
      type: 'response_item', payload: {
        type: 'message', id: `item-${index}`, role: 'assistant',
        content: [{ type: 'output_text', text: `${index} ${'内容'.repeat(4_000)}` }],
        internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
      },
    })}\n`;
    const reader = transcriptReader as Required<TranscriptReader>;
    const fullRead = vi.spyOn(reader, 'readSnapshot');
    const fullPrefix = vi.spyOn(reader, 'readPrefixSnapshot');
    let handle: Awaited<ReturnType<ConversationService['open']>> | undefined;
    try {
      await writeFile(file, Array.from({ length: 300 }, (_, index) => row(index)).join(''));
      const { adapter, service, lease } = await setup([], 10_000, transcriptReader, 15_000,
        null, async () => file);
      handle = await service.open(lease, {}, () => {});
      const opening = await service.readPage(lease.ref, {
        limit: 50, expectedHistoryVersion: handle.checkpoint.historyVersion,
      });
      if (opening.status !== 'ok') throw new Error('expected opening page');
      expect(opening.page.items.map((item) => item.id)).toEqual(Array.from(
        { length: 50 }, (_, index) => `codex:turn:item-${250 + index}`,
      ));
      expect(opening.page.hasMore).toBe(true);
      expect(fullRead).not.toHaveBeenCalled();
      expect(fullPrefix).not.toHaveBeenCalled();

      const session = { agentId: 'codex', sessionId: 'thread-1' };
      const beforeAppend = await adapter.readNativePage(session, { limit: 50 });
      await appendFile(file, '{"type":"event_msg","payload":{}}\n' + row(300).slice(0, -1));
      const incomplete = await adapter.readNativePage(session, { limit: 50 });
      expect(incomplete.sourceHistoryToken).toBe(beforeAppend.sourceHistoryToken);
      expect(incomplete.items.at(-1)?.id).toBe('codex:turn:item-299');
      await appendFile(file, '\n');
      const previous = await adapter.readNativePage(session, {
        limit: 50, beforeSourceCursor: beforeAppend.previousSourceCursor!,
      });
      const latest = await adapter.readNativePage(session, { limit: 50 });
      expect(previous.items.map((item) => item.id)).toEqual(Array.from(
        { length: 50 }, (_, index) => `codex:turn:item-${200 + index}`,
      ));
      expect(previous.sourceHistoryToken).toBe(latest.sourceHistoryToken);
      expect(latest.sourceHistoryToken).not.toBe(beforeAppend.sourceHistoryToken);
      expect(latest.items.at(-1)?.id).toBe('codex:turn:item-300');
      expect(fullRead).not.toHaveBeenCalled();
      expect(fullPrefix).not.toHaveBeenCalled();
    } finally {
      await handle?.close();
      fullRead.mockRestore();
      fullPrefix.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { retracted: false, oneRow: false },
    { retracted: true, oneRow: false },
    { retracted: true, oneRow: true },
  ])('pages a short rollout tail ($retracted retracted, $oneRow one row)', async ({ retracted, oneRow }) => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-short-tail-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>): string => `${JSON.stringify({
      type: 'response_item', payload,
    })}\n`;
    const reply = (text: string, id?: string): string => row({
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text }],
      ...(id ? { id, internal_chat_message_metadata_passthrough: { turn_id: 'turn' } } : {}),
    });
    const fullRead = vi.spyOn(transcriptReader as Required<TranscriptReader>, 'readSnapshot');
    const fullPrefix = vi.spyOn(transcriptReader as Required<TranscriptReader>, 'readPrefixSnapshot');
    let handle: Awaited<ReturnType<ConversationService['open']>> | undefined;
    try {
      const padding = row({ type: 'unrecognized', padding: 'a'.repeat(256 * 1024) }).repeat(68);
      const earlierIds = oneRow ? Array.from({ length: 60 }, (_, i) => `older-${i}`) : ['older'];
      await writeFile(file, earlierIds.map((id) => reply('older reply', id)).join('') + padding
        + reply('legacy reply') + reply('first recent', 'recent-1') + (oneRow ? '' : reply('last recent', 'recent-2')));
      const { service, lease, harness } = await setup([], 10_000, transcriptReader, 15_000, null, async () => file);
      const descriptor = await service.discover(lease.ref);
      expect(fullRead).not.toHaveBeenCalled();
      if (!descriptor) throw new Error('expected conversation descriptor');

      handle = await service.open(lease, { expectedViewId: descriptor.viewId }, () => {});
      const latest = await service.readPage(lease.ref, {
        limit: 50, expectedHistoryVersion: handle.checkpoint.historyVersion,
      });
      if (latest.status !== 'ok') throw new Error('expected latest page');
      expect(latest.page.items.map((item) => item.id)).toEqual(
        oneRow ? ['codex:turn:recent-1'] : ['codex:turn:recent-1', 'codex:turn:recent-2'],
      );
      expect(latest.page.hasMore).toBe(true);
      expect(latest.page.previousCursor).toBeTruthy();
      expect(fullRead).not.toHaveBeenCalled();
      expect(fullPrefix).not.toHaveBeenCalled();

      let historyVersion = latest.page.historyVersion;
      if (retracted) {
        await handle.close();
        harness.app.compactorItemKeys.mockResolvedValue(['turn\0recent-1']);
        handle = await service.open(lease, { expectedViewId: descriptor.viewId }, () => {});
        historyVersion = handle.checkpoint.historyVersion;
      }
      const older = await service.readPage(lease.ref, { limit: 50, before: latest.page.previousCursor! });
      expect(older).toMatchObject({ status: 'ok', page: {
        viewId: latest.page.viewId, historyVersion, hasMore: oneRow,
      } });
      if (older.status !== 'ok') throw new Error('expected older page');
      expect(older.page.items.slice(0, -1).map((item) => item.id))
        .toEqual(earlierIds.slice(-49).map((id) => `codex:turn:${id}`));
      expect(older.page.items.at(-1)).toMatchObject({ content: [{ type: 'text', text: 'legacy reply' }] });
      if (oneRow) {
        const first = await service.readPage(lease.ref, { limit: 50, before: older.page.previousCursor! });
        expect(first).toMatchObject({ status: 'ok', page: {
          viewId: latest.page.viewId, historyVersion, hasMore: false,
          items: earlierIds.slice(0, -49).map((id) => ({ id: `codex:turn:${id}` })),
        } });
      }
      if (!retracted) expect(fullPrefix).toHaveBeenCalledOnce();
    } finally {
      await handle?.close();
      fullRead.mockRestore();
      fullPrefix.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { position: 'inside', pending: false },
    { position: 'outside', pending: false },
    { position: 'inside', pending: true },
    { position: 'outside', pending: true },
    { position: 'before latest', pending: true },
  ])('opens a question snapshot ($position the bounded rollout window, pending $pending)', async ({ position, pending }) => {
      const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-short-tail-question-'));
      const file = resolve(dir, 'rollout.jsonl');
      const row = (payload: Record<string, unknown>): string => `${JSON.stringify({
        type: 'response_item', payload,
      })}\n`;
      const questions = [{ title: 'Continue?' }];
      const question = row({ type: 'function_call', id: 'fc', call_id: 'native',
        name: 'request_user_input_async', arguments: JSON.stringify({ questions }) })
        + row({ type: 'function_call_output', call_id: 'native', output: '{"accepted":true}' });
      const padding = row({ type: 'unrecognized', padding: 'a'.repeat(256 * 1024) }).repeat(68);
      const stableReply = (id: string) => row({
        type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text: 'recent reply' }],
        internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
      });
      const fullPrefix = vi.spyOn(transcriptReader as Required<TranscriptReader>, 'readPrefixSnapshot');
      let handle: Awaited<ReturnType<ConversationService['open']>> | undefined;
      try {
        const manyReplies = position === 'before latest';
        const replyIds = manyReplies ? Array.from({ length: 55 }, (_, i) => `recent-${i}`) : ['recent'];
        const legacyReply = manyReplies ? '' : row({
          type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'legacy reply' }],
        });
        await writeFile(file, (position === 'outside' ? question + padding : padding + question)
          + legacyReply + replyIds.map(stableReply).join(''));
        const { service, lease, harness } = await setup([], 25, transcriptReader, 150, null, async () => file);
        const [currentQuestion] = codexQuestions('native', questions)!;
        if (pending) {
          harness.app.currentQuestion.mockImplementation((_pane, _thread, id, durable) =>
            id === currentQuestion!.id ? currentQuestion : durable);
        }
        let observeAnswers: ((answers: CodexAnswerEntry[]) => void) | undefined;
        harness.app.observeConversation.mockImplementationOnce(async (_pane, _thread, listener, onQuestionAnswers) => {
          observeAnswers = onQuestionAnswers;
          listener({ type: 'completed', threadId: 'thread-1', turnId: 'turn', itemId: 'native',
            text: 'Continue?', delivery: 'async', questions, observationSnapshot: true });
          return { cursor: 20, close: harness.close };
        });
        const descriptor = await service.discover(lease.ref);
        if (!descriptor) throw new Error('expected conversation descriptor');
        const events: ConversationEvent[] = [];
        handle = await service.open(lease, { expectedViewId: descriptor.viewId }, (event) => { events.push(event); });
        const latest = await service.readPage(lease.ref, {
          limit: 50, expectedHistoryVersion: handle.checkpoint.historyVersion,
        });
        if (latest.status !== 'ok') throw new Error('expected live page');
        if (pending) {
          expect(latest.page.items.map((item) => item.id)).toEqual(replyIds.slice(-50).map((id) => `codex:turn:${id}`));
          expect(fullPrefix).not.toHaveBeenCalled();
          await vi.waitFor(() => expect(events.filter((event) => event.type === 'item.settled')).toMatchObject([
            { item: { questions: [{ id: currentQuestion!.id, prompt: 'Continue?' }] } },
          ]));
          const overlay = events.find((event) => event.type === 'item.settled');
          if (!overlay?.item || !latest.page.previousCursor) throw new Error('expected a live question and older history');
          const older = await service.readPage(lease.ref, { limit: 50, before: latest.page.previousCursor });
          expect(older).toMatchObject({ status: 'ok', page: { items: expect.arrayContaining([
            expect.objectContaining({ id: overlay.item.id }),
          ]) } });
          observeAnswers?.([{ questionItemId: currentQuestion!.nativeId, question: 'Continue?', answer: 'Yes' }]);
          await vi.waitFor(() => expect(events.filter((event) => event.type === 'item.settled').at(-1)).toMatchObject({
            item: { questions: [{ id: currentQuestion!.id, answered: true }] },
          }));
          await appendFile(file, row({
            type: 'message', id: 'later', role: 'assistant', content: [{ type: 'output_text', text: 'later reply' }],
            internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
          }));
          await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
          expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
          return;
        }
        expect(events.map((event) => event.type)).not.toContain('item.settled');
        if (position === 'inside') {
          expect(latest.page.items.map((item) => item.id)).toEqual(['codex:turn:recent']);
          expect(fullPrefix).not.toHaveBeenCalled();
        } else {
          expect(latest.page.items.some((item) => item.kind === 'message' && item.questions?.length)).toBe(true);
          expect(fullPrefix).toHaveBeenCalledOnce();
        }
      } finally {
        await handle?.close();
        fullPrefix.mockRestore();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('keeps older Goals outside live reconciliation after a tail checkpoint promotes to full history', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-tail-goal-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>): string => (
      `${JSON.stringify({ type: 'response_item', payload })}\n`
    );
    const goal = (id: string): string => row({
      type: 'function_call', id, call_id: id, name: 'create_goal', arguments: '{"objective":"Ship safely"}',
      internal_chat_message_metadata_passthrough: { turn_id: id },
    });
    const fullRead = vi.spyOn(transcriptReader as Required<TranscriptReader>, 'readSnapshot');
    const events: ConversationAdapterEvent[] = [];
    let handle: Awaited<ReturnType<NonNullable<ReturnType<typeof createCodexConversationAdapter>['observeNative']>>>
      | undefined;
    try {
      await writeFile(file, goal('earlier-goal') + Array.from({ length: 100 }, (_, index) => row({
        type: 'message', id: `text-${index}`, role: 'assistant',
        content: [{ type: 'output_text', text: '内容'.repeat(4_000) }],
        internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
      })).join(''));
      const { adapter, harness, lease } = await setup([], 10, transcriptReader, 15_000,
        null, async () => file);
      handle = await adapter.observeNative!(lease, (event) => { events.push(event); });
      const session = { agentId: 'codex', sessionId: 'thread-1' };
      await adapter.readNativePage(session, { limit: 50 });
      expect(fullRead).not.toHaveBeenCalled();

      harness.emit({
        type: 'goal', threadId: 'thread-1', turnId: 'new-goal-turn', event: 'set',
        goal: { objective: 'Ship safely', status: 'active', createdAt: 123 },
      });
      await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
      // This row has no native identity and forces the parser to recover its full line ordinal.
      await appendFile(file, row({
        type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'forced full history' }],
      }));
      await vi.waitFor(() => expect(fullRead).toHaveBeenCalled());
      const callsAfterPromotion = fullRead.mock.calls.length;
      await vi.waitFor(() => expect(fullRead.mock.calls.length).toBeGreaterThan(callsAfterPromotion + 10));
      expect(events.some((event) => event.type === 'history.committed')).toBe(false);

      await appendFile(file, goal('durable-new-goal'));
      await vi.waitFor(() => expect(events.some((event) => event.type === 'history.committed')).toBe(true));
      expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    } finally {
      await handle?.close();
      fullRead.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps deep paging on one immutable revision and pairs a tool with its later output', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-deep-page-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (payload: Record<string, unknown>): string => (
      `${JSON.stringify({ type: 'response_item', payload })}\n`
    );
    const message = (index: number): string => row({
      type: 'message', id: `item-${index}`, role: 'assistant',
      content: [{ type: 'output_text', text: String(index) }],
      internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
    });
    const fullPrefix = vi.spyOn(transcriptReader as Required<TranscriptReader>, 'readPrefixSnapshot');
    try {
      const earlier = Array.from({ length: 100 }, (_, index) => message(index));
      earlier.splice(90, 0, row({
        type: 'function_call', id: 'tool-item', call_id: 'tool-native', name: 'exec_command',
        arguments: '{"cmd":"pwd"}',
        internal_chat_message_metadata_passthrough: { turn_id: 'tool-turn' },
      }));
      await writeFile(file, earlier.join(''));
      // Keep the older visible rows past the bounded seek window without producing visible items.
      const padding = row({ type: 'unrecognized', padding: 'a'.repeat(256 * 1024) });
      await appendFile(file, padding.repeat(68));
      await appendFile(file, row({ type: 'function_call_output', call_id: 'tool-native', output: 'done' }));
      await appendFile(file, Array.from({ length: 51 }, (_, index) => message(100 + index)).join(''));

      const { adapter } = await setup([], 10_000, transcriptReader, 15_000, null, async () => file);
      const session = { agentId: 'codex', sessionId: 'thread-1' };
      const latest = await adapter.readNativePage(session, { limit: 50 });
      expect(latest.items[0]?.id).toBe('codex:turn:item-101');
      expect(fullPrefix).not.toHaveBeenCalled();
      const preceding = await adapter.readNativePage(session, {
        limit: 50, beforeSourceCursor: latest.previousSourceCursor!,
      });
      expect(preceding.sourceHistoryToken).toBe(latest.sourceHistoryToken);
      expect(preceding.items.slice(36, 40).map((item) => item.id)).toEqual([
        'codex:turn:item-89', 'codex:tool-turn:tool-item:call',
        'codex:tool-turn:tool-item:result', 'codex:turn:item-90',
      ]);
      expect(preceding.items[38]).toMatchObject({
        kind: 'tool_result', content: [{ type: 'text', text: 'done' }],
      });
      const older = await adapter.readNativePage(session, {
        limit: 50, beforeSourceCursor: preceding.previousSourceCursor!,
      });
      expect(older.items.at(-1)?.id).toBe('codex:turn:item-52');
      expect(older.sourceHistoryToken).toBe(latest.sourceHistoryToken);
      expect(fullPrefix).toHaveBeenCalledOnce();
    } finally {
      fullPrefix.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('recovers failed history updates across unchanged reads and reopening (tool backfill: %s)', async (toolBackfill) => {
    const dir = await mkdtemp(resolve(tmpdir(), 'handmux-codex-history-'));
    const file = resolve(dir, 'rollout.jsonl');
    const row = (id: string, text: string): string => `${JSON.stringify({
      type: 'response_item', payload: { type: 'message', id, role: 'assistant',
        content: [{ type: 'output_text', text }] },
    })}\n`;
    let handle: Awaited<ReturnType<ConversationService['open']>> | undefined;
    try {
      const call = `${JSON.stringify({ type: 'response_item', payload: {
        type: 'function_call', name: 'exec_command', call_id: 'call-1', arguments: '{"cmd":"pwd"}',
      } })}\n`;
      await writeFile(file, (toolBackfill ? call : '') + row('commentary', 'preparing answer'));
      const reader = createTranscriptReader();
      const { adapter, service, harness, lease } = await setup([], 10_000, reader,
        15_000, async () => (await stat(file)).size,
        async () => file);
      await adapter.readNativePage({ agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 });
      handle = await service.open(lease, {}, () => {});
      await service.readPage(lease.ref, { limit: 20 });
      await appendFile(file, toolBackfill ? `${JSON.stringify({ type: 'response_item', payload: {
        type: 'function_call_output', call_id: 'call-1', output: 'completed tool output',
      } })}\n` : row('final-answer', 'the complete final answer'));
      harness.app.compactorItemKeys.mockRejectedValueOnce(new Error('temporary connection failure'));
      const previousReads = harness.app.compactorItemKeys.mock.calls.length;
      harness.emit({ type: 'conversationSnapshot', threadId: 'thread-1', cursor: 21, messages: [] });
      await vi.waitFor(() => expect(harness.app.compactorItemKeys.mock.calls.length).toBeGreaterThan(previousReads));
      if (toolBackfill) await appendFile(file, row('final-answer', 'the complete final answer'));
      // A failed post-read step must not let an unchanged parser erase the uncommitted update.
      const session = { agentId: 'codex', sessionId: 'thread-1' };
      for (let i = 0; i < 2; i++) {
        const page = await adapter.readNativePage(session, { limit: 20 });
        expect(page.items).toContainEqual(expect.objectContaining({
          kind: 'message', content: [{ type: 'text', text: 'the complete final answer' }],
        }));
        if (toolBackfill) expect(page.items).toContainEqual(expect.objectContaining({
          kind: 'tool_result', content: [{ type: 'text', text: 'completed tool output' }],
        }));
      }
      await handle.close();
      handle = await service.open(lease, {}, () => {});
      const page = await service.readPage(lease.ref, { limit: 20 });
      expect(page.status).toBe('ok');
      if (page.status === 'ok') expect(page.page.items).toContainEqual(expect.objectContaining({
        kind: 'message', content: [{ type: 'text', text: 'the complete final answer' }],
      }));
    } finally {
      await handle?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('publishes provider stream errors as generic warning notices', async () => {
    const { service, harness, lease } = await setup();
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({ type: 'error', message: '⚠ Selected model is at capacity. Please try a different model.' });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
    const settled = events.find((event) => event.type === 'item.settled');
    expect(settled).toMatchObject({ item: { kind: 'notice', level: 'warning', message: expect.stringContaining('Selected model is at capacity') } });
  });

  it.each([
    [{ path: '/Users/alice/assets/picture.png' }, '/Users/alice/assets/picture.png', '~/assets/picture.png'],
    [{ path: '/home/bob/assets/picture.png' }, '/home/bob/assets/picture.png', '~/assets/picture.png'],
    [{ path: 'picture.png', cwd: '/Users/alice/assets' }, '/Users/alice/assets/picture.png', 'picture.png'],
    [{ path: 'picture.png' }, null, 'picture.png'],
    [{ path: '~/assets/picture.png' }, resolve(homedir(), 'assets/picture.png'), '~/assets/picture.png'],
    [{ path: 'picture.png', cwd: '~/assets' }, resolve(homedir(), 'assets/picture.png'), 'picture.png'],
    [{ path: 'C:\\Users\\alice\\picture.png' }, null, '~/picture.png'],
  ])('preserves image download identity separately from display input %j', async (input, imagePath, displayPath) => {
    const { service } = await setup([{
      i: 0, id: 'codex:turn-1:image', turnId: 'turn-1', type: 'tool', role: 'assistant', ts: undefined,
      tool: { name: 'view_image', input, result: '', isError: false },
    }]);
    const result = await service.readPage({ agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 });
    if (result.status !== 'ok') throw new Error('expected history');
    expect(result.page.items[0]).toMatchObject({
      input: { path: displayPath },
      extensions: { 'conversation.tool': { imagePath, input: { path: displayPath } } },
    });
  });

  it('projects only the changed durable suffix after an append', async () => {
    const first: CodexTranscriptMessage = {
      i: 0, id: 'codex:turn-1:user-1', type: 'text', role: 'user', text: 'first', ts: undefined,
    };
    const second: CodexTranscriptMessage = {
      i: 1, id: 'codex:turn-2:user-1', type: 'text', role: 'user', text: 'second', ts: undefined,
    };
    let readCount = 0;
    const reader: TranscriptReader = {
      read: vi.fn(async () => [first, second]) as TranscriptReader['read'],
      readPrefix: vi.fn(async () => [first]) as NonNullable<TranscriptReader['readPrefix']>,
      readSnapshot: vi.fn(async () => {
        readCount += 1;
        if (readCount === 1) return { messages: [first], version: 'v1', changedFrom: 0 };
        const guarded = new Proxy(first, {
          get() { throw new Error('stable prefix was projected again'); },
        });
        return { messages: [guarded, second], version: 'v2', changedFrom: 1 };
      }) as NonNullable<TranscriptReader['readSnapshot']>,
      clear: vi.fn(),
      size: () => 1,
    };
    const { service } = await setup([], 10_000, reader);
    const initial = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    const appended = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    if (initial.status !== 'ok' || appended.status !== 'ok') throw new Error('expected history');
    expect(appended.page.items.map((item) => item.kind === 'message'
      ? item.content[0]?.type === 'text' && item.content[0].text : '')).toEqual(['first', 'second']);
  });

  it('projects the durable rollout into standard items with opaque Core history', async () => {
    const messages: CodexTranscriptMessage[] = [
      {
        i: 0, id: 'codex:turn-1:user-1', turnId: 'turn-1', correlationId: 'request-1',
        type: 'text', role: 'user', text: 'question', ts: '2026-08-12T00:00:00Z',
      },
      {
        i: 1, id: 'codex:turn-1:reason-1', turnId: 'turn-1',
        type: 'thinking', role: 'assistant', text: 'public summary', ts: undefined,
      },
      {
        i: 2, id: 'codex:turn-1:tool-1', turnId: 'turn-1', type: 'tool', role: 'assistant', ts: undefined,
        tool: {
          name: 'apply_patch', input: { file_path: 'src/app.ts', patch: '+new' }, result: 'done',
          isError: false, diff: { added: 1, removed: 0, hunks: [] },
        },
      },
      { i: 3, type: 'compact', summary: 'retained Codex summary', ts: undefined },
      { i: 4, type: 'interrupt', ts: undefined },
      { i: 5, type: 'slash', name: '/compact', args: 'now', result: 'Compacted', ts: undefined },
    ];
    const { service } = await setup(messages);
    const descriptor = await service.discover({ agentId: 'codex', sessionId: 'thread-1' });
    expect(descriptor?.capabilities).toEqual({ history: true, live: 'poll' });
    expect(JSON.stringify(descriptor)).not.toContain('codex-thread:');
    const result = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    if (result.status !== 'ok') throw new Error('expected history');
    expect(result.page.items.map((item) => item.kind)).toEqual([
      'message', 'reasoning_summary', 'tool_call', 'tool_result', 'diff', 'compaction', 'interrupt',
      'notice',
    ]);
    expect(result.page.items.find((item) => item.kind === 'diff')).toMatchObject({
      path: 'src/app.ts', patch: '+new', summary: '+1 -0',
    });
    expect(result.page.items.find((item) => item.kind === 'compaction')).toMatchObject({
      summary: 'retained Codex summary',
    });
    const user = result.page.items.find((item) => item.kind === 'message' && item.role === 'user');
    expect(user).toMatchObject({ groupingId: 'turn-1', correlationId: 'request-1' });
    const tool = result.page.items.find((item) => item.kind === 'tool_call');
    expect(tool).toMatchObject({
      groupingId: 'turn-1',
      extensions: {
        'conversation.tool': expect.objectContaining({
          name: 'apply_patch', result: 'done',
          diff: { added: 1, removed: 0, hunks: [] },
        }),
      },
    });
    expect(tool).not.toHaveProperty('correlationId');
    expect(JSON.stringify(result.page)).not.toContain('/rollout.jsonl');
    expect(result.page.items.find((item) => item.kind === 'notice')).toMatchObject({
      code: 'slash_command',
      extensions: { 'conversation.slash': { name: '/compact', args: 'now', result: 'Compacted' } },
    });
  });

  it('keeps an absolute temporary apply-patch path from invalidating history pagination', async () => {
    const messages: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-1:tool-1', turnId: 'turn-1',
      type: 'tool', role: 'assistant', ts: undefined,
      tool: {
        name: 'apply_patch',
        input: { file_path: '/private/tmp/generated.patch', patch: '+new' },
        result: 'done', isError: false,
        diff: { added: 1, removed: 0, hunks: [] },
      },
    }];
    const { service } = await setup(messages);

    const result = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected history');
    expect(result.page.items.find((item) => item.kind === 'diff')).toEqual(expect.objectContaining({
      kind: 'diff', patch: '+new', summary: '+1 -0',
    }));
    expect(result.page.items.find((item) => item.kind === 'diff')).not.toHaveProperty('path');
  });

  it('requires the pane-owned App Server thread for live capabilities', async () => {
    const { service, harness, lease } = await setup();
    const descriptor = await service.discover(lease.ref);
    expect(descriptor?.capabilities).toEqual({
      history: true, live: 'delta', sendable: true, steer: true, send: ['prompt'], interrupt: true,
    });
    harness.app.discover.mockResolvedValueOnce({ managed: true, threadId: 'another-thread' });
    expect(await service.discover(lease.ref)).toBeNull();
  });

  it('reads an active managed thread before its rollout file exists', async () => {
    const { service, lease } = await setup(
      [], 10_000, fakeReader([]), 15_000,
      async () => 0,
      async () => null,
    );

    expect(await service.discover(lease.ref)).toMatchObject({
      session: { agentId: 'codex', sessionId: 'thread-1' },
      run: lease.ref,
    });
    const result = await service.readPage(lease.ref, { limit: 20 });

    expect(result).toMatchObject({
      status: 'ok',
      page: { sessionId: 'thread-1', items: [], hasMore: false },
    });
  });

  it('requires immutable transcript prefix reads for the opening boundary', () => {
    const harness = appHarness();
    const { readPrefix: _readPrefix, ...reader } = fakeReader([]);

    expect(() => createCodexConversationAdapter({ app: harness.app, reader })).toThrow(
      'Codex Conversation adapter requires immutable transcript prefix reads',
    );
  });

  it('keeps empty tool completion metadata without emitting an empty durable result', async () => {
    const { service } = await setup([{
      i: 0, id: 'codex:turn-1:tool-1', turnId: 'turn-1', type: 'tool', role: 'assistant', ts: undefined,
      tool: {
        name: 'exec_command', input: { cmd: 'true' }, result: '', isError: false,
        outcome: 'success',
      },
    }]);
    const result = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    if (result.status !== 'ok') throw new Error('expected history');
    expect(result.page.items.map((item) => item.kind)).toEqual(['tool_call']);
    expect(result.page.items[0]).toMatchObject({
      kind: 'tool_call',
      extensions: {
        'conversation.tool': expect.objectContaining({ result: '', outcome: 'success' }),
      },
    });
  });

  it('keeps an oversized message and MCP tool readable after boundary clipping and redaction', async () => {
    const oversizedMessage = '你🙂'.repeat(70_000);
    const oversizedResult = JSON.stringify({
      output: '中'.repeat(100_000), apiKey: 'mcp-result-secret',
      endpoint: 'http://localhost:4321/mcp', savedPath: '/Users/alice/mcp-output.json',
    });
    const { service } = await setup([{
      i: 0, id: 'codex:turn-large:assistant', type: 'text', role: 'assistant',
      text: oversizedMessage, ts: undefined,
    }, {
      i: 1, id: 'codex:turn-large:tool', type: 'tool', role: 'assistant', ts: undefined,
      tool: {
        name: 'private-mcp:query',
        input: {
          query: 'keep this', Authorization: 'Bearer input-secret', cookie: 'sid=cookie-secret',
          cwd: '/Users/alice/project', savedPath: '/private/tmp/result.json',
          file_path: 'file:///Users/alice/project/secret.ts',
          endpoint: 'http://127.0.0.1:4321/mcp',
          documentationUrl: 'https://docs.example.com/mcp',
        },
        result: oversizedResult, isError: false, outcome: 'success',
        diff: {
          added: 1, removed: 0,
          hunks: [{
            oldStart: 1, newStart: 1,
            lines: ['+Authorization: Bearer diff-secret /Users/alice/project/file.ts'],
          }],
        },
      },
    }]);

    const result = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    if (result.status !== 'ok') throw new Error('expected readable oversized history');
    const message = result.page.items.find((item) => item.kind === 'message');
    const tool = result.page.items.find((item) => item.kind === 'tool_call');
    const toolResult = result.page.items.find((item) => item.kind === 'tool_result');
    const diff = result.page.items.find((item) => item.kind === 'diff');
    expect(message).toMatchObject({
      status: 'truncated',
      truncation: { reason: 'size_limit', originalBytes: Buffer.byteLength(oversizedMessage) },
    });
    if (!message || message.kind !== 'message' || message.content[0]?.type !== 'text') {
      throw new Error('expected clipped message');
    }
    expect(Buffer.byteLength(message.content[0].text)).toBeLessThanOrEqual(240 * 1024);
    expect(message.content[0].text).not.toContain('\uFFFD');
    expect(tool).toMatchObject({
      status: 'complete',
      input: { query: 'keep this', documentationUrl: 'https://docs.example.com/mcp' },
      extensions: {
        'conversation.tool': expect.objectContaining({
          name: 'private-mcp:query', outcome: 'success', isError: false,
          input: expect.objectContaining({
            query: 'keep this', documentationUrl: 'https://docs.example.com/mcp',
          }),
        }),
      },
    });
    expect(tool).not.toHaveProperty('truncation');
    expect(toolResult).toMatchObject({
      status: 'truncated',
      truncation: { reason: 'size_limit', originalBytes: Buffer.byteLength(oversizedResult) },
    });
    expect(diff).toMatchObject({ status: 'complete' });
    expect(diff).not.toHaveProperty('truncation');
    const serialized = JSON.stringify(result.page);
    expect(serialized).not.toContain('input-secret');
    expect(serialized).not.toContain('diff-secret');
    expect(serialized).not.toContain('cookie-secret');
    expect(serialized).not.toContain('mcp-result-secret');
    expect(serialized).not.toContain('/Users/alice');
    expect(serialized).toContain('/private/tmp/result.json');
    expect(serialized).toContain('~/mcp-output.json');
    expect(serialized).not.toContain('localhost');
    expect(serialized).not.toContain('127.0.0.1');
    expect(Buffer.byteLength(serialized)).toBeLessThan(1024 * 1024);
  });

  it('attributes an oversized native diff only to the diff item', async () => {
    const oversizedDiffLine = `+${'x'.repeat(20 * 1024)}`;
    const nativeDiff = {
      added: 1, removed: 0,
      hunks: [{ oldStart: 1, newStart: 1, lines: [oversizedDiffLine] }],
    };
    const { service } = await setup([{
      i: 0, id: 'codex:turn-large-diff:tool', turnId: 'turn-large-diff',
      type: 'tool', role: 'assistant', ts: undefined,
      tool: {
        name: 'apply_patch', input: { file_path: 'src/app.ts' }, result: 'done',
        isError: false, outcome: 'success', diff: nativeDiff,
      },
    }]);

    const result = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    if (result.status !== 'ok') throw new Error('expected readable oversized diff history');
    const tool = result.page.items.find((item) => item.kind === 'tool_call');
    const diff = result.page.items.find((item) => item.kind === 'diff');

    expect(tool).toMatchObject({ status: 'complete', input: { file_path: 'src/app.ts' } });
    expect(tool).not.toHaveProperty('truncation');
    expect(diff).toMatchObject({
      status: 'truncated',
      truncation: { reason: 'size_limit', originalBytes: Buffer.byteLength(JSON.stringify(nativeDiff)) },
    });
  });

  it('maps App Server text lifecycle and reconciles durable history without a legacy snapshot', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.app.conversationAnswerInfo.mockReturnValue(new Map([['codex:turn-1:agent-1', { phase: 'final_answer' }]]));
    // The user record commonly lands before the final assistant record. This intermediate token must
    // not replace the already-settled live reply with a page that does not contain it yet.
    durable.push({
      i: 0, id: 'codex:turn-1:user-1', type: 'text', role: 'user', text: 'question', ts: undefined,
    });
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: '', completed: false,
    });
    harness.emit({
      type: 'delta', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: 'Hello',
    });
    harness.emit({
      type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'Hello', completed: true,
    });
    await vi.waitFor(() => expect(events).toHaveLength(4));
    expect(events.map((event) => event.type)).toEqual([
      'item.opened', 'item.delta', 'item.delta', 'item.settled',
    ]);
    expect(events.at(-1)).toMatchObject({
      type: 'item.settled', durableItemId: 'codex:turn-1:agent-1',
      item: {
        kind: 'message', role: 'assistant', groupingId: 'turn-1',
        extensions: { 'conversation.answerInfo': { phase: 'final_answer' } },
        content: [{ type: 'text', text: 'Hello' }],
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.some((event) => event.type === 'history.changed')).toBe(false);

    durable.push({
      i: 1, id: 'codex:turn-1:agent-1', type: 'text', role: 'assistant', text: 'Hello', ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.filter((event) => event.type === 'history.changed')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('codex-thread:');
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('never publishes a durable compactor message before its compact marker lands', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-1:user-1', turnId: 'turn-1', itemId: 'user-1',
      type: 'text', role: 'user', text: 'question', ts: undefined,
    }];
    const { service, harness, lease } = await setup(durable, 10);
    harness.app.compactorItemKeys.mockResolvedValue([
      'compact-turn\0compactor-answer',
    ]);
    const events: ConversationEvent[] = [];
    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    const opening = await service.readPage(lease.ref, { limit: 20 });
    if (opening.status !== 'ok') throw new Error('expected opening history');

    durable.push({
      i: 1, id: 'codex:compact-turn:compactor-answer', turnId: 'compact-turn',
      itemId: 'compactor-answer', type: 'text', role: 'assistant',
      text: 'internal retained summary', ts: undefined,
    });
    harness.emit({ type: 'conversationSnapshot', threadId: 'thread-1', cursor: 21, messages: [] });
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(events.some((event) => event.type === 'history.changed')).toBe(false);
    const during = await service.readPage(lease.ref, { limit: 20 });
    if (during.status !== 'ok') throw new Error('expected history during compaction');
    expect(JSON.stringify(during.page)).not.toContain('internal retained summary');

    durable[1] = { i: 2, type: 'compact', summary: 'retained context', ts: undefined };
    harness.emit({ type: 'conversationSnapshot', threadId: 'thread-1', cursor: 22, messages: [] });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    const completed = await service.readPage(lease.ref, { limit: 20 });
    if (completed.status !== 'ok') throw new Error('expected completed history');
    expect(completed.page.items.map((item) => item.kind)).toEqual(['message', 'compaction']);
    expect(JSON.stringify(completed.page)).not.toContain('internal retained summary');
    await handle.close();
  });

  it('keeps the settled frontier across a transient readable rollout candidate', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease, reader } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    durable.push({
      i: 0, id: 'codex:turn-1:user-1', type: 'text', role: 'user', text: 'question', ts: undefined,
    });
    harness.emit({
      type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'answer', completed: true,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    durable.push({
      i: 1, id: 'codex:turn-1:agent-1', type: 'text', role: 'assistant', text: 'answer', ts: undefined,
    });
    const readsBeforeHint = vi.mocked(reader.read).mock.calls.length;
    harness.emit({ type: 'conversationSnapshot', threadId: 'thread-1', cursor: 24, messages: [] });
    await vi.waitFor(() => expect(vi.mocked(reader.read).mock.calls.length).toBeGreaterThan(readsBeforeHint));
    durable.pop();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(events.some((event) => event.type === 'history.changed')).toBe(false);

    durable.push({
      i: 1, id: 'codex:turn-1:agent-1', type: 'text', role: 'assistant', text: 'answer', ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('recognizes a durable Goal whose rollout identity differs from its live identity', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    const goal = { objective: 'Ship safely', status: 'active' as const, createdAt: 10 };
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-goal', event: 'set', goal,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    durable.push({
      i: 0, id: 'codex:turn-goal:goal-context-1', itemId: 'goal-context-1',
      turnId: 'turn-goal', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: goal.objective, status: goal.status }, ts: undefined,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.find((event) => event.type === 'item.settled')).toMatchObject({
      durableItemId: 'codex-goal:10:set',
    });
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('reconciles a live restarted Goal with its durable active set lifecycle', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-goal', event: 'restarted',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    durable.push({
      i: 0, id: 'codex:turn-goal:goal-context-1', itemId: 'goal-context-1',
      turnId: 'turn-goal', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('seeds the durable Goal baseline before processing observer replay', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-old:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-old', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    }];
    let releaseBaseline!: (value: CodexTranscriptMessage[]) => void;
    const baseline = new Promise<CodexTranscriptMessage[]>((resolve) => { releaseBaseline = resolve; });
    const reader: TranscriptReader = {
      read: vi.fn(async () => durable) as TranscriptReader['read'],
      readPrefix: vi.fn(async () => baseline) as NonNullable<TranscriptReader['readPrefix']>,
      clear: vi.fn(),
      size: () => 1,
    };
    const { service, harness, lease } = await setup(durable, 10, reader);
    const events: ConversationEvent[] = [];
    const opening = service.open(lease, {}, (event) => { events.push(event); });
    await vi.waitFor(() => expect(reader.readPrefix).toHaveBeenCalledOnce());
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-new', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    releaseBaseline([...durable]);
    await opening;
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    durable.push({
      i: 1, id: 'codex:turn-new:user-1', turnId: 'turn-new',
      type: 'text', role: 'user', text: 'unrelated durable item', ts: undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.some((event) => event.type === 'history.changed')).toBe(false);

    durable.push({
      i: 2, id: 'codex:turn-new:goal-context-new', itemId: 'goal-context-new',
      turnId: 'turn-new', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('does not let an older differently identified Goal swallow an opening live lifecycle', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-goal:goal-context-1', itemId: 'goal-context-1',
      turnId: 'turn-goal', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', tokensUsed: 1_200 }, ts: undefined,
    }];
    let releaseBaseline!: () => void;
    const baseline = new Promise<void>((resolve) => { releaseBaseline = resolve; });
    const reader: TranscriptReader = {
      read: vi.fn(async () => durable) as TranscriptReader['read'],
      readPrefix: vi.fn(async () => {
        await baseline;
        return durable;
      }) as NonNullable<TranscriptReader['readPrefix']>,
      clear: vi.fn(),
      size: () => 1,
    };
    const { service, harness, lease } = await setup(durable, 10, reader);
    const events: ConversationEvent[] = [];
    const opening = service.open(lease, {}, (event) => { events.push(event); });
    await vi.waitFor(() => expect(reader.readPrefix).toHaveBeenCalledOnce());
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-goal', event: 'restarted',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    releaseBaseline();
    await opening;
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    durable.push({
      i: 1, id: 'codex:turn-next:goal-context-2', itemId: 'goal-context-2',
      turnId: 'turn-next', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', tokensUsed: 0 }, ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('keeps an opening live Goal in the suffix when its durable context lands during the prefix read', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let releasePrefix!: () => void;
    let prefixStarted!: () => void;
    const started = new Promise<void>((resolve) => { prefixStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releasePrefix = resolve; });
    const reader: TranscriptReader = {
      read: vi.fn(async () => durable) as TranscriptReader['read'],
      readPrefix: vi.fn(async () => {
        const snapshot = [...durable];
        prefixStarted();
        await blocked;
        return snapshot;
      }) as NonNullable<TranscriptReader['readPrefix']>,
      clear: vi.fn(),
      size: () => 1,
    };
    const { service, harness, lease } = await setup(durable, 10, reader);
    const events: ConversationEvent[] = [];
    const opening = service.open(lease, {}, (event) => { events.push(event); });
    await started;
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: null, event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    durable.push({
      i: 0, id: 'codex:turn-next:goal-context-new', itemId: 'goal-context-new',
      turnId: 'turn-next', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    releasePrefix();
    await opening;

    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.filter((event) => event.type === 'item.settled')).toHaveLength(1);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('observes an active Goal that arrives while capturing the durable cutoff', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let emitDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      emitDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    emitDuringCutoff = () => harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: null, event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('drops an entire opening assistant lifecycle when the durable prefix already owns it', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let settleDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      settleDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    settleDuringCutoff = () => {
      harness.emit({
        type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        text: '', completed: false,
      });
      harness.emit({
        type: 'delta', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        delta: 'done', completed: false,
      });
      harness.emit({
        type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        text: 'done', completed: true,
      });
      durable.push({
        i: 0, id: 'codex:turn-1:agent-1', itemId: 'agent-1', turnId: 'turn-1',
        type: 'text', role: 'assistant', text: 'done', ts: undefined,
      });
    };
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.filter((event) => event.type.startsWith('item.'))).toEqual([]);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('keeps an opening assistant lifecycle when the same durable id has different content', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let settleDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      settleDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10_000, fakeReader(durable), 1_000, rolloutSize,
    );
    settleDuringCutoff = () => {
      harness.emit({
        type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        text: '', completed: false,
      });
      harness.emit({
        type: 'delta', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        delta: 'live answer', completed: false,
      });
      harness.emit({
        type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        text: 'live answer', completed: true,
      });
      durable.push({
        i: 0, id: 'codex:turn-1:agent-1', itemId: 'agent-1', turnId: 'turn-1',
        type: 'text', role: 'assistant', text: 'different durable answer', ts: undefined,
      });
    };
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.some((event) => event.type === 'item.opened')).toBe(true);
    expect(events.some((event) => event.type === 'item.settled')).toBe(true);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('does not flash a partial opening assistant lifecycle before its late completion', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let streamDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      streamDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    streamDuringCutoff = () => {
      harness.emit({
        type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        text: '', completed: false,
      });
      harness.emit({
        type: 'delta', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
        delta: 'done', completed: false,
      });
      durable.push({
        i: 0, id: 'codex:turn-1:agent-1', itemId: 'agent-1', turnId: 'turn-1',
        type: 'text', role: 'assistant', text: 'done', ts: undefined,
      });
    };
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'done', completed: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.filter((event) => event.type.startsWith('item.'))).toEqual([]);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('uses only post-checkpoint Goal occurrences to cover an opening Goal lifecycle', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-old:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-old', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    }];
    let settleDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      settleDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    const seeded = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    expect(seeded.status).toBe('ok');
    settleDuringCutoff = () => {
      harness.emit({
        type: 'goal', threadId: 'thread-1', turnId: null, event: 'set',
        goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
      });
      durable.push({
        i: 1, id: 'codex:turn-new:goal-context-new', itemId: 'goal-context-new',
        turnId: 'turn-new', type: 'goal', role: 'assistant', event: 'set',
        goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
      });
    };
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 90));

    expect(events.filter((event) => event.type.startsWith('item.'))).toEqual([]);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('does not let a known old Goal cover a real opening lifecycle without a new occurrence', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-old:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-old', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    }];
    let settleDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      settleDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    const seeded = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    expect(seeded.status).toBe('ok');
    settleDuringCutoff = () => harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: null, event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events.some((event) => event.type === 'item.settled')).toBe(true);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('retains an unknown tagged Goal even when old durable history has the same semantics', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-current:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-current', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', tokensUsed: 1_200 }, ts: undefined,
    }];
    let snapshotDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      snapshotDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    const seeded = await service.readPage(
      { agentId: 'codex', sessionId: 'thread-1' }, { limit: 20 },
    );
    expect(seeded.status).toBe('ok');
    snapshotDuringCutoff = () => harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      observationSnapshot: true,
      goal: {
        objective: 'Ship safely', status: 'active', createdAt: 10, tokensUsed: 1_500,
      },
    });
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 90));

    expect(events.some((event) => event.type === 'item.settled')).toBe(true);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('does not let a merely displayed Goal use an older semantic occurrence after reconnect', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-old:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-old', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    }];
    let snapshotDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      snapshotDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    const firstEvents: ConversationEvent[] = [];
    const first = await service.open(lease, {}, (event) => { firstEvents.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-new', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await vi.waitFor(() => expect(firstEvents.some((event) => event.type === 'item.settled')).toBe(true));
    await first.close();

    snapshotDuringCutoff = () => harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-new', event: 'set',
      observationSnapshot: true,
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    const secondEvents: ConversationEvent[] = [];
    const second = await service.open(lease, {}, (event) => { secondEvents.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(secondEvents.some((event) => event.type === 'item.settled')).toBe(true);
    expect(secondEvents.some((event) => event.type === 'stream.gap')).toBe(false);
    await second.close();
    expect(harness.close).toHaveBeenCalledTimes(2);
  });

  it('suppresses a reconnect snapshot only after that Goal lifecycle became durable', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let snapshotDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      snapshotDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    const firstEvents: ConversationEvent[] = [];
    const first = await service.open(lease, {}, (event) => { firstEvents.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
    });
    await vi.waitFor(() => expect(firstEvents.some((event) => event.type === 'item.settled')).toBe(true));
    durable.push({
      i: 0, id: 'codex:turn-current:goal-context', itemId: 'goal-context',
      turnId: 'turn-current', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    await vi.waitFor(() => expect(firstEvents.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
    await first.close();
    expect(harness.close).toHaveBeenCalledOnce();

    snapshotDuringCutoff = () => harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      observationSnapshot: true,
      goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
    });
    const secondEvents: ConversationEvent[] = [];
    const second = await service.open(lease, {}, (event) => { secondEvents.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 90));

    expect(secondEvents.filter((event) => event.type.startsWith('item.'))).toEqual([]);
    expect(secondEvents.some((event) => event.type === 'stream.gap')).toBe(false);
    await second.close();
    expect(harness.close).toHaveBeenCalledTimes(2);
  });

  it("does not treat a tagged Goal's origin setup turn as its next turn", async () => {
    const durable: CodexTranscriptMessage[] = [];
    let snapshotDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      snapshotDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    snapshotDuringCutoff = () => {
      harness.emit({
        type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
        observationSnapshot: true,
        goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
      });
      harness.emit({
        type: 'snapshot', threadId: 'thread-1', turnId: 'turn-current', itemId: 'agent-current',
        text: 'still working', completed: false,
      });
    };
    const events: ConversationEvent[] = [];

    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 90));

    expect(events.some((event) => event.type === 'item.settled')).toBe(true);
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('starts the active Goal deadline for a later setup turn', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let snapshotDuringCutoff = (): void => {};
    const rolloutSize = vi.fn(async () => {
      snapshotDuringCutoff();
      return Number.MAX_SAFE_INTEGER;
    });
    const { service, harness, lease } = await setup(
      durable, 10, fakeReader(durable), 40, rolloutSize,
    );
    snapshotDuringCutoff = () => {
      harness.emit({
        type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
        observationSnapshot: true,
        goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
      });
      harness.emit({
        type: 'snapshot', threadId: 'thread-1', turnId: 'turn-next', itemId: 'agent-next',
        text: 'next turn has no Goal context', completed: false,
      });
    };
    const events: ConversationEvent[] = [];

    await service.open(lease, {}, (event) => { events.push(event); });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'stream.gap')).toBe(true));
    expect(events.filter((event) => event.type === 'stream.gap')).toHaveLength(1);
    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledOnce());
  });

  it('does not let an older identical Goal cover a newly settled lifecycle', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-old:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-old', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    }];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-new', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.some((event) => event.type === 'history.changed')).toBe(false);

    durable.push({
      i: 1, id: 'codex:turn-new:goal-context-new', itemId: 'goal-context-new',
      turnId: 'turn-new', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('does not let a same-turn old Goal swallow a restarted lifecycle', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-current:goal-context-old', itemId: 'goal-context-old',
      turnId: 'turn-current', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', tokensUsed: 1_200 }, ts: undefined,
    }];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20, tokensUsed: 0 },
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    durable.push({
      i: 1, id: 'codex:turn-current:goal-context-new', itemId: 'goal-context-new',
      turnId: 'turn-current', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', tokensUsed: 0 }, ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('lets a replacement Goal supersede an older active card that never became durable', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10, fakeReader(durable), 40);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
    });
    await vi.waitFor(() => expect(
      events.filter((event) => event.type === 'item.settled'),
    ).toHaveLength(1));
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await vi.waitFor(() => expect(
      events.filter((event) => event.type === 'item.settled'),
    ).toHaveLength(2));

    durable.push({
      i: 0, id: 'codex:turn-next:goal-context-new', itemId: 'goal-context-new',
      turnId: 'turn-next', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('assigns repeated pending Goals to durable occurrences one-to-one', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    for (const [turnId, createdAt] of [['turn-1', 10], ['turn-2', 20]] as const) {
      harness.emit({
        type: 'goal', threadId: 'thread-1', turnId, event: 'set',
        goal: { objective: 'Ship safely', status: 'active', createdAt },
      });
    }
    await vi.waitFor(() => expect(
      events.filter((event) => event.type === 'item.settled'),
    ).toHaveLength(2));

    durable.push({
      i: 0, id: 'codex:turn-1:goal-context-1', itemId: 'goal-context-1',
      turnId: 'turn-1', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.some((event) => event.type === 'history.changed')).toBe(false);

    durable.push({
      i: 1, id: 'codex:turn-2:goal-context-2', itemId: 'goal-context-2',
      turnId: 'turn-2', type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('reserves an exact Goal occurrence before an earlier semantic match can claim it', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10, fakeReader(durable), 40);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-1', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 10 },
    });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-2', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await vi.waitFor(() => expect(
      events.filter((event) => event.type === 'item.settled'),
    ).toHaveLength(2));
    durable.push({
      i: 0, id: 'codex-goal:20:set', turnId: 'turn-2',
      type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Ship safely', status: 'active' }, ts: undefined,
    });

    // G2 is exact-covered. G1 has already seen its next turn and must time out; with greedy semantic
    // allocation G1 steals this occurrence and G2 waits forever because it has no later turn signal.
    await vi.waitFor(() => expect(events.some((event) => event.type === 'stream.gap')).toBe(true));
    expect(events.filter((event) => event.type === 'stream.gap')).toHaveLength(1);
    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledOnce());
  });

  it('does not suppress changed Goal content merely because its stable id is unchanged', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex-goal:10:set', turnId: 'turn-current',
      type: 'goal', role: 'assistant', event: 'set',
      goal: { objective: 'Old objective', status: 'active', createdAt: 10 }, ts: undefined,
    }];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'New objective', status: 'active', createdAt: 10 },
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));

    const goal = durable[0]?.goal;
    if (!goal) throw new Error('expected durable Goal');
    goal.objective = 'New objective';
    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('does not terminate a live provisional item when durable history advances', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'partial', completed: false,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.opened')).toBe(true));
    durable.push({
      i: 0, id: 'codex:turn-1:user-1', type: 'text', role: 'user', text: 'question', ts: undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(events.some((event) => event.type === 'history.changed')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('fails closed when a settled live item never becomes durable and reads keep failing', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const reader = fakeReader(durable);
    const { service, harness, lease } = await setup(durable, 10, reader, 40);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    vi.mocked(reader.read).mockRejectedValue(new Error('rollout temporarily unavailable'));
    harness.emit({
      type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'never persisted', completed: true,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'stream.gap')).toBe(true));
    expect(events.filter((event) => event.type === 'stream.gap')).toHaveLength(1);
    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledOnce());
  });

  it('accepts a durable item that arrives after its deadline but before the next read', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 100, fakeReader(durable), 40);
    const events: ConversationEvent[] = [];
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
    await service.open(lease, {}, (event) => {
      events.push(event);
      if (event.type === 'item.settled') resolveSettled();
    });
    harness.emit({
      type: 'completed', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'persisted late', completed: true,
    });
    await settled;
    await new Promise((resolve) => setTimeout(resolve, 45));
    durable.push({
      i: 0, id: 'codex:turn-1:agent-1', turnId: 'turn-1',
      type: 'text', role: 'assistant', text: 'persisted late', ts: undefined,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('retains an active Goal until the next durable turn has had time to cover it', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10, fakeReader(durable), 40);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
    // The Goal can be emitted before App Server delivers this turn's first item. Its native turn binding
    // must make the later started event part of the frozen baseline, not a false "next turn" signal.
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-current', itemId: 'agent-current',
      text: 'current turn still running', completed: false,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.opened')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();

    durable.push({
      i: 0, id: 'codex:turn-current:user-1', turnId: 'turn-current',
      type: 'text', role: 'user', text: 'current turn durable progress', ts: undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events.some((event) => event.type === 'stream.gap')).toBe(false);
    harness.emit({
      type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-current', status: 'interrupted',
    });
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-next', itemId: 'agent-next',
      text: 'next turn without durable correlation', completed: false,
    });
    durable.push({
      i: 1, id: 'unscoped-next-user',
      type: 'text', role: 'user', text: 'next turn without a Goal context', ts: undefined,
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'stream.gap')).toBe(true));
    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledOnce());
  });

  it('fails closed after a native next turn even when every later durable read fails', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const reader = fakeReader(durable);
    const { service, harness, lease } = await setup(durable, 10, reader, 40);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    harness.emit({
      type: 'goal', threadId: 'thread-1', turnId: 'turn-current', event: 'set',
      goal: { objective: 'Ship safely', status: 'active', createdAt: 20 },
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'item.settled')).toBe(true));
    vi.mocked(reader.read).mockRejectedValue(new Error('rollout unavailable'));
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-next', itemId: 'agent-next',
      text: 'next turn started', completed: false,
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'stream.gap')).toBe(true));
    expect(events.filter((event) => event.type === 'stream.gap')).toHaveLength(1);
    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledOnce());
  });

  it('detects rollout-only items without any App Server conversation event', async () => {
    const durable: CodexTranscriptMessage[] = [];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    durable.push({
      i: 0, id: 'codex:turn-1:tool-1', turnId: 'turn-1', type: 'tool', role: 'assistant', ts: undefined,
      tool: {
        name: 'exec_command', input: { cmd: 'npm test' }, result: 'ok', isError: false,
      },
    });

    await vi.waitFor(() => expect(events.some((event) => event.type === 'history.changed')).toBe(true));
    expect(events.filter((event) => event.type === 'stream.gap')).toEqual([]);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it('does not publish a transient backwards or empty rollout projection', async () => {
    const durable: CodexTranscriptMessage[] = [{
      i: 0, id: 'codex:turn-1:user-1', type: 'text', role: 'user', text: 'question', ts: undefined,
    }];
    const { service, harness, lease } = await setup(durable, 10);
    const events: ConversationEvent[] = [];
    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    durable.splice(0);
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(events).toEqual([]);
    expect(harness.close).not.toHaveBeenCalled();
    await handle.close();
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('does not publish an unchanged baseline and stops polling after close', async () => {
    const { service, harness, lease, reader } = await setup([], 10);
    const events: ConversationEvent[] = [];
    const handle = await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 45));

    expect(events).toEqual([]);
    expect(reader.read).toHaveBeenCalled();
    await handle.close();
    const callsAfterClose = vi.mocked(reader.read).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(reader.read).toHaveBeenCalledTimes(callsAfterClose);
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('does not start a queued durable read after the observation closes', async () => {
    const durable: CodexTranscriptMessage[] = [];
    let blockNext = false;
    let releaseRead!: () => void;
    const blocked = new Promise<void>((resolve) => { releaseRead = resolve; });
    const reader: TranscriptReader = {
      read: vi.fn(async () => {
        if (blockNext) {
          blockNext = false;
          await blocked;
        }
        return durable;
      }) as TranscriptReader['read'],
      readPrefix: vi.fn(async () => durable) as NonNullable<TranscriptReader['readPrefix']>,
      clear: vi.fn(),
      size: () => 1,
    };
    const { service, harness, lease } = await setup(durable, 10, reader);
    const handle = await service.open(lease, {}, () => {});
    const callsBeforeBlock = vi.mocked(reader.read).mock.calls.length;
    blockNext = true;
    harness.emit({ type: 'conversationSnapshot', threadId: 'thread-1', cursor: 24, messages: [] });
    await vi.waitFor(() => expect(vi.mocked(reader.read).mock.calls.length).toBe(callsBeforeBlock + 1));
    await new Promise((resolve) => setTimeout(resolve, 25));
    await handle.close();
    releaseRead();
    await new Promise((resolve) => setTimeout(resolve, 35));

    expect(reader.read).toHaveBeenCalledTimes(callsBeforeBlock + 1);
    expect(harness.close).toHaveBeenCalledOnce();
  });

  it('closes the native observer when the initial durable baseline cannot be read', async () => {
    const reader = fakeReader([]);
    vi.mocked(reader.readPrefix!).mockRejectedValueOnce(new Error('rollout unavailable'));
    const { service, harness, lease } = await setup([], 10, reader);

    await expect(service.open(lease, {}, () => {})).rejects.toThrow('rollout unavailable');
    expect(harness.close).toHaveBeenCalledOnce();
    const callsAfterFailure = vi.mocked(reader.readPrefix!).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(reader.readPrefix).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it('cancels unfinished items at turn completion', async () => {
    const { service, harness, lease } = await setup();
    const events: ConversationEvent[] = [];
    await service.open(lease, {}, (event) => { events.push(event); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.emit({
      type: 'started', threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1',
      text: 'partial', completed: false,
    });
    harness.emit({
      type: 'turnCompleted', threadId: 'thread-1', turnId: 'turn-1', status: 'interrupted',
    });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events.at(-1)).toMatchObject({ type: 'item.cancelled', reason: 'interrupted' });
  });

  it('maps Core send ids to App Server idempotency and preserves delivery semantics', async () => {
    const { service, harness, lease } = await setup();
    expect(await service.send(lease, {
      clientRequestId: 'request-1', text: 'hello', delivery: 'prompt',
    })).toMatchObject({
      status: 'accepted', nativeId: 'turn-new',
    });
    expect(harness.app.dispatchPrompt).toHaveBeenCalledWith('%1', 'thread-1', 'hello', 'request-1');
    expect(await service.send(lease, {
      clientRequestId: 'request-2', text: 'later', delivery: 'follow_up',
    })).toEqual({ status: 'rejected', reason: 'invalid_request', nativeMutation: false });
    expect(await service.send(lease, {
      clientRequestId: 'request-3', text: 'steer', delivery: 'steer',
    })).toEqual({ status: 'rejected', reason: 'invalid_request', nativeMutation: false });
    expect(await service.interrupt(lease)).toEqual({ status: 'accepted' });
  });
});

it('keeps recovery on both durable and live provider warnings', async () => {
  const recovery = { kind: 'usage_limit' as const, retryAt: Date.parse('2026-10-21T00:53:00Z') };
  const { service, harness, lease } = await setup([{ i: 1, type: 'notice', noticeLevel: 'warning', ts: '2026-10-20T15:30:00Z', text: 'usage limit', recovery }]);
  const page = await service.readPage(lease.ref, { limit: 20 });
  expect(page).toMatchObject({ status: 'ok', page: { items: [expect.objectContaining({ recovery })] } });
  const events: ConversationEvent[] = [];
  const handle = await service.open(lease, {}, event => { events.push(event); });
  try {
    harness.emit({ type: 'error', codex_error_info: 'usage_limit_exceeded', resets_at: '2026-10-21T00:53:00Z', message: 'usage limit' });
    await vi.waitFor(() => expect(events.some(event => event.type === 'item.settled')).toBe(true));
    expect(events.find(event => event.type === 'item.opened')).toMatchObject({ draft: { recovery } });
    expect(events.find(event => event.type === 'item.settled')).toMatchObject({ item: { recovery } });
  } finally { await handle.close(); }
});
