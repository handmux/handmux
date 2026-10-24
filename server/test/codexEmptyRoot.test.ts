import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { inspectEmptyCodexRoot } from '../src/agents/codexEmptyRoot.js';
import type { CodexEmptyRootRpc } from '../src/agents/codexEmptyRoot.js';

const ID = '12345678-1234-1234-1234-123456789abc';
function fixture() {
  const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-empty-'));
  const file = path.join(sessionsRoot, `rollout-2026-10-24-${ID}.jsonl`);
  const meta = { id: ID, session_id: ID, cwd: '/work', thread_source: 'user', history_mode: 'paginated' };
  const thread = { id: ID, sessionId: ID, parentThreadId: null, forkedFromId: null,
    threadSource: 'user', ephemeral: false, canAcceptDirectInput: true,
    status: { type: 'idle' }, path: file, cwd: '/work', historyMode: 'paginated',
    model: 'gpt-5.4', modelProvider: 'openai', reasoningEffort: 'high' };
  const write = (rows: unknown[] = [{ type: 'session_meta', payload: meta }]) => {
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  };
  const rpc = vi.fn<CodexEmptyRootRpc>(async (method, params) => {
    if (method === 'thread/loaded/list') return { data: [ID], nextCursor: null };
    if (method === 'thread/read' && params.includeTurns) {
      write(); throw new Error('list_turns is not supported yet');
    }
    if (method === 'thread/read') return { thread };
    if (method === 'thread/goal/get') return { goal: null };
    if (method === 'thread/queue/list') return { data: [], nextCursor: null };
    return {};
  });
  return { sessionsRoot, file, meta, thread, rpc, write,
    inspect: () => inspectEmptyCodexRoot({ rpc, sessionId: ID, sessionsRoot, userAgent: 'codex/0.164.0' }) };
}
describe('authoritative empty native Codex root proof', () => {
  it('requires a materialized complete exact-root rollout with only its initial metadata', async () => {
    const f = fixture();
    await expect(f.inspect()).resolves.toEqual({ cwd: '/work' });
    expect(f.rpc).toHaveBeenCalledWith('thread/read', { threadId: ID, includeTurns: true });
  });
  it.each(['response_item', 'event_msg', 'turn_context', 'compacted', 'future_record'])('preserves any %s record even with empty preview or zero tokens', async (type) => {
    const f = fixture();
    const base = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async (method, params) => {
      if (method === 'thread/read' && params.includeTurns) {
        f.write([{ type: 'session_meta', payload: f.meta }, { type, payload: {} }]);
        throw new Error('list_turns is not supported yet');
      }
      return base(method, params);
    });
    await expect(f.inspect()).resolves.toBeNull();
  });
  it.each(['history_base', 'forked_from_id', 'parent_thread_id'])('never discards inherited context from %s', async (field) => {
    const f = fixture(); Object.assign(f.meta, { [field]: ID });
    await expect(f.inspect()).resolves.toBeNull();
  });
  it('does not treat missing history, failed I/O or Unsupported alone as empty', async () => {
    const f = fixture(); const base = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async (method, params) => {
      if (method === 'thread/read' && params.includeTurns) throw new Error('list_turns is not supported yet');
      return base(method, params);
    });
    await expect(f.inspect()).resolves.toBeNull();
    f.write();
    f.rpc.mockImplementation(async (method, params) => {
      if (method === 'thread/read' && params.includeTurns) throw new Error('storage unavailable');
      return base(method, params);
    });
    await expect(f.inspect()).resolves.toBeNull();
  });
  it.each(['active', 'goal', 'queue', 'incompleteQueue', 'wrongRoot', 'outsideRoot', 'partialRecord'])('preserves %s uncertainty', async (kind) => {
    const f = fixture(); const base = f.rpc.getMockImplementation()!;
    if (kind === 'active') f.thread.status.type = 'active';
    if (kind === 'wrongRoot') f.thread.id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    if (kind === 'outsideRoot') f.thread.path = '/private/tmp/outside-rollout.jsonl';
    f.rpc.mockImplementation(async (method, params) => {
      if (kind === 'goal' && method === 'thread/goal/get') return { goal: { objective: 'keep me' } };
      if (kind === 'queue' && method === 'thread/queue/list') return { data: [{ input: ['keep me'] }], nextCursor: null };
      if (kind === 'incompleteQueue' && method === 'thread/queue/list') return { data: [], nextCursor: 'next' };
      if (kind === 'partialRecord' && method === 'thread/read' && params.includeTurns) {
        fs.writeFileSync(f.file, JSON.stringify({ type: 'session_meta', payload: f.meta }));
        throw new Error('list_turns is not supported yet');
      }
      return base(method, params);
    });
    await expect(f.inspect()).resolves.toBeNull();
  });
});
