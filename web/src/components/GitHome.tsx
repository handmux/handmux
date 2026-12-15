import { useEffect, useState } from 'react';
import { gitWorktree, gitBranches, gitLog, gitStats, gitStatus } from '../api.js';
import { parseGitBranches, parseGitLog, parseGitStats, parseGitSummary, parseGitStatus, type GitBranch, type GitChange, type GitCommitSummary } from '../gitContracts.js';
import { gitBases, gitCompare, gitWorktrees, type GitWorktree } from '../gitReview.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { GitChanges, workingEntries } from './GitChanges.js';
import type { GitEntry } from './GitReader.js';
import ActionSheet from './ActionSheet.js';
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, FileTextIcon, GitIcon } from './icons.jsx';

export type GitPage = 'home' | 'compare' | 'local';

interface HomeProps {
  root: string;
  page: GitPage;
  navigate: (page: Exclude<GitPage,'home'>) => void;
  revision: number;
  refresh: () => void;
  folded: [boolean,boolean];
  onFold: (folded:[boolean,boolean]) => void;
  onCommit: (repo: string, hash: string) => void;
  onRead: (repo: string, entries: GitEntry[], index: number) => void;
}

type Picker = 'trees' | 'history' | 'compare';
type Bases = Awaited<ReturnType<typeof gitBases>>;
type Comparison = Awaited<ReturnType<typeof gitCompare>>;

export function GitHome(props: HomeProps) {
  const [root, setRoot] = useState<string | null>(null);
  const [selected, select] = useState('');

  // Older saved bindings may point at a nested directory. Resolve before opening files.
  useEffect(() => {
    let live = true;
    gitWorktree(props.root).then(tree => {
      if (live) setRoot(tree?.path || props.root);
    }).catch(() => { if (live) setRoot(props.root); });
    return () => { live = false; };
  }, [props.root]);
  const {revision} = props;
  const [trees, setTrees] = useState<GitWorktree[]>([]);
  const [failed, setFailed] = useState(false);
  const [verified, setVerified] = useState(-1);
  const [lostAt, setLostAt] = useState(-1);
  // Validate the current selection against the returned list even if it
  // changed while the request was in flight.
  const missing = !!selected && !trees.some(tree => tree.path === selected);
  const repo = missing ? root : selected || root;
  useEffect(() => {
    const controller = new AbortController();
    if (!root) return;
    gitWorktrees(root, controller.signal).then(list => {
      if (controller.signal.aborted) return;
      setTrees(list);
      setFailed(false);
      setVerified(revision);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [root, revision]);
  useEffect(() => {
    if (missing) { setLostAt(revision); select(''); }
    else if (props.page === 'home' && lostAt !== revision) setLostAt(-1);
  }, [missing, props.page, revision, lostAt]);

  if (!root || !repo) return <div className="git-loading">{t('common.loading')}</div>;
  // Never restore a comparison from a different checkout at the same path.
  const lost = missing || lostAt >= 0;
  const unavailable = lost && props.page !== 'home';
  return <>
    {lost && <div className="git-notice">{t('git.treeMissing')}</div>}
    {!unavailable && <Repository key={repo} {...props} root={root} repo={repo} trees={trees}
      revision={selected ? verified : revision} failed={failed}
      navigate={page => { setLostAt(-1); props.navigate(page); }}
      select={path => { setLostAt(-1); select(path === root ? '' : path); }} />}
  </>;
}

interface RepoProps extends HomeProps {
  repo: string;
  trees: GitWorktree[];
  failed: boolean;
  select: (repo: string) => void;
}

type Stats = {added: number; removed: number};

function Totals({stats}: {stats: Stats | null}) {
  if (!stats) return null;
  return <span className="git-total"><span className="git-badge-a">+{stats.added}</span> <span className="git-badge-d">−{stats.removed}</span></span>;
}

function TreeLabel({tree,branch}: {tree:GitWorktree; branch:string}) {
  const label = tree.main ? t('git.mainTree') : tree.path.split('/').pop();
  return <span className="git-tree-label">
    {label === branch ? <strong><GitIcon />{label}</strong> :
      <><strong>{label}</strong><span className="git-branch-pill"><GitIcon /><span>{branch}</span></span></>}
  </span>;
}

function Repository({repo,trees,failed,select,refresh,revision,page,navigate,folded,onFold,onCommit,onRead}: RepoProps) {
  const [branch,setBranch] = useState('');
  const [target,setTarget] = useState('');
  const [summary,setSummary] = useState<Stats | null>(null);
  const [latest,setLatest] = useState(new Map<string,GitCommitSummary>());
  const comparing = page !== 'home';
  const [changes, setChanges] = useState<GitChange[] | null>(null);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branchRevision, setBranchRevision] = useState(-1);
  const [bases, setBases] = useState<Bases | null>(null);
  const [error, setError] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [compareError, setCompareError] = useState('');
  const [basesFailed, setBasesFailed] = useState(false);
  const [counts, setCounts] = useState(new Map<string,number | null>());
  const current = branches.find(b => b.current);
  const tree = trees.find(w => w.path === repo);
  const name = current?.name || tree?.branch || tree?.head.slice(0,8) || 'HEAD';
  const key = 'hm.git.base.' + repo;
  useBackButton(!!picker, () => setPicker(null));

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setError(false); setBasesFailed(false);
    gitStatus(repo).then(parseGitStatus).then(list => {
      if (signal.aborted) return;
      setChanges(list); setSummary(null);
      if (!list.some(c => c.x !== '?')) return;
      // Stats are optional and must never block the file list.
      void (async () => {
        const response = await gitStats(repo);
        const stats = new Map(parseGitStats(response).map(stat => [stat.path,stat]));
        if (signal.aborted) return;
        setChanges(list.map(c => ({...c,...stats.get(c.path)})));
        setSummary(parseGitSummary(response));
      })().catch(() => {});
    }).catch(() => { if (!signal.aborted) { setChanges(null); setSummary(null); setError(true); } });
    gitBranches(repo).then(parseGitBranches).then(list => {
      if (!signal.aborted) { setBranches(list); setBranchRevision(revision); }
    }).catch(() => { if (!signal.aborted) { setBranches([]); setBranchRevision(revision); setError(true); } });
    gitBases(repo,signal).then(data => {
      if (signal.aborted) return;
      let saved = '';
      try { saved = localStorage.getItem(key) || ''; } catch { /* storage disabled */ }
      setBases(data.refs.includes(saved) ? {...data,preferred:saved} : data);
    }).catch(() => { if (!signal.aborted) { setBases(null); setBasesFailed(true); } });
    return () => controller.abort();
  }, [repo,key,revision]);

  // The list is inexpensive. Only scan other working directories when the picker opens.
  useEffect(() => {
    if (picker !== 'trees') return;
    let stopped = false;
    const queue = [...trees];
    setCounts(new Map()); setLatest(new Map());
    async function scan() {
      while (!stopped) {
        const next = queue.shift();
        if (!next) return;
        const [count, last] = await Promise.all([
          gitStatus(next.path).then(parseGitStatus).then(items => items.length).catch(() => null),
          gitLog(next.path,{limit:1}).then(parseGitLog).then(items => items[0]).catch(() => null),
        ]);
        if (!stopped && last) setLatest(prev => new Map(prev).set(next.path,last));
        if (!stopped) setCounts(prev => new Map(prev).set(next.path,count));
      }
    }
    void scan(); void scan();
    return () => { stopped = true; };
  }, [picker, trees, repo]);

  useEffect(() => {
    if (!target || !comparing) return;
    setCompareError('');
    setComparison(null);
    const controller = new AbortController();
    gitCompare(repo,target,controller.signal).then(result => {
      if (!controller.signal.aborted) setComparison(result);
    }).catch(reason => {
      if (!controller.signal.aborted) setCompareError(t(
        ['no common ancestor','ambiguous base','no commits'].includes(reason?.message) ? 'git.noBase' : 'git.compareFailed'));
    });
    return () => controller.abort();
  }, [repo,target,attempt,revision,comparing]);

  function compare(ref: string) {
    setPicker(null);
    if (!comparing) navigate('compare');
    if (target === ref && !compareError && comparing) return;
    if (compareError) setAttempt(n => n + 1);
    if (ref) {
      try { localStorage.setItem(key,ref); } catch { /* optional preference */ }
      setBases(prev => prev && {...prev,preferred:ref});
    }
    setTarget(ref);
    setComparison(null);
    setCompareError('');
  }
  const read = (entries: GitEntry[], index: number) => onRead(repo, entries,index);
  const showTrees = trees.length > 1;
  const toggle = (index: 0 | 1) => {
    const next: [boolean,boolean] = [...folded];
    next[index] = !next[index];
    onFold(next);
  };
  const trackedOnly = changes?.some(c => c.x === '?');
  const localStats = summary && <span className="git-local-stats">
    {trackedOnly && <span className="git-meta">{t('git.tracked')}</span>}<Totals stats={summary} />
  </span>;
  const localList = changes == null ? !error && <div className="git-loading">{t('common.loading')}</div>
    : changes.length ? <GitChanges repo={repo} entries={workingEntries(changes)} onRead={read} revision={revision} />
    : <div className="git-empty">{t('git.cleanTree')}</div>;
  const comparisonStats = comparison?.files.length && comparison.files.every(c => c.added != null && c.removed != null)
    ? comparison.files.reduce((sum,c) => ({added:sum.added+c.added!,removed:sum.removed+c.removed!}),{added:0,removed:0}) : null;

  return <>
    {failed && comparing && <div className="git-notice">{t('git.treeFailed')}</div>}
    {error && <div className="git-error">{t('git.statusFailed')} <button className="fontbtn" onClick={refresh}>{t('common.retry')}</button></div>}
    {page === 'local' && <div className="git-scroll git-local">
      <div className="git-band">{name} · {t('git.items',{n:changes?.length ?? '…'})}{localStats}</div>
      {localList}
    </div>}
    {comparing && <div className="git-scroll git-comparison" hidden={page !== 'compare'}>
      <button className="git-row git-base" disabled={!bases?.refs.length} onClick={() => setPicker('compare')}>
        <GitIcon />{t('git.base')}<span className="git-row-path">{target}</span><ChevronDownIcon />
      </button>
      {compareError ? <div className="git-error">{compareError} <button className="fontbtn" onClick={refresh}>{t('common.retry')}</button></div>
        : !comparison || branchRevision !== revision ? <div className="git-loading">{t('common.loading')}</div>
        : <>
          <div className="git-result">
            <strong>{t('git.contribution',{name})}</strong>
            <div>{t('git.result',{commits:comparison.commitCount,files:comparison.files.length})} <Totals stats={comparisonStats} /></div>
          </div>
          {!comparison.files.length ? <div className="git-empty">{t('git.noDiff')}</div>
            : <GitChanges repo={repo} entries={comparison.files.map(file => ({...file,base:comparison.base,head:comparison.head}))} onRead={read} />}
        </>}
      {!!changes?.length && <button className="git-row git-local-link" onClick={() => navigate('local')}>
        <FileTextIcon /><span className="git-commit-main">{t('git.extra',{n:changes.length})}<span className="git-meta">{t('git.excluded')}</span></span>
        {localStats}<ChevronRightIcon />
      </button>}
    </div>}
    <div className="git-dashboard" hidden={comparing}>
      {showTrees ? <button className="git-branch-bar git-trees" onClick={() => setPicker('trees')} aria-haspopup="dialog">
        {tree ? <TreeLabel tree={tree} branch={name} /> : <strong>{name}</strong>}
        <span className="git-tree-count">{t('git.treeCount',{n:trees.length})}<ChevronDownIcon /></span>
      </button> : <div className="git-branch-bar">
        <span className="git-branch-bar-name"><GitIcon /><span className="git-row-path">{name}</span></span>
        <span className="git-meta">{t('git.currentBranch')}</span>
      </div>}
      {failed && <div className="git-notice">{t('git.treeFailed')}</div>}
      {basesFailed && <div className="git-notice">{t('git.compareFailed')}</div>}
      <div className="git-band">
        <button className="git-fold" aria-expanded={!folded[0]} onClick={() => toggle(0)}>
          {folded[0] ? <ChevronRightIcon /> : <ChevronDownIcon />}
          {t('git.changes')} {changes?.length} {localStats}
        </button>
        {!!bases?.refs.length && <button className="git-action git-compare"
          onClick={() => bases.preferred ? compare(bases.preferred) : setPicker('compare')}>
          <span>{bases.preferred ? t('git.against',{ref:bases.preferred}) : t('git.compare')}</span>
          {bases.preferred ? <ChevronRightIcon /> : <ChevronDownIcon />}
        </button>}
      </div>
      <div className={'git-work-list'+(folded[1]?' expanded':'')} hidden={folded[0]}>{localList}</div>
      <div className="git-band">
        <button className="git-fold" aria-expanded={!folded[1]} onClick={() => toggle(1)}>
          {folded[1] ? <ChevronRightIcon /> : <ChevronDownIcon />}{t('git.commits')}
        </button>
        <button className="git-action git-branch-trigger" aria-label={t('git.history')} onClick={() => setPicker('history')}>
          <span>{branch || t('git.currentBranch')}</span><ChevronDownIcon />
        </button>
      </div>
      <Commits key={branch} repo={repo} branch={branch} hidden={folded[1]} revision={revision} open={hash => onCommit(repo,hash)} />
    </div>
    <ActionSheet open={!!picker} title={picker ? t('git.' + picker) : ''} onClose={() => setPicker(null)}>
      <div className="git-dd-menu">
        {picker === 'trees' && trees.map(w => {
          const count = counts.get(w.path);
          const last = latest.get(w.path);
          return <button key={w.path} className="git-dd-item" aria-pressed={w.path === repo} onClick={() => {setPicker(null); select(w.path);}}>
            <span className="git-commit-main">
              <TreeLabel tree={w} branch={w.branch || w.head.slice(0,8) || 'HEAD'} />
              {last && <span className="git-meta git-latest">{last.subject} · {last.relDate}</span>}
              <span className="git-tree-path">{w.path} {w.locked && t('git.locked')}</span>
            </span>
            <span className="git-meta">{count == null ? count === null ? '—' : '…' : count ? t('git.items',{n:count}) : t('git.cleanTree')}</span>
            {w.path === repo && <CheckIcon />}
          </button>;
        })}
        {picker === 'history' && <>
          {!current && <button className="git-dd-item" onClick={() => {setBranch('');setPicker(null);onFold([folded[0],false]);}}>HEAD</button>}
          {branches.map(b => <button key={b.name} className="git-dd-item" aria-pressed={(branch || name) === b.name}
            onClick={() => {setBranch(b.current ? '' : b.name);setPicker(null);onFold([folded[0],false]);}}>
            <span className="git-row-path">{b.name}</span>{b.current && t('git.currentBranch')}
            {b.upstream && <span className="git-branch-up">{b.upstream} {b.upstreamGone ? t('git.upstreamGone') : <><span className="git-ahead"><ArrowUpIcon />{b.ahead}</span> <span className="git-behind"><ArrowUpIcon />{b.behind}</span></>}</span>}
            {(branch || name) === b.name && <CheckIcon />}
          </button>)}
        </>}
        {picker === 'compare' && bases?.refs.map(ref => <button key={ref} className="git-dd-item"
          aria-pressed={target === ref} onClick={() => compare(ref)}>{ref}{target === ref && <CheckIcon />}</button>)}
      </div>
    </ActionSheet>
  </>;
}

function Commits({repo,branch,open,revision,hidden}: {repo:string;branch:string;open:(hash:string)=>void;revision:number;hidden:boolean}) {
  const [limit,setLimit] = useState(20);
  const [rows,setRows] = useState<GitCommitSummary[] | null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    gitLog(repo,{limit,...(branch ? {ref:branch} : {})}).then(parseGitLog).then(next => {
      if (live) setRows(next);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [repo,branch,limit,revision]);
  const more = rows && rows.length >= limit && limit < 500;
  return <div hidden={hidden} className="git-scroll git-history" onScroll={event => {
    const el = event.currentTarget;
    if (more && el.scrollHeight - el.scrollTop - el.clientHeight < 80) setLimit(limit + 20);
  }}>
    {failed ? <div className="git-error">{t('git.historyFailed')}</div>
      : !rows ? <div className="git-loading">{t('common.loading')}</div>
      : !rows.length ? <div className="git-empty">{t('git.noCommits')}</div>
      : rows.map(c => <button key={c.hash} className="git-row git-commit-row" onClick={() => open(c.hash)}>
          <span className="git-hash">{c.short}</span>
          <span className="git-commit-main">
            <span className="git-row-path">{c.subject}</span>
            <span className="git-commit-meta">{c.author} · {c.relDate}</span>
          </span>
          <ChevronRightIcon />
        </button>)}
    {more && <button className="git-action git-more" onClick={() => setLimit(limit+20)}>{t('git.pullToLoadMore')}</button>}
  </div>;
}
