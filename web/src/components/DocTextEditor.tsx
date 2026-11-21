import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useMarkdownImages } from '../hooks/useMarkdownImages.js';
import { useDocMermaid } from '../docMermaid.js';
import { DOC_FONT_SIZES, getDocFontIndex } from '../storage.js';
import { openDocInlineInput } from '../docInlineInput.js';
import { t } from '../i18n';
import type { CSSProperties } from 'react';
import type { DocTextDraft } from '../hooks/useDocTextEditing.js';

interface EditorProps {
  draft: DocTextDraft;
  pending: boolean;
  onChange: (id: string, value: string) => void;
}

export interface HtmlEditorHandle {
  snapshot: (freeze: boolean) => Promise<Readonly<Record<string, string>>>;
}

function editableTarget(from: EventTarget | null): HTMLElement | null {
  return from instanceof Element ? from.closest<HTMLElement>('[data-doc-edit-target]') : null;
}

function MarkdownTextEditor({ draft, pending, onChange }: EditorProps) {
  const html = draft.model.kind === 'markdown' ? draft.model.html : '';
  const body = useRef<HTMLDivElement>(null);
  const latest = useRef(draft); latest.current = draft;
  const [fontSize] = useState(() => DOC_FONT_SIZES[getDocFontIndex()]);
  const wrap = useRef<HTMLDivElement>(null);
  const active = useRef<ReturnType<typeof openDocInlineInput>>();
  const change = useRef(onChange); change.current = onChange;
  useLayoutEffect(() => {
    if (wrap.current) wrap.current.scrollTop = latest.current.scrollTop;
    for (const element of body.current?.querySelectorAll<HTMLElement>('[data-doc-edit-target]') ?? []) {
      const id = element.dataset.docEditTarget ?? '';
      if (Object.hasOwn(latest.current.changes, id)) element.textContent = latest.current.changes[id] ?? '';
    }
  }, [draft.model]);
  const restore = draft.restore;
  const restored = useRef(restore);
  useLayoutEffect(() => {
    if (!restore || restored.current === restore) return;
    restored.current = restore;
    active.current?.close();
    for (const node of body.current?.querySelectorAll<HTMLElement>('[data-doc-edit-target]') ?? []) {
      if (node.dataset.docEditTarget === restore.id) node.textContent = restore.text;
    }
  }, [restore]);
  useLayoutEffect(() => () => active.current?.close(), []);
  useLayoutEffect(() => { if (pending) active.current?.close(); }, [pending]);
  useMarkdownImages(body, html, true);
  useDocMermaid(body, html, true);
  const start = (target: HTMLElement | null, point?: { x: number; y: number }) => {
    const id = target?.dataset.docEditTarget;
    if (pending || !wrap.current || !target || !id || !draft.model.targets.has(id) || active.current?.node === target) return;
    active.current?.close();
    const position = point && document.caretPositionFromPoint?.(point.x, point.y);
    const range = point && document.caretRangeFromPoint?.(point.x, point.y);
    const offset = position && position.offsetNode === target.firstChild ? position.offset
      : range && range.startContainer === target.firstChild ? range.startOffset : target.textContent?.length ?? 0;
    let text = target.textContent ?? '';
    active.current = openDocInlineInput(target, wrap.current, offset, (value) => {
      text = value;
      change.current(id, value);
    }, () => {
      target.textContent = text;
      active.current = undefined;
    }, t('doc.editText'));
  };
  const style: CSSProperties = { fontSize: `${fontSize}px` };
  return <div className="doc-md-wrap doc-text-edit-wrap" ref={wrap}>
    <div ref={body} className="doc-md doc-text-edit-markdown" style={style} dangerouslySetInnerHTML={{ __html: html }}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
        start(editableTarget(event.target), event.detail ? { x: event.clientX, y: event.clientY } : undefined);
      }}
      onKeyDown={(event) => {
        if (!['Enter', ' '].includes(event.key) || event.nativeEvent.isComposing) return;
        const target = editableTarget(event.target);
        if (!target) return;
        event.preventDefault();
        start(target);
      }}
      onDrop={(event) => event.preventDefault()}
    />
  </div>;
}

const HtmlTextEditor = forwardRef<HtmlEditorHandle, EditorProps>(function HtmlTextEditor({ draft, pending, onChange }, ref) {
  const [frameDocument] = useState(() => {
    if (draft.model.kind !== 'html') return '';
    return draft.restore || Object.keys(draft.changes).length
      ? draft.model.build(draft.document.content, draft.model.channel, draft.changes, draft.restore?.revision).srcDoc
      : draft.model.srcDoc;
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const sequence = useRef(0);
  const frozen = useRef(false);
  const requests = useRef(new Map<number, {
    resolve: (changes: Readonly<Record<string, string>>) => void; reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>());
  const live = useRef({ draft, pending, onChange }); live.current = { draft, pending, onChange };
  const restore = draft.restore;
  const restored = useRef(restore);
  const restoreRevisions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    if (restore && restored.current !== restore && draft.model.kind === 'html') {
      restored.current = restore;
      restoreRevisions.current.set(restore.id, restore.revision);
      frame.current?.contentWindow?.postMessage({ channel: draft.model.channel, request: 'restore', ...restore }, '*');
    }
  }, [restore, draft.model]);
  useImperativeHandle(ref, () => ({
    snapshot: (freeze) => new Promise((resolve, reject) => {
      const target = frame.current?.contentWindow;
      const model = live.current.draft.model;
      if (!target || model.kind !== 'html') { reject(new Error('HTML editor is unavailable')); return; }
      const requestId = ++sequence.current;
      const timer = setTimeout(() => {
        requests.current.delete(requestId);
        reject(new Error('HTML editor did not finish copying its draft'));
      }, 2_000);
      requests.current.set(requestId, { resolve, reject, timer });
      if (freeze) frozen.current = true;
      target.postMessage({ channel: model.channel, request: 'snapshot', requestId, freeze }, '*');
    }),
  }), []);
  useEffect(() => {
    if (pending || !frozen.current || draft.model.kind !== 'html') return;
    frozen.current = false;
    frame.current?.contentWindow?.postMessage({ channel: draft.model.channel, request: 'resume' }, '*');
  }, [pending, draft.model]);
  useEffect(() => {
    const queue = requests.current;
    const update = (event: MessageEvent<unknown>) => {
      const active = live.current;
      const model = active.draft.model;
      if (model.kind !== 'html' || event.origin !== 'null'
        || event.source !== frame.current?.contentWindow || typeof event.data !== 'object' || event.data === null) return;
      const data = event.data as Record<string, unknown>;
      if (data.channel !== model.channel) return;
      if (typeof data.requestId === 'number') {
        const request = queue.get(data.requestId);
        if (!request || !data.changes || typeof data.changes !== 'object') return;
        const changes: Record<string, string> = {};
        for (const [id, text] of Object.entries(data.changes)) {
          if (model.targets.has(id) && typeof text === 'string') changes[id] = text;
        }
        clearTimeout(request.timer);
        queue.delete(data.requestId);
        request.resolve(changes);
      } else if (!active.pending && typeof data.id === 'string' && typeof data.text === 'string'
        && typeof data.revision === 'number' && Number.isSafeInteger(data.revision)
        && data.revision >= (restoreRevisions.current.get(data.id) ?? 0)
        && model.targets.has(data.id)) active.onChange(data.id, data.text);
    };
    window.addEventListener('message', update);
    return () => {
      window.removeEventListener('message', update);
      for (const request of queue.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('HTML editor was closed'));
      }
      queue.clear();
    };
  }, []);
  return <iframe ref={frame} className="doc-iframe" sandbox="allow-scripts" srcDoc={frameDocument}
    title={t('doc.editHtmlTitle')} />;
});

export default forwardRef<HtmlEditorHandle, EditorProps>(function DocTextEditor(props, ref) {
  return props.draft.model.kind === 'html' ? <HtmlTextEditor {...props} ref={ref} /> : <MarkdownTextEditor {...props} />;
});
