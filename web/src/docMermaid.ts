// Mermaid diagrams in the document viewer.
//
// A ```mermaid fence is kept in the DOM as a hidden <pre> (so the source is always recoverable and needs
// no attribute escaping) and gets a placeholder block after it. The placeholder is filled by lazily
// importing mermaid — the library is big, so it must never reach the initial bundle and must only load
// for a document that actually contains a diagram.
//
// Failure is honest: the source comes back and a note says why, rather than an empty box.
//
// mermaid renders SVG; `securityLevel: 'strict'` (mermaid's default, set explicitly) keeps its own
// sanitisation of labels and disables click handlers. The result is also marked data-tts-skip, so the
// read-aloud never walks SVG text, and find ignores it.
import { useEffect } from 'react';
import type { RefObject } from 'react';
import { t } from './i18n';

const SOURCE_HIDDEN_CLASS = 'md-mermaid-source';

/** Mark mermaid fences: keep the source (hidden) and add the placeholder the loader fills. */
export function prepareMermaid(root: HTMLElement): void {
  for (const code of Array.from(root.querySelectorAll<HTMLElement>('code.language-mermaid'))) {
    const pre = code.closest('pre');
    if (!pre || pre.dataset.mermaidSource !== undefined) continue;
    if (pre.nextElementSibling?.classList.contains('md-mermaid')) continue;
    pre.dataset.mermaidSource = '';
    pre.setAttribute('data-tts-skip', '');
    pre.classList.add(SOURCE_HIDDEN_CLASS);
    const block = document.createElement('div');
    block.className = 'md-mermaid is-loading';
    block.setAttribute('data-tts-skip', ''); // SVG text is a picture, not prose
    block.setAttribute('role', 'img');
    pre.after(block);
  }
}

/** The source remains the preceding <pre>, directly or inside the code-copy shell. */
function sourcePreOf(block: HTMLElement): HTMLElement | null {
  const previous = block.previousElementSibling;
  if (previous instanceof HTMLElement && previous.matches('pre')) return previous;
  return previous?.querySelector<HTMLElement>('.doc-code-scroll > pre') ?? null;
}

function sourceOf(block: HTMLElement): string {
  return sourcePreOf(block)?.querySelector('code')?.textContent ?? '';
}

function revealSource(block: HTMLElement, reason: string): void {
  const pre = sourcePreOf(block);
  if (pre instanceof HTMLElement) pre.classList.remove(SOURCE_HIDDEN_CLASS);
  const shell = pre?.closest<HTMLElement>('.doc-code-block');
  shell?.classList.remove(SOURCE_HIDDEN_CLASS);
  block.remove();
  if (!(pre instanceof HTMLElement)) return;
  const note = document.createElement('div');
  note.className = 'md-mermaid-error';
  note.setAttribute('data-tts-skip', '');
  note.textContent = t('doc.mermaidFailedDetails', { reason }); // full-width parens only in CJK
  (shell ?? pre).after(note);
}

let diagramSeq = 0;
let warmModule: Promise<typeof import('mermaid')> | null = null;

/**
 * Fetch the diagram library in the background, once per page load.
 *
 * A diagram cannot render until the library arrives, so the first one in a session would otherwise wait
 * behind ~155 kB (gz). Bundling the library into the main chunk instead was measured at +156 kB (gz) on
 * EVERY cold start (581 → 737 kB) — the wrong trade for a terminal-first app where most sessions never
 * open a document. Warming when a document is actually being read spends that one-time download on the
 * people who read documents; `/assets/*` is served `immutable` with hashed names, so it happens once per
 * release per device. (Decision: chosen by the user over "bundle it" and "do nothing".)
 *
 * The promise is memoised so the renderer shares one module instance; a failed import is NOT memoised,
 * so a later attempt can retry.
 */
export function warmMermaid(): Promise<typeof import('mermaid')> {
  if (!warmModule) {
    warmModule = import('mermaid').catch((error: unknown) => {
      warmModule = null;
      throw error;
    });
  }
  return warmModule;
}

// Mermaid normally exports a responsive SVG (width="100%"). As a standalone image
// browsers give it a 300px intrinsic width, limiting fullscreen fit and zoom.
export function diagramUrl(svg: string): string {
  // Mermaid serializes foreignObject labels as HTML (e.g. <br> and &nbsp;).
  // Parse in an inert template, then serialize as XML for the standalone SVG image.
  const template = document.createElement('template');
  template.innerHTML = svg;
  const image = template.content.firstElementChild;
  if (image?.localName !== 'svg') throw new Error(t('doc.imageLoadFailed'));
  const [, , width, height] = image.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number) ?? [];
  if (width && height && width > 0 && height > 0) {
    image.setAttribute('width', String(width));
    image.setAttribute('height', String(height));
  }
  svg = new XMLSerializer().serializeToString(image);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Mermaid has a process-wide theme. Keep initialize and render together even
// when a light export overlaps a dark diagram in the conversation.
let lastRender = Promise.resolve();
export function renderMermaidSvg(source: string, theme: 'dark' | 'default' = 'dark'): Promise<string> {
  const next = lastRender.then(() => drawDiagram(source, theme));
  lastRender = next.then(() => {}, () => {});
  return next;
}

async function drawDiagram(source: string, theme: 'dark' | 'default'): Promise<string> {
  const { default: mermaid } = await warmMermaid().catch(() => {
    throw new Error(t('doc.mermaidLoadFailed'));
  });
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme,
    fontFamily: 'inherit',
  });
  const { svg } = await mermaid.render(`handmux-mermaid-${++diagramSeq}`, source);
  return svg;
}

export function useDocMermaid(
  rootRef: RefObject<HTMLElement | null>,
  html: string,
  enabled: boolean,
): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return undefined;
    const blocks = Array.from(root.querySelectorAll<HTMLElement>('.md-mermaid'));
    if (!blocks.length) return undefined;
    let cancelled = false;

    void (async () => {
      for (const block of blocks) {
        if (cancelled) return;
        const source = sourceOf(block);
        try {
          const svg = await renderMermaidSvg(source);
          if (cancelled) return;
          block.classList.remove('is-loading');
          // The SVG is produced by mermaid's own renderer and, with securityLevel 'strict', mermaid
          // sanitises label HTML and drops click handlers. Wrapping it in DOMPurify's svg profile was
          // considered and rejected: it strips the diagram's own <style> and <foreignObject> labels,
          // which breaks rendering outright.
          block.innerHTML = svg;
        } catch (error) {
          if (cancelled) return;
          revealSource(block, error instanceof Error && error.message ? error.message : 'error');
        }
      }
    })();

    return () => { cancelled = true; };
  }, [html, enabled, rootRef]);
}
