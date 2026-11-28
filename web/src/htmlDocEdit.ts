import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import inlineInput from './docInlineInput.ts?raw';

type Element = DefaultTreeAdapterTypes.Element;
type Target = { start: number; end: number; text: string };

const marker = 'data-html-doc-edit';
const bridgeHash = 'sha256-gL4L1jJgYuymEHSAqCk0CNo/6e3ZUhozGjb1m+Uoenk=';
const globalAttrs = new Set(['class', 'id', 'style', 'title', 'lang', 'dir', 'hidden', 'role']);
const editorAttrs = new Set([marker, 'data-doc-inline-input']);
const tagAttrs: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['td', new Set(['colspan', 'rowspan'])], ['th', new Set(['colspan', 'rowspan', 'scope'])],
  ['col', new Set(['span'])], ['colgroup', new Set(['span'])], ['ol', new Set(['start', 'reversed', 'type'])],
  ['li', new Set(['value'])], ['style', new Set(['media'])],
  ['details', new Set(['open'])], ['img', new Set(['alt', 'width', 'height'])],
]);
const safeTags = new Set(`a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup
  dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main
  mark nav ol p pre q s samp section small span strong sub summary sup table tbody td tfoot th thead tr u ul var wbr`
  .split(/\s+/));
const inertTags = new Map([['form', 'div'], ['label', 'span']]);
const voidTags = new Set(['br', 'col', 'hr', 'img', 'wbr']);
const structuralTags = new Set(['colgroup', 'dl', 'ol', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul']);
const svgTags = new Set(`svg a g defs desc title symbol use path rect circle ellipse line polyline polygon
  clipPath mask pattern linearGradient radialGradient stop text tspan`.split(/\s+/));
const svgAttrs = new Set(`width height viewBox preserveAspectRatio x x1 x2 y y1 y2 dx dy cx cy r rx ry
  d points pathLength transform fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin
  stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit clip-path clip-rule clipPathUnits mask
  maskUnits maskContentUnits patternUnits patternContentUnits patternTransform gradientUnits gradientTransform
  spreadMethod fx fy fr offset stop-color stop-opacity opacity color vector-effect text-anchor dominant-baseline
  font-family font-size font-weight textLength lengthAdjust`.split(/\s+/));
const embeddedImage = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,[a-z\d+/=\s]+$/i;

export function encodeHtmlDocEdit(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
}

function encodeAttr(text: string): string {
  return encodeHtmlDocEdit(text).replaceAll('"', '&quot;');
}

function attrs(node: Element): string {
  const svg = node.namespaceURI === html.NS.SVG;
  return node.attrs.filter(({ namespace, name, value }) => {
    if (namespace || editorAttrs.has(name)) return false;
    if (globalAttrs.has(name) || name.startsWith('aria-') || /^data-[a-z0-9_.-]+$/.test(name)) return true;
    if (svg) return svgAttrs.has(name) || (name === 'href' && node.tagName === 'use' && /^#[\w:.-]+$/.test(value));
    if (node.tagName === 'img' && name === 'src') return embeddedImage.test(value);
    return tagAttrs.get(node.tagName)?.has(name);
  }).map(({ name, value }) => ` ${name}="${encodeAttr(value)}"`).join('');
}

function childElement(parent: DefaultTreeAdapterTypes.ParentNode, tag: string): Element | undefined {
  return parent.childNodes.find((child): child is Element =>
    defaultTreeAdapter.isElementNode(child) && child.tagName === tag);
}

const bridge = `(() => {
${inlineInput.replace('export function', 'function')}
  const channel = JSON.parse(document.currentScript.getAttribute('data-channel'));
  const selector = '[${marker}]';
  const targets = new Set(document.querySelectorAll(selector));
  const byId = new Map(Array.from(targets, node => [node.getAttribute('${marker}'), node]));
  const changes = new Map();
  let frozen = false;
  let active;
  let revision = Number(document.currentScript.getAttribute('data-revision'));

  const fittedCanvases = new Map();

  function fitFixedCanvases() {
    if (!window.CSS?.supports('transform', 'scale(tan(atan2(100cqw, 1px)))')) return;
    const visited = new Set();
    const stacks = new Set();
    for (const target of targets) {
      for (let canvas = target.parentElement; canvas && canvas !== document.body; canvas = canvas.parentElement) {
        if (visited.has(canvas)) break;
        visited.add(canvas);
        const shell = canvas.parentElement;
        if (shell.children.length !== 1 || !shell.offsetWidth || canvas.offsetWidth < shell.offsetWidth ||
            !canvas.offsetHeight || shell.offsetHeight !== canvas.offsetHeight) continue;
        const style = getComputedStyle(canvas);
        if (style.transform !== 'matrix(1, 0, 0, 1, 0, 0)' || style.transformOrigin !== '0px 0px') continue;
        let stack = shell.parentElement;
        while (stack && stack !== document.body && getComputedStyle(stack).position !== 'absolute') {
          stack = stack.parentElement;
        }
        if (!stack || stack === document.body) continue;
        const extent = stack.parentElement;
        const viewport = extent.parentElement;
        const stackStyle = getComputedStyle(stack);
        if (!viewport || extent.children.length !== 1 || extent.offsetHeight !== 0 ||
            getComputedStyle(extent).position !== 'relative' || !/^(auto|scroll)$/.test(getComputedStyle(viewport).overflowY) ||
            stackStyle.top !== '0px' || stackStyle.left !== '0px') continue;
        stacks.add(stack);
        fittedCanvases.set(canvas, { shell, width: canvas.offsetWidth, height: canvas.offsetHeight });
      }
    }
    for (const stack of stacks) {
      stack.style.position = 'relative';
      stack.style.width = '100%';
    }
    for (const [canvas, { shell, width, height }] of fittedCanvases) {
      shell.style.containerType = 'inline-size';
      shell.style.aspectRatio = width + ' / ' + height;
      shell.style.height = 'auto';
      shell.style.overflow = 'hidden';
      canvas.style.transform = 'scale(tan(atan2(min(100cqw, ' + width + 'px), ' + width + 'px)))';
    }
  }

  fitFixedCanvases();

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
    let text = node.textContent;
    const offset = caretOffset(event, node, text);
    let canvas = node.parentElement;
    while (canvas && !fittedCanvases.has(canvas)) canvas = canvas.parentElement;
    const scale = canvas ? () => canvas.getBoundingClientRect().width / fittedCanvases.get(canvas).width : undefined;
    active = openDocInlineInput(node, document.body, offset, (value, stream) => {
      text = value;
      changes.set(id, text);
      if (stream && !frozen) parent.postMessage({ channel, id, text, revision }, '*');
    }, () => {
      active = undefined;
      node.textContent = text;
    }, '编辑文字', scale);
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
    if (data.request === 'restore') {
      const node = byId.get(data.id);
      if (frozen || !node || typeof data.text !== 'string' ||
          !Number.isSafeInteger(data.revision) || data.revision <= revision) return;
      active?.close();
      revision = data.revision;
      node.textContent = data.text;
      changes.set(data.id, data.text);
      return;
    }
    if (data.request === 'resume') {
      frozen = false;
      document.body.removeAttribute('inert');
      return;
    }
    const requestId = data.requestId;
    if (data.request !== 'snapshot' || typeof data.freeze !== 'boolean' ||
        (typeof requestId !== 'string' && !Number.isFinite(requestId))) return;
    if (data.freeze) {
      frozen = true;
      active?.close();
      document.body.setAttribute('inert', '');
    } else active?.capture(false);
    parent.postMessage({ channel, requestId, changes: Object.fromEntries(changes) }, '*');
  });
})();`;

export function buildHtmlDocEdit(
  source: string,
  channel: string,
  draft?: Readonly<Record<string, string>>,
  revision = 0,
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
    if (node.namespaceURI === html.NS.SVG) return renderSvg(node, depth);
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

  function renderSvg(node: Element, depth: number): string {
    if (depth > 256 || node.namespaceURI !== html.NS.SVG || !svgTags.has(node.tagName)) return '';
    const children = node.childNodes.map(child => defaultTreeAdapter.isTextNode(child)
      ? encodeHtmlDocEdit(child.value)
      : defaultTreeAdapter.isElementNode(child) ? renderSvg(child, depth + 1) : '').join('');
    return `<${node.tagName}${attrs(node)}>${children}</${node.tagName}>`;
  }

  const policy = `default-src 'none'; script-src '${bridgeHash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
  const viewport = head.childNodes.find((child): child is Element => defaultTreeAdapter.isElementNode(child)
    && child.tagName === 'meta' && child.attrs.some(attr => attr.name === 'name' && attr.value.toLowerCase() === 'viewport'));
  const viewportContent = viewport?.attrs.find(attr => attr.name === 'content')?.value;
  const viewportTag = viewportContent === undefined ? '' : `<meta name="viewport" content="${encodeAttr(viewportContent)}">`;
  const styles = head.childNodes.filter((child): child is Element =>
    defaultTreeAdapter.isElementNode(child) && child.tagName === 'style').map(child => renderElement(child, true, 0)).join('');
  const hidden = [root, body].some(node => node?.attrs.some(attr => attr.name === 'hidden'));
  const content = body ? renderChildren(body, hidden, 0) : '';
  const editorStyle = `[${marker}]{background: #68a9ff20;border-radius:3px;cursor:text;` +
    `-webkit-box-decoration-break:clone;box-decoration-break:clone}[${marker}]:focus-visible{outline:1px solid #68a9ff}` +
    `[${marker}]:empty{display:inline-block;min-width:1ch;min-height:1em}`;
  const srcDoc = `<!DOCTYPE html><html${attrs(root)}><head><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `${viewportTag}${styles}</head><body${body ? attrs(body) : ''}>${content}<style>${editorStyle}</style>` +
    `<script data-channel="${encodeAttr(JSON.stringify(channel))}" data-revision="${encodeAttr(String(revision))}">${bridge}</script></body></html>`;
  return { srcDoc, targets: new Map([...targets].sort(([, left], [, right]) => left.start - right.start)) };
}
