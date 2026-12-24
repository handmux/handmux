import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchDoc, gitDiff } from '../api.js';
import { ApiError } from '../apiErrors.js';
import { copyText } from '../clipboard.js';
import { parseGitDiff, type GitChange, type GitDiffResponse } from '../gitContracts.js';
import { SourceSizeNotice } from './SourceSizeNotice.js';
import { codeLanguage, MAX_HIGHLIGHT_CHARS, useCodeHighlighter } from '../codeHighlight.js';
import { numberHunk, pairDiffLines, parseDiff, type GitDiffHunk } from '../gitDiff.js';
import { gitWatch } from '../gitReview.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { useToolWide } from '../layout/toolWorkspace.js';
import { toolLabel } from './desktopToolLabels.js';
import { DOC_FONT_SIZES, getDiffFontIndex, setDiffFontIndex } from '../storage.js';
import { ReaderWrapButton, useReaderWrap } from './ReaderWrap.js';
import ActionSheet, { type ActionSheetAction } from './ActionSheet.js';
import { ListFilterIcon, SplitHIcon, CheckIcon, RefreshIcon, CopyIcon, ChevronRightIcon, FileTextIcon, MoreHorizontalIcon } from './icons.js';
import './GitReader.css';

const DocView = lazy(() => import('./DocView.js'));

export interface GitEntry extends GitChange {
  staged?: boolean;
  unstaged?: boolean;
  untracked?: boolean;
  commit?: string;
  base?: string;
  head?: string;
}

interface GitReaderProps {
  docked?: boolean;
  desktop?: boolean;
  visible?: boolean;
  repo: string;
  entries: GitEntry[];
  index: number;
  titleHost?: HTMLSpanElement | null;
  onChanged?: () => void;
  onIndex: (n: number) => void;
}

function useReviewPreference(key: string) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  return [value, (enabled: boolean) => {
    const next = enabled ? '1' : '0';
    setValue(next);
    try { localStorage.setItem(key, next); } catch { /* Session-only preference. */ }
  }] as const;
}

export function GitReader(props: GitReaderProps) {
  const entry = props.entries[props.index];
  const panel = useRef<HTMLDivElement>(null);
  const desktop = !!props.desktop;
  const wide = useToolWide(panel, desktop && props.visible !== false && !!entry, 700);
  const [list, setList] = useReviewPreference('hm.git.review.files');
  if (!entry) return <div className="git-empty">{t('git.reader.missing')}</div>;
  const canList = desktop && wide && props.entries.length > 1;
  const showList = canList && list !== '0';
  const listToggle = canList && <button type="button" className="doc-zoom-btn doc-zoom-icon git-review-toggle"
    title={toolLabel('files')} aria-label={toolLabel('files')} aria-expanded={showList}
    onClick={() => setList(!showList)}><ListFilterIcon /></button>;
  return <div className="git-review" ref={panel}>
    {showList && <ReviewFiles {...props} />}
    <div className="git-review-page">
      {/* Only the snapshot remounts when selecting a different file. */}
      <DiffPage key={JSON.stringify([props.repo, props.index, entry])} {...props} entry={entry} listToggle={listToggle} />
    </div>
  </div>;
}

function ReviewFiles({entries, index, onIndex}: GitReaderProps) {
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { active.current?.scrollIntoView?.({block:'nearest'}); }, [index]);
  return <nav className="git-review-files" aria-label={toolLabel('files')}>
    {entries.map((file, i) => {
      const status = file.unstaged ? file.y : file.x.trim() || file.y;
      const scope = file.staged ? t('git.staged') : file.unstaged ? t('git.unstaged') : '';
      const slash = file.path.lastIndexOf('/');
      return <button type="button" key={i} ref={i === index ? active : null}
        title={file.path} aria-current={i === index ? 'true' : undefined} onClick={() => onIndex(i)}>
        <span className={'git-badge git-badge-' + (status === '?' ? 'q' : status.toLowerCase())}>{status}</span>
        <span><strong>{file.path.slice(slash+1)}</strong>
          <small>{[file.path.slice(0, slash+1), scope].filter(Boolean).join(' · ')}</small>
        </span>
      </button>;
    })}
  </nav>;
}

type Snapshot = GitDiffResponse & { hunks: GitDiffHunk[] };
type ReviewLine = ReturnType<typeof numberHunk>[number];

// Prefer the same location. If insertions moved a unique line, follow it;
// ambiguous matches should never offer a misleading copy position.
function relocate(selected: ReviewLine | null, hunks: GitDiffHunk[], limit: number) {
  if (!selected) return null;
  let candidate: ReviewLine | null = null;
  let matches = 0;
  let index = 0;
  for (const hunk of hunks) {
    for (const line of numberHunk(hunk)) {
      index++;
      if (line.type !== selected.type || line.text !== selected.text) continue;
      if ((line.after ?? line.before) === (selected.after ?? selected.before)) return index <= limit ? line : null;
      candidate = index <= limit ? line : null;
      matches++;
    }
  }
  return matches === 1 ? candidate : null;
}

function linePath(entry: GitEntry, line: ReviewLine | null) {
  return line?.after === null ? entry.oldPath ?? entry.path : entry.path;
}

function lineSuffix(line: ReviewLine) {
  return ':' + (line.after ?? line.before) + (line.after === null ? ' · ' + t('git.reader.old') : '');
}

function location(entry: GitEntry, line: ReviewLine) {
  return linePath(entry, line) + lineSuffix(line);
}

function DiffPage({ desktop = false, listToggle, docked = false, visible = true, repo, entry, entries, index, onIndex, onChanged, titleHost }: GitReaderProps & {entry: GitEntry; listToggle: React.ReactNode}) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const showMore = useCallback(() => setLimit(n => n + PAGE_SIZE), []);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [changed, setChanged] = useState(false);
  const [font, setFont] = useState(getDiffFontIndex);
  const [menu, setMenu] = useState(false);
  const [current, setCurrent] = useState(false);
  const [selected, select] = useState<ReviewLine | null>(null);
  const [copied, setCopied] = useState<string>();
  const [manual, setManual] = useState<string>();
  const content = useRef<HTMLDivElement>(null);
  const wordWrap = useReaderWrap(content);
  const canChoose = useToolWide(content, desktop && visible, 460);
  const autoSplit = useToolWide(content, desktop && visible, 700);
  const [preference, setSplit] = useReviewPreference('hm.git.review.split');
  const split = desktop && canChoose && (preference === null ? autoSplit : preference === '1');
  const anchor = useRef<number | null>(null);
  const latest = useRef({ onChanged, limit });
  latest.current = { onChanged, limit };
  // GitReader remounts this page for every different request. A parent re-render
  // with an equivalent entry must not replace a snapshot already being reviewed.
  const request = useRef(entry).current;
  useEffect(() => { if (!visible) setMenu(false); }, [visible]);
  useBackButton(visible && menu, () => setMenu(false));
  useBackButton(visible && !docked && current, () => setCurrent(false));
  useEffect(() => {
    if (!visible || !loading) return;
    let active = true;
    gitDiff(repo, request).then(parseGitDiff).then(out => {
      if (!active) return;
      const hunks = parseDiff(out.diff).flatMap(file => file.hunks);
      if (data) {
        const view = content.current;
        const row = view?.querySelector('.git-diff-line.selected')?.getBoundingClientRect();
        const bounds = view?.getBoundingClientRect();
        if (row && bounds && row.bottom > bounds.top && row.top < bounds.bottom) anchor.current = row.top;
        const displayed = latest.current.limit;
        select(line => relocate(line, hunks, displayed));
        setManual(undefined);
        setCopied(undefined);
        setChanged(false);
        latest.current.onChanged?.();
      }
      setData({ ...out, hunks });
      setLoading(false);
    }).catch(() => {
      if (active) { setFailed(true); setLoading(false); }
    });
    return () => { active = false; };
  }, [visible, repo, request, loading, data]);
  useLayoutEffect(() => {
    const view = content.current;
    const top = anchor.current;
    anchor.current = null;
    if (view && top !== null) {
      const row = view.querySelector('.git-diff-line.selected');
      if (row) view.scrollTop += row.getBoundingClientRect().top - top;
    }
  }, [data]);
  usePollingLoop({
    enabled: visible && !!data?.stamp && !entry.commit && !entry.head && !entry.base && !changed && !current,
    intervalMs: 15000,
    fetch: () => gitWatch(repo, entry.path),
    apply: stamp => { if (stamp !== data?.stamp) setChanged(true); },
    onError: error => {
      // Missing worktrees and replaced paths invalidate the snapshot. A
      // transient network failure says nothing about the state of the file.
      if (error instanceof ApiError && [400, 404, 409].includes(error.status)) setChanged(true);
    },
  });
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(id);
  }, [copied]);

  function retry() {
    setFailed(false);
    setLoading(true);
  }
  function zoom(delta: number) {
    setDiffFontIndex(font + delta);
    setFont(font + delta);
  }
  const pickLine = useCallback((line: ReviewLine, open: boolean) => {
    select(prev => !open && prev?.before === line.before && prev.after === line.after ? null : line);
    setCopied(undefined);
    setManual(undefined);
    if (open) setMenu(true);
  }, []);
  const canRead = data && entry.x !== 'D' && entry.y !== 'D'
    && !/^(?:new (?:file )?mode 120000|index \S+ 120000)$/m.test(data.diff)
    && data.kind !== 'binary' && data.kind !== 'link' && data.kind !== 'missing';
  const copy = (key: string, label: string, text: string): ActionSheetAction => ({
    key, label: copied === key ? t('common.copied') : label,
    icon: copied === key ? <CheckIcon /> : <CopyIcon />, disabled: !text,
    onClick: async () => {
      setManual(undefined);
      if (await copyText(text)) setCopied(key);
      else { setManual(text); setMenu(true); }
    },
  });
  const titlePath = linePath(entry, selected);
  const position = selected && copy('position', t('git.reader.position'), location(entry, selected));
  const openFile = () => { setMenu(false); setCurrent(true); };
  const actions: ActionSheetAction[] = [];
  if (position && selected) actions.push(position, copy('code', t('git.reader.code'), selected.text));
  actions.push(copy('path', t('doc.copyPath'), titlePath));
  if (canRead) actions.push({ key: 'open', label: t('git.reader.open'), icon: <FileTextIcon />, onClick: openFile });
  const partial = entry.x.trim() && entry.y.trim() && !entry.untracked && (entry.staged || entry.unstaged);

  return <>
    {/* Keep the line and its copy action tied to the same selection, including after refresh. */}
    {titleHost && createPortal(<>
      <span className="git-title-text" title={titlePath}>{titlePath.split('/').pop()}</span>
      {selected && <span className="git-reader-line">{lineSuffix(selected)}</span>}
      {partial && <span className="git-reader-side">{t(entry.staged ? 'git.staged' : 'git.unstaged')}</span>}
    </>, titleHost)}
    <div className="doc-toolbar git-reader-toolbar" role="group" aria-label={t('git.diff')}>
      {listToggle}
      {entries.length > 1 && <>
        <button className="doc-zoom-btn doc-zoom-icon git-reader-prev" disabled={index === 0}
          aria-label={t('git.reader.prev')} onClick={() => onIndex(index - 1)}><ChevronRightIcon /></button>
        <span className="git-reader-count">{index + 1}/{entries.length}</span>
        <button className="doc-zoom-btn doc-zoom-icon" disabled={index === entries.length - 1}
          aria-label={t('git.reader.next')} onClick={() => onIndex(index + 1)}><ChevronRightIcon /></button>
      </>}
      <div className="doc-fonts">
        <button className="doc-zoom-btn" aria-label={t('git.fontSmaller')} disabled={font === 0} onClick={() => zoom(-1)}>A−</button>
        <button className="doc-zoom-btn" aria-label={t('git.fontLarger')} disabled={font >= DOC_FONT_SIZES.length - 1}
          onClick={() => zoom(1)}>A+</button>
      </div>
      {desktop && canChoose && <button type="button" className="doc-zoom-btn doc-zoom-icon git-review-mode"
        title={toolLabel('split')} aria-label={toolLabel('split')} aria-pressed={split}
        onClick={() => setSplit(!split)}><SplitHIcon /></button>}
      <ReaderWrapButton enabled={wordWrap} />
      {position ? <button className="doc-zoom-btn doc-zoom-icon git-reader-copy" onClick={position.onClick}
        aria-label={t(copied === 'position' ? 'common.copied' : 'git.reader.position')}>{position.icon}</button>
        : canRead && <button className="doc-zoom-btn doc-zoom-icon" aria-label={t('git.reader.open')}
          onClick={openFile}><FileTextIcon /></button>}
      <button className="doc-zoom-btn doc-zoom-icon" aria-label={t('common.more')} aria-haspopup="dialog"
        onClick={() => { setManual(undefined); setMenu(true); }}><MoreHorizontalIcon /></button>
    </div>
    <div ref={content} className="git-reader-content" data-wrap={wordWrap} style={{ fontSize: DOC_FONT_SIZES[font] }}>
      {failed && !data ? <div className="git-empty">
        <div>{t('git.reader.error')}</div>
        <button className="fontbtn" onClick={retry}>{t('common.retry')}</button>
      </div> : !data ? <div className="git-loading">{t('common.loading')}</div> :
        <DiffContent split={split} data={data} entry={request} selected={selected} pickLine={pickLine} limit={limit} showMore={showMore} />}
    </div>
    {changed && <button className="git-reader-refresh" onClick={retry} disabled={loading}>
      <RefreshIcon />{t(loading ? 'common.loading' : failed ? 'git.reader.retry' : 'git.reader.refresh')}
    </button>}
    <ActionSheet open={visible && menu} title={t('git.diff')} actions={actions} onClose={() => setMenu(false)}>
      {manual ? <>
        <textarea className="git-reader-manual" readOnly value={manual} aria-label={t('git.reader.manual')}
          onFocus={event => event.currentTarget.select()} />
        <div role="status">{t('git.reader.manual')}</div>
      </> : <div className="git-reader-path">{selected ? location(entry, selected) : entry.path}</div>}
      {!selected && !manual && !!data?.hunks.length && <div className="git-notice">{t('git.reader.hint')}</div>}
    </ActionSheet>
    {current && <CurrentFile docked={docked} visible={visible} path={repo.replace(/\/$/, '') + '/' + entry.path} onClose={() => setCurrent(false)} />}
  </>;
}

function CurrentFile({ docked, visible, path, onClose }: {docked: boolean; visible: boolean; path: string; onClose: () => void}) {
  const [content, setContent] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    fetchDoc(path).then(doc => {
      if (!active) return;
      if ('content' in doc && typeof doc.content === 'string') setContent(doc.content);
      else setError('app.docUnsupported');
    }).catch((reason: unknown) => {
      if (!active) return;
      const code = reason instanceof ApiError ? reason.status :
        reason instanceof Error ? Number(/-> (\d+)$/.exec(reason.message)?.[1]) : null;
      setError(code === 404 ? 'app.docNotFound' : code === 413 ? 'app.docTooLarge'
        : code === 400 || code === 415 ? 'app.docUnsupported' : 'app.docOpenFailed');
    });
    return () => { active = false; };
  }, [path]);
  const loading = <div className="git-loading">{t('common.loading')}</div>;
  // Always show literal source, even for HTML. Keep the diff mounted behind it for Back.
  return <div className="file-sheet open git-reader-current" role={docked ? 'region' : 'dialog'} aria-label={t('git.reader.open')} aria-modal={docked ? undefined : true}>
    <div className="git-reader-head">
      <button className="git-back" aria-label={t('common.back')} onClick={onClose}><ChevronRightIcon /></button>
      <span>{path.split('/').pop()}</span>
    </div>
    {error ? <div className="git-empty">{t(error)}</div> : content == null ? loading :
      <Suspense fallback={loading}>
        <DocView overlayActive={visible} type="text" name={path.split('/').pop() ?? path} path={path} content={content} />
      </Suspense>}
  </div>;
}

// A diff starts mid-statement and interleaves old and new lines. Never let an
// unterminated token on one side color the next line from the other side.
const Source = memo(function Source({ highlight, text }: {
  highlight: ReturnType<typeof useCodeHighlighter>;
  text: string;
}) {
  // Diff lines retain the CR in CRLF. Escape it before the HTML parser turns it into LF.
  const html = highlight?.(text)?.replace(/\r/g, '&#13;');
  return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{text}</span>;
});

// Limit the DOM even when a small byte count represents tens of thousands of very short lines.
const PAGE_SIZE = 500;
const DiffContent = memo(function DiffContent({data, entry, selected, pickLine, limit, showMore, split}: {
  split: boolean;
  limit: number;
  showMore: () => void;
  data: Snapshot;
  entry: GitEntry;
  selected: ReviewLine | null;
  pickLine: (line: ReviewLine, open: boolean) => void;
}) {
  const pressed = useRef<ReviewLine | null>(null);
  const press = useLongPress<HTMLElement>(() => {
    if (pressed.current) pickLine(pressed.current, true);
  });
  const { hunks } = data;
  const colorize = hunks.length > 0 && data.diff.length <= MAX_HIGHLIGHT_CHARS;
  const highlight = useCodeHighlighter(colorize ? entry.path : '');
  const previous = useCodeHighlighter(colorize ? entry.oldPath ?? '' : '');
  useLayoutEffect(() => { pressed.current = null; }, [data]);
  const oldMode = /^old mode (\d+)$/m.exec(data.diff)?.[1];
  const newMode = /^new mode (\d+)$/m.exec(data.diff)?.[1];
  const renamed = entry.oldPath && entry.oldPath !== entry.path;
  function cell(line: ReviewLine | null, j: number, side?: 'left' | 'right') {
    if (!line) return <div key={j} aria-hidden="true" className="git-diff-spacer" />;
    const active = selected?.before === line.before && selected.after === line.after;
    return <div key={j} className={'git-diff-line git-diff-' + line.type + (active ? ' selected' : '')}
      {...press} onPointerDown={event => { pressed.current = line; press.onPointerDown(event); }}
      onContextMenu={event => { event.preventDefault(); press.onPointerCancel(); pickLine(line, true); }}>
      <button className="git-reader-gutter" aria-pressed={active} aria-label={location(entry, line)}
        onClick={event => { press.onClick(event); if (!event.defaultPrevented) pickLine(line, false); }}>
         {side !== 'right' && <span aria-hidden="true" className="git-line-no">{line.before}</span>}
        {side !== 'left' && <span aria-hidden="true" className="git-line-no">{line.after}</span>}
      </button>
      <span aria-hidden="true" className="git-line-mark">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
      <Source highlight={line.type === 'del' && entry.oldPath ? previous : highlight} text={line.text} />
    </div>;
  }
  let remaining = limit;
  return <>
    {hunks.length > 0 && !colorize && !data.truncated && codeLanguage(entry.path) && <SourceSizeNotice diff />}
    {data.truncated && <div className="git-diff-trunc">{t('git.diffTruncated')}</div>}
    {renamed && <div className="git-notice git-reader-path">{entry.oldPath} → {entry.path}</div>}
    {oldMode && newMode && <div className="git-notice">{oldMode} → {newMode}</div>}
    {data.kind && !(data.kind === 'metadata' && (renamed || oldMode)) &&
      <div className="git-empty">{t('git.reader.' + data.kind)}</div>}
    {!data.kind && !hunks.length && !renamed && !oldMode &&
      <div className="git-empty">{t(entry.untracked ? 'git.reader.missing' : 'git.noDiff')}</div>}
    {hunks.length > 0 && <div className="git-diff" data-split={split}><div className="git-diff-lines">
      {hunks.map((hunk, i) => {
        const count = remaining;
        remaining -= hunk.lines.length;
        if (count <= 0) return null;
        const lines = numberHunk({...hunk, lines: hunk.lines.slice(0, count)});
        const context = hunk.header.replace(/^@@[^@]*@@\s*/, '');
        const wide = lines.some(line => (line.before ?? 0) >= 10000 || (line.after ?? 0) >= 10000);
        return <div key={i} className={wide ? 'git-reader-wide' : undefined}>
          {!entry.untracked && (context || i > 0) && <div className="git-diff-line git-diff-hunk">{context || '…'}</div>}
          {split ? pairDiffLines(lines).map(({left, right}, j) =>
            <div className="git-diff-pair" key={j}>
              {cell(left, 0, 'left')}
              {cell(right, 1, 'right')}
            </div>) : lines.map((line, j) => cell(line, j))}
        </div>;
      })}
    </div></div>}
    {remaining < 0 && <button className="fontbtn git-reader-load" onClick={showMore}>
      {t('git.reader.more')}
    </button>}
  </>;
});
