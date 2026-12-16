import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { copyTextForRange } from '../conversationSelection.js';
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
  const originals = block.querySelectorAll('*');
  copy.querySelectorAll('*').forEach((node, index) => {
    const original = originals[index]!;
    if (!hidden(original, getComputedStyle(original))) return;
    if (node.matches('td, th')) node.replaceChildren();
    else node.remove();
  });
  return copy;
}

// The Markdown DOM is replaced wholesale. Keep controls outside each horizontal scroller.
export function useDocCodeCopy(
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  enabled: boolean,
): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    const cleanups: Array<() => void> = [];
    function wrap<T extends HTMLElement>(source: T, label: string, text: (copy: T) => string, block: HTMLElement = source) {
      if (hidden(source, source.style)) return;
      const shell = document.createElement('div');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'doc-code-copy chat-copy-ignore';
      const unbind = bindBlockCopy(button, () => {
        const copy = visibleCopy(source);
        return copy ? text(copy) : '';
      }, label);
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
      cleanups.push(() => {
        unbind();
        shell.replaceWith(block);
      });
    }
    for (const pre of root.querySelectorAll('pre')) {
      wrap(pre, t('doc.copyCode'), copy => copy.textContent || '');
    }
    if (root.classList.contains('chat-md')) {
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
    }
    return () => cleanups.forEach(cleanup => cleanup());
  }, [html, enabled, rootRef]);
}
