import DOMPurify from 'dompurify';
import { domToCanvas } from 'modern-screenshot';
import { renderMarkdown } from './markdown.js';
import { enhanceMath } from './markdownMath.js';
import { diagramUrl, renderMermaidSvg } from './docMermaid.js';
import { fencedLanguage } from './codeLanguage.js';
import { loadHighlighter, type Highlighter } from './codeHighlightCore.js';
import { t } from './i18n';
import './answerImage.css';

interface Options { text: string; prompt?: string; signal: AbortSignal }
interface Span { top: number; bottom: number }

const INSET = 24;
const FOOTER_GAP = 10;
const FOOTER_HEIGHT = 64;
export const PAGE_OVERHEAD = INSET + FOOTER_GAP + FOOTER_HEIGHT;
const MAX_PIXELS = 10_000_000;
const MAX_HEIGHT = 14_000;
const MIN_SCALE = 2;
const PREFERRED_SCALE = 3;

function pageLimit(width: number) {
  return Math.floor(Math.min(MAX_HEIGHT / MIN_SCALE, MAX_PIXELS / (width * MIN_SCALE ** 2))) - PAGE_OVERHEAD;
}

// Prefer one readable PNG. Bound both canvas dimensions and decoded pixels,
// then cut oversized replies at line boundaries without removing any pixels.
export function imagePages(width: number, height: number, spans: Span[]) {
  const pages = [];
  const limit = pageLimit(width);
  const scale = Math.max(MIN_SCALE, Math.min(PREFERRED_SCALE, MAX_HEIGHT / (height + PAGE_OVERHEAD),
    Math.sqrt(MAX_PIXELS / (width * (height + PAGE_OVERHEAD)))));
  for (let start = 0; start < height;) {
    let end = Math.min(height, start + limit);
    if (end < height) {
      for (const span of spans) {
        if (span.top < end && span.bottom > end && span.top > start) end = Math.floor(span.top);
      }
      // Leave room for font rounding when the SVG clone paints the next line.
      let previousBottom = start;
      for (const span of spans) {
        if (span.bottom <= end) previousBottom = Math.max(previousBottom, span.bottom);
      }
      if (previousBottom > start) end = Math.floor((previousBottom + end) / 2);
      if (end <= start) end = start + limit;
    }
    pages.push({ start, height: end - start, scale });
    start = end;
  }
  return pages;
}

function lineSpans(body: HTMLElement): Span[] {
  const origin = body.getBoundingClientRect().top;
  const spans: Span[] = [];
  const add = (rect: DOMRect) => {
    if (rect.height) spans.push({ top: rect.top - origin, bottom: rect.bottom - origin });
  };
  const range = document.createRange();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) add(rect);
  }
  for (const node of body.querySelectorAll('img, tr, [data-md-math]')) add(node.getBoundingClientRect());
  return spans.sort((a, b) => b.top - a.top);
}

// Ignore ordinary text and table formatting. Other layout or paint effects can hide
// text in ways a standalone export cannot reproduce, so omit their whole subtree.
const visibilityProperties = ['display', 'visibility', 'content-visibility', 'opacity', 'font-size', 'color', '-webkit-text-fill-color'];
const formattingProperties = new Set([
  'font-weight', 'font-style', 'font-family', 'line-height', 'white-space', 'text-align', 'text-transform',
  'table-layout', 'border-collapse', 'border-spacing', 'vertical-align', 'background-color',
]);

// Resolve calc(), variables and color alpha before stripping author styles. Only empty
// probes with text visibility properties enter the document, never the original HTML.
function omitHiddenContent(fragment: DocumentFragment) {
  for (const node of fragment.querySelectorAll('[hidden]')) node.remove();
  const styled = fragment.querySelectorAll<HTMLElement>('[style]');
  if (!styled.length) return;
  const host = document.createElement('div');
  host.hidden = true;
  const root = host.attachShadow({ mode: 'closed' });
  const probes = new Map<Element, HTMLElement>();
  for (const node of styled) {
    const keys = Array.from(node.style);
    if (keys.some(key => !key.startsWith('--') && !visibilityProperties.includes(key) && !formattingProperties.has(key)
      && !/^(border|padding|text-decoration)(-|$)/.test(key)
      && !(key === 'width' && node.matches('table, th, td')))) {
      node.remove();
      continue;
    }
    const probe = document.createElement('span');
    const variables = keys.filter(key => key.startsWith('--'));
    for (const key of [...visibilityProperties, ...variables]) {
      const value = node.style.getPropertyValue(key);
      if (value) probe.style.setProperty(key, value);
    }
    const parent = node.parentElement?.closest('[style]');
    ((parent && probes.get(parent)) ?? root).append(probe);
    probes.set(node, probe);
  }
  document.body.append(host);
  try {
    for (const [node, probe] of probes) {
      const style = getComputedStyle(probe);
      const color = style.getPropertyValue('-webkit-text-fill-color') || style.color;
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
        || style.contentVisibility === 'hidden' || Number.parseFloat(style.opacity) <= 0
        || style.fontSize === '0px' || color === 'transparent' || /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(color)) node.remove();
      node.removeAttribute('style');
    }
  } finally { host.remove(); }
}

function answerBody(text: string, prompt?: string) {
  const body = document.createElement('article');
  // Filtering tags first would unwrap hidden containers and expose their text.
  const template = document.createElement('template');
  template.innerHTML = renderMarkdown(text, { assistant: true });
  omitHiddenContent(template.content);
  // Keep formatting but never import author styles, network resources or controls.
  const content = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: 'p div span b strong em i s del u mark a sup sub br hr code pre blockquote h1 h2 h3 h4 h5 h6 ul ol li table caption thead tbody tfoot tr th td input details summary kbd'.split(' '),
    ALLOWED_ATTR: ['start', 'colspan', 'rowspan', 'class', 'checked', 'data-md-source', 'data-md-math', 'data-chat-mermaid'],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true,
  });
  // Check the answer before adding the optional question. Checkboxes and rules can stand alone.
  if (!content || (!content.textContent?.trim() && !content.querySelector('input, hr'))) throw new Error('Empty answer');
  body.append(content);
  for (const node of body.querySelectorAll('[class]')) {
    if (!node.matches('pre > code') || !/^language-[\w+#-]+$/.test(node.className)) node.removeAttribute('class');
  }
  for (const box of body.querySelectorAll('input')) box.replaceWith(box.checked ? '☑ ' : '☐ ');
  for (const details of body.querySelectorAll('details')) details.open = true;
  if (prompt) {
    const question = document.createElement('aside');
    question.textContent = prompt;
    body.prepend(question);
  }
  return body;
}

async function formatAnswer(body: HTMLElement, signal: AbortSignal) {
  await enhanceMath(body);
  const highlighters = new Map<string, Highlighter>();
  for (const code of body.querySelectorAll<HTMLElement>('pre > code')) {
    signal.throwIfAborted();
    const text = code.textContent ?? '';
    try {
      if (code.hasAttribute('data-chat-mermaid')) {
        const image = new Image();
        image.src = diagramUrl(await renderMermaidSvg(text, 'default'));
        await image.decode();
        code.parentElement!.replaceWith(image);
      } else {
        const tag = code.className.slice('language-'.length).toLowerCase();
        const language = fencedLanguage(tag);
        if (language) {
          const highlight = highlighters.get(language) ?? await loadHighlighter(language);
          highlighters.set(language, highlight);
          const html = highlight(text);
          if (html) code.innerHTML = html;
        }
      }
    } catch { /* A failed diagram or grammar keeps its readable source. */ }
  }
  await document.fonts?.ready;
  for (const math of body.querySelectorAll<HTMLElement>('[data-md-math]')) {
    const available = math.parentElement!.clientWidth;
    if (available && math.scrollWidth > available) math.style.fontSize = (available / math.scrollWidth) + 'em';
  }
}

async function renderPage(page: HTMLElement, scale: number, signal: AbortSignal): Promise<Blob> {
  const canvas = await domToCanvas(page, {
    scale,
    font: page.querySelector('.katex') ? { preferredFormat: 'woff2' } : false,
    fetch: { requestInit: { signal } },
  });
  try {
    signal.throwIfAborted();
    // The library can swallow an SVG decode error. Only the page paints white,
    // so a transparent inset means the browser never drew the image.
    if (!canvas.getContext('2d')?.getImageData(1, 1, 1, 1).data[3]) throw new Error('Empty image');
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function brandFooter() {
  const footer = document.createElement('footer');
  footer.style.height = FOOTER_HEIGHT + 'px';
  footer.innerHTML = `<div><strong class="handmux-wordmark">handmux</strong><span class="answer-image-source"></span><span>handmux.com</span></div><div><small></small><small class="answer-image-credit"></small></div>`;
  footer.querySelector('.answer-image-source')!.textContent = t('chat.answerImage.openSource');
  footer.querySelector('small')!.textContent = t('chat.answerImage.slogan');
  footer.querySelector('.answer-image-credit')!.textContent = t('chat.answerImage.credit');
  return footer;
}

export async function exportAnswerImage({ text, prompt, signal }: Options): Promise<Blob[]> {
  signal.throwIfAborted();
  const body = answerBody(text, prompt);
  const stage = document.createElement('div');
  stage.inert = true;
  stage.style.cssText = 'position:fixed;inset:0 auto auto 0;width:0;height:0;overflow:hidden;pointer-events:none';
  const page = document.createElement('div');
  page.className = 'answer-image-page';
  let columns = 0;
  for (const table of body.querySelectorAll('table')) {
    let count = 0;
    for (const row of table.rows) count = Math.max(count, row.cells.length);
    if (count <= 10) {
      columns = Math.max(columns, count);
      continue;
    }
    // Very wide tables become one labelled list per record.
    const headers = Array.from(table.tHead?.rows[0]?.cells ?? [], cell => cell.textContent);
    table.classList.add('stacked');
    for (const row of table.rows) {
      if (row.parentElement === table.tHead) continue;
      for (const cell of row.cells) {
        const header = headers[cell.cellIndex];
        if (!header) continue;
        const label = document.createElement('strong');
        label.textContent = header + '  ';
        cell.prepend(label);
      }
    }
    if (headers.length && table.rows.length > 1 && table.tHead?.rows.length === 1) table.tHead.remove();
  }
  const width = Math.min(960, Math.max(440, columns * 94 + 2 * INSET));
  page.style.width = width + 'px';
  page.style.paddingTop = INSET + 'px';
  page.style.setProperty('--answer-inset', INSET + 'px');
  const viewport = document.createElement('div');
  viewport.style.overflow = 'hidden';
  viewport.style.margin = `0 ${INSET}px ${FOOTER_GAP}px`;
  viewport.append(body);
  page.append(viewport, brandFooter());
  stage.append(page);
  const remove = () => stage.remove();
  signal.addEventListener('abort', remove, { once: true });
  document.body.append(stage);
  try {
    await formatAnswer(body, signal);
    signal.throwIfAborted();
    if (body.scrollWidth > body.clientWidth + 1) throw new Error('Image content overflows');
    const height = Math.max(1, Math.ceil(body.getBoundingClientRect().height));
    const spans = height > pageLimit(width) ? lineSpans(body) : [];
    const images: Blob[] = [];
    for (const part of imagePages(width, height, spans)) {
      signal.throwIfAborted();
      viewport.style.height = part.height + 'px';
      body.style.transform = 'translateY(-' + part.start + 'px)';
      images.push(await renderPage(page, part.scale, signal));
    }
    signal.throwIfAborted();
    return images;
  } finally {
    signal.removeEventListener('abort', remove);
    stage.remove();
  }
}
