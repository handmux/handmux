import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fetchDoc, gitDiff } from '../api.js';
import { ApiError } from '../apiErrors.js';
import { copyText } from '../clipboard.js';
import { parseGitDiff, type GitChange, type GitDiffResponse } from '../gitContracts.js';
import { diffTokens, numberHunk, parseDiff, type GitDiffHunk } from '../gitDiff.js';
import { gitWatch } from '../gitReview.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { DOC_FONT_SIZES, getDiffFontIndex, setDiffFontIndex } from '../storage.js';
import ActionSheet, { type ActionSheetAction } from './ActionSheet.js';
import { CheckIcon, RefreshIcon, CopyIcon, ChevronRightIcon, FileTextIcon, MoreHorizontalIcon } from './icons.js';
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
  repo: string;
  entries: GitEntry[];
  index: number;
  onChanged?: () => void;
  onIndex: (n: number) => void;
}

export function GitReader(props: GitReaderProps) {
  const entry = props.entries[props.index];
  if (!entry) return <div className="git-empty">{t('git.reader.missing')}</div>;
  // A new file or side starts at the top, never showing the previous response while loading.
  return <DiffPage key={JSON.stringify([props.repo, props.index, entry])} {...props} entry={entry} />;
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

function location(entry: GitEntry, line: ReviewLine) {
  return line.after !== null
    ? entry.path + ':' + line.after
    : (entry.oldPath ?? entry.path) + ':' + line.before + ' · ' + t('git.reader.old');
}

function DiffPage({ repo, entry, entries, index, onIndex, onChanged }: GitReaderProps & {entry: GitEntry}) {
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
  const anchor = useRef<number | null>(null);
  const latest = useRef({ onChanged, limit });
  latest.current = { onChanged, limit };
  // GitReader remounts this page for every different request. A parent re-render
  // with an equivalent entry must not replace a snapshot already being reviewed.
  const request = useRef(entry).current;
  useBackButton(menu, () => setMenu(false));
  useBackButton(current, () => setCurrent(false));
  useEffect(() => {
    if (!loading) return;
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
  }, [repo, request, loading, data]);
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
    enabled: !!data?.stamp && !entry.commit && !entry.head && !entry.base && !changed && !current,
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
  const actions: ActionSheetAction[] = selected ? [
    copy('position', t('git.reader.position'), location(entry, selected)),
    copy('code', t('git.reader.code'), selected.text),
  ] : [copy('path', t('doc.copyPath'), entry.path)];
  if (canRead) actions.push({ key: 'open', label: t('git.reader.open'), icon: <FileTextIcon />,
    onClick: () => { setMenu(false); setCurrent(true); } });
  const partial = entry.x.trim() && entry.y.trim() && !entry.untracked && (entry.staged || entry.unstaged);

  return <>
    <div ref={content} className="git-reader-content" style={{ fontSize: DOC_FONT_SIZES[font] }}>
      {failed && !data ? <div className="git-empty">
        <div>{t('git.reader.error')}</div>
        <button className="fontbtn" onClick={retry}>{t('common.retry')}</button>
      </div> : !data ? <div className="git-loading">{t('common.loading')}</div> :
        <>
          <DiffContent data={data} entry={request} selected={selected} pickLine={pickLine} limit={limit} showMore={showMore} />
          <div className="git-reader-actions">
            {selected && <div className="git-reader-path">{location(entry, selected)}</div>}
            {actions.map(action => <button key={action.key} className="git-row" disabled={action.disabled}
              onClick={action.onClick}>{action.icon}{action.label}</button>)}
            {!selected && data.hunks.length > 0 && <div className="git-notice">{t('git.reader.hint')}</div>}
          </div>
        </>}
    </div>
    {changed && <button className="git-reader-refresh" onClick={retry} disabled={loading}>
      <RefreshIcon />{t(loading ? 'common.loading' : failed ? 'git.reader.retry' : 'git.reader.refresh')}
    </button>}
    <div className="git-reader-bar">
      {entries.length > 1 && <>
        <button disabled={index === 0} aria-label={t('git.reader.prev')} onClick={() => onIndex(index - 1)}>
          <ChevronRightIcon />
        </button>
        <span>{partial && t(entry.staged ? 'git.staged' : 'git.unstaged') + ' · '}{index + 1} / {entries.length}</span>
        <button disabled={index === entries.length - 1} aria-label={t('git.reader.next')} onClick={() => onIndex(index + 1)}>
          <ChevronRightIcon />
        </button>
      </>}
      <button aria-label={t('common.more')} onClick={() => { setManual(undefined); setMenu(true); }}>
        {selected ? <span className="git-reader-single">{location(entry, selected)}</span>
          : entries.length === 1 && <span className="git-reader-single">{entry.path}</span>}
        {selected ? <CopyIcon /> : <MoreHorizontalIcon />}
      </button>
    </div>
    <ActionSheet open={menu} title={t('git.diff')} actions={actions} onClose={() => setMenu(false)}>
      {manual ? <>
        <textarea className="git-reader-manual" readOnly value={manual} aria-label={t('git.reader.manual')}
          onFocus={event => event.currentTarget.select()} />
        <div role="status">{t('git.reader.manual')}</div>
      </> : <div className="git-reader-path">{selected ? location(entry, selected) : entry.path}</div>}
      <div className="git-reader-size">
        <button className="doc-zoom-btn" aria-label={t('git.fontSmaller')} disabled={font === 0} onClick={() => zoom(-1)}>A−</button>
        {DOC_FONT_SIZES[font]} px
        <button className="doc-zoom-btn" aria-label={t('git.fontLarger')} disabled={font >= DOC_FONT_SIZES.length - 1}
          onClick={() => zoom(1)}>A+</button>
      </div>
    </ActionSheet>
    {current && <CurrentFile path={repo.replace(/\/$/, '') + '/' + entry.path} onClose={() => setCurrent(false)} />}
  </>;
}

function CurrentFile({ path, onClose }: {path: string; onClose: () => void}) {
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
  return <div className="file-sheet open git-reader-current" role="dialog" aria-label={t('git.reader.open')} aria-modal="true">
    <div className="git-reader-head">
      <button className="git-back" aria-label={t('common.back')} onClick={onClose}><ChevronRightIcon /></button>
      <span>{path.split('/').pop()}</span>
    </div>
    {error ? <div className="git-empty">{t(error)}</div> : content == null ? loading :
      <Suspense fallback={loading}>
        <DocView type="text" name={path.split('/').pop() ?? path} path={path} content={content} />
      </Suspense>}
  </div>;
}

const Source = memo(function Source({ path, text }: { path: string; text: string }): ReactNode {
  const tokens = diffTokens(path, text);
  if (!tokens?.length) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const {start, end, style} of tokens) {
    parts.push(text.slice(last, start), <span key={start} className={'git-token-' + style}>{text.slice(start, end)}</span>);
    last = end;
  }
  return [...parts, text.slice(last)];
});

// Limit the DOM even when a small byte count represents tens of thousands of very short lines.
const PAGE_SIZE = 500;
const DiffContent = memo(function DiffContent({data, entry, selected, pickLine, limit, showMore}: {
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
  useLayoutEffect(() => { pressed.current = null; }, [data]);
  const oldMode = /^old mode (\d+)$/m.exec(data.diff)?.[1];
  const newMode = /^new mode (\d+)$/m.exec(data.diff)?.[1];
  const renamed = entry.oldPath && entry.oldPath !== entry.path;
  let remaining = limit;
  return <>
    {data.truncated && <div className="git-diff-trunc">{t('git.diffTruncated')}</div>}
    {renamed && <div className="git-notice git-reader-path">{entry.oldPath} → {entry.path}</div>}
    {oldMode && newMode && <div className="git-notice">{oldMode} → {newMode}</div>}
    {data.kind && !(data.kind === 'metadata' && (renamed || oldMode)) &&
      <div className="git-empty">{t('git.reader.' + data.kind)}</div>}
    {!data.kind && !hunks.length && !renamed && !oldMode &&
      <div className="git-empty">{t(entry.untracked ? 'git.reader.missing' : 'git.noDiff')}</div>}
    {hunks.length > 0 && <div className="git-diff">
      {hunks.map((hunk, i) => {
        const count = remaining;
        remaining -= hunk.lines.length;
        if (count <= 0) return null;
        const lines = numberHunk({...hunk, lines: hunk.lines.slice(0, count)});
        const context = hunk.header.replace(/^@@[^@]*@@\s*/, '');
        const wide = lines.some(line => (line.before ?? 0) >= 10000 || (line.after ?? 0) >= 10000);
        return <div key={i} className={wide ? 'git-reader-wide' : undefined}>
          {!entry.untracked && (context || i > 0) && <div className="git-diff-line git-diff-hunk">{context || '…'}</div>}
          {lines.map((line, j) => {
            const active = selected?.before === line.before && selected.after === line.after;
            return <div key={j} className={'git-diff-line git-diff-' + line.type + (active ? ' selected' : '')}
              {...press} onPointerDown={event => { pressed.current = line; press.onPointerDown(event); }}
              onContextMenu={event => { event.preventDefault(); press.onPointerCancel(); pickLine(line, true); }}>
              <button className="git-reader-gutter" aria-pressed={active} aria-label={location(entry, line)}
                onClick={event => { press.onClick(event); if (!event.defaultPrevented) pickLine(line, false); }}>
                <span aria-hidden="true" className="git-line-no">{line.before}</span>
                <span aria-hidden="true" className="git-line-no">{line.after}</span>
              </button>
              <span aria-hidden="true" className="git-line-mark">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
              <span><Source path={entry.path} text={line.text} /></span>
            </div>;
          })}
        </div>;
      })}
    </div>}
    {remaining < 0 && <button className="fontbtn git-reader-load" onClick={showMore}>
      {t('git.reader.more')}
    </button>}
  </>;
});
