import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('Conversation draft persistence', () => {
  it('keeps a retry ID but gives a new send a distinct ID even with a frozen clock and random source', async () => {
    const store = await import('./conversationDraftStore.js');
    vi.stubGlobal('crypto', {});
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const send = () => store.beginConversationDraftSend('future-agent', 'session-1', 'same message', false);
      const first = send();
      expect(send().id).toBe(first.id);
      store.settleConversationDraftSend('future-agent', 'session-1', first.id, true);
      const second = send();
      expect(second.id).toMatch(/^agent-send-/);
      expect(second.id).not.toBe(first.id);
    } finally {
      clock.mockRestore();
      random.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the submitted body and request ID together across reload and restores editable text on refusal', async () => {
    const store = await import('./conversationDraftStore.js');
    const pending = store.beginConversationDraftSend('future-agent', 'session-1', ' original message ', false, 'window-at-send');
    store.deferConversationDraftText('future-agent', 'session-1', pending.id, '/work/file.ts');
    vi.resetModules();
    const reloaded = await import('./conversationDraftStore.js');
    expect(reloaded.getConversationDraftEntry('future-agent', 'session-1')).toEqual({
      text: ' original message ',
      pending: { ...pending, retryWindow: 'window-at-send', nextDraft: '/work/file.ts' },
    });
    reloaded.settleConversationDraftSend('future-agent', 'session-1', pending.id, false);
    expect(reloaded.getConversationDraftEntry('future-agent', 'session-1')).toEqual({
      text: ' original message \n/work/file.ts',
    });
  });

  it('preserves both the unsent draft and the text of a refused quick send', async () => {
    const store = await import('./conversationDraftStore.js');
    store.saveConversationDraft('future-agent', 'session-1', 'independent draft');
    const pending = store.beginConversationDraftSend('future-agent', 'session-1', 'quick phrase', true);
    store.settleConversationDraftSend('future-agent', 'session-1', pending.id, false);
    expect(store.getConversationDraft('future-agent', 'session-1')).toBe('independent draft\nquick phrase');
  });

  it('drops pending sends on logout and keeps independent drafts and late results isolated', async () => {
    const store = await import('./conversationDraftStore.js');
    const pending = store.beginConversationDraftSend('future-agent', 'session-1', 'old submitted text', false);
    store.saveConversationDraft('future-agent', 'other-session', 'unsent text');
    store.clearConversationDraftSends();
    expect(store.getConversationDraft('future-agent', 'session-1')).toBe('');
    store.saveConversationDraft('future-agent', 'session-1', 'new draft');
    store.settleConversationDraftSend('future-agent', 'session-1', pending.id, false);
    expect(store.getConversationDraft('future-agent', 'session-1')).toBe('new draft');
    expect(store.getConversationDraft('future-agent', 'other-session')).toBe('unsent text');
  });

  it('survives a module reload while unsent and disappears permanently after send clear', async () => {
    const first = await import('./conversationDraftStore.js');
    first.saveConversationDraft('future-agent', 'session-1', 'unsent text');
    expect(first.getConversationDraft('future-agent', 'session-1')).toBe('unsent text');

    vi.resetModules();
    const reloaded = await import('./conversationDraftStore.js');
    expect(reloaded.getConversationDraft('future-agent', 'session-1')).toBe('unsent text');
    reloaded.saveConversationDraft('future-agent', 'session-1', '');
    expect(JSON.parse(localStorage.getItem('tw_agent_conversation_drafts_v1') || '[]')).toEqual([]);

    vi.resetModules();
    const afterSendReload = await import('./conversationDraftStore.js');
    expect(afterSendReload.getConversationDraft('future-agent', 'session-1')).toBe('');
  });
});
