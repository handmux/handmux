import type { MarkedExtension, Tokens } from 'marked';

// Let marked own code spans, fences and HTML. Capture TeX before Markdown consumes its
// backslashes and underscores, and keep only complete pairs eligible for typesetting.
const start = /\$|\\[[(]/;
const MAX_MATH_LENGTH = 4096;
export const MATH_RENDERED = 'handmux-math-rendered';

// Scan one pair at a time. Escaped delimiters are content. Bound both the scan
// and the amount of untrusted TeX sent to the synchronous mobile renderer.
function formula(source: string, blockOnly = false): string | undefined {
  const open = source.slice(0, 2);
  const close = open === '$$' ? '$$' : open === '\\[' ? '\\]'
    : blockOnly ? '' : open === '\\(' ? '\\)' : source[0] === '$' ? '$' : '';
  if (!close || (close === '$' && /\s/.test(source[1] ?? ''))) return;
  for (let i = close.length; i < Math.min(MAX_MATH_LENGTH, source.length); i++) {
    const char = source[i];
    if (char === '`' || (char === '\n' && (close === '$' || close === '\\)'))) return;
    if (source.startsWith(close, i)) {
      // Do not pair prices like "$5 to $10" or "$1-$2".
      if (close === '$' && (/\s/.test(source[i - 1]!) || /\d/.test(source[i + 1] ?? ''))) return;
      // In shell paths a separator before another variable starts a new expansion.
      if (close === '$' && /[/:]/.test(source[i - 1]!) && /[A-Za-z_{]/.test(source[i + 1] ?? '')
        && /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[/:]/.test(source)) return;
      if (!source.slice(close.length, i).trim()) return;
      return source.slice(0, i + close.length);
    }
    if (char === '$' && close === '$$') return;
    if (char === '\\') i++;
  }
  return;
}

const marker = 'math-' + Math.random().toString(36).slice(2);

function placeholder(token: Tokens.Generic): string {
  const node = document.createElement(token.type === 'mathBlock' ? 'div' : 'span');
  node.className = marker;
  node.textContent = token.raw.trim();
  return node.outerHTML;
}

export function mayHaveMath(text: string): boolean {
  return start.test(text);
}

export const markdownMath: MarkedExtension = { extensions: [{
  name: 'mathBlock',
  level: 'block',
  start: source => source.search(/\n {0,3}(?:\$\$|\\\[)/),
  tokenizer(source) {
    const indent = /^ {0,3}/.exec(source)![0];
    const match = formula(source.slice(indent.length), true);
    if (!match) return;
    const raw = indent + match;
    const end = /^[ \t]*(?:\n|$)/.exec(source.slice(raw.length));
    if (!end) return;
    return { type: 'mathBlock', raw: raw + end[0] };
  },
  renderer: placeholder,
}, {
  name: 'mathInline',
  level: 'inline',
  start: source => source.search(start),
  tokenizer(source) {
    if (this.lexer.state.inRawBlock || this.lexer.state.inLink) return;
    const raw = formula(source);
    if (raw) return { type: 'mathInline', raw };
    // Preserve an unfinished opener as one token during streaming. In particular
    // the second dollar of "$$x$" must not start an inline formula.
    const opener = source.slice(0, 2);
    if (opener === '$$' || opener === '\\[' || opener === '\\(') {
      return { type: 'text', raw: opener, text: opener };
    }
    return;
  },
  renderer: placeholder,
}] };

// DOMPurify strips reserved attributes from user HTML. Only our own tokens regain them.
export function prepareMath(root: HTMLElement): void {
  for (const node of root.querySelectorAll<HTMLElement>('.' + marker)) {
    node.removeAttribute('class');
    const raw = node.textContent!;
    node.dataset.mdMath = raw.startsWith('$$') || raw.startsWith('\\[') ? 'display' : 'inline';
    node.dataset.mdSource = raw;
  }
}

const processed = new WeakSet<HTMLElement>();

export async function enhanceMath(root: HTMLElement): Promise<void> {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-md-math]')).filter(node => !processed.has(node));
  if (!nodes.length) return;
  try {
    const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')]);
    let changed = false;
    for (const node of nodes) {
      if (!root.contains(node) || processed.has(node)) continue;
      processed.add(node);
      const raw = node.dataset.mdSource!;
      const displayMode = node.dataset.mdMath === 'display';
      const delimiter = displayMode || raw.startsWith('\\') ? 2 : 1;
      try {
        katex.render(raw.slice(delimiter, -delimiter), node, {
          displayMode, strict: 'ignore', trust: false, throwOnError: true, maxSize: 20, maxExpand: 500,
        });
        changed = true;
      } catch {
        node.textContent = raw;
      }
    }
    if (changed) root.dispatchEvent(new Event(MATH_RENDERED, { bubbles: true }));
  } catch { /* Offline or stale asset URL: keep the readable Markdown source. */ }
}
