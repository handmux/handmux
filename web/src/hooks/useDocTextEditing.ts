import { useEffect, useRef, useState } from 'react';
import { fetchEditableDoc, saveEditableDoc } from '../api.js';
import type { EditableDoc } from '../api.js';
import { buildMarkdownDocEdit, encodeMarkdownDocEdit, markdownEditMatchesPreview } from '../markdownDocEdit.js';
import type { DocTextRange } from '../markdownDocEdit.js';
import type { buildHtmlDocEdit } from '../htmlDocEdit.js';

type BuildHtml = typeof buildHtmlDocEdit;
type Model = { kind: 'markdown'; html: string; baseDir: string; targets: ReadonlyMap<string, DocTextRange> }
  | { kind: 'html'; channel: string; build: BuildHtml; srcDoc: string; targets: ReadonlyMap<string, DocTextRange> };
type HistoryEdit = { id: string; before: string; after: string };
export interface DocTextDraft {
  id: number;
  document: EditableDoc;
  model: Model;
  scrollTop: number;
  changes: Readonly<Record<string, string>>;
  undo: readonly HistoryEdit[];
  redo: readonly HistoryEdit[];
  restore?: { id: string; text: string; revision: number };
  encode: (value: string) => string;
}
interface EditState { draft?: DocTextDraft; pending?: boolean; error?: string }
type EditStates = Partial<Record<string, EditState>>;

export function updatedDocSource({ document, model, changes, encode }: DocTextDraft): string {
  const replacements = Object.entries(changes).flatMap(([id, text]) => {
    const range = model.targets.get(id);
    return range ? [{ ...range, text }] : [];
  }).sort((left, right) => left.start - right.start);
  let content = '';
  let cursor = 0;
  for (const { text, start, end } of replacements) {
    content += document.content.slice(cursor, start) + encode(text);
    cursor = end;
  }
  return content + document.content.slice(cursor);
}

function errorKey(error: unknown, saving: boolean): string {
  const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
  if (status === 409) return 'doc.editConflict';
  if (status === 404) return 'doc.editMissing';
  if (status === 413) return 'doc.editTooLarge';
  if (status === 400 || status === 403 || status === 415 || status === 422) return 'doc.editReadOnly';
  return saving ? 'doc.editSaveFailed' : 'doc.editLoadFailed';
}

export function useDocTextEditing(onSaved: (key: string, document: EditableDoc) => void) {
  const [states, setStates] = useState<EditStates>({});
  const nextDraftId = useRef(0);
  const update = (key: string, next: (current: EditState) => EditState | undefined) => {
    setStates((current) => {
      const value = next(current[key] ?? {});
      if (value) return { ...current, [key]: value };
      const remaining = { ...current };
      delete remaining[key];
      return remaining;
    });
  };
  const dirty = Object.values(states).some((state) => draftIsDirty(state?.draft));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const start = async (key: string, path: string, scrollTop = 0) => {
    if (states[key]?.pending) return;
    update(key, (state) => ({ ...state, pending: true, error: '' }));
    try {
      const document = await fetchEditableDoc(path);
      let model: Model;
      let encode: DocTextDraft['encode'];
      if (document.type === 'markdown') {
        const baseDir = path.slice(0, path.lastIndexOf('/')) || '/';
        model = { kind: 'markdown', baseDir, ...buildMarkdownDocEdit(document.content, baseDir) };
        encode = encodeMarkdownDocEdit;
      } else {
        const { buildHtmlDocEdit, encodeHtmlDocEdit } = await import('../htmlDocEdit.js');
        const channel = [...crypto.getRandomValues(new Uint32Array(4))].map((word) => word.toString(16).padStart(8, '0')).join('');
        model = { kind: 'html', channel, build: buildHtmlDocEdit, ...buildHtmlDocEdit(document.content, channel) };
        encode = encodeHtmlDocEdit;
      }
      if (model.targets.size) {
        const id = ++nextDraftId.current;
        update(key, () => ({ draft: { id, document, model, scrollTop, changes: {}, undo: [], redo: [], encode } }));
      }
      else update(key, (state) => ({ ...state, pending: false, error: 'doc.editNoText' }));
    } catch (error) {
      update(key, (state) => ({ ...state, pending: false, error: errorKey(error, false) }));
    }
  };

  const change = (key: string, id: string, value: string) => {
    if (value.length > 2 * 1024 * 1024) return;
    update(key, (state) => {
      const { draft } = state;
      const target = draft?.model.targets.get(id);
      if (!draft || !target || state.pending) return state;
      const before = draft.changes[id] ?? target.text;
      if (value === before) return state;
      const undo = [...draft.undo.slice(-29), { id, before, after: value }];
      return { ...state, draft: { ...mergeDocTextChanges(draft, { [id]: value }), undo, redo: [] } };
    });
  };

  const restore = (key: string, direction: 'undo' | 'redo') => update(key, (state) => {
    const { draft } = state;
    const entry = draft?.[direction].at(-1);
    if (!draft || !entry || state.pending) return state;
    const { id } = entry;
    const text = direction === 'undo' ? entry.before : entry.after;
    return { ...state, draft: {
      ...mergeDocTextChanges(draft, { [id]: text }),
      undo: direction === 'undo' ? draft.undo.slice(0, -1) : [...draft.undo, entry],
      redo: direction === 'redo' ? draft.redo.slice(0, -1) : [...draft.redo, entry],
      restore: { id, text, revision: (draft.restore?.revision ?? 0) + 1 },
    } };
  });

  const save = async (key: string, path: string, collect?: () => Promise<Readonly<Record<string, string>>>) => {
    const state = states[key];
    let draft = state?.draft;
    if (!draft || state?.pending || !draftIsDirty(draft) || !draftIsValid(draft)) return;
    update(key, (current) => ({ ...current, pending: true, error: '' }));
    try {
      if (collect) {
        draft = mergeDocTextChanges(draft, await collect());
        const collected = draft;
        update(key, (current) => ({ ...current, draft: collected }));
        if (!draftIsDirty(draft) || !draftIsValid(draft)) {
          update(key, (current) => ({ ...current, pending: false }));
          return;
        }
      }
      const content = updatedDocSource(draft);
      if (draft.model.kind === 'markdown'
        && !markdownEditMatchesPreview(content, draft.model.baseDir, draft.model.html, draft.model.targets, draft.changes)) {
        update(key, (current) => ({ ...current, pending: false, error: 'doc.editChangesStructure' }));
        return;
      }
      const document = await saveEditableDoc(path, draft.document.revision, content);
      onSaved(key, document);
      update(key, () => undefined);
    } catch (error) {
      update(key, (current) => ({ ...current, pending: false, error: errorKey(error, true) }));
    }
  };
  return { states, start, change, restore, save, discard: (key: string) => update(key, () => undefined) };
}

function mergeDocTextChanges(draft: DocTextDraft, values: Readonly<Record<string, string>>): DocTextDraft {
  const changes = { ...draft.changes };
  for (const [id, value] of Object.entries(values)) {
    const target = draft.model.targets.get(id);
    if (!target) continue;
    if (value === target.text) delete changes[id];
    else changes[id] = value;
  }
  return { ...draft, changes };
}

export function draftIsDirty(draft: DocTextDraft | undefined): boolean {
  return !!draft && Object.keys(draft.changes).length > 0;
}
export function draftIsValid(draft: DocTextDraft): boolean {
  return Object.values(draft.changes).every((value) => value.length > 0 && value.trim() === value && !/[\r\n\t\0]/.test(value));
}
