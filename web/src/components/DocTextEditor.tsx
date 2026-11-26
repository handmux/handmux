import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import type { DocTextDraft } from '../hooks/useDocTextEditing.js';

interface EditorProps {
  draft: DocTextDraft;
  pending: boolean;
  onChange: (id: string, value: string) => void;
}

export interface HtmlEditorHandle {
  snapshot: (freeze: boolean) => Promise<Readonly<Record<string, string>>>;
}

export default forwardRef<HtmlEditorHandle, EditorProps>(function DocTextEditor({ draft, pending, onChange }, ref) {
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
