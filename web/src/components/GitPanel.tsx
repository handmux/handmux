import { useEffect, useState, useCallback, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { fetchPaneCwd, gitWorktree, gitRepos as apiRepos, gitCommit } from '../api.js';
import { useOpeningPane } from '../layout/toolWorkspace.js';
import { getBrowseDir, setBrowseDir, getGitRepos, addGitRepos, removeGitRepo, replaceGitRepo } from '../storage.js';
import { GitReader, type GitEntry } from './GitReader.js';
import { GitChanges } from './GitChanges.js';
import DirPicker from './DirPicker.jsx';
import { ChevronDownIcon, ChevronRightIcon, GitIcon, XIcon, PlusIcon, RefreshIcon } from './icons.jsx';
import { t } from '../i18n';
import { useHistoryLayer } from '../hooks/useBackButton.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import {
  parseGitCommit,
  parseGitRepos,
} from '../gitContracts.js';
import type { GitCommitDetail } from '../gitContracts.js';
import type { ProjectToolDirectory } from '../projectTask/useProjectDirectoryTool.js';
import { GitHome, type GitPage } from './GitHome.js';
import './desktopToolContents.css';

type DrillFrame =
  | { kind: 'compare' | 'local' }
  | { kind: 'diff'; repo: string; entries: GitEntry[]; index: number }
  | { kind: 'commit'; repo: string; hash: string };

interface SessionGitView {
  repo: string | null;
  folded: [boolean, boolean];
}

interface DrillData {
  key: string;
  payload: GitCommitDetail;
}

export interface GitPanelProps {
  open: boolean;
  docked?: boolean;
  desktop?: boolean;
  projectDirectory?: ProjectToolDirectory | null;
  onRetryProjectDirectory?: (() => void) | null;
  pane?: string | null;
  windowId?: string | null;
  onClose: () => void;
}

const cwdOf = (value: unknown): string | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const cwd = (value as Record<string, unknown>).cwd;
  return typeof cwd === 'string' && cwd ? cwd : null;
};

const stringList = (value: unknown): string[] => (
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
);

const errorMessage = (value: unknown): string => value instanceof Error ? value.message : '';

// basename of an absolute path (the repo-tab label). Exported for the unit test.
export const basename = (path: string | null | undefined): string => (
  String(path || '').replace(/\/+$/, '').split('/').pop() || path || ''
);

export default function GitPanel(props: GitPanelProps) {
  const pane = useOpeningPane(props.open, props.windowId, props.pane);
  const sessionView = useRef<SessionGitView>({repo: null, folded: [false, false]});
  // The sheet owns the slide transition. Only the contents (including pending
  // directory picks and drill history) belong to the project that opened it.
  return (
    <OverlayPortal>
      <div className={`file-sheet git-sheet${props.docked ? ' desktop-tool-sheet' : ''} ${props.open ? 'open' : ''}`}
        {...(!props.open ? {inert: '' as const} : {})}
        {...(props.docked ? {role: 'region', 'aria-label': 'Git'} : {})} aria-hidden={!props.open}>
        <GitPanelContents key={props.projectDirectory?.owner ?? 'session'} {...props} pane={pane ?? null} sessionView={sessionView} />
      </div>
    </OverlayPortal>
  );
}

function GitPanelContents({ open, docked = false, desktop = false, projectDirectory = null, onRetryProjectDirectory, pane, windowId, onClose, sessionView }:
  GitPanelProps & {sessionView: MutableRefObject<SessionGitView>}) {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [repos, setRepos] = useState<string[]>([]);
  const [projectReposLoaded, setProjectReposLoaded] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [stack, setStack] = useState<DrillFrame[]>([]);
  const drill = stack.at(-1) ?? null;
  const [readerTitle, setReaderTitle] = useState<HTMLSpanElement | null>(null);
  const binding = useRef(0);
  const [pickOpen, setPickOpen] = useState(false);
  const [seedCwd, setSeedCwd] = useState<string | null>(null); // DirPicker start dir
  const windowIdRef = useRef(windowId);
  windowIdRef.current = windowId;
  const projectDirectoryRef = useRef(projectDirectory);
  projectDirectoryRef.current = projectDirectory;

  const [folded, setFolded] = useState<[boolean,boolean]>(projectDirectory ? [false,false] : sessionView.current.folded);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!open) return;
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [open,refresh]);
  const page: GitPage = stack.some(frame => frame.kind === 'local') ? 'local'
    : stack.some(frame => frame.kind === 'compare') ? 'compare' : 'home';
  const [data, setData] = useState<DrillData | null>(null); // payload tagged with its viewKey
  const [error, setError] = useState<string | null>(null);
  // A soft, non-error note (grey, not red): e.g. the directory you picked simply has no git repo in it —
  // that's an expected outcome, not a failure, so it must never look like the red error line.
  const [notice, setNotice] = useState<string | null>(null);
  const directoryPath = projectDirectory?.path;
  const [previousDirectoryPath, setPreviousDirectoryPath] = useState(directoryPath);
  if (previousDirectoryPath !== directoryPath) {
    setPreviousDirectoryPath(directoryPath);
    setRepos([]);
    setActive(null);
    setStack([]);
    setPickOpen(false);
    setFolded([false,false]);
    setError(null);
    setNotice(null);
    setProjectReposLoaded(false);
  }

  // Hardware/browser Back steps back ONE level and only closes the panel at the repo home — never
  // blows the whole app away mid-navigation. We MIRROR the navigation depth into browser history:
  // one entry for the open panel and one more per drill level. DirPicker owns its own history layer,
  // so opening it here must not push a second entry for the same visible overlay. Back pops one
  // entry → we pop one level; at the base (home) Back closes the panel. The popstate handler only
  // *reads* state and decrements a counter — it never pushState()s (some Android WebViews drop a
  // pushState made inside a popstate handler, which would unbalance history and exit the app). A
  // close-by-button unwinds the remaining entries in the cleanup. The on-screen ‹ routes through
  // window.history.back(); DirPicker balances its own Back/close lifecycle independently.
  const ownsHistory = open && !docked;
  const stackRef = useRef(stack); stackRef.current = stack;
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;
  const depthRef = useRef(0);   // # of our live history entries (base + drills)
  const pushHist = (): void => { historyLayer.push(() => window.history.pushState({ gitOverlay: true }, '')); depthRef.current += 1; };
  const pushDrill = (frame: DrillFrame): void => { if (ownsHistory) pushHist(); setStack((current) => [...current, frame]); };
  const openPicker = (): void => { setPickOpen(true); };
  const historyLayer = useHistoryLayer(ownsHistory, () => {
    depthRef.current = Math.max(0, depthRef.current - 1);
    if (stackRef.current.length) { setError(null); setStack((s) => s.slice(0, -1)); return; }
    onCloseRef.current?.();
  });
  useEffect(() => {
    if (!ownsHistory) return undefined;
    // A docked tool may already be several pages deep when the viewport narrows.
    pushHist();
    for (const _frame of stackRef.current) pushHist();
    return () => {
      // Closed by a button (not Back): drop whatever entries we still own so history stays balanced.
      if (depthRef.current > 0) { historyLayer.unwind(depthRef.current); depthRef.current = 0; }
    };
  }, [ownsHistory]);
  useEffect(() => {
    // Drop the old project's drill levels when its directory changes, keeping the sheet's base.
    if (ownsHistory && directoryPath !== undefined && depthRef.current > 1) {
      historyLayer.unwind(depthRef.current - 1);
      depthRef.current = 1;
    }
  }, [open, directoryPath, historyLayer]);

  // A tool switch keeps the review DOM (including selected lines and scroll).
  // A different session window or project directory must load its own repositories.
  const reviewScope = JSON.stringify([windowId, pane, projectDirectory?.owner, directoryPath]);
  const loadedScope = useRef<string | null>(null);
  const projectKey = projectDirectory?.path
    ? JSON.stringify(['git', projectDirectory.owner, projectDirectory.path]) : null;
  // On open: load bound repos. If none and a pane is given, discover repos under the pane's cwd and
  // bind them. Guard every setState behind a cancelled flag (the discovery is async → may resolve
  // after the panel closes / unmounts).
  useEffect(() => {
    const request = ++binding.current;
    if (!open) {
      setPickOpen(false);
      if (docked && active && loadedScope.current === reviewScope) return;
      loadedScope.current = null;
      setStack([]); setActive(null); return;
    }
    const retained = docked && active && loadedScope.current === reviewScope;
    if (retained && (projectDirectory || !pane)) return;
    let cancelled = false;
    const ownsRead = () => !cancelled && binding.current === request && projectDirectoryRef.current === projectDirectory;
    const reset = () => {
      setStack([]); setRepos([]); setActive(null);
      setError(null); setNotice(null);
    };
    if (!retained) reset();
    if (projectDirectory && !projectDirectory.path) return;
    const stored = stringList(getGitRepos(windowId));
    (async () => {
      try {
        const cwd = projectDirectory?.path ?? (pane ? cwdOf(await fetchPaneCwd(pane).catch(() => null)) : null);
        if (!ownsRead()) return;
        if (retained && cwd === seedCwd) return;
        if (retained) reset();
        loadedScope.current = reviewScope;
        setSeedCwd(cwd);
        if (!projectDirectory && stored.length) {
          const previous = docked && pane ? null : sessionView.current.repo;
          const bound = previous && stored.includes(previous) ? previous : stored[0]!;
          const live = cwd ? await gitWorktree(cwd).catch(() => null) : null;
          if (!ownsRead()) return;
          // A docked pane can also move to a parent of several repositories.
          // Let discovery below run there even if its old bindings still exist.
          if (live || !docked || !cwd) {
            const preferLive = live && (!previous || !stored.includes(previous) || previous === live.path);
            const path = preferLive ? live.path : bound;
            setRepos(stored.includes(path) ? stored : [path,...stored]);
            setActive(path);
            return;
          }
        }
        if (!cwd) return;
        // A project directory may be several directories below its repository root.
        // Status, diff and commit paths all need that worktree's actual root.
        const worktree = projectDirectory ? await gitWorktree(cwd) : null;
        if (!ownsRead()) return;
        const found = worktree ? [worktree.path] : parseGitRepos(await apiRepos(cwd)).map(repo => repo.path);
        if (!ownsRead()) return;
        const next = found.length ? stringList(addGitRepos(windowId, found)) : stored;
        setRepos(next);
        const remembered = projectKey && getBrowseDir(projectKey);
        setActive(remembered && next.includes(remembered) ? remembered : found[0] ?? (projectDirectory ? null : next[0] ?? null));
        if (projectDirectory) setProjectReposLoaded(true);
      } catch (caught) {
        if (!ownsRead()) return;
        // "outside home" isn't a failure — the repo just sits outside the area handmux can browse.
        // Explain why (and what's reachable) in the soft grey note, not the red error line.
        if (errorMessage(caught) === 'outside home') setNotice(t('git.outsideRoots'));
        else setError(t('git.errReadRepo'));
      }
    })();
    return () => { cancelled = true; };
  }, [open, pane, windowId, projectDirectory]);

  const detail = stack.find(frame => frame.kind === 'commit');
  const commit = detail?.hash;
  const repo = detail?.repo;
  const viewKey = JSON.stringify([repo, commit]);
  useEffect(() => {
    if (!open || !repo || !commit) { setData(null); return; }
    let cancelled = false;
    setError(null);
    gitCommit(repo, commit).then(parseGitCommit).then(payload => {
      if (!cancelled) setData({key: viewKey, payload});
    }).catch(() => { if (!cancelled) setError(t('git.historyFailed')); });
    return () => { cancelled = true; };
  }, [open, repo, commit, viewKey]);

  const goBack = () => {
    if (!docked) { window.history.back(); return; }
    setError(null);
    setStack(current => current.slice(0, -1));
  };

  const switchRepo = (path: string): void => {
    if (projectKey) setBrowseDir(projectKey, path);
    else sessionView.current.repo = path;
    setActive(path); setStack([]);
  };
  const onPick = async (dir: string): Promise<void> => {
    const request = ++binding.current;
    setError(null);
    // The picker closes before discovery completes. Never apply its result to another window.
    const ownsPick = () => mountedRef.current && binding.current === request && windowId === windowIdRef.current
      && projectDirectory === projectDirectoryRef.current;
    setPickOpen(false);      // DirPicker cleanup balances the history entry it owns.
    setNotice(null);
    try {
      const found = parseGitRepos(await apiRepos(dir));
      if (!ownsPick()) return;
      if (!found.length) { setNotice(t('git.noRepoInDir')); return; }
      const foundPaths = found.map((repo) => repo.path);
      const next = windowId ? stringList(addGitRepos(windowId, foundPaths)) : foundPaths;
      // Functional updater: append to whatever the current list is (avoids stale-closure overwrite).
      setRepos((prev) => {
        const merged = [...prev];
        for (const p of next) if (!merged.includes(p)) merged.push(p);
        return merged;
      });
      const firstNew = foundPaths.find((path) => !repos.includes(path)) ?? foundPaths[0];
      if (firstNew) switchRepo(firstNew);
    } catch (caught) {
      if (!ownsPick()) return;
      if (errorMessage(caught) === 'outside home') setNotice(t('git.outsideRoots'));
      else setError(t('git.errReadDir'));
    }
  };
  const unbind = (path: string): void => {
    removeGitRepo(windowId, path);
    const next = repos.filter(item => item !== path);
    setRepos(next);
    if (active === path) {
      if (next[0]) switchRepo(next[0]);
      else { setActive(null); setStack([]); }
    }
  };

  const shown = data && data.key === viewKey ? data.payload : null;
  const drilledIn = !!drill;
  const title = drill?.kind === 'commit' ? t('git.commitDetail')
    : drill?.kind === 'compare' ? t('git.compare')
    : drill?.kind === 'local' ? t('git.local')
    : '';
  const emptyMessage = !projectDirectory ? 'git.noRepoBound'
    : projectReposLoaded ? 'git.noRepoInDir' : 'common.loading';

  return (
    <>
      {/* Top row, FileManager-style: repo switching + 绑定 on the left (scrolls), collapse at top-right.
          When drilled into a diff/commit, the left area becomes a back button + the file/commit title. */}
      <div className="file-tabs git-head">
        {drilledIn ? (
          <div className="git-drill-head">
            <button className="git-back" aria-label={t('common.back')} title={t('common.back')} onClick={goBack}><ChevronRightIcon /></button>
            <span className="git-drill-title">
              <GitIcon />
              {docked && active && <span className="git-drill-repo" title={active}>{basename(active)}</span>}
              {drill?.kind === 'diff' ? <span key="reader" className="git-reader-title" ref={setReaderTitle} />
                : <span className="git-title-text">{title}</span>}
            </span>
          </div>
        ) : (
          <div className="git-tabs-scroll">
            <button className="git-tab-add" disabled={!!projectDirectory && !projectDirectory.path} aria-label={t('git.bindRepo')} title={t('git.bindRepo')} onClick={openPicker}><PlusIcon /></button>
            {repos.map((p) => (
              <div key={p} className={`git-tab ${p === active ? 'active' : ''}`}>
                <button className="git-tab-label" title={p} onClick={() => switchRepo(p)}>{basename(p)}</button>
                <button className="git-tab-x" aria-label={t('common.close')} title={t('common.close')} onClick={() => unbind(p)}><XIcon /></button>
              </div>
            ))}
          </div>
        )}
        {active && (!drill || drill.kind === 'compare' || drill.kind === 'local') &&
          <button className="git-action git-refresh" aria-label={t('git.refresh')} onClick={refresh}><RefreshIcon /></button>}
        {!docked && <button className="file-min" aria-label={t('git.collapse')} title={t('git.collapse')} onClick={() => onClose?.()}><ChevronDownIcon /></button>}
      </div>

      <div className="git-body">
        {error && <div className="git-error">{error}</div>}
        {notice && !error && !drilledIn && <div className="git-notice">{notice}</div>}
        {!active && !error && !notice && (
          <div className="git-empty" role={projectDirectory ? onRetryProjectDirectory ? 'alert' : 'status' : undefined}>
            <div>{projectDirectory?.message ?? t(emptyMessage)}</div>
            {projectDirectory && !projectDirectory.path && onRetryProjectDirectory &&
              <button type="button" className="fontbtn" onClick={onRetryProjectDirectory}>{t('common.retry')}</button>}
          </div>
        )}

        {active && drill?.kind === 'diff' && <GitReader desktop={desktop} docked={docked} visible={open} titleHost={readerTitle} repo={drill.repo} entries={drill.entries} index={drill.index} onChanged={refresh}
          onIndex={index => setStack(prev => [...prev.slice(0,-1), {...drill, index}])} />}
        {repo && commit && !error && <div className="git-scroll" hidden={drill?.kind === 'diff'}>
          {!shown ? <div className="git-loading">{t('common.loading')}</div> :
            <div className="git-commit-detail">
              <pre className="git-commit-msg">{shown.message}</pre>
              {shown.merge && <div className="git-notice">{t('git.firstParent')}</div>}
              <GitChanges repo={repo} entries={shown.files.map(c => ({...c,commit}))}
                onRead={(entries,index) => pushDrill({kind:'diff',repo,entries,index})} />
            </div>}
        </div>}
        {(open || docked) && active && <div className="git-body" style={{paddingBottom:0,display: drill?.kind === 'diff' || commit ? 'none' : 'flex'}}>
          <GitHome key={active} visible={open} root={active} page={page} revision={revision} refresh={refresh}
            replaceBinding={path => {
              replaceGitRepo(windowId, active, path);
              setRepos(prev => [...new Set(prev.map(p => p === active ? path : p))]);
              switchRepo(path);
            }}
            folded={folded} onFold={value => {
              setFolded(value);
              if (!projectDirectory) sessionView.current.folded = value;
            }}
            navigate={kind => pushDrill({kind})}
            onCommit={(repo,hash) => pushDrill({kind:'commit',repo,hash})}
            onRead={(repo,entries,index) => pushDrill({kind:'diff',repo,entries,index})} />
        </div>}
      </div>

      <DirPicker className="tool-directory"
        open={open && pickOpen}
        seedCwd={seedCwd}
        projectRoot={projectDirectory?.path ?? null}
        pane={pane ?? null}
        hint={t('git.pickerHint')}
        onPick={onPick}
        onClose={() => setPickOpen(false)}
      />
    </>
  );
}
