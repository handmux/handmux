import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/api.js', () => ({ getOrphans: vi.fn(async pid => [{ ...orphan, pid, sessionId: 'confirmed', processStart: 12 }]), getSessionTopology: vi.fn(async () => [{ id: '$1', name: 'jly' }, { id: '$2', name: 'work' }].map(session => ({session:{ ...session, epoch:'1:1' }}))) }));

import OrphanTakeoverSheet from '../src/components/OrphanTakeoverSheet.jsx';
import { getOrphans, getSessionTopology } from '../src/api.js';
import { ApiError } from '../src/apiErrors.js';

let container; let root;
beforeEach(() => { localStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const orphan = { pid: 100, cwd: '/u/proj', cwdLabel: 'proj', sessionId: 's-1', snippet: 'resume me', state: 'idle', suggestedName: 'cc-proj-1' };
const render = async (props) => { await act(async () => { root.render(<OrphanTakeoverSheet open orphan={orphan} onConfirm={vi.fn()} onClose={vi.fn()} {...props} />); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

describe('OrphanTakeoverSheet', () => {
  it('only allows the exact source preview and ignores late responses for a previous process', async () => {
    let finish;
    getOrphans.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render({});
    expect(container.querySelector('.bind-confirm').disabled).toBe(true);
    expect(container.textContent).not.toContain(orphan.snippet);
    getOrphans.mockResolvedValueOnce([]);
    await render({ orphan: { ...orphan, pid: 200 } });
    await act(async () => finish([{ ...orphan, processStart: 12 }]));
    expect(container.querySelector('.bind-confirm').disabled).toBe(true);
    expect(container.querySelector('[role=alert]').textContent).toContain('原对话');
    expect(container.textContent).not.toContain(orphan.snippet);
  });

  it.each(['.settings-backdrop', '.settings-close', '.bind-actions button:first-child', null])(
    'aborts pending handoff on close or unmount (%s)', async selector => {
      const onConfirm = vi.fn(() => new Promise(() => {}));
      await render({ onConfirm });
      await click(container.querySelector('.bind-confirm'));
      const { signal } = onConfirm.mock.calls[0][0];
      expect(signal.aborted).toBe(false);
      if (selector) await click(container.querySelector(selector));
      else await render({ open: false });
      expect(signal.aborted).toBe(true);
    });

  it('retries unavailable and busy sources only on demand', async () => {
    getOrphans.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...orphan, processStart: 12, state: 'busy' }]);
    const retry = () => [...container.querySelectorAll('button')].find(b => b.textContent === '重试');
    await render({});
    expect(container.querySelector('.bind-confirm').disabled).toBe(true);
    await click(retry());
    expect(container.textContent).toContain('运行中');
    expect(container.querySelector('.bind-confirm').disabled).toBe(true);
    await click(retry());
    expect(retry()).toBeUndefined();
    expect(container.querySelector('.bind-confirm').disabled).toBe(false);
  });

  it('defaults to new session + kill on, lists existing sessions as targets', async () => {
    await render({});
    const targets = [...container.querySelectorAll('.orphan-targets:not(.orphan-kill) .fontbtn')];
    expect(targets.map((b) => b.textContent)).toEqual(['新建终端', 'jly', 'work']);
    expect(container.querySelector('.bind-confirm').textContent).toBe('在终端中继续');
    expect(container.querySelector('.orphan-help').textContent).toContain('重新启动 Agent 并继续原对话');
    expect(container.querySelector('.orphan-help').textContent).toContain('同时写入');
    expect(targets[0].getAttribute('aria-pressed')).toBe('true'); // 新建 selected
    const kill = [...container.querySelectorAll('.orphan-kill .fontbtn')];
    expect(kill[0].getAttribute('aria-pressed')).toBe('true');  // 结束 (recommended) selected
    expect(kill[1].getAttribute('aria-pressed')).toBe('false'); // 保留
    expect(container.querySelector('.orphan-kill .orphan-reco').textContent).toBe('推荐');
  });

  it('drops malformed takeover targets returned by the sessions API', async () => {
    getSessionTopology.mockResolvedValueOnce([
      { id: '$1', name: 7 },
      { id: 'rex:s:host:uuid', name: 'rex', backend: 'rex' },
      { id: '$8', name: 'rex', backend: 'rex' },
      { id: '$4', name: 'private', projectOwned: true },
      { id: 'invalid', name: 'invalid' },
      { id: '$2', name: 'work', epoch: '1:1' },
      { id: '$3', name: 'missing-epoch' },
      null,
    ].map(session => ({session})));
    await render({});
    const targets = [...container.querySelectorAll('.orphan-targets:not(.orphan-kill) .fontbtn')];
    expect(targets.map((button) => button.textContent)).toEqual(['新建终端', 'work']);
  });

  const enterName = async value => {
    const input = container.querySelector('.bind-input');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  const manualPreview = { pid: orphan.pid, cwd: orphan.cwd, processStart: 12, manual: true,
    agent: 'future', agentLabel: 'Future', state: 'unknown', sessionId: null };
  async function manual(props) {
    const row = { sessionId: 'chosen', cwd: orphan.cwd, title: 'My history', updatedAt: 1500, state: 'available' };
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ sessions: [
      row, { ...row, title: 'Busy', sessionId: 'other', state: 'running', updatedAt: 1900 },
    ] }) }));
    vi.stubGlobal('fetch', fetch);
    getOrphans.mockResolvedValueOnce([manualPreview]);
    await render(props);
    return fetch;
  }

  it('opens native history directly and only ends the original on explicit confirmation', async () => {
    const onConfirm = vi.fn();
    localStorage.setItem('tw_orphan_kill', '0');
    const fetch = await manual({ onConfirm });
    expect(container.querySelector('.agent-history-page').textContent).toContain('未能自动识别原对话');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ agentId: 'future', cwd: orphan.cwd, backend: 'tmux' });
    expect(container.querySelector('.agent-history-modes, .orphan-kill')).toBeNull();
    const confirm = container.querySelector('.bind-confirm');
    expect(confirm.disabled).toBe(true);
    await click(container.querySelectorAll('.bind-session-row')[0]);
    expect(container.querySelector('.agent-history-reason')).not.toBeNull();
    expect(confirm.disabled).toBe(true);
    await click(container.querySelectorAll('.bind-session-row')[1]);
    expect(container.querySelector('.agent-history-page')).toBeNull();
    expect(container.querySelector('.agent-history-summary').textContent).toContain('My history');
    expect(container.textContent).toContain('未完成的任务可能中断');
    expect(onConfirm).not.toHaveBeenCalled();
    expect(confirm.textContent).toBe('终止原会话并开启新会话');
    await enterName('fresh');
    await click(confirm);
    expect(onConfirm).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), sessionId: 'chosen', processStart: 12,
      target: { mode: 'new' }, kill: true, name: 'fresh', manual: true, agent: 'future', cwd: orphan.cwd });
    expect(localStorage.getItem('tw_orphan_kill')).toBe('0');
  });

  it('discards a manual choice when the target changes or the selected history is occupied', async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(new ApiError('conflict', 409, null, 'AGENT_HISTORY_CONFLICT'));
    const fetch = await manual({ onConfirm });
    await click(container.querySelectorAll('.bind-session-row')[1]);
    await click(container.querySelectorAll('.orphan-targets button')[1]);
    const confirm = container.querySelector('.bind-confirm');
    expect(confirm.disabled).toBe(true);
    await click(container.querySelector('.agent-history-summary'));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ agentId: 'future', cwd: orphan.cwd, backend: 'tmux', tmuxSession: '$1' });
    await click(container.querySelectorAll('.bind-session-row')[1]);
    await click(confirm);
    expect(onConfirm.mock.calls[0][0].target.session).toBe('$1');
    expect(container.querySelector('[role=alert]').textContent).toContain('被占用');
    expect(confirm.disabled).toBe(true);
  });

  it('backs out of the history picker or cancels a pending manual request without an implicit confirmation', async () => {
    const onConfirm = vi.fn(() => new Promise(() => {}));
    await manual({ onConfirm });
    await click(container.querySelector('.bind-sheet-back'));
    expect(container.querySelector('.bind-confirm').disabled).toBe(true);
    await click(container.querySelector('.agent-history-summary'));
    await click(container.querySelectorAll('.bind-session-row')[1]);
    expect(onConfirm).not.toHaveBeenCalled();
    await click(container.querySelector('.bind-confirm'));
    await click(container.querySelector('.settings-backdrop'));
    expect(onConfirm.mock.calls[0][0].signal.aborted).toBe(true);
  });

  it('leaves the name blank even with a suggestion and never guesses an automatic command', async () => {
    const onConfirm = vi.fn();
    await render({ onConfirm });
    const input = container.querySelector('.bind-input');
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('留空自动命名');
    expect(container.querySelector('.orphan-cmd')).toBeNull();
    await enterName('my-work');
    expect(container.querySelector('.orphan-cmd').textContent).toBe('handmux open my-work');
    await enterName('');
    expect(container.querySelector('.orphan-cmd')).toBeNull();
    await click(container.querySelector('.bind-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), sessionId: 'confirmed', processStart: 12, target: { mode: 'new' }, kill: true });
  });

  it.each([['bad name', '只能用'], [' valid', '只能用'], ['valid ', '只能用'], [' ', '只能用'], ['x'.repeat(17), '只能用'], ['work', '已存在']])(
    'keeps the terminal name editable after rejecting %s', async (name, message) => {
      const onConfirm = vi.fn();
      await render({ onConfirm });
      await enterName(name);
      expect(container.querySelector('.orphan-cmd')).toBeNull();
      await click(container.querySelector('.bind-confirm'));
      expect(container.querySelector('[role=alert]').textContent).toContain(message);
      expect(onConfirm).not.toHaveBeenCalled();
      await enterName('My--Work-');
      expect(container.querySelector('[role=alert]')).toBeNull();
      expect(container.querySelector('.orphan-cmd').textContent).toBe('handmux open My--Work-');
      await click(container.querySelector('.bind-confirm'));
      expect(onConfirm).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), sessionId: 'confirmed', processStart: 12, target: { mode: 'new' }, kill: true, name: 'My--Work-' });
    });

  it.each([['ORPHAN_SOURCE_UNVERIFIED', '原对话'], ['ORPHAN_TRANSFERRING', '正在转入终端']])(
    'explains why the handoff could not start (%s)', async (code, message) => {
      const onConfirm = vi.fn().mockRejectedValueOnce(new ApiError('handoff', 409, null, code));
      await render({ onConfirm });
      await click(container.querySelector('.bind-confirm'));
      expect(container.querySelector('[role=alert]').textContent).toContain(message);
    });

  it.each([['ORPHAN_NAME_TAKEN', '已存在'], ['ORPHAN_NAME_INVALID', '只能用']])(
    'keeps the new terminal target on %s and allows corrections', async (code, message) => {
      const onConfirm = vi.fn().mockRejectedValueOnce(new ApiError('name', 409, null, code));
      await render({ onConfirm });
      await enterName('chosen');
      await click(container.querySelector('.bind-confirm'));
      expect(container.querySelector('[role=alert]').textContent).toContain(message);
      expect(container.querySelector('.bind-input').value).toBe('chosen');
      expect(container.querySelector('.orphan-cmd')).toBeNull();
      await enterName('retry');
      await click(container.querySelector('.bind-confirm'));
      expect(onConfirm).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal), sessionId: 'confirmed', processStart: 12, target: { mode: 'new' }, kill: true, name: 'retry' });
    });

  it('confirms into an existing session with kill toggled off', async () => {
    const onConfirm = vi.fn(() => Promise.resolve());
    await render({ onConfirm });
    const targets = [...container.querySelectorAll('.orphan-targets:not(.orphan-kill) .fontbtn')];
    await click(targets[1]); // 'jly' → $1
    await click([...container.querySelectorAll('.orphan-kill .fontbtn')][1]); // 保留 → kill off
    await click(container.querySelector('.bind-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({ signal: expect.any(AbortSignal), sessionId: 'confirmed', processStart: 12, target: { mode: 'window', session: '$1', expected: { id: '$1', name: 'jly', epoch: '1:1' } }, kill: false, name: undefined });
    expect(localStorage.getItem('tw_orphan_kill')).toBe('0'); // choice remembered
  });

  it('requires explicit reselection when the server rejects a stale target, even after id reuse', async () => {
    const original = { id: '$1', name: 'jly', epoch: '1:1', logicalId: 'original' };
    const replacement = { ...original, epoch: '2:2' };
    getSessionTopology.mockResolvedValueOnce([{session:original}]).mockResolvedValueOnce([{session:replacement}]);
    const onConfirm = vi.fn().mockRejectedValueOnce(new ApiError('stale', 409, null, 'ORPHAN_TARGET_INVALID'));
    await render({ onConfirm });
    const targets = () => [...container.querySelectorAll('.orphan-targets:not(.orphan-kill) .fontbtn')];
    const confirm = container.querySelector('.bind-confirm');
    await click(targets()[1]);
    await click(confirm);
    expect(onConfirm.mock.calls[0][0].target.expected).toEqual(original);
    expect(getSessionTopology).toHaveBeenLastCalledWith([], {fresh:true});
    expect(container.querySelector('[role=alert]').textContent).toContain('重新选择');
    expect(targets().every(button => button.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(confirm.disabled).toBe(true);
    await click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await click(targets()[1]);
    await click(confirm);
    expect(onConfirm.mock.calls[1][0].target.expected).toEqual(replacement);
  });

  it('does not apply a stale error to another takeover sheet', async () => {
    let reject;
    await render({ onConfirm: () => new Promise((_, fail) => { reject = fail; }) });
    await click(container.querySelector('.bind-confirm'));
    await render({ open: false });
    await render({ orphan: { ...orphan, pid: 101, suggestedName: 'next' } });
    await act(async () => reject(new ApiError('stale', 409, null, 'ORPHAN_TARGET_INVALID')));
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(container.querySelector('.bind-input').value).toBe('');
  });

  it('hides unsafe desktop commands for existing terminal names', async () => {
    getSessionTopology.mockResolvedValueOnce([{ session: { id: '$2', name: 'a b', epoch: '1:1' } }]);
    await render({});
    await click(container.querySelectorAll('.orphan-targets .fontbtn')[1]);
    expect(container.querySelector('.orphan-cmd')).toBeNull();
  });

  it('surfaces a takeover failure and re-enables the confirm button', async () => {
    const onConfirm = vi.fn(() => Promise.reject(new Error('gone')));
    await render({ onConfirm });
    await click(container.querySelector('.bind-confirm'));
    expect(container.querySelector('.bind-error')).not.toBeNull();
    expect(container.querySelector('.bind-confirm').disabled).toBe(false);
  });
});
