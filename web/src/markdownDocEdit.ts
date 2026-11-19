import { marked } from 'marked';
import type { Tokens } from 'marked';
import { renderMarkdown, stripFrontmatter } from './markdown.js';

export interface DocTextRange { start: number; end: number; text: string }

export function encodeMarkdownDocEdit(text: string): string {
  return text.replace(/[\\`*_{}\[\]<>#+|&~:\-!]/g, '\\$&').replace(/^(\d+)([.)])(?=\s)/, '$1\\$2')
    .replaceAll('@', '&#64;').replace(/\bwww\./gi, (match) => `${match.slice(0, -1)}&#46;`);
}

export function markdownEditMatchesPreview(
  content: string, baseDir: string | null, html: string, targets: ReadonlyMap<string, DocTextRange>,
  changes: Readonly<Record<string, string>>,
): boolean {
  const root = document.createElement('div');
  root.innerHTML = html;
  for (const element of root.querySelectorAll<HTMLElement>('[data-doc-edit-target]')) {
    const id = element.dataset.docEditTarget ?? '';
    if (targets.has(id)) element.replaceWith(document.createTextNode(changes[id] ?? element.textContent ?? ''));
  }
  return renderMarkdown(content, { baseDir }) === root.innerHTML;
}

export function buildMarkdownDocEdit(source: string, baseDir: string | null) {
  const html = renderMarkdown(source, { baseDir });
  const targets = new Map<string, DocTextRange>();
  const body = stripFrontmatter(source);
  let prefix = 'HANDMUXINLINEEDIT';
  while (source.includes(prefix) || html.includes(prefix)) prefix += 'X';
  let offset = source.length - body.length;
  const candidates = new Map<string, DocTextRange>();
  const add = (raw: string, text: string, start: number) => {
    if (!text || /[\r\n\t]/.test(text) || text.trim() !== text) return;
    const localStart = raw.indexOf(text);
    if (localStart < 0 || raw.indexOf(text, localStart + 1) >= 0) return;
    const template = document.createElement('template');
    template.innerHTML = marked.parseInline(text, { async: false }) as string;
    const visible = template.content.firstChild;
    if (visible?.nodeType !== Node.TEXT_NODE || visible.nextSibling || !visible.textContent) return;
    const position = start + localStart;
    candidates.set(`${prefix}${candidates.size}END`, { start: position, end: position + text.length, text: visible.textContent });
  };
  for (const token of marked.lexer(body)) {
    const start = source.indexOf(token.raw, offset);
    if (start < 0) break;
    offset = start + token.raw.length;
    if (candidates.size >= 2000) break;
    if (token.type === 'heading' || token.type === 'paragraph') {
      const block = token as Tokens.Heading | Tokens.Paragraph;
      if (block.tokens.every((inline) => inline.type === 'text' || inline.type === 'escape')) add(block.raw, block.text, start);
    } else if (token.type === 'list') {
      let itemOffset = 0;
      for (const item of (token as Tokens.List).items) {
        const itemStart = token.raw.indexOf(item.raw, itemOffset);
        if (itemStart < 0) break;
        itemOffset = itemStart + item.raw.length;
        const block = item.tokens[0] as Tokens.Text | undefined;
        if (!item.task && candidates.size < 2000 && item.tokens.length === 1 && block?.type === 'text'
          && block.tokens?.every((inline) => inline.type === 'text' || inline.type === 'escape')) {
          add(item.raw, item.text, start + itemStart);
        }
      }
    }
  }
  if (!candidates.size) return { html, targets };

  let markedSource = '';
  let cursor = 0;
  for (const [marker, range] of candidates) {
    markedSource += source.slice(cursor, range.start) + marker;
    cursor = range.end;
  }
  markedSource += source.slice(cursor);
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(markedSource, { baseDir });
  const bindings: { node: Text; id: string; range: DocTextRange }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const range = candidates.get(node.data);
    if (!range || !node.parentElement?.matches('h1,h2,h3,h4,h5,h6,p,li')) continue;
    bindings.push({ node, id: node.data, range });
    node.data = range.text;
  }
  if (root.innerHTML !== html) return { html, targets };
  for (const { node, id, range } of bindings) {
    const span = document.createElement('span');
    span.dataset.docEditTarget = id;
    span.tabIndex = 0;
    span.textContent = range.text;
    node.replaceWith(span);
    targets.set(id, range);
  }
  return { html: root.innerHTML, targets };
}
