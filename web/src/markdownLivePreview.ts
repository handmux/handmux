import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { renderMarkdown } from './markdown.js';

const setFocused = StateEffect.define<boolean>();
const focus = StateField.define({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setFocused)) value = effect.value;
    return value;
  },
});

function showsSource(state: EditorState, from: number, to: number) {
  if (!state.field(focus)) return false;
  return state.selection.ranges.some(range =>
    state.doc.lineAt(range.from).from <= to && state.doc.lineAt(range.to).to >= from);
}

class Bullet extends WidgetType {
  toDOM() { const bullet = document.createElement('span'); bullet.textContent = '•'; return bullet; }
  ignoreEvent() { return false; }
}

class BlockPreview extends WidgetType {
  constructor(readonly source: string, readonly from: number, readonly rows: readonly number[]) { super(); }
  eq(other: BlockPreview) { return other.source === this.source && other.from === this.from; }
  toDOM(view: EditorView) {
    const wrapper = view.dom.ownerDocument.createElement('div');
    wrapper.className = this.rows.length ? 'doc-live-table' : 'doc-live-code';
    const preview = wrapper.ownerDocument.createElement('div');
    preview.innerHTML = renderMarkdown(this.source);
    preview.setAttribute('inert', '');
    wrapper.append(preview);
    wrapper.addEventListener('click', (event) => {
      if (view.state.readOnly) return;
      const row = Array.from(preview.querySelectorAll('tr')).findIndex(element => {
        const bounds = element.getBoundingClientRect();
        return bounds.top <= event.clientY && event.clientY < bounds.bottom;
      });
      view.dispatch({ selection: { anchor: this.rows[row] ?? this.from } });
      view.focus();
    });
    return wrapper;
  }
}

function blockDecorations(state: EditorState) {
  const decorations: Range<Decoration>[] = [];
  syntaxTree(state).iterate({ enter(node) {
    if (!['Table', 'CodeBlock', 'FencedCode'].includes(node.name)) return;
    const info = node.node.getChild('CodeInfo');
    if (info && /^mermaid(?:\s|$)/i.test(state.sliceDoc(info.from, info.to))) return false;
    const to = node.to;
    const from = state.doc.lineAt(node.from).from;
    if (state.sliceDoc(from, node.from).trim()) return false;
    if (state.doc.lineAt(to).to === to && !showsSource(state, from, to)) {
      const rows = [...node.node.getChildren('TableHeader'), ...node.node.getChildren('TableRow')].map(row => row.from);
      decorations.push(Decoration.replace({ block: true, widget: new BlockPreview(state.sliceDoc(from, to), from, rows) }).range(from, to));
    }
    return false;
  } });
  return Decoration.set(decorations, true);
}

const blocks = StateField.define<DecorationSet>({
  create: blockDecorations,
  update(value, transaction) {
    return transaction.docChanged || transaction.selection || transaction.startState.field(focus) !== transaction.state.field(focus)
      || syntaxTree(transaction.startState) !== syntaxTree(transaction.state) ? blockDecorations(transaction.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

const marks: Record<string, string> = {
  StrongEmphasis: 'strong', Emphasis: 'em', Strikethrough: 's', InlineCode: 'code',
};
const hiddenMarks = new Set(['HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'QuoteMark']);

function inlineDecorations(view: EditorView) {
  const { state } = view;
  const decorations: Range<Decoration>[] = [];
  const seen = new Set<string>();
  const hide = Decoration.replace({});
  for (const range of view.visibleRanges) syntaxTree(state).iterate({ ...range, enter(node) {
    const { name, from, to } = node;
    if (name === 'Table' || name === 'FencedCode' || name === 'CodeBlock' || name === 'HTMLBlock') return false;
    if (showsSource(state, from, to)) return true;
    const key = `${name}:${from}:${to}`;
    if (seen.has(key)) return true;
    seen.add(key);
    const tagName = marks[name];
    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
    if (heading) {
      decorations.push(Decoration.line({ class: `doc-live-h${heading[1]}` }).range(state.doc.lineAt(from).from));
    } else if (tagName && from < to) {
      decorations.push(Decoration.mark({ tagName }).range(from, to));
    } else if (hiddenMarks.has(name) || (name === 'CodeMark' && node.node.parent?.name === 'InlineCode')) {
      const next = state.sliceDoc(to, Math.min(state.doc.length, to + 1));
      decorations.push(hide.range(from, (name === 'HeaderMark' || name === 'QuoteMark') && next === ' ' ? to + 1 : to));
    } else if (name === 'ListMark' && /^[-+*]$/.test(state.sliceDoc(from, to))) {
      decorations.push(Decoration.replace({ widget: new Bullet() }).range(from, to));
    } else if (name === 'Link' && state.doc.lineAt(from).to >= to) {
      const [open, close] = node.node.getChildren('LinkMark');
      if (open && close && close.from > open.to && state.sliceDoc(open.from, open.to) === '[') {
        decorations.push(hide.range(open.from, open.to), hide.range(close.from, to));
        decorations.push(Decoration.mark({ class: 'doc-live-link' }).range(open.to, close.from));
      }
    }
    return true;
  } });
  return Decoration.set(decorations, true);
}

const inline = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = inlineDecorations(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged
      || update.startState.field(focus) !== update.state.field(focus)
      || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = inlineDecorations(update.view);
  }
}, { decorations: plugin => plugin.decorations });

export const markdownLivePreview = [focus, blocks, inline, EditorView.focusChangeEffect.of((_, focused) => setFocused.of(focused))];
