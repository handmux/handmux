import { useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { renderMermaidSvg } from '../docMermaid.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { t } from '../i18n';
import ImageViewer from './ImageViewer.js';
import { XIcon } from './icons.js';

// Static line icons for the controls attached to the Markdown DOM.
const SOURCE_PATH = 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16';
const DIAGRAM_PATH = 'M8 3h8v6H8zM3 16h6v5H3zM15 16h6v5h-6zM12 9v4M6 16v-3h12v3';

interface Diagram {
  source: string;
  image: Promise<string>;
  showSource: boolean;
}

// Mermaid normally exports a responsive SVG (width="100%"). As a standalone image
// browsers give it a 300px intrinsic width, limiting fullscreen fit and zoom.
function diagramUrl(svg: string): string {
  const image = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const [, , width, height] = image.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number) ?? [];
  if (width && height && width > 0 && height > 0) {
    image.setAttribute('width', String(width));
    image.setAttribute('height', String(height));
    svg = new XMLSerializer().serializeToString(image);
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Portal events bubble through the transcript. Zooming or dragging a diagram must
// not change transcript scroll-follow mode or request earlier messages.
const stopGesture = (event: SyntheticEvent) => event.stopPropagation();

function DiagramViewer({ url, onClose }: { url: string; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useBackButton(true, onClose);
  useModalFocusTrap({ active: true, dialogRef: dialog, initialFocusRef: close, returnFocusRef: trigger, preventFocusScroll: true });
  return (<OverlayPortal>
    <div className="md-img-viewer" role="dialog" aria-modal="true" aria-label="Mermaid" ref={dialog}
      onPointerDown={stopGesture} onPointerMove={stopGesture} onPointerUp={stopGesture}
      onPointerCancel={stopGesture} onPointerLeave={stopGesture} onWheel={stopGesture} onClick={stopGesture}>
      <button type="button" className="md-img-viewer-close" ref={close} onClick={onClose} aria-label={t('common.close')}>
        <XIcon />
      </button>
      <ImageViewer url={url} name="mermaid.svg" />
    </div>
  </OverlayPortal>);
}

// Run after useDocCodeCopy so source and diagram share one copy button.
// Cache each fence's render and view choice, clearing its controls before the next patch.
export function useChatMermaid(root: RefObject<HTMLElement | null>, html: string) {
  const cache = useRef<Diagram[]>([]);
  const [viewer, setViewer] = useState<string | null>(null);
  useLayoutEffect(() => {
    const previous = cache.current;
    cache.current = [];
    if (!root.current || !html.includes('data-chat-mermaid')) return;
    let disposed = false;
    const cleanups: Array<() => void> = [];
    for (const code of root.current.querySelectorAll<HTMLElement>('pre > code[data-chat-mermaid]')) {
      const scroller = code.closest<HTMLElement>('.doc-code-scroll');
      const shell = scroller?.parentElement;
      if (!scroller || !shell) continue;
      const source = code.textContent ?? '';
      const cached = previous[cache.current.length];
      const diagram: Diagram = cached?.source === source ? cached : {
        source,
        showSource: false,
        // An SVG image cannot execute scripts or navigate via diagram links.
        image: renderMermaidSvg(source).then(diagramUrl),
      };
      cache.current.push(diagram);
      const fail = (reason: string) => {
        if (disposed) return;
        const note = document.createElement('div');
        note.className = 'md-mermaid-error chat-copy-ignore';
        note.textContent = t('doc.mermaidFailedDetails', { reason });
        shell.after(note);
        cleanups.push(() => note.remove());
      };
      void diagram.image.then(url => {
        if (disposed) return;
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'chat-mermaid-preview chat-copy-ignore';
        preview.setAttribute('aria-label', t('doc.enlargeDiagram'));
        preview.onclick = () => setViewer(url);
        const img = document.createElement('img');
        img.alt = 'Mermaid';
        img.onerror = () => {
          scroller.hidden = false;
          preview.remove();
          toggle.remove();
          fail(t('imageviewer.loadFailed'));
        };
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'chat-mermaid-toggle chat-copy-ignore';
        const update = () => {
          scroller.hidden = !diagram.showSource;
          preview.hidden = diagram.showSource;
          toggle.title = t(diagram.showSource ? 'doc.viewDiagram' : 'doc.viewSource');
          toggle.setAttribute('aria-label', toggle.title);
          toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" '
            + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + `<path d="${diagram.showSource ? DIAGRAM_PATH : SOURCE_PATH}"/></svg>`;
        };
        toggle.onclick = () => { diagram.showSource = !diagram.showSource; update(); };
        update();
        img.src = url;
        preview.append(img);
        shell.prepend(toggle, preview);
        cleanups.push(() => {
          img.onerror = null;
          scroller.hidden = false;
          preview.remove();
          toggle.remove();
        });
      }, error => fail(error instanceof Error ? error.message : t('doc.mermaidLoadFailed')));
    }
    return () => {
      disposed = true;
      cleanups.forEach(cleanup => cleanup());
    };
  }, [root, html]);
  return viewer && <DiagramViewer url={viewer} onClose={() => setViewer(null)} />;
}
