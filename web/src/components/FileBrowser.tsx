import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { fetchDir, uploadFile, createDir, UploadAbort } from '../api.js';
import { startUpload, updateUpload, finishUpload, useUploadJob } from '../uploadJob.js';
import { useFileDownload } from '../hooks/useFileDownload.js';
import { useFileCopy } from '../hooks/useFileCopy.js';
import { useToast } from '../overlays/Toast.js';
import { UPLOAD_ACCEPT, splitUploadable, uploadedPath, uploadOutcomeUnknown } from '../uploadTypes.js';
import { codeLanguage } from '../codeLanguage.js';
import { joinPath } from '../docPath.js';
import { isImeKey } from '../keyboardEvent.js';
import { formatBytes, formatRelativeTime } from '../format.js';
import { getBrowserSort, setBrowserSort, getBrowserCollapseHidden, setBrowserCollapseHidden, type SortMode } from '../storage.js';
import { FolderIcon, FileIcon, FileTextIcon, ImageIcon, ArrowUpIcon, DownloadIcon, LocateIcon, FolderPlusIcon, UploadIcon, CopyIcon, MoreHorizontalIcon, ChevronDownIcon } from './icons.jsx';
import ActionSheet from './ActionSheet.jsx';
import Dropdown from './Dropdown.jsx';
import type { ActionSheetItem } from './ActionSheet.jsx';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';

// A very full directory (thousands of files) is both slow to render every row and hard to scan.
// We render at most this many rows; when more match, a hint nudges the user to type into the path
// box (which live-filters the trailing fragment) to narrow down.
const MAX_ROWS = 300;

type DirectoryEntryType = 'dir' | 'doc' | 'image' | 'file';

interface DirectoryEntry {
  name: string;
  type: DirectoryEntryType;
  size?: number;
  mtimeMs?: number;
}

// Entries the "收起隐藏项" switch tucks away: dotfiles (`.git`, `.DS_Store`, `.env`) and the one heavy
// generated dir that is never dot-prefixed. Only well-known noise — a name like `dist` or `build` is
// often something the user actually wants to open. Default is OFF, so a folder lists as it is.
export const isHiddenEntry = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

export interface DirectoryListing {
  path: string;
  home: string;
  roots?: string[];
  parent: string | null;
  entries: DirectoryEntry[];
}

interface LoadOptions {
  sync?: boolean;
  notify?: boolean;
  fallbackHome?: boolean;
}

export interface FileBrowserProps {
  path?: string | null;
  projectRoot?: string | null;
  onNavigate?: (path: string) => void;
  onNavigateStart?: () => void;
  onListing?: (listing: DirectoryListing) => void;
  onOpenDoc: (path: string) => void;
  onJumpToCwd?: (() => void | Promise<void>) | null;
  pendingFile?: File | null;
  onPendingConsumed?: () => void;
  pickMode?: boolean;
  allowMkdir?: boolean;
  onPick?: (dir: string) => void | Promise<void>;
  pickDisabled?: boolean;
  refreshKey?: number;
  overlayActive?: boolean;
}

export function PendingFileBanner({ file, onCancel, onUpload, canUpload, uploading }: {
  file: File; onCancel: (() => void) | undefined;
  onUpload?: () => void; canUpload?: boolean; uploading?: boolean;
}) {
  // Switching tabs can remount the directory while its transfer still owns the global Cancel button.
  const busy = useUploadJob().active || uploading;
  return <div className="browse-pending">
    <span className="browse-pending-text">
      {onUpload ? t('filebrowser.uploadPendingTo', { name: file.name }) : file.name}
      {onUpload && !canUpload && <em className="browse-pending-hint">{t('filebrowser.enterSubdirFirst')}</em>}
    </span>
    {onUpload && <button type="button" className="browse-pending-btn" disabled={!canUpload || busy}
      onClick={onUpload}>{t('filebrowser.upload')}</button>}
    {onCancel && <button type="button" className="fontbtn" disabled={busy} onClick={onCancel}>{t('common.cancel')}</button>}
  </div>;
}

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
);

const isEntryType = (value: unknown): value is DirectoryEntryType => (
  value === 'dir' || value === 'doc' || value === 'image' || value === 'file'
);

export function parseDirectoryListing(value: unknown): DirectoryListing {
  const listing = recordOf(value);
  if (!listing
    || typeof listing.path !== 'string'
    || typeof listing.home !== 'string'
    || !(listing.parent === null || typeof listing.parent === 'string')
    || !Array.isArray(listing.entries)
    || !(listing.roots === undefined
      || (Array.isArray(listing.roots) && listing.roots.every((root) => typeof root === 'string')))) {
    throw new Error('Directory API returned an invalid listing');
  }
  const entries = listing.entries.map((value): DirectoryEntry => {
    const entry = recordOf(value);
    if (!entry
      || typeof entry.name !== 'string'
      || !isEntryType(entry.type)
      || !(entry.size === undefined || (typeof entry.size === 'number' && Number.isFinite(entry.size)))
      || !(entry.mtimeMs === undefined || (typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs)))) {
      throw new Error('Directory API returned an invalid entry');
    }
    return {
      name: entry.name,
      type: entry.type,
      ...(typeof entry.size === 'number' ? { size: entry.size } : {}),
      ...(typeof entry.mtimeMs === 'number' ? { mtimeMs: entry.mtimeMs } : {}),
    };
  });
  return {
    path: listing.path,
    home: listing.home,
    ...(Array.isArray(listing.roots) ? { roots: listing.roots as string[] } : {}),
    parent: listing.parent,
    entries,
  };
}

// Split a typed path into its directory part (everything up to & including the last '/') and the
// trailing fragment the user is filtering by. "/a/b/c" → { dir:"/a/b/", frag:"c" };
// "/a/b/" → { dir:"/a/b/", frag:"" }; "foo" → { dir:"", frag:"foo" }.
export function splitPath(input: string): { dir: string; frag: string } {
  const i = input.lastIndexOf('/');
  if (i < 0) return { dir: '', frag: input };
  return { dir: input.slice(0, i + 1), frag: input.slice(i + 1) };
}

const stripSlash = (path: string): string => path.replace(/\/+$/, '') || '/';

// abs (under `root`) → root-relative; the root itself → ''.
const toRel = (abs: string, root: string | null | undefined): string => (
  abs === root ? '' : root && abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : abs
);

// The allowed root (home or an extra root like /tmp) that contains `abs` — longest match wins.
// Falls back to `home` when nothing matches (or no roots were reported by an older server).
const rootOf = (
  abs: string | null | undefined,
  roots: readonly string[] | null | undefined,
  home: string | null | undefined,
): string | null => {
  let best: string | null = null;
  for (const root of roots || []) {
    if ((abs === root || abs?.startsWith(`${root}/`)) && (!best || root.length > best.length)) best = root;
  }
  return best || home || null;
};

// Row order. Directories always come first in every mode — that is the file-browser convention and it
// keeps navigation stable, so a "descending" choice reverses the order WITHIN each group rather than
// moving folders to the bottom. Ties fall back to the name, which is what orders the directories in
// the time and size modes (they have neither a timestamp we show nor a size). `default` leaves the
// listing exactly as the API returned it.
const byName = (a: DirectoryEntry, b: DirectoryEntry): number => a.name.localeCompare(b.name);

// Entries whose stat failed mid-list have no timestamp; they go last either way rather than passing
// for 1970 in one direction.
const byTime = (direction: 1 | -1) => (a: DirectoryEntry, b: DirectoryEntry): number => {
  const x = a.mtimeMs;
  const y = b.mtimeMs;
  if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
  return (x - y) * direction;
};

const SORT_MODES: Record<Exclude<SortMode, 'default'>, (a: DirectoryEntry, b: DirectoryEntry) => number> = {
  'name-asc': byName,
  'name-desc': (a, b) => byName(b, a),
  'mtime-desc': byTime(-1), // newest first
  'mtime-asc': byTime(1),
  // Directory entries carry no size; they tie at 0 and the name tiebreak orders them.
  'size-desc': (a, b) => (b.size ?? 0) - (a.size ?? 0) || byName(a, b),
  'size-asc': (a, b) => (a.size ?? 0) - (b.size ?? 0) || byName(a, b),
};

export const sortEntries = (list: readonly DirectoryEntry[], mode: SortMode): DirectoryEntry[] => {
  if (mode === 'default') return [...list];
  const within = SORT_MODES[mode];
  return [...list].sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || within(a, b));
};

// The sort control's copy. The chip shows the short form and must fit one width for all seven modes,
// so these stay within four glyphs (an arrow included) — the sheet it opens carries the same labels
// under a "排序" title, where the context is enough.
const SORT_ORDER: readonly SortMode[] = ['default', 'name-asc', 'name-desc', 'mtime-desc', 'mtime-asc', 'size-desc', 'size-asc'];
const SORT_LABEL: Record<SortMode, string> = {
  'default': 'filebrowser.sortDefault',
  'name-asc': 'filebrowser.sortNameAsc',
  'name-desc': 'filebrowser.sortNameDesc',
  'mtime-desc': 'filebrowser.sortTimeDesc',
  'mtime-asc': 'filebrowser.sortTimeAsc',
  'size-desc': 'filebrowser.sortSizeDesc',
  'size-asc': 'filebrowser.sortSizeAsc',
};

// The path browser. CONTROLLED on the current directory: `path` is the dir to show (null → $HOME),
// and `onNavigate(absPath)` reports every directory change up to the parent, which persists it. That
// persistence is what lets the user open a file (which swaps in a doc tab) and come back to the SAME
// directory — on remount we reload `path` instead of resetting to $HOME.
//
// The server only ever serves paths under $HOME, so the box holds a HOME-RELATIVE path behind a
// fixed `~/` prefix rendered outside the input — the home part can't be edited or deleted away.
// Two-way bound within a directory: tapping a folder rewrites the path box; typing in the box
// refetches the named dir (debounced) and live-filters its entries by the trailing fragment. Tapping
// a file (or Enter on a doc path) opens it via onOpenDoc — always an absolute path.
export default function FileBrowser({
  path,
  projectRoot = null,
  onNavigate,
  onNavigateStart,
  onListing,
  onOpenDoc,
  onJumpToCwd,
  pendingFile,
  onPendingConsumed,
  pickMode = false,
  allowMkdir = !pickMode,
  onPick,
  pickDisabled = false,
  refreshKey = 0,
  overlayActive = true,
}: FileBrowserProps) {
  const [input, setInput] = useState('');   // the path text box — relative to the current root
  const [dir, setDir] = useState<DirectoryListing | null>(null); // loaded { path, parent, entries }
  const [sort, setSort] = useState<SortMode>(getBrowserSort); // row order (persisted): see SortMode
  const [collapseHidden, setCollapseHidden] = useState<boolean>(getBrowserCollapseHidden); // see isHiddenEntry: off by default
  useEffect(() => {
    if (dir && overlayActive) onListing?.(dir);
  }, [dir, overlayActive, onListing, sort, collapseHidden]);
  const [, setClock] = useState(0); // bumped every minute so the relative "3 分钟前" columns stay true
  const [rootMenuOpen, setRootMenuOpen] = useState(false); // the root-prefix dropdown (~ / tmp / TMPDIR)
  const [err, setErr] = useState('');
  const scope = overlayActive ? dir?.path ?? null : null;
  const fileCopy = useFileCopy(scope);
  const { pending: progress, start } = useFileDownload(scope);
  const toast = useToast();
  const pendingRef = useRef(pendingFile);
  pendingRef.current = pendingFile;
  const [menuFor, setMenuFor] = useState<{ name: string; type: DirectoryEntryType } | null>(null); // row awaiting its ⋯ menu
  const [uploadIssue, setUploadIssue] = useState<{ message: string; retry: File[]; shared: boolean } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadedRef = useRef<string | false>(false); // real path of the dir currently loaded (false = none yet)
  const [inputRoot, setInputRoot] = useState<string | null>(null);
  const loadSequence = useRef(0);
  const refreshRef = useRef(refreshKey);    // last refreshKey acted on — a bump forces a re-fetch even if the path is unchanged
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setUploadIssue(null);
    setMenuFor(null);
    setRootMenuOpen(false);
    return () => { toast.dismiss(); };
  }, [scope, toast]);
  const rootDdRef = useRef<HTMLDivElement | null>(null); // root-prefix dropdown container (for outside-tap close)

  const clearTimer = (timer: { current: ReturnType<typeof setTimeout> | null }): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };

  const syncPath = (listing: DirectoryListing, keepFragment = false): void => {
    const base = rootOf(listing.path, listing.roots, listing.home);
    const rel = toRel(listing.path, base);
    setInputRoot(base);
    setInput(value => (rel ? `${rel}/` : '') + (keepFragment ? splitPath(value).frag : ''));
  };

  // Fetch a directory. sync=true (taps, ↑, restore) rewrites the box to the real path + trailing
  // slash; notify=true (user-driven navigation) reports the new real path so the parent persists it.
  const load = async (
    reqPath: string | null | undefined,
    { sync = false, notify = false, fallbackHome = false }: LoadOptions = {},
  ): Promise<void> => {
    if (notify) onNavigateStart?.();
    const sequence = ++loadSequence.current;
    setErr('');
    try {
      const d = parseDirectoryListing(await fetchDir(reqPath ?? undefined));
      if (sequence !== loadSequence.current) return;
      loadedRef.current = d.path;
      setDir(d);
      if (sync || notify) syncPath(d, !sync);
      if (notify) { onNavigate?.(d.path); setMkdirOpen(false); setMkdirName(''); } // leaving this dir → drop a half-typed new-folder row
    } catch {
      if (sequence !== loadSequence.current) return;
      if (fallbackHome && reqPath != null) { await load(null, { sync: true }); return; } // seeded dir gone → $HOME
      if (!sync && notify && dir) syncPath(dir);
      setErr(t('filebrowser.openDirFailed'));
    }
  };

  // Load on mount and whenever the persisted `path` changes from outside (restore on remount). Our
  // own navigations set loadedRef to the same value first, so this no-ops for them (no double fetch).
  useEffect(() => {
    // A refreshKey bump (panel reopened) forces a re-fetch even when `path` is unchanged — the sheet
    // stays mounted while minimized, so the guard below would otherwise keep the stale listing.
    if (!overlayActive) return;
    const forced = refreshKey !== refreshRef.current;
    refreshRef.current = refreshKey;
    if (path === loadedRef.current && !forced) return;
    // sync (rewrite the box) but NOT notify: prop-driven loads (restore-on-remount, open-seed,
    // jump-to-cwd) must not report back — a notify here would let the initial null→$HOME load clobber
    // a just-seeded cwd via onNavigate, and persist $HOME over the window's real remembered dir.
    // Persistence happens only on USER navigation (enter/up/onType already pass notify:true).
    load(path, { sync: true, fallbackHome: pickMode });
  }, [path, refreshKey, overlayActive]);
  useEffect(() => () => { ++loadSequence.current; clearTimer(debounceRef); }, []);
  // A relative timestamp only stays honest if something re-renders: the sheet stays mounted while
  // minimized, so without this a row opened at 09:00 still says "刚刚" at 09:30. Once a minute is
  // plenty for minute-granularity text.
  useEffect(() => {
    const timer = setInterval(() => setClock((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  // Close the root dropdown when a tap lands outside it (capture phase, like Dropdown.jsx).
  useEffect(() => {
    if (!rootMenuOpen) return undefined;
    const onDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !rootDdRef.current?.contains(event.target)) setRootMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [rootMenuOpen]);
  useBackButton(overlayActive && rootMenuOpen, () => setRootMenuOpen(false));
  useBackButton(overlayActive && !!menuFor, () => setMenuFor(null));
  useBackButton(overlayActive && mkdirOpen, () => { setMkdirOpen(false); setMkdirName(''); });

  const onType = (val: string): void => {
    onNavigateStart?.();
    const home = dir?.home;
    if (!home) { setInput(val); return; }
    const roots = dir?.roots || [home];
    let v = val;
    if (v === '~' || v.startsWith('~/')) v = home + v.slice(1); // ~ → home absolute, folded below
    // The box is relative to a "base" root: the root an absolute path lives under (so pasting an
    // absolute path jumps roots), else the currently-shown root. Then v is made relative to it.
    let base = inputRoot ?? home;
    if (v.startsWith('/')) {
      // macOS reports real roots under /private. Keep the pasted alias until
      // the server resolves it, including when Enter beats the directory read.
      const tempRoot = /^\/(?:tmp|var\/folders)(?:\/|$)/.test(v) ? rootOf('/private' + v, roots, null) : null;
      base = rootOf(v, roots, null) || tempRoot?.slice('/private'.length) || home;
      v = v === base ? '' : v.startsWith(`${base}/`) ? v.slice(base.length + 1) : v.replace(/^\/+/, '');
    }
    setInputRoot(base);
    setInput(v);
    setErr('');
    const target = stripSlash(`${base}/${splitPath(v).dir}`); // '' dir part → the base root itself
    clearTimer(debounceRef);
    ++loadSequence.current;
    if (target === loadedRef.current) return; // same dir → pure client-side filter
    debounceRef.current = setTimeout(() => {
      if (target !== loadedRef.current) load(target, { notify: true });
    }, 250);
  };

  const open = (name: string): void => { if (dir) onOpenDoc(joinPath(dir.path, name)); };
  const enter = (name: string): void => { if (dir) void load(joinPath(dir.path, name), { sync: true, notify: true }); };
  const up = (): void => { if (dir?.parent) void load(dir.parent, { sync: true, notify: true }); };
  const locate = projectRoot ? () => {
    clearTimer(debounceRef);
    void load(projectRoot, { sync: true, notify: true });
  } : onJumpToCwd;
  const submitMkdir = async (): Promise<void> => {
    const nm = mkdirName.trim();
    if (!nm || !dir || switchingRoot) return;
    setErr('');
    try {
      await createDir(dir.path, nm);
      await load(dir.path, {}); // refresh listing so the new folder shows
      setMkdirOpen(false); setMkdirName('');
    } catch { setErr(t('filebrowser.mkdirFailed')); }
  };
  // The per-row ⋯ menu: every entry can copy its path, and everything but a directory can download.
  // The sheet closes first so the transfer's progress bar isn't hidden behind it.
  const rowActions = (entry: { name: string; type: DirectoryEntryType }): ActionSheetItem[] => [
    {
      key: 'copy',
      label: t('filebrowser.copyAbsPath'),
      icon: <CopyIcon />,
      onClick: () => { setMenuFor(null); if (dir) void fileCopy.copy(joinPath(dir.path, entry.name)); },
    },
    ...(entry.type === 'dir' ? [] : [{
      key: 'download',
      label: t('filebrowser.download'),
      icon: <DownloadIcon />,
      disabled: !!progress,
      confirm: true,
      confirmLabel: t('filebrowser.downloadConfirm', { name: entry.name }),
      onClick: () => { setMenuFor(null); if (dir) void start(joinPath(dir.path, entry.name), entry.name); },
    }]),
  ];
  // The allowed roots the server reported (home + any extra roots like /tmp, $TMPDIR), and which one
  // the loaded dir currently sits in. Older servers omit `roots` → just home.
  const home = dir?.home;
  const roots = dir?.roots || (home ? [home] : []);
  const listedRoot = rootOf(dir?.path, roots, home);
  const curRoot = inputRoot ?? listedRoot;
  const switchingRoot = curRoot !== listedRoot;
  // Friendly label for the root prefix: home → ~, the system temp dir → tmp, $TMPDIR → TMPDIR, else basename.
  const rootLabel = (root: string | null): string => (
    root === home ? '~'
      : !root ? '/'
        : /\/tmp$/.test(root) ? 'tmp'
          : root.includes('/var/folders/') ? 'TMPDIR'
            : (root.split('/').filter(Boolean).pop() || '/')
  );
  const goRoot = (root: string): void => {
    setRootMenuOpen(false);
    if (root === curRoot) return;
    clearTimer(debounceRef);
    void load(root, { sync: true, notify: true });
  };

  // Upload is allowed into a non-hidden directory below an allowed root — but never the $HOME root
  // itself (don't litter the home dir); an extra root like /tmp IS uploadable directly. Mirrors the
  // server's resolveUploadDir so the button's disabled state matches. Hidden = a segment (relative
  // to the current root) starting with '.'.
  const relHasDot = (abs: string | null | undefined, root: string | null | undefined): boolean => {
    if (!abs || !root || abs === root) return false;
    const rel = abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : abs;
    return rel.split('/').some((segment) => segment.startsWith('.'));
  };
  const canUpload = !switchingRoot && !!dir && dir.path !== home && !relHasDot(dir.path, curRoot);
  // Upload one or more files into the current dir, sequentially (the server takes one file per
  // request). Accepts a single File or an array; only confirmed success consumes a share.
  // With multiple files the progress label carries a (n/total) counter and a partial failure lists
  // the offenders; a single file keeps its specific server error (e.g. 文件过大).
  const doUpload = async (files: File | readonly File[] | FileList): Promise<boolean> => {
    setUploadIssue(null);
    const { allowed: list, rejected } = splitUploadable(files);
    if (!list.length) {
      if (rejected.length) {
        const message = t('filebrowser.uploadRejected', { names: rejected.join(t('common.listSeparator')) });
        if (files === pendingFile) setUploadIssue({ message, retry: [], shared: true });
        else setErr(message);
      }
      return false;
    }
    if (!dir) return false;
    const firstFile = list[0];
    if (!firstFile) return false;
    const total = list.length;
    const failed: { file: File; reason: string }[] = [];
    // Active-transfer progress + Cancel live in the app-wide <UploadOverlay/> (uploadJob store); one
    // AbortController for the batch so Cancel aborts the in-flight file and breaks the loop. Download
    // keeps its own inline `progress` bar — only uploads move to the overlay.
    const ac = new AbortController();
    if (!startUpload(ac, t('filebrowser.uploading', { name: firstFile.name, tag: total > 1 ? t('common.batchProgress', { done: 1, total }) : '' }))) {
      toast.warning(t('upload.busy'));
      return false;
    }
    const listing = loadSequence.current;
    let completed = 0;
    let cancelled = false;
    const unconfirmed: string[] = [];
    toast.dismiss();
    setUploading(true);
    setErr('');
    try {
      for (let i = 0; i < total; i++) {
        if (ac.signal.aborted) break;
        const file = list[i];
        if (!file) continue;
        const tag = total > 1 ? t('common.batchProgress', { done: i + 1, total }) : '';
        updateUpload({ label: t('filebrowser.uploading', { name: file.name, tag }), phase: 'sending', pct: 0 });
        try {
          const result = await uploadFile(dir.path, file, (pct, phase) => updateUpload({ pct, phase }), false, { signal: ac.signal });
          if (uploadedPath(result)) completed++;
          else unconfirmed.push(file.name);
        } catch (e) {
          if (e instanceof UploadAbort) { cancelled = true; break; }      // canceled → stop, keep already-uploaded files
          // Keep the specific reason (too large / bad type / …) so the error explains why, not just "failed".
          if (uploadOutcomeUnknown(e)) { unconfirmed.push(file.name); continue; }
          failed.push({ file, reason: e instanceof Error && e.message ? e.message : t('filebrowser.uploadFailed') });
        }
      }
    } finally {
      finishUpload();
    }
    const success = completed === total && !rejected.length && !cancelled && !ac.signal.aborted;
    // Consume a confirmed share immediately. Waiting for a listing refresh would let a
    // remounted directory offer the same file again after the transfer lock was released.
    const refresh = listing === loadSequence.current ? load(dir.path, {}) : null;
    if (refresh && !(success && files === pendingFile)) {
      await refresh;
      if (listing + 1 === loadSequence.current && !cancelled && !ac.signal.aborted) {
        const parts = failed.map(({ file, reason }) => t('common.nameWithReason', { name: file.name, reason }));
        if (rejected.length) parts.push(t('filebrowser.uploadRejected', { names: rejected.join(t('common.listSeparator')) }));
        const count = failed.length + rejected.length;
        if (count && total + rejected.length > 1) parts.unshift(t('doc.uploadSummary', { done: completed, failed: count }));
        if (unconfirmed.length) {
          if (total + rejected.length === 1) toast.warning(t('doc.uploadUnconfirmed'));
          else parts.push(t('common.nameWithReason', {
            name: unconfirmed.join(t('common.listSeparator')), reason: t('doc.uploadUnconfirmed'),
          }));
        }
        if (parts.length) setUploadIssue({
          message: parts.join(t('common.messageSeparator')),
          // Shared files retain their own upload entry. Never resubmit confirmed or unknown writes.
          shared: files === pendingFile, retry: files === pendingFile ? [] : failed.map(item => item.file),
        });
      }
    }
    setUploading(false);
    return success;
  };
  // A file shared in via the system share sheet (Web Share Target) → upload it to the CURRENT dir,
  // then clear it. Only clears on success, so a failure leaves it for a retry elsewhere.
  const uploadPending = async (): Promise<void> => {
    if (pendingFile && await doUpload(pendingFile) && pendingRef.current === pendingFile) onPendingConsumed?.();
  };

  // An absolute paste can switch roots before the debounced directory listing arrives.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (pickMode || event.key !== 'Enter' || isImeKey(event.nativeEvent)) return;
    const base = inputRoot;
    if (!dir || !base) return;
    const { dir: parent, frag } = splitPath(input);
    if (!frag || frag === '.' || frag === '..') return;
    const directory = joinPath(base, parent);
    const entry = directory === dir.path ? dir.entries.find(e => e.name === frag) : undefined;
    if (entry?.type === 'dir' || (!entry && !frag.includes('.') && !codeLanguage(frag))) return;
    onOpenDoc(joinPath(directory, frag));
  };

  const all = switchingRoot ? [] : dir?.entries || [];
  const visible = collapseHidden ? all.filter((e) => !isHiddenEntry(e.name)) : all;
  const frag = splitPath(input).frag.toLowerCase();
  const matched = visible.filter(
    (e) => (!pickMode || e.type === 'dir') && (!frag || e.name.toLowerCase().includes(frag)));
  // Sort BEFORE capping: with up to MAX_ROWS rows rendered, capping the server's order would hide the
  // very entries the chosen order puts first.
  const sorted = sortEntries(matched, sort);
  const entries = sorted.length > MAX_ROWS ? sorted.slice(0, MAX_ROWS) : sorted;
  const overflow = sorted.length - entries.length; // >0 when the listing was capped
  // Three different nothings: an empty directory, everything filtered as noise, nothing matching the
  // typed fragment. Saying "没有匹配" for an empty folder is what the old listing did.
  const emptyText = all.length === 0 ? t('filebrowser.emptyDir')
    : visible.length === 0 ? t('filebrowser.onlyHidden')
      : t('filebrowser.noMatches');

  const pickSort = (mode: SortMode): void => {
    setSort(mode);
    setBrowserSort(mode);
  };
  const toggleCollapseHidden = (): void => {
    const next = !collapseHidden;
    setCollapseHidden(next);
    setBrowserCollapseHidden(next);
  };

  return (
    <div className="browse-view">
      <div className="browse-bar">
        {locate && (
          <button type="button" className="browse-cwd" onClick={locate}
            aria-label={t(projectRoot ? 'filebrowser.projectDir' : 'filebrowser.sessionDir')}
            title={t(projectRoot ? 'filebrowser.projectDir' : 'filebrowser.jumpToSessionDir')}>
            <LocateIcon />
          </button>
        )}
        <button className="browse-up" aria-label={t('filebrowser.parentDir')} disabled={!dir?.parent || switchingRoot} onClick={up}>
          <ArrowUpIcon />
        </button>
        <div className="browse-path">
          {/* The fixed root prefix. With extra roots (e.g. /tmp) it's a dropdown to switch root; the
              home "~" can't be typed away either way. The box always holds a path RELATIVE to it. */}
          {roots.length > 1 ? (
            <div className="dd browse-root-dd" ref={rootDdRef}>
              <button
                type="button" className="browse-root" aria-haspopup="listbox" aria-expanded={rootMenuOpen}
                aria-label={t('filebrowser.rootSelect')} onClick={() => setRootMenuOpen((o) => !o)}
              >
                <span>{rootLabel(curRoot)}/</span>
                <span className={`dd-caret${rootMenuOpen ? ' open' : ''}`}><ChevronDownIcon /></span>
              </button>
              {rootMenuOpen && (
                <div className="dd-menu" role="listbox">
                  {roots.map((r) => (
                    <button
                      key={r} type="button" role="option" aria-selected={r === curRoot} title={r}
                      className={`dd-option${r === curRoot ? ' is-selected' : ''}`} onClick={() => goRoot(r)}
                    >
                      <span className="dd-option-label">{rootLabel(r)}/</span>
                      {r === curRoot && <span className="dd-check" aria-hidden="true">✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <span className="browse-home" aria-hidden="true">~/</span>
          )}
          <input
            className="browse-input" value={input} placeholder={t('filebrowser.pathPlaceholder')}
            autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => onType(e.target.value)} onKeyDown={onKeyDown}
          />
        </div>
        {allowMkdir && (
          <button
            className="browse-mkdir" aria-label={t('filebrowser.newFolder')} title={t('filebrowser.newFolder')}
            disabled={!dir || switchingRoot}
            onClick={() => { onNavigateStart?.(); setMkdirOpen((v) => !v); setMkdirName(''); }}
          >
            <FolderPlusIcon />
          </button>
        )}
        {!pickMode && (
          <button
            className="browse-upload"
            aria-label={t('filebrowser.uploadFile')}
            title={canUpload ? t('filebrowser.uploadToCurrentDir') : t('filebrowser.enterSubdirToUpload')}
            disabled={!canUpload || uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon />
          </button>
        )}
        {/* Off-screen (NOT hidden/display:none) so a programmatic .click() reliably opens the native
            file picker on iOS Safari — see .browse-file-input in styles.css. */}
        {!pickMode && (
          <input
            ref={fileInputRef}
            className="browse-file-input"
            type="file"
            multiple
            accept={UPLOAD_ACCEPT}
            onChange={(e) => { doUpload(Array.from(e.target.files || [])); e.target.value = ''; }}
          />
        )}
      </div>
      {mkdirOpen && (
        <div className="browse-newfolder">
          <input
            className="browse-newfolder-input" autoFocus value={mkdirName}
            placeholder={t('filebrowser.folderNamePlaceholder')} autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e.nativeEvent)) void submitMkdir(); }}
          />
          <button className="browse-newfolder-ok" disabled={switchingRoot} onClick={submitMkdir}>{t('filebrowser.createBtn')}</button>
          <button className="browse-newfolder-x" aria-label={t('common.cancel')} onClick={() => { setMkdirOpen(false); setMkdirName(''); }}>✕</button>
        </div>
      )}
      {!pickMode && pendingFile && <PendingFileBanner file={pendingFile} canUpload={canUpload} uploading={uploading}
        onUpload={uploadPending} onCancel={onPendingConsumed && (() => {
          if (uploadIssue?.shared) setUploadIssue(null);
          onPendingConsumed();
        })} />}
      {err && <div className="bind-error browse-err">{err}</div>}
      {uploadIssue && <div className="bind-error browse-err" role="alert">
        {uploadIssue.message}
        {!!uploadIssue.retry.length && <button className="fontbtn" disabled={!canUpload || uploading}
          onClick={() => void doUpload(uploadIssue.retry)}>{t('common.retry')}</button>}
      </div>}
      {fileCopy.fallback}
      {!pickMode && progress && (
        <div className="browse-progress">
          <span className="browse-progress-label">{t('filebrowser.downloading', { name: progress.name })} {progress.percent === null ? '…' : progress.percent + '%'}</span>
          <button type="button" className="fontbtn" onClick={() => progress.controller.abort()}>{t('common.cancel')}</button>
          <span className="browse-progress-track">
            <span className="browse-progress-fill" style={{ width: `${progress.percent ?? 0}%` }} />
          </span>
        </div>
      )}
      {/* List bar: how much is here (and, when a listing is capped, how much of it you are seeing),
          then the controls at the right end. The sort control comes first and sizes to its label; the
          collapse switch, whose label never changes, anchors the right edge. */}
      {all.length > 0 && (
        <div className="browse-listbar">
          <span className="browse-count">
            {overflow > 0
              ? t('filebrowser.tooMany', { shown: entries.length, total: sorted.length })
              : t('filebrowser.itemCount', { count: sorted.length })}
          </span>
          <span className="browse-actions">
            {visible.length > 1 && (
              /* A dropdown, not a chip that toggles: there are seven states, so the trigger shows the
                 current one and the menu is where you change it (same chrome as the root selector). */
              <span className="browse-sort">
                <Dropdown
                  value={sort}
                  ariaLabel={t('filebrowser.sort')}
                  onChange={(value) => pickSort(value as SortMode)}
                  options={SORT_ORDER.map((mode) => ({ value: mode, label: t(SORT_LABEL[mode]) }))}
                />
              </span>
            )}
            <button className="browse-chip" aria-pressed={collapseHidden} onClick={toggleCollapseHidden}>
              {t('filebrowser.collapseHidden')}
            </button>
          </span>
        </div>
      )}
      <div className="browse-list" aria-busy={(!dir || switchingRoot) && !err}>
        {(!dir || switchingRoot) && !err && (
          <div className="browse-skeleton" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map((i) => <span key={i} className="browse-skeleton-row" />)}
          </div>
        )}
        {dir && !switchingRoot && entries.length === 0 && !err && <div className="browse-empty">{emptyText}</div>}
        {entries.map((e) => {
          const time = formatRelativeTime(e.mtimeMs);
          const size = e.type === 'dir' ? '' : formatBytes(e.size, '');
          return (
            <div key={e.name} className="browse-entry-row">
              <button
                className="browse-entry"
                onClick={() => e.type === 'dir' ? enter(e.name) : open(e.name)}
              >
                <span className="browse-entry-icon">{e.type === 'dir' ? <FolderIcon /> : e.type === 'image' ? <ImageIcon />
                  : e.type === 'doc' || codeLanguage(e.name) ? <FileTextIcon /> : <FileIcon />}</span>
                <span className="browse-entry-name">{e.name}</span>
                {(time || size) && (
                  <span className="browse-entry-meta">
                    {size && <span className="browse-entry-size">{size}</span>}
                    {time && <span className="browse-entry-time">{time}</span>}
                  </span>
                )}
              </button>
              {/* One ⋯ per row, whatever the kind: it keeps the row's right edge identical for a
                  directory and a file (so the time/size columns line up) and holds the actions that
                  differ by kind — copy path for anything, download as well for a file. */}
              {!pickMode && (
                <button
                  className="browse-more" aria-label={t('filebrowser.rowActions', { name: e.name })}
                  aria-haspopup="dialog" onClick={() => setMenuFor({ name: e.name, type: e.type })}
                >
                  <MoreHorizontalIcon />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {pickMode && dir && (
        <div className="browse-pick-bar">
          <button className="browse-pick-confirm" disabled={pickDisabled || switchingRoot}
            onClick={() => onPick?.(dir.path)}>
            {t('filebrowser.pickThisDir', { path: toRel(dir.path, dir.home) ? `~/${toRel(dir.path, dir.home)}` : '~' })}
          </button>
        </div>
      )}
      <ActionSheet
        open={!!menuFor}
        title={menuFor?.name ?? ''}
        actions={menuFor ? rowActions(menuFor) : []}
        onClose={() => setMenuFor(null)}
      />
    </div>
  );
}
