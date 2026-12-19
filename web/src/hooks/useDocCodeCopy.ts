import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { copyTextForRange } from '../conversationSelection.js';
import { enhanceMath } from '../markdownMath.js';
import { tableMarkdown } from '../tableMarkdown.js';
import { copyText } from '../clipboard.js';
import { t } from '../i18n';

const COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/>'
  + '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const COPIED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';

// Each block owns its feedback, including outstanding clipboard promises during streaming updates.
function bindBlockCopy(button: HTMLButtonElement, text: () => string, label: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  function feedback(ok?: boolean) {
    button.title = ok === undefined ? label : t(ok ? 'common.copied' : 'common.copyFailed');
    button.setAttribute('aria-label', button.title);
    button.classList.toggle('is-copied', ok === true);
    button.classList.toggle('is-copy-failed', ok === false);
    button.innerHTML = ok === false ? '!' : ok ? COPIED_ICON : COPY_ICON;
  }
  async function copy(event: MouseEvent) {
    event.stopPropagation();
    const current = ++revision;
    clearTimeout(timer);
    feedback();
    const ok = await copyText(text());
    if (current !== revision) return;
    feedback(ok);
    timer = setTimeout(feedback, 1600);
  }
  feedback();
  button.addEventListener('click', copy);
  return () => {
    revision++;
    clearTimeout(timer);
    button.removeEventListener('click', copy);
  };
}

function hidden(element: Element, style: CSSStyleDeclaration): boolean {
  return element.matches('[hidden], [aria-hidden="true"], .chat-copy-ignore, style, script, template')
    || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
    || style.opacity === '0' || style.contentVisibility === 'hidden' || style.fontSize === '0px';
}

// Only resolve styles on a copy gesture. Preserve the position of a hidden cell as an empty
// column, and never alter the live content or the user's selection.
function visibleCopy<T extends HTMLElement>(block: T): T | null {
  if (hidden(block, getComputedStyle(block))) return null;
  const copy = block.cloneNode(true) as T;
  // Copy formulas from source. Check visibility up to their wrapper, never inside KaTeX.
  const selector = ':not([data-md-math] *)';
  const originals = block.querySelectorAll(selector);
  copy.querySelectorAll(selector).forEach((node, index) => {
    const original = originals[index]!;
    if (!hidden(original, getComputedStyle(original))) return;
    if (node.matches('td, th')) node.replaceChildren();
    else node.remove();
  });
  return copy;
}

type CopyTargets = WeakMap<Node, { current: Node }>;

// Keep native touch scrolling alive. WebKit can also reset scrollLeft when the
// scroller stays mounted but its table is replaced. Compare generated blocks by
// source so copy feedback and rendered diagrams remain untouched across deltas.
function patchAssistant(live: Element, staged: Element, targets: CopyTargets) {
  let current = live.firstChild;
  for (const next of Array.from(staged.childNodes)) {
    if (!current) {
      live.append(next);
      continue;
    }
    const previous = current;
    current = previous.nextSibling;
    // The copy button is always last, even when preview controls are prepended.
    const existing = previous.lastChild && targets.get(previous.lastChild);
    const incoming = next.lastChild && targets.get(next.lastChild);
    if (existing && incoming && existing.current.isEqualNode(incoming.current)) continue;
    // A typeset formula has different children from the incoming source. Retain the
    // live subtree while its source matches, including its horizontal scroll position.
    if (next instanceof HTMLElement && next.dataset.mdMath && previous instanceof HTMLElement
      && previous.dataset.mdSource === next.dataset.mdSource && previous.tagName === next.tagName) continue;
    if (previous.isEqualNode(next) && !targets.has(next)) continue;
    const hasControls = next instanceof Element && next.querySelector('.doc-code-copy, [data-md-math]');
    if (next instanceof Element && previous instanceof Element
      && (hasControls || next.firstElementChild?.isEqualNode(previous.firstElementChild)
        || next.matches('.md-table-scroll, .doc-code-scroll, table, tbody, pre, code'))
      && previous.cloneNode(false).isEqualNode(next.cloneNode(false))) {
      patchAssistant(previous, next, targets);
    } else if ((next instanceof Element && next.matches('.doc-code-copy')) || !previous.isEqualNode(next)) {
      previous.replaceWith(next);
      continue;
    }
    const target = targets.get(next);
    if (target) target.current = previous;
  }
  while (current) {
    const extra = current;
    current = extra.nextSibling;
    extra.remove();
  }
}

export function useDocCodeCopy(
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  enabled: boolean,
  mode: 'document' | 'assistant' = 'document',
): void {
  const bindings = useRef(new Map<HTMLButtonElement, { current: Node; dispose: () => void }>());
  useLayoutEffect(() => () => {
    for (const binding of bindings.current.values()) binding.dispose();
    bindings.current.clear();
  }, [rootRef, enabled, mode]);
  useLayoutEffect(() => {
    const live = rootRef.current;
    if (!live || !enabled) return;
    const assistant = mode === 'assistant';
    const root = assistant ? document.createElement('div') : live;
    if (assistant) root.innerHTML = html;
    const targets: CopyTargets = new WeakMap(bindings.current);
    const pending: Array<() => void> = [];
    const cleanups: Array<() => void> = [];
    const wrap = <T extends HTMLElement>(source: T, label: string, text: (copy: T) => string, block: HTMLElement = source) => {
      if (hidden(source, source.style)) return;
      const shell = document.createElement('div');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'doc-code-copy chat-copy-ignore';
      block.replaceWith(shell);
      if (block.tagName === 'PRE') {
        shell.className = 'doc-code-block';
        if (block.classList.contains('md-mermaid-source')) shell.classList.add('md-mermaid-source');
        const scroller = document.createElement('div');
        scroller.className = 'doc-code-scroll';
        scroller.append(block);
        shell.append(scroller, button);
      } else {
        shell.className = 'chat-copy-block';
        shell.append(block, button);
      }
      const target = { current: source };
      targets.set(source, target);
      targets.set(button, target);
      pending.push(() => {
        if (!live.contains(button)) return;
        const unbind = bindBlockCopy(button, () => {
          const copy = visibleCopy(target.current);
          return copy ? text(copy) : '';
        }, label);
        if (assistant) bindings.current.set(button, { current: target.current, dispose: unbind });
        else cleanups.push(unbind, shell.replaceWith.bind(shell, block));
      });
    };
    for (const pre of root.querySelectorAll('pre')) {
      wrap(pre, t('doc.copyCode'), copy => copy.textContent || '');
    }
    if (assistant) {
      for (const table of root.querySelectorAll('.md-table-scroll > table')) {
        if (table instanceof HTMLTableElement) {
          wrap(table, t('doc.copyTable'), tableMarkdown, table.parentElement!);
        }
      }
      for (const quote of root.querySelectorAll('blockquote')) {
        if (quote.parentElement?.closest('blockquote')) continue;
        wrap(quote, t('doc.copyQuote'), copy => {
          const container = document.createElement('div');
          container.dataset.conversationCopyRoot = '';
          container.append(copy);
          const range = document.createRange();
          range.selectNodeContents(copy);
          return copyTextForRange(range);
        });
      }
      patchAssistant(live, root, targets);
      for (const [button, { dispose }] of bindings.current) {
        if (live.contains(button)) continue;
        dispose();
        bindings.current.delete(button);
      }
    }
    pending.forEach(bind => bind());
    if (html.includes('data-md-math')) void enhanceMath(live);
    return () => cleanups.forEach(cleanup => cleanup());
  }, [html, enabled, rootRef, mode]);
}
