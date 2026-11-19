import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
type Target = { start: number; end: number; text: string };

const marker = 'data-html-doc-edit';
const bridgeHash = 'sha256-eSrElCvjRdXr0kGKwcp8a/mMYg5O8S7Uc5TcWOLyCtQ=';
const globalAttrs = new Set(['class', 'id', 'style', 'title', 'lang', 'dir', 'hidden']);
const tagAttrs: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['td', new Set(['colspan', 'rowspan'])], ['th', new Set(['colspan', 'rowspan', 'scope'])],
  ['col', new Set(['span'])], ['colgroup', new Set(['span'])], ['ol', new Set(['start', 'reversed', 'type'])],
  ['li', new Set(['value'])], ['style', new Set(['media'])],
]);
const safeTags = new Set(`a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup
  dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i ins kbd li main
  mark nav ol p pre q s samp section small span strong sub sup table tbody td tfoot th thead tr u ul var wbr`
  .split(/\s+/));
const inertTags = new Map([['form', 'div'], ['label', 'span']]);
const voidTags = new Set(['br', 'col', 'hr', 'wbr']);
const structuralTags = new Set(['colgroup', 'dl', 'ol', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul']);

export function encodeHtmlDocEdit(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
}

function encodeAttr(text: string): string {
  return encodeHtmlDocEdit(text).replaceAll('"', '&quot;');
}

function attrs(node: Element): string {
  return node.attrs.filter(({ namespace, name }) =>
    !namespace && (globalAttrs.has(name) || tagAttrs.get(node.tagName)?.has(name)),
  ).map(({ name, value }) => ` ${name}="${encodeAttr(value)}"`).join('');
}

function childElement(parent: DefaultTreeAdapterTypes.ParentNode, tag: string): Element | undefined {
  return parent.childNodes.find((child): child is Element =>
    defaultTreeAdapter.isElementNode(child) && child.tagName === tag);
}

const bridge = `(() => {
  const channel = JSON.parse(document.currentScript.getAttribute('data-channel'));
  const selector = '[${marker}]';
  const targets = new Set(document.querySelectorAll(selector));
  const changes = new Map();
  let frozen = false;
  let active;

  function makeFocusable(node) {
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
  }

  for (const node of targets) {
    if (!node.closest('button')) makeFocusable(node);
  }

  function isVisible(node) {
    const visibility = getComputedStyle(node).visibility;
    if (visibility === 'hidden' || visibility === 'collapse') return false;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'none' || style.contentVisibility === 'hidden' || style.opacity === '0') return false;
    }
    return true;
  }

  function hitsText(event, node) {
    if (!event.detail || !node.textContent) return true;
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).some(rect =>
      event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom);
  }

  function caretOffset(event, node, text) {
    if (event.type === 'click' && event.detail && node.firstChild) {
      const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
      if (position?.offsetNode === node.firstChild) return position.offset;
      const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (range?.startContainer === node.firstChild) return range.startOffset;
    }
    return text.length;
  }

  function openEditor(event, node) {
    if (frozen || !targets.has(node) || active?.node === node || !isVisible(node)) return;
    event.preventDefault();
    active?.close();
    const id = node.getAttribute('${marker}');
    const bounds = node.getBoundingClientRect();
    const input = document.createElement('textarea');
    let text = node.textContent;
    const offset = caretOffset(event, node, text);
    const button = node.closest('button');
    let shell;
    if (button) {
      shell = document.createElement('span');
      for (const { name, value } of button.attributes) {
        if (name !== 'type') shell.setAttribute(name, value);
      }
      const style = getComputedStyle(button);
      for (const property of Array.from(style)) shell.style.setProperty(property, style.getPropertyValue(property));
      while (button.firstChild) shell.append(button.firstChild);
      button.replaceWith(shell);
    } else {
      node.removeAttribute('role');
      node.removeAttribute('tabindex');
    }
    input.rows = 1;
    input.value = text;
    let lastValue = input.value;
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', '编辑文字');
    input.style.cssText = 'box-sizing:border-box;font:inherit;color:inherit;resize:none;' +
      'vertical-align:baseline;max-width:100%;min-width:2em;padding:0;' +
      (bounds.width ? 'width:' + bounds.width + 'px;' : '') +
      (bounds.height ? 'height:' + bounds.height + 'px;' : '');
    const capture = () => {
      if (input.value === lastValue) return false;
      text = lastValue = input.value;
      changes.set(id, text);
      return true;
    };
    const publish = () => parent.postMessage({ channel, id, text }, '*');
    const close = () => {
      if (capture() && !frozen) publish();
      active = undefined;
      input.removeEventListener('blur', close);
      node.textContent = text;
      if (button) {
        while (shell.firstChild) button.append(shell.firstChild);
        shell.replaceWith(button);
      } else {
        makeFocusable(node);
      }
    };
    input.addEventListener('blur', close);
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      close();
      (button ?? node).focus({ preventScroll: true });
    });
    input.addEventListener('beforeinput', event => {
      if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') event.preventDefault();
    });
    input.addEventListener('input', () => {
      if (!frozen && active?.node === node && input.parentNode === node && capture()) publish();
    });
    node.replaceChildren(input);
    active = { node, capture, close };
    input.focus({ preventScroll: true });
    input.setSelectionRange(offset, offset);
  }

  document.addEventListener('click', event => {
    const node = event.target.closest?.(selector) ??
      (!event.detail && event.target.matches?.('button') ? event.target.querySelector(selector) : null);
    if (targets.has(node) && active?.node !== node && hitsText(event, node)) openEditor(event, node);
  });

  document.addEventListener('keydown', event => {
    if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
    if (event.target.matches?.(selector) && event.target.tabIndex === 0) openEditor(event, event.target);
  });

  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== parent || !data || typeof data !== 'object' || data.channel !== channel) return;
    if (data.request === 'resume') {
      frozen = false;
      document.body.removeAttribute('inert');
      return;
    }
    const requestId = data.requestId;
    if (data.request !== 'snapshot' || typeof data.freeze !== 'boolean' ||
        (typeof requestId !== 'string' && !Number.isFinite(requestId))) return;
    active?.capture();
    if (data.freeze) {
      frozen = true;
      active?.close();
      document.body.setAttribute('inert', '');
    }
    parent.postMessage({ channel, requestId, changes: Object.fromEntries(changes) }, '*');
  });
})();`;

export function buildHtmlDocEdit(
  source: string,
  channel: string,
  draft?: Readonly<Record<string, string>>,
): { srcDoc: string; targets: ReadonlyMap<string, Target> } {
  const root = childElement(parse(source, { sourceCodeLocationInfo: true }), 'html')!;
  const head = childElement(root, 'head')!;
  const body = childElement(root, 'body');
  const targets = new Map<string, Target>();

  function renderText(node: DefaultTreeAdapterTypes.TextNode, parent: Element, hidden: boolean, limit: number): string {
    const text = node.value;
    const fallback = encodeHtmlDocEdit(text);
    const location = node.sourceCodeLocation;
    if (!location || hidden || !text.trim() || structuralTags.has(parent.tagName)) return fallback;
    const { startOffset, endOffset } = location;
    if (endOffset > limit || endOffset <= startOffset) return fallback;
    const raw = source.slice(startOffset, endOffset);
    if (raw.includes('<') || raw.includes('\0')) return fallback;
    const [decoded, ...rest] = parseFragment(raw).childNodes;
    if (!decoded || !defaultTreeAdapter.isTextNode(decoded) || rest.length || decoded.value !== text) return fallback;
    const leading = raw.match(/^[\t\n\f\r ]*/)?.[0] ?? '';
    const trailing = raw.match(/[\t\n\f\r ]*$/)?.[0] ?? '';
    const start = startOffset + leading.length;
    const end = endOffset - trailing.length;
    if (parent.tagName === 'pre' && start === parent.sourceCodeLocation?.startTag?.endOffset) return fallback;
    const editableText = text.slice(leading.replaceAll('\r\n', '\n').length, text.length - trailing.replaceAll('\r\n', '\n').length);
    const id = `text-${start}-${end}`;
    if (targets.has(id)) return fallback;
    targets.set(id, { start, end, text: editableText });
    const initial = draft && Object.hasOwn(draft, id) ? (draft[id] ?? editableText) : editableText;
    return `${leading}<span ${marker}="${id}">${encodeHtmlDocEdit(initial)}</span>${trailing}`;
  }

  function renderChildren(parent: Element, hidden: boolean, depth: number): string {
    if (depth > 256) return '';
    let limit = Infinity;
    const pieces: string[] = [];
    for (const child of [...parent.childNodes].reverse()) {
      if (defaultTreeAdapter.isTextNode(child)) pieces.push(renderText(child, parent, hidden, limit));
      else if (defaultTreeAdapter.isElementNode(child)) {
        pieces.push(renderElement(child, hidden, depth));
        if (child.tagName === 'table') limit = Math.min(limit, child.sourceCodeLocation?.startOffset ?? Infinity);
      }
    }
    return pieces.reverse().join('');
  }

  function renderElement(node: Element, hidden: boolean, depth: number): string {
    if (node.namespaceURI !== html.NS.HTML) return '';
    const tag = node.tagName;
    if (tag === 'style') {
      const css = node.childNodes.map(child => defaultTreeAdapter.isTextNode(child) ? child.value : '').join('');
      return /<\/style/i.test(css) ? '' : `<style${attrs(node)}>${css}</style>`;
    }
    const safeTag = inertTags.get(tag) ?? tag;
    if (!safeTags.has(safeTag)) return '';
    const open = `<${safeTag}${safeTag === 'button' ? ' type="button"' : ''}${attrs(node)}>`;
    if (voidTags.has(safeTag)) return open;
    const children = renderChildren(node, hidden || node.attrs.some(attr => attr.name === 'hidden'), depth + 1);
    return `${open}${children}</${safeTag}>`;
  }

  const policy = `default-src 'none'; script-src '${bridgeHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  const styles = head.childNodes.filter((child): child is Element =>
    defaultTreeAdapter.isElementNode(child) && child.tagName === 'style').map(child => renderElement(child, true, 0)).join('');
  const hidden = [root, body].some(node => node?.attrs.some(attr => attr.name === 'hidden'));
  const content = body ? renderChildren(body, hidden, 0) : '';
  const editorStyle = `[${marker}]{background: #68a9ff20;border-radius:3px;cursor:text;` +
    `-webkit-box-decoration-break:clone;box-decoration-break:clone}[${marker}]:focus-visible{outline:1px solid #68a9ff}` +
    `[${marker}]:empty{display:inline-block;min-width:1ch;min-height:1em}`;
  const srcDoc = `<!DOCTYPE html><html${attrs(root)}><head><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `${styles}</head><body${body ? attrs(body) : ''}>${content}<style>${editorStyle}</style>` +
    `<script data-channel="${encodeAttr(JSON.stringify(channel))}">${bridge}</script></body></html>`;
  return { srcDoc, targets: new Map([...targets].sort(([, left], [, right]) => left.start - right.start)) };
}
