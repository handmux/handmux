import { useState } from 'react';
import DocLinkPopover from '../components/DocLinkPopover.jsx';
import { useBrowserSheet, useBrowserWorkspace } from '../features/browser/useBrowserWorkspace.js';
import { useWebLink } from '../features/browser/useWebLink.js';
import { useDocumentReader } from '../features/files/useDocumentReader.js';
import { useWorkspaceFiles, type FileContext } from '../features/files/useWorkspaceFiles.js';
import type { TerminalOutputLink } from '../terminalXterm.js';
import { useWorkspaceTools } from './useWorkspaceTools.js';

interface DocLinkPrompt { path: string; anchor?: string; x: number; y: number }
interface OutputLink {
  kind: 'url' | 'doc';
  path?: string;
  raw?: string;
  protocol?: string;
  port?: string | number;
  urlPath?: string;
}

interface ResourceOptions extends FileContext {
  browserProxy: boolean;
  handledAuth: (error: unknown) => boolean;
  host: Omit<Parameters<typeof useWorkspaceTools>[0],
    'browser' | 'invalidateDocumentOpen' | 'activateHome' | 'refreshDocument'>;
}

export function useWorkspaceResources({ browserProxy, handledAuth, host, ...context }: ResourceOptions) {
  const reader = useDocumentReader();
  const web = useBrowserWorkspace(host.enabled, browserProxy, context.current, context.currentPaneIsPlaceholder);
  const tools = useWorkspaceTools({ ...host, browser: web.browser, ...reader.layoutCallbacks });
  const browserSheet = useBrowserSheet(web, tools);
  const webLink = useWebLink(web.browser, handledAuth, () => {
    if (tools.guideline) tools.revealGuidelineLink();
  });
  const files = useWorkspaceFiles({ ...context, tools, reader, urlPromptOpen: webLink.open, onOpenUrl: webLink.show });
  const [docLinkPrompt, setDocLinkPrompt] = useState<DocLinkPrompt | null>(null); // { path, x, y } confirm popover for a tapped terminal path

  // A tapped terminal link doesn't act straight away (anti-误触): pop a confirm card near the tap. The
  // link carries its kind — a doc path opens the reader/image viewer; a web URL asks to open Browser.
  // Pass the raw tap point — DocLinkPopover clamps its own measured box inside the viewport.
  const onDocLinkTap = (link: TerminalOutputLink | OutputLink, cx: number, cy: number): void => {
    if (link.kind === 'url') {
      const raw = link.raw || link.path;
      if (raw) webLink.show(raw, { x: cx, y: cy });
      return;
    }
    if (!link.path) return;
    setDocLinkPrompt({
      path: link.path,
      ...('anchor' in link && link.anchor ? { anchor: link.anchor } : {}),
      x: cx,
      y: cy,
    });
  };
  const confirmDocLink = (): void => {
    if (!docLinkPrompt) return;
    // The overlay hooks queue the viewer's history entry behind the card's cleanup.
    // Start the read immediately even if the browser never delivers popstate.
    setDocLinkPrompt(null);
    void files.onOpenDoc(docLinkPrompt.path, docLinkPrompt.anchor);
  };

  return {
    tools,
    ...files,
    browserSheet,
    browserStatus: web.browserStatus,
    onDocLinkTap,
    linkPromptOpen: !!docLinkPrompt || webLink.open,
    closeLinkPrompt: () => {
      if (webLink.open) webLink.close(); else setDocLinkPrompt(null);
    },
    webLinkPrompt: webLink.prompt,
    docLinkPrompt: docLinkPrompt && (
      <DocLinkPopover
        path={docLinkPrompt.anchor ? `${docLinkPrompt.path}#${docLinkPrompt.anchor}` : docLinkPrompt.path}
        x={docLinkPrompt.x}
        y={docLinkPrompt.y}
        onOpen={confirmDocLink}
        onClose={() => setDocLinkPrompt(null)}
      />
    ),
  };
}
