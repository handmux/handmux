import { useState, useEffect } from 'react';
import { useToast } from '../../overlays/Toast.js';
import { ApiError, fetchPaneCwd } from '../../api.js';
import { isAbsolute, joinPath } from '../../docPath.js';
import { t } from '../../i18n';
import { getPaneBase, setPaneBase, type RootView } from '../../storage.js';
import { hasShareFlag, takeSharedFile, clearShareFlag } from '../../shareIntake.js';
import FileManager from '../../components/FileManager.jsx';
import DirPicker from '../../components/DirPicker.jsx';
import type { CurrentWorkspace } from '../../workspace/types.js';
import type { useWorkspaceTools } from '../../layout/useWorkspaceTools.js';
import type { useDocumentReader } from './useDocumentReader.js';

interface BasePrompt { rawPath: string; anchor?: string; paneId: string | null; seedCwd: string | null }

export interface FileContext {
  current: CurrentWorkspace | null;
  currentRef: { readonly current: CurrentWorkspace | null };
  windowSwitchRef: { readonly current: number };
  currentPaneIsPlaceholder: boolean;
  currentPaneCwd: string | null;
  projectDocumentPane: CurrentWorkspace | null;
  rootView: RootView;
  retryToolbarDirectory: (() => void) | null;
}

interface FileOptions extends FileContext {
  reader: ReturnType<typeof useDocumentReader>;
  tools: ReturnType<typeof useWorkspaceTools>;
  urlPromptOpen: boolean;
  onOpenUrl: (url: string, point: { x: number; y: number }) => void;
}

export function useWorkspaceFiles({
  current, currentRef, windowSwitchRef, currentPaneIsPlaceholder, currentPaneCwd,
  projectDocumentPane, rootView, retryToolbarDirectory, reader, tools, urlPromptOpen, onOpenUrl,
}: FileOptions) {
  const { projectFiles } = tools;
  const [pendingShare, setPendingShare] = useState<File | null>(null); // a File shared in via Web Share Target, awaiting a destination
  const [basePrompt, setBasePrompt] = useState<BasePrompt | null>(null); // { rawPath } while asking for a relative path's base dir
  const toast = useToast();
  // Web Share Target: when launched from the system share sheet (Android only — iOS Safari has no
  // share target, so this never fires there), sw.js stashed the file in a cache and redirected with
  // ?share. Pull it out and open the file browser to pick a destination + upload. Runs once on launch;
  // clearing the flag up front keeps StrictMode's double-invoke (and any refresh) from re-triggering.
  useEffect(() => {
    if (!hasShareFlag()) return;
    clearShareFlag();
    let cancelled = false;
    (async () => {
      const file = await takeSharedFile();
      if (cancelled || !file) return;
      setPendingShare(file);
      tools.openShare();
    })();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- launch-time intake, run once
  // req() throws Error("/api/... -> 404"); map the trailing status to a readable reason.
  const friendlyDocError = (error: unknown): string => {
    const message = error instanceof Error ? error.message : '';
    const m = /-> (\d+)/.exec(message);
    const status = error instanceof ApiError ? error.status : m ? Number(m[1]) : 0;
    if (status === 404) return t('app.docNotFound');
    if (status === 413) return t('app.docTooLarge');
    if (status === 415) return t('filebrowser.previewUnsupported');
    if (status === 400) return t('app.docUnsupported');
    return t('app.docOpenFailed');
  };

  // Resolve relative links from the saved base or window snapshot first, then check the live cwd.
  const onOpenDoc = async (rawPath: string, anchor?: string, readOnlyPaths?: readonly string[]): Promise<void> => {
    if (isAbsolute(rawPath)) {
      // No base to fill for an absolute path → surface the reason as a transient toast.
      try { await reader.openAbsDoc(tools, rawPath, anchor, readOnlyPaths); } catch (e) { toast.error(friendlyDocError(e)); }
      return;
    }
    const selectedPaneId = current?.paneId ?? null;
    const paneId = currentPaneIsPlaceholder ? null : selectedPaneId;
    const base = (paneId ? getPaneBase(paneId) : null) ?? currentPaneCwd;
    const firstPath = base ? joinPath(base, rawPath) : null;
    const windowEpoch = windowSwitchRef.current;
    reader.layoutCallbacks.invalidateDocumentOpen();
    let request = reader.currentRequest();
    const ownsResolution = () => request === reader.currentRequest()
      && windowEpoch === windowSwitchRef.current && (currentRef.current?.paneId ?? null) === selectedPaneId;
    const tryOpen = async (path: string): Promise<boolean> => {
      const opening = reader.openAbsDoc(tools, path, anchor);
      request = reader.currentRequest();
      try { await opening; return true; }
      catch { return false; }
    };
    if (firstPath && await tryOpen(firstPath)) return;
    if (!ownsResolution()) return;

    let seedCwd = base;
    if (paneId) {
      const response = await fetchPaneCwd(paneId).catch(() => null);
      if (!ownsResolution()) return;
      const liveCwd = response && typeof response === 'object' && 'cwd' in response ? response.cwd : null;
      if (typeof liveCwd === 'string' && liveCwd.startsWith('/')) {
        seedCwd = liveCwd;
        const livePath = joinPath(liveCwd, rawPath);
        if (livePath !== firstPath && await tryOpen(livePath)) return;
      }
    }
    if (ownsResolution()) setBasePrompt({ rawPath, paneId, seedCwd, ...(anchor ? { anchor } : {}) });
  };

  // DirPicker pick: resolve+open the unresolved relative path against the chosen base dir, then
  // remember it for this pane. On failure (still not found there), keep the picker open and surface
  // the reason as a toast so the user can pick another directory.
  const pickBaseDir = async (baseDir: string): Promise<void> => {
    if (!basePrompt) return;
    try {
      await reader.openAbsDoc(tools, joinPath(baseDir, basePrompt.rawPath), basePrompt.anchor);
    } catch (e) {
      toast.error(friendlyDocError(e));
      return;
    }
    if (basePrompt.paneId) setPaneBase(basePrompt.paneId, baseDir);
    // Defer the picker close by a tick. openAbsDoc just opened FileManager, whose layered-Back effect
    // synchronously pushes a history entry. If we closed the picker in THIS commit, useBackButton's
    // cleanup (cleanups run before setups) would fire history.back() to reclaim the picker's entry
    // BEFORE FileManager's push — and FileManager's freshly-bound popstate handler would catch that
    // stray pop and step "back" out of the just-opened preview into its directory (so the doc never
    // shows and you had to tap again). One tick later, FileManager's entry is already on top, so the
    // cleanup sees a non-overlay state and skips the reclaim — no stray pop.
    setTimeout(() => setBasePrompt(null), 0);
  };

  return {
    onOpenDoc,
    fileManager: (
      <FileManager
        desktop={tools.desktop} docked={tools.files.docked}
        open={tools.files.open}
        focusModal={tools.guideline && !urlPromptOpen && !tools.browser.modal}
        projectDirectory={projectFiles}
        onRetryProjectDirectory={retryToolbarDirectory}
        pane={rootView === 'session' ? (currentPaneIsPlaceholder ? null : current?.paneId ?? null)
          : projectFiles ? null : projectDocumentPane?.paneId ?? null}
        windowId={rootView === 'session' ? current?.window.id ?? null
          : projectFiles ? null : projectDocumentPane?.window.id ?? null}
        {...reader.fileProps}
        onMinimize={tools.closeFiles}
        onOpenDoc={onOpenDoc}
        onOpenUrl={onOpenUrl}
        pendingShare={pendingShare}
        onPendingConsumed={() => setPendingShare(null)}
      />
    ),
    directoryPicker: () => (
      <DirPicker className="tool-directory"
        open={!!basePrompt}
        seedCwd={basePrompt?.seedCwd ?? null}
        pane={basePrompt?.paneId ?? null}
        hint={basePrompt ? <>{t('app.cannotLocate')} <code>{basePrompt.rawPath}</code>{t('app.pickItsDir')}</> : null}
        onPick={pickBaseDir}
        onClose={() => setBasePrompt(null)}
      />
    ),
  };
}
