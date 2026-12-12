const MAX_SESSION_DRAFTS = 20;
const DRAFT_STORAGE_KEY = 'tw_agent_conversation_drafts_v1';
const SUBMISSION_RETENTION_MS = 24 * 60 * 60 * 1_000;

interface PendingDraftSend {
  id: string;
  startedAt: number;
  retryWindow?: string;
  retryExpired?: true;
  shortcut?: string;
  nextDraft?: string;
  editedAfterExpiry?: true;
}

interface ConversationDraft {
  text: string;
  pending?: PendingDraftSend;
}

const emptyDraft: ConversationDraft = { text: '' };
const validText = (value: unknown): value is string => typeof value === 'string' && value.length <= 262_144;

function loadSessionDrafts(): Map<string, ConversationDraft> {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(value)) return new Map();
    return new Map(value.flatMap((entry): [string, ConversationDraft][] => {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || entry[0].length > 1_152) return [];
      const [id, draft] = entry;
      if (validText(draft)) return [[id, { text: draft }]];
      if (!validText(draft?.text)) return [];
      const pending = draft.pending;
      if (typeof pending?.id !== 'string' || !pending.id || pending.id.length > 256
        || !Number.isSafeInteger(pending.startedAt) || pending.startedAt < 0
        || (pending.retryWindow !== undefined && (typeof pending.retryWindow !== 'string' || pending.retryWindow.length > 128))
        || (pending.shortcut !== undefined && !validText(pending.shortcut))
        || (pending.nextDraft !== undefined && !validText(pending.nextDraft))) return [[id, { text: draft.text }]];
      return [[id, { text: draft.text, pending }]];
    }));
  } catch { return new Map(); }
}

const drafts = loadSessionDrafts();
const key = (agentId: string, sessionId: string): string => `${agentId}\0${sessionId}`;
const listeners = new Set<() => void>();

export function subscribeConversationDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function persist(): void {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY,
      JSON.stringify([...drafts].map(([id, draft]) => [id, draft.pending ? draft : draft.text])));
  }
  catch { /* private browsing/storage pressure: the in-memory fallback remains usable */ }
  for (const listener of listeners) listener();
}

export function getConversationDraftEntry(agentId: string, sessionId: string): ConversationDraft {
  return drafts.get(key(agentId, sessionId)) ?? emptyDraft;
}

export function getConversationDraft(agentId: string, sessionId: string): string {
  const draft = getConversationDraftEntry(agentId, sessionId);
  return draft.pending?.editedAfterExpiry ? draft.pending.nextDraft ?? '' : draft.text;
}

function save(identity: string, draft: ConversationDraft): void {
  drafts.delete(identity);
  if (draft.text || draft.pending) drafts.set(identity, draft);
  const editableDrafts = [...drafts].filter(([, entry]) => !entry.pending);
  for (const [oldest] of editableDrafts.slice(0, Math.max(0, editableDrafts.length - MAX_SESSION_DRAFTS))) {
    drafts.delete(oldest);
  }
  persist();
}

export function saveConversationDraft(agentId: string, sessionId: string, text: string): void {
  const identity = key(agentId, sessionId);
  const draft = drafts.get(identity);
  if (draft?.pending) {
    if (!canRetryConversationDraft(draft.pending)) {
      save(identity, { ...draft, pending: { ...draft.pending, nextDraft: text, editedAfterExpiry: true } });
    }
    return;
  }
  save(identity, { text });
}

export function beginConversationDraftSend(agentId: string, sessionId: string, text: string, preserveDraft: boolean, retryWindow?: string): PendingDraftSend {
  const draft = getConversationDraftEntry(agentId, sessionId);
  if (draft.pending && (canRetryConversationDraft(draft.pending) || preserveDraft
    || text.trim() === (draft.pending.shortcut ?? draft.text).trim())) return draft.pending;
  const startedAt = Date.now();
  const pending = {
    id: globalThis.crypto?.randomUUID?.() ?? `agent-send-${startedAt.toString(36)}-${Math.random().toString(36).slice(2)}`,
    startedAt,
    ...(retryWindow ? { retryWindow } : {}),
    ...(preserveDraft ? { shortcut: text } : {}),
  };
  save(key(agentId, sessionId), { text: preserveDraft ? draft.text : text, pending });
  return pending;
}

export function deferConversationDraftText(agentId: string, sessionId: string, id: string, text: string): void {
  const draft = getConversationDraftEntry(agentId, sessionId);
  if (draft.pending?.id !== id) return;
  const nextDraft = appendConversationDraft(draft.pending.nextDraft ?? '', text);
  save(key(agentId, sessionId), { ...draft, pending: { ...draft.pending, nextDraft } });
}

export function settleConversationDraftSend(agentId: string, sessionId: string, id: string, accepted: boolean): void {
  const draft = getConversationDraftEntry(agentId, sessionId);
  if (draft.pending?.id !== id) return;
  const keepOriginal = !accepted || draft.pending.shortcut !== undefined;
  const original = !accepted && draft.pending.shortcut
    ? appendConversationDraft(draft.text, draft.pending.shortcut) : keepOriginal ? draft.text : '';
  save(key(agentId, sessionId), { text: appendConversationDraft(original, draft.pending.nextDraft ?? '') });
}

export function withinConversationRetryWindow(startedAt: number): boolean {
  const now = Date.now();
  return now >= startedAt && now < conversationRetryDeadline(startedAt);
}

export function canRetryConversationDraft(pending: PendingDraftSend): boolean {
  return pending.retryExpired !== true && withinConversationRetryWindow(pending.startedAt);
}

export function expireConversationDraftSend(agentId: string, sessionId: string, id: string): void {
  const draft = getConversationDraftEntry(agentId, sessionId);
  if (draft.pending?.id !== id || draft.pending.retryExpired) return;
  save(key(agentId, sessionId), { ...draft, pending: { ...draft.pending, retryExpired: true } });
}

export function conversationRetryDeadline(startedAt: number): number {
  return startedAt + SUBMISSION_RETENTION_MS;
}

export function clearConversationDraftSends(): void {
  for (const [identity, draft] of drafts) {
    if (!draft.pending) continue;
    const text = appendConversationDraft(draft.pending.shortcut === undefined ? '' : draft.text, draft.pending.nextDraft ?? '');
    if (text) drafts.set(identity, { text });
    else drafts.delete(identity);
  }
  persist();
}

export function appendConversationDraft(current: string, fragment: string): string {
  if (!fragment || current.includes(fragment)) return current;
  if (!current) return fragment;
  return `${current}\n${fragment}`;
}
