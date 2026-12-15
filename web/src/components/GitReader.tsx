import { lazy, memo, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchDoc, gitDiff } from '../api.js';
import { ApiError } from '../apiErrors.js';
import { copyText } from '../clipboard.js';
import { parseGitDiff, type GitChange, type GitDiffResponse } from '../gitContracts.js';
import { diffTokens, numberHunk, parseDiff } from '../gitDiff.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { DOC_FONT_SIZES, getDiffFontIndex, setDiffFontIndex } from '../storage.js';
import ActionSheet, { type ActionSheetItem } from './ActionSheet.js';
import { CopyIcon, ChevronRightIcon, FileTextIcon, MoreHorizontalIcon } from './icons.js';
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
  onIndex: (n: number) => void;
}

export function GitReader(props: GitReaderProps) {
  const entry = props.entries[props.index];
  if (!entry) return <div className="git-empty">{t('git.reader.missing')}</div>;
  // A new file or side starts at the top, never showing the previous response while loading.
  return <DiffPage key={JSON.stringify([props.repo, props.index, entry])} {...props} entry={entry} />;
}

function DiffPage({ repo, entry, entries, index, onIndex }: GitReaderProps & {entry: GitEntry}) {
  const [data, setData] = useState<GitDiffResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [font, setFont] = useState(getDiffFontIndex);
  const [menu, setMenu] = useState(false);
  const [current, setCurrent] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  useBackButton(menu, () => setMenu(false));
  useBackButton(current, () => setCurrent(false));
  useEffect(() => {
    let active = true;
    gitDiff(repo, entry).then(parseGitDiff).then(out => {
      if (active) setData(out);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [repo, entry, attempt]);

  function zoom(delta: number) {
    setDiffFontIndex(font + delta);
    setFont(font + delta);
  }
  const canRead = data && entry.x !== 'D' && entry.y !== 'D'
    && !/^(?:new (?:file )?mode 120000|index \S+ 120000)$/m.test(data.diff)
    && data.kind !== 'binary' && data.kind !== 'link' && data.kind !== 'missing';
  const actions: ActionSheetItem[] = [
    { key: 'copy', label: t(copied ? 'common.copied' : 'doc.copyPath'), icon: <CopyIcon />,
      onClick: async () => setCopied(await copyText(entry.path)) },
  ];
  if (canRead) actions.push({ key: 'open', label: t('git.reader.open'), icon: <FileTextIcon />,
    onClick: () => { setMenu(false); setCurrent(true); } });
  const partial = entry.x.trim() && entry.y.trim() && !entry.untracked && (entry.staged || entry.unstaged);

  return <>
    <div className="git-reader-content" style={{ fontSize: DOC_FONT_SIZES[font] }}>
      {failed ? <div className="git-empty">
        <div>{t('git.reader.error')}</div>
        <button className="fontbtn" onClick={() => { setFailed(false); retry(n => n + 1); }}>{t('common.retry')}</button>
      </div> : !data ? <div className="git-loading">{t('common.loading')}</div> :
        <DiffContent data={data} entry={entry} />}
    </div>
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
      <button aria-label={t('common.more')} onClick={() => { setCopied(null); setMenu(true); }}>
        {entries.length === 1 && <span className="git-reader-single">{entry.path}</span>}
        <MoreHorizontalIcon />
      </button>
    </div>
    <ActionSheet open={menu} title={t('git.diff')} actions={actions} onClose={() => setMenu(false)}>
      <div className="git-reader-path">{entry.path}</div>
      {copied === false && <div role="status">{t('git.reader.manual')}</div>}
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
      <button className="git-back" aria-label={t('common.back')} onClick={onClose}>‹</button>
      <span>{path.split('/').pop()}</span>
    </div>
    {error ? <div className="git-empty">{t(error)}</div> : content == null ? loading :
      <Suspense fallback={loading}>
        <DocView type="text" name={path.split('/').pop() ?? path} path={path} content={content} />
      </Suspense>}
  </div>;
}

function highlight(path: string, text: string): ReactNode {
  const tokens = diffTokens(path, text);
  if (!tokens?.length) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const {start, end, style} of tokens) {
    parts.push(text.slice(last, start), <span key={start} className={'git-token-' + style}>{text.slice(start, end)}</span>);
    last = end;
  }
  return [...parts, text.slice(last)];
}

// Limit the DOM even when a small byte count represents tens of thousands of very short lines.
const PAGE_SIZE = 500;
const DiffContent = memo(function DiffContent({data, entry}: {data: GitDiffResponse; entry: GitEntry}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const hunks = useMemo(() => parseDiff(data.diff).flatMap(file => file.hunks), [data]);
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
          {lines.map((line, j) =>
            <div key={j} className={'git-diff-line git-diff-' + line.type}>
              <span aria-hidden="true" className="git-line-no">{line.before}</span>
              <span aria-hidden="true" className="git-line-no">{line.after}</span>
              <span aria-hidden="true" className="git-line-mark">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
              <span>{highlight(entry.path, line.text)}</span>
            </div>)}
        </div>;
      })}
    </div>}
    {remaining < 0 && <button className="fontbtn git-reader-load" onClick={() => setLimit(n => n + PAGE_SIZE)}>
      {t('git.reader.more')}
    </button>}
  </>;
});
