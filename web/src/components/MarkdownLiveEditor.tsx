import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { defaultKeymap, history, historyKeymap, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { markdownLivePreview } from '../markdownLivePreview.js';
import { DOC_FONT_SIZES, getDocFontIndex } from '../storage.js';
import { t } from '../i18n';
import type { DocTextDraft } from '../hooks/useDocTextEditing.js';

export interface MarkdownEditorHandle {
  restore: (direction: 'undo' | 'redo') => void;
}

interface Props {
  draft: DocTextDraft;
  readOnly: boolean;
  onChange: (value: NonNullable<DocTextDraft['markdown']>) => void;
}

export default forwardRef<MarkdownEditorHandle, Props>(function MarkdownLiveEditor({ draft, readOnly, onChange }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>();
  const permission = useRef(new Compartment());
  const initial = useRef({ source: draft.markdown?.source ?? draft.document.content, scrollTop: draft.scrollTop, readOnly });
  const change = useRef(onChange); change.current = onChange;

  useImperativeHandle(ref, () => ({ restore(direction) {
    const view = editor.current;
    if (view && !view.state.readOnly) (direction === 'undo' ? undo : redo)(view);
  } }), []);

  useLayoutEffect(() => {
    if (!host.current) return;
    const settings = initial.current;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: settings.source, extensions: [
        markdown({ base: markdownLanguage }), markdownLivePreview, history(), keymap.of([...historyKeymap, ...defaultKeymap]),
        permission.current.of([EditorState.readOnly.of(settings.readOnly), EditorView.editable.of(!settings.readOnly)]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': t('doc.editText'), 'aria-multiline': 'true' }),
        EditorView.updateListener.of(({ docChanged, state }) => {
          if (docChanged) change.current({ source: state.doc.toString(), canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0 });
        }),
      ] }),
    });
    editor.current = view;
    view.scrollDOM.scrollTop = settings.scrollTop;
    return () => { editor.current = undefined; view.destroy(); };
  }, []);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || view.state.readOnly === readOnly) return;
    view.dispatch({ effects: permission.current.reconfigure([
      EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    ]) });
    if (readOnly && view.hasFocus) view.contentDOM.blur();
  }, [readOnly]);

  return <div className="doc-live-host" ref={host} style={{ fontSize: DOC_FONT_SIZES[getDocFontIndex()] }} />;
});
