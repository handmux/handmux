import { lazy, Suspense, useState, useEffect, useRef, useCallback } from 'react';
import { useOpeningPane, useToolWide } from '../layout/toolWorkspace.js';
import { fetchDir, fetchPaneCwd } from '../api.js';
import { getBrowseDir, setBrowseDir } from '../storage.js';
import HomeView from './HomeView.jsx';
import FileBrowser, { type DirectoryListing, PendingFileBanner } from './FileBrowser.jsx';
import { FileTree } from './FileTree.js';
import { toolLabel } from './desktopToolLabels.js';
import DocView from './DocView.jsx';
import DocTextEditor from './DocTextEditor.js';
import { draftIsDirty, draftIsValid, updatedDocSource, useDocTextEditing } from '../hooks/useDocTextEditing.js';
import { useFileCopy } from '../hooks/useFileCopy.js';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import ErrorBoundary from './ErrorBoundary.js';
import { CheckIcon, ClockIcon, ChevronDownIcon, FolderIcon, MonitorIcon, PencilIcon, RedoIcon, SmartphoneIcon, UndoIcon, XIcon } from './icons.jsx';
import { t as tr } from '../i18n';
import './desktopToolContents.css';
import { useBackButton, useHistoryLayer } from '../hooks/useBackButton.js';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import type { ProjectToolDirectory } from '../projectTask/useProjectDirectoryTool.js';
import { HOME_TAB } from '../hooks/useDocTabs.js';
import type { DocTab } from '../hooks/useDocTabs.js';
import type { EditableDoc } from '../api.js';
import type { HtmlEditorHandle } from './DocTextEditor.js';
import type { MarkdownEditorHandle } from './MarkdownLiveEditor.js';

const MarkdownLiveEditor = lazy(() => import('./MarkdownLiveEditor.js'));

type HomeMode = 'recent' | 'browse';

type FileHistoryEntry =
  | { type: 'nav'; prev: string | null; directory: ProjectToolDirectory | null }
  | { type: 'doc' };

export interface FileManagerProps {
  open: boolean;
  docked?: boolean;
  desktop?: boolean;
  focusModal?: boolean;
  projectDirectory?: ProjectToolDirectory | null;
  onRetryProjectDirectory?: (() => void) | null;
  pane?: string | null;
  windowId?: string | null;
  tabs: readonly DocTab[];
  active: string;
  onActivate: (key: string) => void;
  onCloseTab: (key: string) => void;
  onMinimize: () => void;
  onOpenDoc: (path: string, anchor?: string, readOnlyPaths?: readonly string[]) => void | Promise<void>;
  /** Re-read the active doc from disk (App's conditional GET) — the file may have been rewritten. */
  onReloadDoc?: (key: string) => void | Promise<void>;
  onSavedDoc?: (key: string, document: EditableDoc) => void;
  /** Open a tapped http(s) link in the app's built-in browser. */
  onOpenUrl?: (url: string, point: { x: number; y: number }) => void;
  pendingShare?: File | null;
  onPendingConsumed?: () => void;
}

function cwdOf(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const cwd = (value as Record<string, unknown>).cwd;
  return typeof cwd === 'string' && cwd ? cwd : null;
}

// Bottom-sheet shell for the file viewer. Rendered through a portal on <body> — NOT inside .app —
// so the app's keyboard-inset transform (which makes .app the containing block for fixed children)
// can't drag this full-screen sheet off-screen when the browser's path input is focused. Always
// mounted; `open` toggles the .open class that drives the slide-up transform (CSS).
//
// The home tab is a single 文件 tab with a 最近 / 目录 segmented switch. 最近 lists history; 目录 is
// the directory browser. browsePath holds the browser's current directory at THIS level (not in
// FileBrowser, which unmounts when a doc tab takes over) so opening a file and coming back lands on
// the same directory.
//
// On each open the browser lands on THIS WINDOW's remembered dir (persisted per window in
// localStorage), or — a window's first open / a stale memory — the active pane's cwd, so an upload
// drops straight into the session's directory.
export default function FileManager({
  open,
  docked = false,
  desktop = false,
  focusModal = false,
  projectDirectory = null,
  onRetryProjectDirectory,
  pane: focusedPane,
  windowId,
  tabs,
  active,
  onActivate,
  onCloseTab,
  onMinimize,
  onOpenDoc,
  onReloadDoc,
  onSavedDoc,
  onOpenUrl,
  pendingShare,
  onPendingConsumed,
}: FileManagerProps) {
  const pane = useOpeningPane(open, windowId, focusedPane);
  const browseKey = projectDirectory?.path ? JSON.stringify(['files', projectDirectory.owner, projectDirectory.path]) : windowId;
  const initialDirectory = () => projectDirectory?.path ? getBrowseDir(browseKey) || projectDirectory.path : null;
  const cur = tabs.find((tab) => tab.key === active) ?? tabs[0] ?? HOME_TAB;
  const editing = useDocTextEditing((key, document) => onSavedDoc?.(key, document));
  const editState = cur.readOnlyPaths ? undefined : editing.states[cur.key];
  const draft = editState?.draft;
  const pendingEdit = !!editState?.pending;
  const dialogRef = useRef<HTMLDivElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const ownsHistory = open && !docked;
  const modal = ownsHistory && focusModal;
  useModalFocusTrap({active: modal, dialogRef, initialFocusRef: minimizeRef, preventFocusScroll: true});
  const fileBody = useRef<HTMLDivElement>(null);
  const htmlEditor = useRef<HtmlEditorHandle>(null);
  const markdownEditor = useRef<MarkdownEditorHandle>(null);
  const keyboardInset = useKeyboardInset();
  const [confirmEdit, setConfirmEdit] = useState<{ key: string; action: 'discard' | 'close' | 'reload'; path?: string } | null>(null);
  const draftCopy = useFileCopy(open ? cur.key : null, draft);
  const confirmRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirming = open && docked && !!confirmEdit;
  useBackButton(confirming, () => setConfirmEdit(null));
  useModalFocusTrap({active: confirming, dialogRef: confirmRef, initialFocusRef: cancelRef});
  useEffect(() => { if (!open) setConfirmEdit(null); }, [open]);
  const [htmlMode, setHtmlMode] = useState<'mobile' | 'desktop'>(() => window.innerWidth <= 600 ? 'mobile' : 'desktop');
  const [preview, setPreview] = useState<string | null>(null);
  const previewKey = tabs.some(tab => tab.key === preview) ? preview : null;
  const openTreeFile = (path: string, pin: boolean) => {
    if (tabs.some(tab => tab.key === path)) {
      if (pin && previewKey === path) setPreview(null);
      if (active !== path) onActivate(path);
      return;
    }
    if (!pin && previewKey && !editing.states[previewKey]) onCloseTab(previewKey);
    if (!pin) setPreview(path);
    void onOpenDoc(path);
  };
  const closeFile = (key: string) => {
    const state = editing.states[key];
    if (state?.pending) return;
    if (draftIsDirty(state?.draft) || state?.draft?.model.kind === 'html') setConfirmEdit({ key, action: 'close' });
    else {
      editing.discard(key);
      if (previewKey === key) setPreview(null);
      onCloseTab(key);
    }
  };
  const [homeMode, setHomeMode] = useState<HomeMode>(projectDirectory ? 'browse' : 'recent');
  const [browsePath, setBrowsePath] = useState<string | null>(initialDirectory); // browser dir to show (null → $HOME)
  // A toolbar opening starts a new directory visit, including a second tap on the
  // same member after it has changed cwd. Keep document tabs and edit drafts mounted.
  const [listing, setListing] = useState<DirectoryListing>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [directoryEntry, setDirectoryEntry] = useState(projectDirectory);
  if (directoryEntry !== projectDirectory) {
    setDirectoryEntry(projectDirectory);
    setListing(undefined);
    setExpanded(new Set());
    setBrowsePath(initialDirectory());
    if (projectDirectory) setHomeMode('browse');
  }
  // Bumped on every (re)open so the directory listing / recents re-fetch even when nothing changed. The
  // sheet is always mounted (portal) and FileBrowser/HomeView stay mounted while minimized, so without an
  // explicit signal a reopen to the SAME dir would keep showing the stale listing captured on first open.
  const [refreshKey, setRefreshKey] = useState(0);
  const isHome = cur.type === 'home';
  const wide = useToolWide(fileBody, desktop && docked && open, 700);
  // The directory browser already loads this path. Reuse its result rather
  // than racing another read from the tree while a listing is pending.
  const root = isHome && homeMode === 'browse' ? listing?.path : browsePath ?? listing?.path;
  const showTree = desktop && docked && open && wide && !focusModal && (!projectDirectory || !!projectDirectory.path);
  const onListing = useCallback((dir: DirectoryListing) => setListing({...dir}), []);
  const toggleDirectory = (path: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const seededForRef = useRef<string | null | undefined>(null); // windowId seeded for this open; null when closed

  // ── Layered Back ──────────────────────────────────────────────────────────────────────────────
  // Hardware/browser Back RETRACES the user's actual forward path, one recorded action at a time
  // (mirrors GitPanel): each dir move and each preview opened from inside the sheet pushes an action;
  // Back pops and reverses it (doc → home exactly as it was, nav → the previous path). A doc opened
  // DIRECTLY (sheet was closed — e.g. a terminal link or a recent) records nothing beyond the base,
  // so Back simply hides the sheet — it never invents a "file's directory" level the user was never
  // at (doing so consumed the only history entry and made the NEXT Back exit the app).
  // We mirror the stack into browser history — one entry for the open sheet plus one per action.
  // popstate only *reads* state + decrements a counter (never pushState()s inside the handler — some
  // Android WebViews drop that, unbalancing history). Refs keep the popstate closure (bound once per
  // open) reading live values.
  const browsePathRef = useRef(browsePath); browsePathRef.current = browsePath;
  const jumpOwner = useRef({open, pane, projectDirectory});
  jumpOwner.current = {open, pane, projectDirectory};
  const activeRef = useRef(active); activeRef.current = active;
  const browseKeyRef = useRef(browseKey); browseKeyRef.current = browseKey;
  const onMinimizeRef = useRef(onMinimize); onMinimizeRef.current = onMinimize;
  const onActivateRef = useRef(onActivate); onActivateRef.current = onActivate;
  const prevActiveRef = useRef(active); // last active tab — to spot a home→doc transition (a preview opening)
  const depthRef = useRef(0);           // # of our live history entries (base + recorded actions)
  const histRef = useRef<FileHistoryEntry[]>([]); // nav dir move | doc preview opened
  const pushHist = (): void => { historyLayer.push(() => window.history.pushState({ fileOverlay: true }, '')); depthRef.current += 1; };
  const historyLayer = useHistoryLayer(ownsHistory, () => {
    depthRef.current = Math.max(0, depthRef.current - 1);
    const entry = histRef.current.pop();
    if (entry?.type === 'doc') {
      onActivateRef.current?.('home');
      retireDirectoryHistory(jumpOwner.current.projectDirectory);
      return;
    }
    if (entry?.type === 'nav') {
      if (entry.directory !== jumpOwner.current.projectDirectory) return;
      setBrowsePath(entry.prev);
      if (entry.prev) setBrowseDir(browseKeyRef.current, entry.prev);
      return;
    }
    onMinimizeRef.current?.();
  });
  const retireDirectoryHistory = useCallback((directory: ProjectToolDirectory | null): void => {
    let count = 0;
    // A preview may still be open above an invalid directory. Keep its Back level until it closes.
    for (let entry = histRef.current.at(-1); entry?.type === 'nav' && entry.directory !== directory;
      entry = histRef.current.at(-1)) {
      histRef.current.pop();
      count++;
    }
    if (count) {
      depthRef.current -= count;
      historyLayer.unwind(count);
    }
  }, [historyLayer]);
  useEffect(() => {
    if (ownsHistory && projectDirectory) retireDirectoryHistory(projectDirectory);
  }, [ownsHistory, projectDirectory, retireDirectoryHistory]);

  // Persist every directory the browser lands on, keyed by window → next open returns here. A real
  // move (new path) also records where we came from and mirrors one history entry so Back retraces.
  const onNavigate = (absPath: string): void => {
    if (projectDirectory && projectDirectory !== jumpOwner.current.projectDirectory) return;
    if (ownsHistory && absPath !== browsePathRef.current) {
      histRef.current.push({ type: 'nav', prev: browsePathRef.current, directory: projectDirectory });
      pushHist();
    }
    setBrowsePath(absPath);
    setBrowseDir(browseKey, absPath);
  };

  // A file opening into a preview FROM INSIDE the sheet (home→doc while already open) is one more
  // back-level. A doc that opens TOGETHER with the sheet (open flips in the same commit) is a direct
  // open — the base entry already covers it, so Back hides the sheet in one step. Returning to home
  // (our own Back, or a tab tap) never pushes; the initial mount (prev === active) doesn't either.
  const prevOpenRef = useRef(ownsHistory);
  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = active;
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = ownsHistory;
    if (!ownsHistory || !wasOpen) return;
    if (prev === 'home' && active !== 'home') { histRef.current.push({ type: 'doc' }); pushHist(); }
    // A failed preview or the Files tab can return to the listing without
    // a browser Back. A real Back already popped the preview above.
    if (prev !== 'home' && active === 'home' && histRef.current.at(-1)?.type === 'doc') {
      histRef.current.pop();
      depthRef.current--;
      historyLayer.unwind(1);
    }
  }, [active, ownsHistory, historyLayer]);

  // popstate handler + base entry, bound once per open. Cleanup unwinds any entries we still own when
  // the sheet is dismissed by a button (minimize / tab ✕) rather than by Back.
  useEffect(() => {
    if (!ownsHistory) return undefined;
    histRef.current = [];
    depthRef.current = 0;
    pushHist(); // base entry for the open sheet
    return () => {
      if (depthRef.current > 0) { historyLayer.unwind(depthRef.current); depthRef.current = 0; }
    };
  }, [ownsHistory]);
  // Snap to the active pane's LIVE cwd (re-fetched each press, so a mid-session `cd` is honored).
  const jumpToCwd = async (): Promise<void> => {
    if (!pane) return;
    try {
      const cwd = cwdOf(await fetchPaneCwd(pane));
      const latest = jumpOwner.current;
      if (cwd && latest.open && latest.pane === pane && latest.projectDirectory === projectDirectory) setBrowsePath(cwd);
    } catch { /* ignore */ }
  };

  // A file shared in (Web Share Target) needs the directory browser to pick its destination — force
  // the 目录 segment so the upload banner is visible the moment the sheet opens.
  useEffect(() => { if (open && pendingShare) setHomeMode('browse'); }, [open, pendingShare]);

  // Every time the sheet (re)opens, force a fresh directory listing + recents — the views stay mounted
  // while minimized, so a reopen must re-fetch even if the remembered dir is unchanged.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) setRefreshKey((k) => k + 1);
    wasOpen.current = open;
  }, [open]);

  // Land on the remembered dir (validated) or the pane's cwd, in the 目录 segment. Re-seeds when the
  // window changes while the sheet stays open (e.g. a notification-tap navigation), so each window
  // lands on its own dir and onNavigate persists under the right windowId — not once-per-open, which
  // would strand the new window on the old one's dir.
  useEffect(() => {
    if (!open || projectDirectory) { seededForRef.current = null; return undefined; }
    if (seededForRef.current === windowId) return undefined; // already seeded for this window this open
    seededForRef.current = windowId;
    histRef.current = []; // a fresh window starts a fresh back history (the seed dir is the base)
    setHomeMode('browse');
    let cancelled = false;
    (async () => {
      const storedDir: unknown = getBrowseDir(windowId);
      const remembered = typeof storedDir === 'string' && storedDir ? storedDir : null;
      // A phone resumes browsing. A sidebar opens beside a live pane and follows its cwd.
      const lastDirectory = async () => {
        if (!remembered) return null;
        try { await fetchDir(remembered); return remembered; } catch { return null; }
      };
      const paneDirectory = async () => {
        if (!pane) return null;
        try { return cwdOf(await fetchPaneCwd(pane)); } catch { return null; }
      };
      const target = desktop || docked
        ? await paneDirectory() || await lastDirectory()
        : await lastDirectory() || await paneDirectory();
      if (!cancelled && target) setBrowsePath(target);
    })();
    return () => { cancelled = true; };
  }, [open, windowId, pane, projectDirectory]);

  const startEdit = !cur.readOnlyPaths && onSavedDoc && cur.path && !cur.loading && (cur.type === 'markdown' || cur.type === 'html') ? (() => {
    const { key, path } = cur;
    return () => {
      const scrollTop = fileBody.current?.querySelector('.doc-md-wrap')?.scrollTop;
      if (previewKey === key) setPreview(null);
      void editing.start(key, path, scrollTop);
    };
  })() : undefined;

  const editActions = startEdit && cur.path && (() => {
    const { key, path } = cur;
    const valid = !draft || draftIsValid(draft);
    const error = editState?.error || (!valid ? 'doc.editInvalidText' : '');
    const restore = (direction: 'undo' | 'redo') => {
      if (draft?.model.kind === 'markdown') markdownEditor.current?.restore(direction);
      else editing.restore(key, direction);
    };
    return <div className={`doc-text-edit-actions${draft ? '' : ' doc-text-edit-entry'}`}>
      {draft ? <>
        <button type="button" className="doc-zoom-btn doc-zoom-icon" disabled={pendingEdit}
          aria-label={tr('common.cancel')} title={tr('common.cancel')} onClick={() => {
          if (draftIsDirty(draft)) setConfirmEdit({ key, action: 'discard' });
          else editing.discard(key);
        }}><XIcon /></button>
        <button type="button" className="doc-zoom-btn doc-zoom-icon" disabled={pendingEdit || !(draft.markdown?.canUndo ?? draft.undo.length)}
          aria-label={tr('common.undo')} title={tr('common.undo')} onClick={() => restore('undo')}><UndoIcon /></button>
        <button type="button" className="doc-zoom-btn doc-zoom-icon" disabled={pendingEdit || !(draft.markdown?.canRedo ?? draft.redo.length)}
          aria-label={tr('common.redo')} title={tr('common.redo')} onClick={() => restore('redo')}><RedoIcon /></button>
        <button type="button" className="doc-zoom-btn doc-zoom-icon doc-text-edit-primary" aria-busy={pendingEdit}
          aria-label={tr('common.save')} title={tr('common.save')}
          disabled={pendingEdit || !valid || !draftIsDirty(draft)} onClick={() => {
            const frame = htmlEditor.current;
            void editing.save(key, path, frame ? () => frame.snapshot(true) : undefined);
          }}><CheckIcon /></button>
      </> : <button type="button" className="doc-zoom-btn doc-zoom-icon" disabled={pendingEdit} aria-busy={pendingEdit}
        aria-label={tr('doc.edit')} title={tr('doc.edit')} onClick={startEdit}><PencilIcon /></button>}
      {error && <div className="doc-info-pop doc-text-edit-pop">
        <div className="doc-text-edit-error" role="alert">{tr(error)}</div>
        {draft && error === 'doc.editConflict' && <div className="doc-info-actions">
          <button type="button" className="doc-info-action" onClick={() => {
            void draftCopy.copy(updatedDocSource(draft), key);
          }}>{tr(draftCopy.copied === key ? 'common.copied' : 'doc.editCopyDraft')}</button>
          <button type="button" className="doc-info-action" onClick={() => setConfirmEdit({ key, path, action: 'reload' })}>{tr('doc.reload')}</button>
        </div>}
      </div>}
    </div>;
  })();

  const htmlViewport = {
    width: htmlMode === 'mobile' ? 390 : 1280,
    controls: <div className="doc-html-modes">
      <button type="button" className="doc-zoom-btn doc-zoom-icon" aria-pressed={htmlMode === 'mobile'}
        aria-label={tr('preview.mobileView')} title={tr('preview.mobileView')} onClick={() => setHtmlMode('mobile')}><SmartphoneIcon /></button>
      <button type="button" className="doc-zoom-btn doc-zoom-icon" aria-pressed={htmlMode === 'desktop'}
        aria-label={tr('preview.pcView')} title={tr('preview.pcView')} onClick={() => setHtmlMode('desktop')}><MonitorIcon /></button>
    </div>,
  };

  return (
    <OverlayPortal>
      <div ref={dialogRef} className={`file-sheet file-manager${docked ? ' desktop-tool-sheet' : ''} ${open ? 'open' : ''}`} aria-hidden={!open}
        {...(!open ? {inert: '' as const} : {})}
        role={modal ? 'dialog' : docked ? 'region' : undefined} aria-label={modal || docked ? tr('filemanager.files') : undefined} aria-modal={modal || undefined}>
      <div className="file-tabs">
        <div className="file-tabs-scroll">
          {tabs.map((t) => (
            <div key={t.key} className={`file-tab ${t.key === active ? 'active' : ''}${desktop && previewKey === t.key ? ' preview' : ''}`}>
              <button className="file-tab-label" title={desktop ? t.path : undefined} onClick={() => onActivate(t.key)}
                onDoubleClick={desktop && previewKey === t.key ? () => setPreview(null) : undefined}>
                {t.key === 'home'
                  ? <><FolderIcon />{tr('filemanager.files')}</>
                  : <span className="file-tab-name">{t.name}
                    {desktop && tabs.some(other => t.key !== other.key && other.name === t.name) &&
                      <small> · {t.key.split('/').at(-2) || '/'}</small>}
                  </span>}
              </button>
              {desktop && previewKey === t.key && <button type="button" className="file-tab-pin" title={toolLabel('pin')}
                aria-label={toolLabel('pin')} onClick={() => setPreview(null)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="m14 3 7 7m-2-2-5 6v4l-8-8h4l6-5M4 20l6-6" />
                </svg>
              </button>}
              {t.key !== 'home' && (
                <button className="file-tab-x" disabled={!!editing.states[t.key]?.pending}
                  aria-label={tr('filemanager.closeTab')} onClick={() => closeFile(t.key)}>✕</button>
              )}
            </div>
          ))}
        </div>
        {!docked && <button ref={minimizeRef} className="file-min" aria-label={tr('filemanager.minimize')} title={tr('filemanager.minimize')} onClick={onMinimize}><ChevronDownIcon /></button>}
      </div>
      <div className="file-body" ref={fileBody} style={draft && keyboardInset ? { paddingBottom: keyboardInset } : undefined}>
        {showTree && root && <FileTree key={root} path={root} selected={cur.key}
          expanded={expanded} onExpand={toggleDirectory} onFile={openTreeFile}
          listing={listing?.path === root ? listing : undefined} />}
        {tabs.map((tab) => {
          const state = editing.states[tab.key];
          const tabDraft = state?.draft;
          if (!tabDraft) return null;
          const isActive = tab.key === cur.key && !tab.readOnlyPaths;
          if (tabDraft.model.kind === 'markdown') return <div className="doc-live-panel" key={`${tab.key}:${tabDraft.id}`} hidden={!isActive}>
            <div className="doc-toolbar doc-toolbar-editing">{isActive && editActions}</div>
            <ErrorBoundary scope="panel" onReset={() => onActivate('home')}>
              <Suspense fallback={<div className="doc-loading" role="status">{tr('common.loading')}</div>}>
                <MarkdownLiveEditor ref={isActive ? markdownEditor : null} draft={tabDraft}
                  readOnly={!open || !isActive || !!state?.pending} onChange={(value) => editing.changeMarkdown(tab.key, value)} />
              </Suspense>
            </ErrorBoundary>
          </div>;
          return <div className="doc-text-edit-frame" key={`${tab.key}:${tabDraft.id}`} hidden={!isActive}>
            <DocView type="html" name={tab.name} toolbarActions={isActive && editActions} htmlViewport={{
              width: htmlViewport.width,
              controls: isActive && htmlViewport.controls,
              editor: <DocTextEditor ref={isActive ? htmlEditor : null} draft={tabDraft} pending={!!state?.pending}
                onChange={(id, text) => editing.change(tab.key, id, text)} />,
            }} />
          </div>;
        })}
        {isHome ? (
          <div className="home-pane">
            <div className="file-seg" role="tablist">
              <button className={`file-seg-btn ${homeMode === 'recent' ? 'on' : ''}`}
                role="tab" aria-selected={homeMode === 'recent'} onClick={() => setHomeMode('recent')}>
                <ClockIcon />{tr('filemanager.recent')}
              </button>
              <button className={`file-seg-btn ${homeMode === 'browse' ? 'on' : ''}`}
                role="tab" aria-selected={homeMode === 'browse'} onClick={() => setHomeMode('browse')}>
                <FolderIcon />{tr('filemanager.directory')}
              </button>
            </div>
            {homeMode === 'recent'
              ? <HomeView onOpenDoc={onOpenDoc} refreshKey={refreshKey} />
              : projectDirectory && !projectDirectory.path
              ? <>
                  {pendingShare && <PendingFileBanner file={pendingShare} onCancel={onPendingConsumed} />}
                  <div className="doc-loading" role={onRetryProjectDirectory ? 'alert' : 'status'}>
                    <span>{projectDirectory.message ?? tr('common.loading')}</span>
                    {onRetryProjectDirectory && <button type="button" className="fontbtn" onClick={onRetryProjectDirectory}>{tr('common.retry')}</button>}
                  </div>
                </>
              : <FileBrowser key={projectDirectory?.owner ?? 'window'} path={browsePath} onNavigate={onNavigate} onOpenDoc={onOpenDoc}
                  {...(showTree ? {onListing} : {})}
                  projectRoot={projectDirectory?.path ?? null}
                  onJumpToCwd={pane ? jumpToCwd : null} refreshKey={refreshKey}
                  pendingFile={pendingShare ?? null} overlayActive={open}
                  {...(onPendingConsumed ? { onPendingConsumed } : {})} />}
          </div>
        ) : draft ? null
          : <ErrorBoundary scope="panel" onReset={() => onActivate('home')}>
          <DocView overlayActive={open} type={cur.type} name={cur.name} path={cur.path ?? null}
            size={cur.size ?? null} mtimeMs={cur.mtime ?? null} birthtimeMs={cur.birthtimeMs ?? null}
            onOpenDoc={cur.readOnlyPaths ? (path, anchor) => onOpenDoc(path, anchor,
              cur.readOnlyPaths?.includes(path) ? cur.readOnlyPaths : undefined) : onOpenDoc}
            anchorRequest={cur.anchorRequest ?? null}
            loading={cur.loading ?? false}
            toolbarActions={editActions}
            onEdit={cur.type === 'markdown' && !pendingEdit ? startEdit : undefined}
            htmlViewport={cur.type === 'html' ? htmlViewport : undefined}
            {...(onReloadDoc ? { onReload: () => onReloadDoc(cur.key) } : {})}
            {...(onOpenUrl ? { onOpenUrl } : {})}
            content={typeof cur.content === 'string' ? cur.content : ''} />
        </ErrorBoundary>}
      </div>
      {draftCopy.fallback}
      {open && confirmEdit && <div className="settings-confirm-backdrop" onClick={() => setConfirmEdit(null)}>
        <div ref={confirmRef} className="settings-confirm" role="alertdialog" aria-modal="true" aria-label={tr('doc.editDiscard')}
          onClick={(event) => event.stopPropagation()}>
          <h2>{tr('doc.editDiscard')}</h2>
          <div className="settings-confirm-actions">
            <button type="button" ref={cancelRef} autoFocus onClick={() => setConfirmEdit(null)}>{tr('common.cancel')}</button>
            <button type="button" className="danger" onClick={() => {
              if (confirmEdit.action === 'reload' && confirmEdit.path) void editing.start(confirmEdit.key, confirmEdit.path);
              else {
                editing.discard(confirmEdit.key);
                if (confirmEdit.action === 'close') onCloseTab(confirmEdit.key);
              }
              setConfirmEdit(null);
            }}>{tr(confirmEdit.action === 'reload' ? 'doc.reload' : 'doc.editDiscardAction')}</button>
          </div>
        </div>
      </div>}
    </div>
    </OverlayPortal>
  );
}
