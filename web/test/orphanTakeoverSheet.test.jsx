import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/api.js', () => ({ getSessionTopology: vi.fn(async () => [{ id: '$1', name: 'jly' }, { id: '$2', name: 'work' }].map(session => ({session:{ ...session, epoch:'1:1' }}))) }));

import OrphanTakeoverSheet from '../src/components/OrphanTakeoverSheet.jsx';
import { getSessionTopology } from '../src/api.js';
import { ApiError } from '../src/apiErrors.js';

let container; let root;
beforeEach(() => { localStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const orphan = { pid: 100, cwd: '/u/proj', cwdLabel: 'proj', sessionId: 's-1', snippet: 'resume me', state: 'idle', suggestedName: 'cc-proj-1' };
const render = async (props) => { await act(async () => { root.render(<OrphanTakeoverSheet open orphan={orphan} onConfirm={vi.fn()} onClose={vi.fn()} {...props} />); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

describe('OrphanTakeoverSheet', () => {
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

  it('prefills the name field + computer command with the server default, and edits flow through', async () => {
    const onConfirm = vi.fn(() => Promise.resolve());
    await render({ onConfirm });
    const input = container.querySelector('.bind-input');
    expect(input.value).toBe('cc-proj-1'); // prefilled from orphan.suggestedName
    expect(container.querySelector('.orphan-cmd').textContent).toBe('handmux open cc-proj-1');
    // Bypass React's patched value setter so its tracker stays stale and onChange actually fires.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setValue.call(input, 'my-work');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('.orphan-cmd').textContent).toBe('handmux open my-work');
  });

  it('confirms with new-session target + kill + the typed name by default', async () => {
    const onConfirm = vi.fn(() => Promise.resolve());
    await render({ onConfirm });
    await click(container.querySelector('.bind-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({ target: { mode: 'new' }, kill: true, name: 'cc-proj-1' });
  });

  it('confirms into an existing session with kill toggled off', async () => {
    const onConfirm = vi.fn(() => Promise.resolve());
    await render({ onConfirm });
    const targets = [...container.querySelectorAll('.orphan-targets:not(.orphan-kill) .fontbtn')];
    await click(targets[1]); // 'jly' → $1
    await click([...container.querySelectorAll('.orphan-kill .fontbtn')][1]); // 保留 → kill off
    await click(container.querySelector('.bind-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({ target: { mode: 'window', session: '$1', expected: { id: '$1', name: 'jly', epoch: '1:1' } }, kill: false, name: undefined });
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
    expect(container.querySelector('.bind-input').value).toBe('next');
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
