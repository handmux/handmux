import { useRef } from 'react';
import { fetchDoc, fetchImageUrl, type EditableDoc } from '../../api.js';
import { guessDocType } from '../../docPath.js';
import { isImageName } from '../../mime.js';
import { pushRecentDoc } from '../../storage.js';
import { useDocTabs } from '../../hooks/useDocTabs.js';

interface DocumentHost {
  prepareDocument(): boolean;
  setFileManagerOpen(open: boolean): void;
}

export function useDocumentReader() {
  const docTabs = useDocTabs(); // file-viewer tab state, kept across sheet open/close
  const docSavedVersions = useRef(new Map<string, string>());
  // Failure recovery belongs to the current reader intent; bytes belong to the latest read per path.
  const docOpenSequenceRef = useRef(0);
  const pendingDocReadsRef = useRef(new Map<string, symbol>());

  // Opening and refreshing transfer the same path's read ownership; navigation owns sheet recovery.
  const beginDocRead = (key: string) => {
    const request = Symbol();
    pendingDocReadsRef.current.set(key, request);
    return () => pendingDocReadsRef.current.get(key) === request;
  };

  // Open a doc by ABSOLUTE path: dedupe into a tab, record the recent, reveal the sheet.
  //
  // The tab opens BEFORE the bytes arrive and shows the viewer's loading page: awaiting the fetch first
  // meant a big file left the screen frozen on the file list with no feedback at all. The type is
  // guessed from the extension for that first paint and corrected by the server's answer.
  // On failure the tab is closed again so callers can recover exactly as before (throws to them).
  const openAbsDoc = async (tools: DocumentHost, abs: string, anchor?: string, readOnlyPaths: readonly string[] | null = null): Promise<void> => {
    const { setFileManagerOpen } = tools;
    const sheetWasOpen = tools.prepareDocument();
    const request = ++docOpenSequenceRef.current;
    // A requested `#heading` rides on the tab as { anchor, at }: a NEW object every time, so re-tapping
    // the same terminal link (same path, same anchor) still triggers a fresh jump in DocView.
    const anchorRequest = anchor ? { anchor, at: Date.now() } : null;
    // Images open in the inline viewer. Fetch the bytes HERE (not in DocView) so a bad path THROWS
    // just like fetchDoc does — that way a relative/ambiguous tap falls into the same "pick the base
    // dir" recovery below, instead of opening a dead tab. The object URL rides on the tab as content;
    // closeDocTab revokes it on actual close. Re-tapping a ready image re-activates and refreshes it.
    const name = abs.split('/').pop() || abs;
    const image = isImageName(abs);
    if (image) {
      // Re-tapping an already-open image re-activates it and refreshes (conditional — re-downloads only
      // if the file changed on disk); a first open fetches the bytes and records the mtime for later.
      if (docTabs.tabs.some((tab) => tab.key === abs && !tab.loading)) {
        docTabs.activate(abs);
        void refreshDocTab(abs);
        if (!sheetWasOpen) setFileManagerOpen(true);
        return;
      }
    }
    const ownsTab = beginDocRead(abs);
    // Revealing the sheet is what shows the viewer's loading page, so it happens before the bytes arrive.
    // Remember whether it was ALREADY open: a failed open has to put the user back where they were, and
    // closing only the tab left them on a file listing they never asked for, with the recovery prompt
    // (base-dir picker / error toast) stacked on top of it.
    const alreadyLoaded = docTabs.tabs.some((tab) => tab.key === abs && !tab.loading && typeof tab.content === 'string');
    const savedVersion = docSavedVersions.current.get(abs);
    docTabs.openDoc(abs, {
      type: image ? 'image' : guessDocType(abs),
      name,
      loading: !alreadyLoaded,
      readOnlyPaths,
      anchorRequest,
    });
    if (!sheetWasOpen) setFileManagerOpen(true);
    try {
      if (image) {
        const fetched = await fetchImageUrl(abs); // throws on 404/401 → caller's recovery
        if (!ownsTab()) {
          if (!('notModified' in fetched)) URL.revokeObjectURL(fetched.url);
          return;
        }
        if ('notModified' in fetched) { docTabs.refreshDoc(abs, { loading: false }); return; }
        docTabs.refreshDoc(abs, { content: fetched.url, mtime: fetched.mtimeMs, loading: false });
        pushRecentDoc({ path: abs, name, type: 'image', ts: Date.now() });
        return;
      }
      const res = await fetchDoc(abs); // throws on non-2xx (404/400/…)
      if (!ownsTab() || docSavedVersions.current.get(abs) !== savedVersion) return;
      if ('notModified' in res) { docTabs.refreshDoc(abs, { loading: false }); return; }
      docTabs.refreshDoc(abs, {
        type: res.type,
        name: res.name,
        content: res.content,
        loading: false,
        ...(res.mtimeMs !== undefined ? { mtime: res.mtimeMs } : {}),
        ...(res.size !== undefined ? { size: res.size } : {}),
        ...(res.birthtimeMs !== undefined ? { birthtimeMs: res.birthtimeMs } : {}),
      });
      pushRecentDoc({ path: abs, name: res.name, type: res.type, ts: Date.now() });
    } catch (error) {
      if (!ownsTab() || docSavedVersions.current.get(abs) !== savedVersion) return;
      if (alreadyLoaded) {
        if (docOpenSequenceRef.current !== request) return;
        throw error;
      }
      docTabs.closeTab(abs, docTabs.active); // undo the failed open unless the user has moved on
      if (docOpenSequenceRef.current !== request) return; // do not disturb a newer opening or its caller
      if (!sheetWasOpen) setFileManagerOpen(false); // and never leave the sheet open on a doc that failed
      throw error;
    } finally {
      if (ownsTab()) pendingDocReadsRef.current.delete(abs);
    }
  };

  // Closing an image tab frees its object URL (created in openAbsDoc). The URL must outlive tab
  // SWITCHES — DocView unmounts on every switch — so we revoke here, on actual close, not on unmount.
  const closeDocTab = (key: string) => {
    pendingDocReadsRef.current.delete(key);
    if (docTabs.active === key) ++docOpenSequenceRef.current;
    const tab = docTabs.tabs.find((t) => t.key === key);
    if (tab?.type === 'image' && typeof tab.content === 'string') URL.revokeObjectURL(tab.content);
    docTabs.closeTab(key);
  };

  // Refetch a doc tab's content IN PLACE so it's never stale — whenever a doc becomes visible again:
  // switching to its tab, or re-opening the sheet. (Re-tapping a file goes through openAbsDoc, which
  // refetches too.) A CONDITIONAL GET (passes the tab's last-known mtime): if the file is unchanged the
  // server answers { notModified } and we do nothing — no content transfer, no re-render (so scroll and
  // read-aloud aren't disturbed when nothing changed). Images work the same way over /download (304 when
  // unchanged); a changed image swaps in a fresh object URL and revokes the old blob. Uses refreshDoc,
  // not openDoc, so an async result landing after the user has switched away doesn't steal focus back.
  // Best-effort: a since-deleted/moved/unreadable file keeps its last-good content.
  // `force` (the viewer's 重新加载 button): drop the conditional mtime so the file is really re-read
  // and re-rendered, even when the server would have answered 304. An explicit reload that silently
  // does nothing reads as a broken button.
  const refreshDocTab = async (key: string, force = false): Promise<void> => {
    const tab = docTabs.tabs.find((t) => t.key === key);
    if (!tab || tab.type === 'home') return;
    const savedVersion = docSavedVersions.current.get(key);
    const ownsTab = beginDocRead(key);
    try {
      if (tab.type === 'image') {
        const res = await fetchImageUrl(key, force ? null : tab.mtime ?? null);
        if (!ownsTab()) {
          if (!('notModified' in res)) URL.revokeObjectURL(res.url);
          return;
        }
        // A tab that is still loading must stop showing the loading page even on a 304 (it has no
        // content of its own to fall back on yet).
        if ('notModified' in res) { docTabs.refreshDoc(key, { loading: false }); return; }
        const old = tab.content;
        docTabs.refreshDoc(key, { content: res.url, mtime: res.mtimeMs, loading: false });
        if (typeof old === 'string') URL.revokeObjectURL(old); // free the superseded blob (the <img> is already re-pointed)
        return;
      }
      const res = await fetchDoc(key, force ? null : tab.mtime ?? null);
      if (!ownsTab() || docSavedVersions.current.get(key) !== savedVersion) return;
      if ('notModified' in res) { // unchanged on disk → leave the content (and its scroll/TTS) alone
        if (tab.loading) docTabs.refreshDoc(key, { loading: false });
        return;
      }
      docTabs.refreshDoc(key, {
        type: res.type,
        name: res.name,
        content: res.content,
        loading: false,
        ...(res.mtimeMs !== undefined ? { mtime: res.mtimeMs } : {}),
        ...(res.size !== undefined ? { size: res.size } : {}),
        ...(res.birthtimeMs !== undefined ? { birthtimeMs: res.birthtimeMs } : {}),
      });
    } catch (error) {
      if (!ownsTab() || docSavedVersions.current.get(key) !== savedVersion) return;
      // A takeover also owns failure cleanup: keep any last-good bytes, but never orphan a loading tab.
      if (tab.loading) {
        if (tab.content !== undefined) docTabs.refreshDoc(key, { loading: false });
        else docTabs.closeTab(key);
      }
      if (force) throw error;
    } finally {
      if (ownsTab()) pendingDocReadsRef.current.delete(key);
    }
  };

  const applySavedDoc = (key: string, document: EditableDoc) => {
    docSavedVersions.current.set(key, document.revision);
    docTabs.refreshDoc(key, {
      type: document.type, name: document.name, content: document.content, loading: false,
      ...(document.mtimeMs !== undefined ? { mtime: document.mtimeMs } : {}),
      ...(document.size !== undefined ? { size: document.size } : {}),
      ...(document.birthtimeMs !== undefined ? { birthtimeMs: document.birthtimeMs } : {}),
    });
  };

  // Switching to a doc tab is instant (activate), then its content refreshes in the background.
  const activateDocTab = (key: string) => { ++docOpenSequenceRef.current; docTabs.activate(key); void refreshDocTab(key); };

  return {
    openAbsDoc,
    currentRequest: () => docOpenSequenceRef.current,
    layoutCallbacks: {
      invalidateDocumentOpen: () => { ++docOpenSequenceRef.current; },
      activateHome: () => docTabs.activate('home'),
      refreshDocument: () => { void refreshDocTab(docTabs.active); },
    },
    fileProps: {
      tabs: docTabs.tabs,
      active: docTabs.active,
      onActivate: activateDocTab,
      onCloseTab: closeDocTab,
      onReloadDoc: (key: string) => refreshDocTab(key, true),
      onSavedDoc: applySavedDoc,
    },
  };
}
