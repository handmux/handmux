import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyWorkspaceRestoreMapping,
  getBoundSessions,
  getAgentConversationEnabled,
  getAgentUsageEnabled,
  getWorkspacePromptState,
  ignoreWorkspaceCheckpoint,
  moveBoundSession,
  removeBoundSession,
  reserveWorkspaceOptOut,
  setAgentConversationEnabled,
  setAgentUsageEnabled,
} from './storage.js';

const read = (key: string): unknown => JSON.parse(localStorage.getItem(key) ?? 'null');

const snapshotStorage = (): Record<string, string | null> => Object.fromEntries(
  Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key !== null)
    .map((key) => [key, localStorage.getItem(key)]),
);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Agent Conversation preferences', () => {
  it('defaults formal and future Conversation capabilities on', () => {
    expect(getAgentConversationEnabled('pi')).toBe(true);
    expect(getAgentConversationEnabled('future-agent')).toBe(true);
  });

  it('migrates old per-Agent keys by presence before the shared key', () => {
    localStorage.setItem('tw_chat_lens', '1');
    localStorage.setItem('tw_chat_lens_claude', '0');
    expect(getAgentConversationEnabled('claude')).toBe(false);
    expect(getAgentConversationEnabled('codex')).toBe(true);
    expect(read('tw_agent_conversation_enabled_v1')).toEqual({ claude: false, codex: true });
  });

  it('keeps one Agent preference when metadata changes from experimental to stable', () => {
    setAgentConversationEnabled('preview-agent', false);
    expect(getAgentConversationEnabled('preview-agent')).toBe(false);
    setAgentConversationEnabled('preview-agent', true);
    expect(getAgentConversationEnabled('preview-agent')).toBe(true);
  });
});

describe('Agent Usage preferences', () => {
  it('defaults every provider on and persists provider switches independently', () => {
    expect(getAgentUsageEnabled('claude')).toBe(true);
    expect(getAgentUsageEnabled('codex')).toBe(true);

    setAgentUsageEnabled('claude', false);
    expect(getAgentUsageEnabled('claude')).toBe(false);
    expect(getAgentUsageEnabled('codex')).toBe(true);
    expect(read('tw_agent_usage_enabled_v1')).toEqual({ claude: false });

    setAgentUsageEnabled('codex', false);
    expect(read('tw_agent_usage_enabled_v1')).toEqual({ claude: false, codex: false });

    setAgentUsageEnabled('claude', true);
    expect(getAgentUsageEnabled('claude')).toBe(true);
    expect(read('tw_agent_usage_enabled_v1')).toEqual({ claude: true, codex: false });
  });

  it('ignores malformed storage and invalid provider ids', () => {
    localStorage.setItem('tw_agent_usage_enabled_v1', '{broken');
    expect(getAgentUsageEnabled('claude')).toBe(true);

    setAgentUsageEnabled('../claude', false);
    expect(localStorage.getItem('tw_agent_usage_enabled_v1')).toBe('{broken');
  });
});

describe('workspace prompt state', () => {
  it('ignores only the selected checkpoint and tolerates old prompt flags', () => {
    localStorage.setItem('tw_workspace_prompt', JSON.stringify({ 'checkpoint-a': { autoShown: true } }));
    expect(getWorkspacePromptState('checkpoint-a')).toEqual({});
    ignoreWorkspaceCheckpoint('checkpoint-b');
    expect(getWorkspacePromptState('checkpoint-a')).toEqual({});
    expect(getWorkspacePromptState('checkpoint-b')).toEqual({ ignored: true });
  });
});

describe('bound session order', () => {
  it('moves pinned sessions vertically and keeps edge moves stable', () => {
    localStorage.setItem('tw_bound', JSON.stringify(['one', 'two', 'three']));
    expect(moveBoundSession('two', 'up')).toEqual(['two', 'one', 'three']);
    expect(moveBoundSession('two', 'up')).toEqual(['two', 'one', 'three']);
    expect(moveBoundSession('two', 'down')).toEqual(['one', 'two', 'three']);
    expect(moveBoundSession('missing', 'down')).toEqual(['one', 'two', 'three']);
    expect(getBoundSessions()).toEqual(['one', 'two', 'three']);
  });

  it('swaps explicit ordered neighbors without moving a pinned session between them', () => {
    localStorage.setItem('tw_bound', JSON.stringify(['one', 'hidden', 'two']));
    const moved = ['two', 'hidden', 'one'];
    expect(moveBoundSession('two', 'up', 'one')).toEqual(moved);
    expect(moveBoundSession('two', 'up', 'one')).toEqual(moved);
    expect(moveBoundSession('one', 'up', 'missing')).toEqual(moved);
    expect(moveBoundSession('one', 'up', 'one')).toEqual(moved);
    expect(getBoundSessions()).toEqual(moved);
  });
});

describe('workspace runtime mapping', () => {
  it('limits abandoned opt-outs to their checkpoint and prevents older cleanup from deleting a newer choice', () => {
    const first = reserveWorkspaceOptOut('cp', ['a']);
    reserveWorkspaceOptOut('cp', ['a']);
    first();
    localStorage.setItem('tw_bound', JSON.stringify(['a']));
    applyWorkspaceRestoreMapping({ id: 'other', checkpointId: 'elsewhere', names: { a: 'outside' } });
    applyWorkspaceRestoreMapping({ id: 'current', checkpointId: 'cp', names: { a: 'custom' } });
    expect(getBoundSessions()).toEqual(['a', 'outside']);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61 * 60_000);
    applyWorkspaceRestoreMapping({ id: 'later', checkpointId: 'cp', names: { a: 'later' } });
    expect(getBoundSessions()).toEqual(['a', 'outside', 'later']);
  });

  it('keeps the local restore selection out of binding migration while applying other devices’ changes', () => {
    const mapping = {
      id: 'batch', checkpointId: 'cp', names: { a: 'a-restored', b: 'b-restored', c: 'c-restored' },
      runtime: { sessions: { '$1': '$2' } },
    };
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b', 'b-restored', 'c']));
    localStorage.setItem('tw_win', JSON.stringify({ '$1': '@1' }));
    expect(applyWorkspaceRestoreMapping(mapping, new Set(['a', 'b']))).toBe(true);
    expect(read('tw_win')).toEqual({ '$2': '@1' });
    expect(applyWorkspaceRestoreMapping(mapping)).toBe(false);
    expect(applyWorkspaceRestoreMapping({
      ...mapping, id: 'next', names: { ...mapping.names, d: 'd-restored' },
    })).toBe(true);
    expect(getBoundSessions()).toEqual(['a', 'b', 'b-restored', 'c', 'c-restored']);
  });

  it('does not cascade a value mapping when its parent key belongs to the current tmux server', () => {
    localStorage.setItem('tw_win', JSON.stringify({ '$1': '@1', '$7': '@1' }));
    localStorage.setItem('tw_pane', JSON.stringify({ '@1': '%1', '@7': '%1' }));

    expect(applyWorkspaceRestoreMapping({
      id: 'checkpoint-a-runtime-reuse',
      runtime: {
        sessions: { '$1': '$9' },
        windows: { '@1': '@9' },
        panes: { '%1': '%9' },
      },
    })).toBe(true);

    expect(read('tw_win')).toEqual({ '$7': '@1', '$9': '@9' });
    expect(read('tw_pane')).toEqual({ '@7': '%1', '@9': '%9' });
  });

  it('normalizes malformed bound-session storage before applying a mapping', () => {
    localStorage.setItem('tw_bound', JSON.stringify({ project: true }));
    localStorage.setItem('tw_last_session', '$1');
    expect(getBoundSessions()).toEqual([]);

    expect(() => applyWorkspaceRestoreMapping({
      id: 'checkpoint-a-malformed-bound',
      runtime: { sessions: { '$1': '$9' }, windows: {}, panes: {} },
      names: { project: 'project-restored' },
    })).not.toThrow();
    expect(localStorage.getItem('tw_last_session')).toBe('$9');
    expect(getBoundSessions()).toEqual([]);

    localStorage.setItem('tw_bound', JSON.stringify(['project', 7, null]));
    expect(getBoundSessions()).toEqual(['project']);
  });

  it('migrates only known workspace keys and preserves a same-name current binding', () => {
    localStorage.setItem('tw_last_session', '$1');
    localStorage.setItem('tw_win', JSON.stringify({ '$1': '@1', '$current': '@current' }));
    localStorage.setItem('tw_pane', JSON.stringify({ '@1': '%1', '@current': '%current' }));
    localStorage.setItem('tw_git_repos', JSON.stringify({ '@1': ['/repo/@1'], '@current': ['/repo/current'] }));
    localStorage.setItem('tw_git_dirs', JSON.stringify({ '@1': ['/dir/@1'] }));
    localStorage.setItem('tw_browse_dir', JSON.stringify({ '@1': '/browse/@1' }));
    localStorage.setItem('tw_preview_dir', JSON.stringify({ '@1': '/preview/@1' }));
    localStorage.setItem('tw_pane_base', JSON.stringify({ '%1': '/base/%1' }));
    localStorage.setItem('tw_inbox_seen', JSON.stringify({ '%1': 123, '%current': 456 }));
    localStorage.setItem('tw_bound', JSON.stringify(['project', 'current']));
    localStorage.setItem('tw_chat_draft', 'do not replace $1, @1, or %1 here');

    const mapping = {
      id: 'checkpoint-a-mapping-1',
      runtime: {
        sessions: { '$1': '$9' },
        windows: { '@1': '@9' },
        panes: { '%1': '%9' },
      },
      names: { project: 'project-restored' },
    };

    expect(applyWorkspaceRestoreMapping(mapping)).toBe(true);
    expect(localStorage.getItem('tw_last_session')).toBe('$9');
    expect(read('tw_win')).toEqual({ '$9': '@9', '$current': '@current' });
    expect(read('tw_pane')).toEqual({ '@9': '%9', '@current': '%current' });
    expect(read('tw_git_repos')).toEqual({ '@9': ['/repo/@1'], '@current': ['/repo/current'] });
    expect(read('tw_git_dirs')).toEqual({ '@9': ['/dir/@1'] });
    expect(read('tw_browse_dir')).toEqual({ '@9': '/browse/@1' });
    expect(read('tw_preview_dir')).toEqual({ '@9': '/preview/@1' });
    expect(read('tw_pane_base')).toEqual({ '%9': '/base/%1' });
    expect(read('tw_inbox_seen')).toEqual({ '%9': 123, '%current': 456 });
    expect(getBoundSessions()).toEqual(['project', 'current', 'project-restored']);
    expect(localStorage.getItem('tw_chat_draft')).toBe('do not replace $1, @1, or %1 here');

    const snapshot = snapshotStorage();
    expect(applyWorkspaceRestoreMapping(mapping)).toBe(false);
    expect(snapshotStorage()).toEqual(snapshot);
  });

  it('accepts a later cumulative partial mapping without replay damage', () => {
    localStorage.setItem('tw_win', JSON.stringify({ '$1': '@1', '$2': '@2' }));
    localStorage.setItem('tw_pane', JSON.stringify({ '@1': '%1', '@2': '%2' }));

    expect(applyWorkspaceRestoreMapping({
      id: 'checkpoint-a-partial-1',
      runtime: {
        sessions: { '$1': '$10' },
        windows: { '@1': '@10' },
        panes: { '%1': '%10' },
      },
    })).toBe(true);
    expect(read('tw_win')).toEqual({ '$10': '@10', '$2': '@2' });

    expect(applyWorkspaceRestoreMapping({
      id: 'checkpoint-a-partial-2',
      runtime: {
        sessions: { '$1': '$10', '$2': '$20' },
        windows: { '@1': '@10', '@2': '@20' },
        panes: { '%1': '%10', '%2': '%20' },
      },
    })).toBe(true);
    expect(read('tw_win')).toEqual({ '$10': '@10', '$20': '@20' });
    expect(read('tw_pane')).toEqual({ '@10': '%10', '@20': '%20' });
  });

  it('does not replay earlier bindings or preferences when the same checkpoint is restored in batches', () => {
    const first = {
      id: 'first', checkpointId: 'cp', names: { a: 'a-restored' },
      runtime: { windows: { '@1': '@9' } },
    };
    const combined = {
      id: 'second', checkpointId: 'cp', names: { ...first.names, b: 'b-restored' },
      runtime: { windows: { ...first.runtime.windows, '@2': '@10' } },
    };
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b']));
    localStorage.setItem('tw_browse_dir', JSON.stringify({ '@1': '/a', '@2': '/b' }));
    expect(applyWorkspaceRestoreMapping(first)).toBe(true);
    removeBoundSession('a-restored');
    localStorage.setItem('tw_browse_dir', JSON.stringify({ '@1': '/current', '@9': '/a', '@2': '/b' }));
    expect(applyWorkspaceRestoreMapping(combined)).toBe(true);
    expect(getBoundSessions()).toEqual(['a', 'b', 'b-restored']);
    expect(read('tw_browse_dir')).toEqual({ '@1': '/current', '@9': '/a', '@10': '/b' });
    expect(applyWorkspaceRestoreMapping(first)).toBe(false);

    localStorage.clear();
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b']));
    expect(applyWorkspaceRestoreMapping(combined)).toBe(true);
    expect(getBoundSessions()).toEqual(['a', 'b', 'a-restored', 'b-restored']);
  });

  it('ignores an unseen delayed batch after a newer cumulative mapping arrived in another tab', () => {
    const batch = (n: number) => ({
      id: 'batch-' + n, checkpointId: 'cp', restoredAt: new Date(n).toISOString(),
      names: Object.fromEntries(['a', 'b', 'c'].slice(0, n).map(name => [name, name + '-copy'])),
    });
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b', 'c']));
    expect(applyWorkspaceRestoreMapping(batch(2))).toBe(true);
    removeBoundSession('b-copy');
    expect(applyWorkspaceRestoreMapping(batch(1))).toBe(false);
    expect(applyWorkspaceRestoreMapping({ ...batch(1), names: { a: 'a-copy', b: 'older' } })).toBe(false);
    expect(applyWorkspaceRestoreMapping(batch(3))).toBe(true);
    expect(getBoundSessions()).toEqual(['a', 'b', 'c', 'a-copy', 'c-copy']);
    expect(read('tw_workspace_applied_mappings')).toBeNull();
  });

  it.each([false, true])('keeps the newest checkpoint after a delayed restore, archive timestamps available=%s', withArchive => {
    const batch = (id: string, time: number) => ({
      id, checkpointId: id, names: { [id]: id + '-copy' }, restoredAt: new Date(time + 10).toISOString(),
      ...(withArchive ? { archivedAt: new Date(time).toISOString() } : {}),
    });
    const first = batch('a', 1);
    const second = batch('b', 2);
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b']));
    expect(applyWorkspaceRestoreMapping(first)).toBe(true);
    expect(applyWorkspaceRestoreMapping(second)).toBe(true);
    removeBoundSession('a-copy');
    // Replaying an older archive later does not make it the current workspace.
    const late = withArchive ? { ...first, restoredAt: new Date(20).toISOString() } : first;
    expect(applyWorkspaceRestoreMapping(late)).toBe(false);
    expect(getBoundSessions()).toEqual(['a', 'b', 'b-copy']);
    expect(read('tw_workspace_last_mapping')).toMatchObject(second);
  });

  it('does not migrate an already restored target when the next batch reuses its runtime id', () => {
    localStorage.setItem('tw_last_session', '$1');
    applyWorkspaceRestoreMapping({ id: 'first', checkpointId: 'cp', runtime: { sessions: { '$1': '$2' } } });
    applyWorkspaceRestoreMapping({ id: 'next', checkpointId: 'cp', runtime: { sessions: { '$1': '$2', '$2': '$3' } } });
    expect(localStorage.getItem('tw_last_session')).toBe('$2');
    applyWorkspaceRestoreMapping({ id: 'another', checkpointId: 'cp2', runtime: { sessions: { '$2': '$3' } } });
    expect(localStorage.getItem('tw_last_session')).toBe('$3');
  });

  it('learns an existing mapping id on upgrade without reapplying it and accepts a new target', () => {
    const first = { id: 'first', checkpointId: 'cp', names: { a: 'a-restored', b: 'b-restored' } };
    localStorage.setItem('tw_workspace_applied_mappings', JSON.stringify([first.id]));
    localStorage.setItem('tw_bound', JSON.stringify(['a', 'b']));
    expect(applyWorkspaceRestoreMapping(first)).toBe(false);
    expect(applyWorkspaceRestoreMapping({ ...first, id: 'next', names: { ...first.names, b: 'b-restored-2' } })).toBe(true);
    expect(getBoundSessions()).toEqual(['a', 'b', 'b-restored-2']);
  });

  it('rejects a mapping without a stable id', () => {
    localStorage.setItem('tw_last_session', '$1');
    expect(applyWorkspaceRestoreMapping({ runtime: { sessions: { '$1': '$9' } } })).toBe(false);
    expect(localStorage.getItem('tw_last_session')).toBe('$1');
  });

  it.each([
    ['unsafe id', { id: '../mapping', runtime: { sessions: { '$1': '$9' } } }],
    ['non-plain runtime', { id: 'mapping-a', runtime: [] }],
    ['non-plain runtime kind', { id: 'mapping-a', runtime: { sessions: [] } }],
    ['unknown runtime kind', { id: 'mapping-a', runtime: { other: { '$1': '$9' } } }],
    ['malformed runtime source', { id: 'mapping-a', runtime: { sessions: { session1: '$9' } } }],
    ['malformed runtime target after a valid entry', {
      id: 'mapping-a',
      runtime: { sessions: { '$1': '$9' }, windows: { '@1': '@not-numeric' } },
    }],
    ['non-plain names', { id: 'mapping-a', names: [] }],
    ['malformed name target', { id: 'mapping-a', names: { project: 7 } }],
  ])('atomically rejects %s with zero localStorage writes', (_label, mapping) => {
    localStorage.setItem('tw_last_session', '$1');
    localStorage.setItem('tw_win', 'corrupt json');
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setItem.mockClear();

    expect(applyWorkspaceRestoreMapping(mapping)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem('tw_last_session')).toBe('$1');
    expect(localStorage.getItem('tw_win')).toBe('corrupt json');
    expect(localStorage.getItem('tw_workspace_applied_mappings')).toBeNull();
    setItem.mockRestore();
  });

  it('supports a names-only mapping without touching runtime-keyed storage', () => {
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem('tw_win', 'corrupt json');

    expect(applyWorkspaceRestoreMapping({
      id: 'mapping-names-only',
      names: { project: 'project-restored' },
    })).toBe(true);
    expect(getBoundSessions()).toEqual(['project', 'project-restored']);
    expect(localStorage.getItem('tw_win')).toBe('corrupt json');
  });

  it('touches only keys belonging to a non-empty runtime kind', () => {
    localStorage.setItem('tw_win', 'corrupt json');
    localStorage.setItem('tw_pane', 'corrupt json');
    localStorage.setItem('tw_pane_base', JSON.stringify({ '%1': '/old' }));
    localStorage.setItem('tw_inbox_seen', JSON.stringify({ '%1': 100 }));

    expect(applyWorkspaceRestoreMapping({
      id: 'mapping-panes-only',
      runtime: { panes: { '%1': '%9' } },
    })).toBe(true);
    expect(localStorage.getItem('tw_win')).toBe('corrupt json');
    expect(localStorage.getItem('tw_pane')).toBe('corrupt json');
    expect(read('tw_pane_base')).toEqual({ '%9': '/old' });
    expect(read('tw_inbox_seen')).toEqual({ '%9': 100 });
  });

  it('does not record an empty mapping or rewrite corrupt known keys', () => {
    localStorage.setItem('tw_win', 'corrupt json');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    setItem.mockClear();

    expect(applyWorkspaceRestoreMapping({
      id: 'mapping-empty',
      runtime: { sessions: {}, windows: {}, panes: {} },
      names: {},
    })).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem('tw_win')).toBe('corrupt json');
    expect(localStorage.getItem('tw_workspace_applied_mappings')).toBeNull();
    setItem.mockRestore();
  });
});
