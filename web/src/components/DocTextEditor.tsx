import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useMarkdownImages } from '../hooks/useMarkdownImages.js';
import { useDocMermaid } from '../docMermaid.js';
import { DOC_FONT_SIZES, getDocFontIndex } from '../storage.js';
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

function startInlineEditing(target: HTMLElement, point?: { x: number; y: number }) {
  if (target.hasAttribute('contenteditable')) return;
  const picked = point && document.caretRangeFromPoint?.(point.x, point.y);
  const text = target.firstChild;
  const offset = picked && picked.startContainer === text ? picked.startOffset : target.textContent?.length ?? 0;
  target.contentEditable = 'plaintext-only';
  target.setAttribute('contenteditable', 'plaintext-only');
  target.focus({ preventScroll: true });
  if (text) window.getSelection()?.collapse(text, offset);
}

function MarkdownTextEditor({ draft, pending, onChange }: EditorProps) {
  const html = draft.model.kind === 'markdown' ? draft.model.html : '';
  const body = useRef<HTMLDivElement>(null);
  const latest = useRef(draft); latest.current = draft;
  const [fontSize] = useState(() => DOC_FONT_SIZES[getDocFontIndex()]);
  const wrap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (wrap.current) wrap.current.scrollTop = latest.current.scrollTop;
    for (const element of body.current?.querySelectorAll<HTMLElement>('[data-doc-edit-target]') ?? []) {
      const id = element.dataset.docEditTarget ?? '';
      if (Object.hasOwn(latest.current.changes, id)) element.textContent = latest.current.changes[id] ?? '';
    }
  }, [draft.model]);
  useMarkdownImages(body, html, true);
  useDocMermaid(body, html, true);
  const style: CSSProperties = { fontSize: `${fontSize}px` };
  return <div className="doc-md-wrap" ref={wrap}>
    <div ref={body} className="doc-md doc-text-edit-markdown" style={style} dangerouslySetInnerHTML={{ __html: html }}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
        const target = editableTarget(event.target);
        if (!pending && target && draft.model.targets.has(target.dataset.docEditTarget ?? '')) {
          startInlineEditing(target, { x: event.clientX, y: event.clientY });
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        const target = editableTarget(event.target);
        if (!target) return;
        event.preventDefault();
        if (target.hasAttribute('contenteditable')) target.blur();
        else if (!pending && draft.model.targets.has(target.dataset.docEditTarget ?? '')) startInlineEditing(target);
      }}
      onBeforeInput={(event) => {
        const input = event.nativeEvent as InputEvent;
        if (pending || ['insertParagraph', 'insertLineBreak'].includes(input.inputType)) event.preventDefault();
      }}
      onDrop={(event) => event.preventDefault()}
      onPaste={(event) => {
        const target = editableTarget(event.target);
        if (!target?.hasAttribute('contenteditable')) return;
        event.preventDefault();
        const selection = window.getSelection();
        if (pending || !selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!target.contains(range.commonAncestorContainer)) return;
        const text = document.createTextNode(event.clipboardData.getData('text/plain').replace(/[\r\n\t]+/g, ' '));
        range.deleteContents();
        range.insertNode(text);
        selection.collapse(text, text.length);
        onChange(target.dataset.docEditTarget ?? '', target.textContent ?? '');
      }}
      onInput={(event) => {
        const target = editableTarget(event.target);
        if (target?.hasAttribute('contenteditable')) onChange(target.dataset.docEditTarget ?? '', target.textContent ?? '');
      }}
      onBlur={(event) => editableTarget(event.target)?.removeAttribute('contenteditable')}
    />
  </div>;
}

const HtmlTextEditor = forwardRef<HtmlEditorHandle, EditorProps>(function HtmlTextEditor({ draft, pending, onChange }, ref) {
  const [frameDocument] = useState(() => {
    if (draft.model.kind !== 'html') return '';
    return Object.keys(draft.changes).length
      ? draft.model.build(draft.document.content, draft.model.channel, draft.changes).srcDoc : draft.model.srcDoc;
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const sequence = useRef(0);
  const frozen = useRef(false);
  const requests = useRef(new Map<number, {
    resolve: (changes: Readonly<Record<string, string>>) => void; reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>());
  const live = useRef({ draft, pending, onChange }); live.current = { draft, pending, onChange };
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
