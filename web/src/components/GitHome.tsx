import { useEffect, useState } from 'react';
import { gitWorktree, gitBranches, gitLog, gitStats, gitStatus } from '../api.js';
import { parseGitBranchList, parseGitLog, parseGitStats, parseGitSummary, parseGitStatus, type GitChange, type GitCommitSummary } from '../gitContracts.js';
import { gitBases, gitCompare, gitWorktrees, type GitWorktree } from '../gitReview.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { formatRelativeTime } from '../format.js';
import { GitChanges, workingEntries } from './GitChanges.js';
import type { GitEntry } from './GitReader.js';
import ActionSheet from './ActionSheet.js';
import { GitBranches } from './GitBranches.js';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, FileTextIcon, GitIcon } from './icons.jsx';

export type GitPage = 'home' | 'compare' | 'local';

interface HomeProps {
  visible?: boolean;
  root: string;
  replaceBinding: (path: string) => void;
  page: GitPage;
  navigate: (page: Exclude<GitPage,'home'>) => void;
  revision: number;
  refresh: () => void;
  folded: [boolean,boolean];
  onFold: (folded:[boolean,boolean]) => void;
  onCommit: (repo: string, hash: string) => void;
  onRead: (repo: string, entries: GitEntry[], index: number) => void;
}

type Picker = 'trees' | 'compare';
type Bases = Awaited<ReturnType<typeof gitBases>>;
type Comparison = Awaited<ReturnType<typeof gitCompare>>;

export function GitHome(props: HomeProps) {
  const {revision, visible = true} = props;
  const [failedAt, setFailedAt] = useState(-1);
  const failed = failedAt === revision;
  const [resolved, setResolved] = useState<string | null>(null);
  const root = resolved === props.root ? resolved : null;
  const [selected, select] = useState('');

  // A legacy subdirectory binding and a retired worktree inside a parent
  // checkout look identical. Never silently redirect the saved tab.
  useEffect(() => {
    if (!visible || root) return;
    setResolved(null);
    let live = true;
    gitWorktree(props.root).then(tree => {
      if (!live) return;
      if (tree) setResolved(tree.path);
      else setFailedAt(revision);
    }).catch(() => { if (live) setFailedAt(revision); });
    return () => { live = false; };
  }, [visible, props.root, root, revision]);
  const [trees, setTrees] = useState<GitWorktree[]>([]);
  const [verified, setVerified] = useState(-1);
  const [lostAt, setLostAt] = useState(-1);
  // Validate the current selection against the returned list even if it
  // changed while the request was in flight.
  const missing = !!selected && !trees.some(tree => tree.path === selected);
  const repo = missing ? root : selected || root;
  useEffect(() => {
    const controller = new AbortController();
    if (!visible || !root) return;
    gitWorktrees(root, controller.signal).then(list => {
      if (controller.signal.aborted) return;
      setTrees(list);
      setVerified(revision);
    }).catch(() => { if (!controller.signal.aborted) setFailedAt(revision); });
    return () => controller.abort();
  }, [visible, root, revision]);
  useEffect(() => {
    if (missing) { setLostAt(revision); select(''); }
    else if (props.page === 'home' && lostAt !== revision) setLostAt(-1);
  }, [missing, props.page, revision, lostAt]);

  if (!root && failed) return <div className="git-error">
    {t('git.errReadRepo')} <button className="fontbtn" onClick={props.refresh}>{t('common.retry')}</button>
  </div>;
  if (resolved && !root) return <div className="git-notice">
    {t('git.replaceBinding')}
    <p className="git-reader-path">{resolved}</p>
    <button className="fontbtn" onClick={() => props.replaceBinding(resolved)}>{t('git.bindRepo')}</button>
  </div>;
  if (!root || !repo) return <div className="git-loading">{t('common.loading')}</div>;
  // Never restore a comparison from a different checkout at the same path.
  const lost = missing || lostAt >= 0;
  const unavailable = lost && props.page !== 'home';
  return <>
    {lost && <div className="git-notice">{t('git.treeMissing')}</div>}
    {!unavailable && <Repository key={repo} {...props} root={root} repo={repo} trees={trees}
      revision={selected ? verified : revision} failed={failed} verifying={!!selected && verified !== revision}
      navigate={page => { setLostAt(-1); props.navigate(page); }}
      select={path => { setLostAt(-1); select(path === root ? '' : path); }} />}
  </>;
}

interface RepoProps extends HomeProps {
  repo: string;
  trees: GitWorktree[];
  failed: boolean;
  verifying: boolean;
  select: (repo: string) => void;
}

type Stats = {added: number; removed: number};

function Totals({stats}: {stats: Stats | null}) {
  if (!stats) return null;
  return <span className="git-total"><span className="git-badge-a">+{stats.added}</span> <span className="git-badge-d">−{stats.removed}</span></span>;
}

function TreeLabel({tree,branch}: {tree:GitWorktree; branch:string}) {
  const label = tree.main ? t('git.mainTree') : tree.path.split('/').pop();
  const same = !tree.main && !!tree.branch && label === branch;
  return <span className="git-tree-label">
    <strong>{label}</strong>
    <span className={'git-branch-pill' + (same ? ' git-branch-same' : '')}>
      <GitIcon /><span>{same ? t('git.sameBranch') : branch}</span>
    </span>
  </span>;
}

function Repository({visible = true,repo,trees,failed,verifying,select,refresh,revision,page,navigate,folded,onFold,onCommit,onRead}: RepoProps) {
  const [branch,setBranch] = useState('');
  const [target,setTarget] = useState('');
  const [summary,setSummary] = useState<Stats | null>(null);
  const comparing = page !== 'home';
  const [changes, setChanges] = useState<GitChange[] | null>(null);
  const [branchList, setBranchList] = useState<ReturnType<typeof parseGitBranchList>>({
    branches: [], remoteBranches: [], remotes: [],
  });
  const {branches} = branchList;
  const [branchRevision, setBranchRevision] = useState(-1);
  const [bases, setBases] = useState<Bases | null>(null);
  const [error, setError] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [compareError, setCompareError] = useState('');
  const [basesFailed, setBasesFailed] = useState(false);
  const current = branches.find(b => b.current);
  const tree = trees.find(w => w.path === repo);
  const name = current?.name || tree?.branch || tree?.head.slice(0,8) || 'HEAD';
  const key = 'hm.git.base.' + repo;
  useEffect(() => { if (!visible) setPicker(null); }, [visible]);
  useBackButton(visible && !!picker, () => setPicker(null));

  useEffect(() => {
    if (!visible) return;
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
    gitBranches(repo).then(parseGitBranchList).then(list => {
      if (!signal.aborted) { setBranchList(list); setBranchRevision(revision); }
    }).catch(() => { if (!signal.aborted) { setBranchList({ branches: [], remoteBranches: [], remotes: [] }); setBranchRevision(revision); setError(true); } });
    gitBases(repo,signal).then(data => {
      if (signal.aborted) return;
      let saved = '';
      try { saved = localStorage.getItem(key) || ''; } catch { /* storage disabled */ }
      setBases(data.refs.includes(saved) ? {...data,preferred:saved} : data);
    }).catch(() => { if (!signal.aborted) { setBases(null); setBasesFailed(true); } });
    return () => controller.abort();
  }, [visible,repo,key,revision]);

  useEffect(() => {
    if (!visible || !target || !comparing) return;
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
  }, [visible,repo,target,attempt,revision,comparing]);

  function openComparison() {
    setTarget(bases?.preferred ?? '');
    setComparison(null);
    setCompareError('');
    navigate('compare');
  }

  function selectBase(ref: string) {
    setPicker(null);
    if (target === ref && !compareError) return;
    if (compareError) setAttempt(n => n + 1);
    try { localStorage.setItem(key,ref); } catch { /* optional preference */ }
    setBases(prev => prev && {...prev,preferred:ref});
    setTarget(ref);
    setComparison(null);
    setCompareError('');
  }
  const read = (entries: GitEntry[], index: number) => onRead(repo, entries,index);
  const showTrees = trees.length > 1;
  // The pinned branch and the main worktree can be different.
  const mainPath = trees.find(w => w.main)?.path;
  const prefix = mainPath && (mainPath.endsWith('/') ? mainPath : mainPath + '/');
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
    : <div className="git-empty git-clean">{t('git.cleanTree')}</div>;
  const comparisonIssue = basesFailed ? t('git.compareFailed') : compareError;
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
      <button className="git-row git-base" aria-haspopup="dialog" disabled={!bases?.refs.length} onClick={() => setPicker('compare')}>
        <GitIcon />{t('git.base')}<span className="git-row-path">{target || t('git.chooseBase')}</span><ChevronDownIcon />
      </button>
      {comparisonIssue ? <div className="git-error">{comparisonIssue} <button className="fontbtn" onClick={refresh}>{t('common.retry')}</button></div>
        : bases && !bases.refs.length ? <div className="git-empty">{t('git.noBranches')}</div>
        : !target ? <div className="git-notice">{t('git.currentBranch')} · {name}</div>
        : !comparison || branchRevision !== revision ? <div className="git-loading">{t('common.loading')}</div>
        : <>
          <div className="git-result">
            <strong>{t('git.contribution',{name})}</strong>
            <div>{t('git.result',{commits:comparison.commitCount,files:comparison.files.length})} <Totals stats={comparisonStats} /></div>
          </div>
          {!comparison.files.length ? <div className="git-empty">{t('git.noDiff')}</div>
            : <GitChanges repo={repo} entries={comparison.files.map(file => ({...file,base:comparison.base,head:comparison.head}))} onRead={read} />}
        </>}
      {!!target && !!changes?.length && <button className="git-row git-local-link" onClick={() => navigate('local')}>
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
          onClick={openComparison}>
          <span>{t('git.compare')}</span>
        </button>}
      </div>
      <div className={'git-work-list'+(folded[1]?' expanded':'')} hidden={folded[0]}>{localList}</div>
      <div className="git-band">
        <button className="git-fold" aria-expanded={!folded[1]} onClick={() => toggle(1)}>
          {folded[1] ? <ChevronRightIcon /> : <ChevronDownIcon />}{t('git.commits')}
        </button>
        {visible && <GitBranches repo={repo} name={name} selected={branch} {...branchList} onRefresh={refresh}
          refreshState={verifying && failed ? 'failed' : verifying || revision !== branchRevision ? 'pending' : 'ready'}
          onSelect={ref => { setBranch(ref); onFold([folded[0],false]); }} />}
      </div>
      <Commits visible={visible} key={branch} repo={repo} branch={branch} hidden={folded[1]} revision={revision} open={hash => onCommit(repo,hash)} />
    </div>
    <ActionSheet open={visible && !!picker} title={picker ? t('git.' + picker) : ''} onClose={() => setPicker(null)}>
      <div className="git-dd-menu">
        {picker === 'trees' && trees.map(w => (
          <button key={w.path} className="git-dd-item git-tree-item" aria-pressed={w.path === repo}
            title={w.path} onClick={() => {setPicker(null); select(w.path);}}>
            <TreeLabel tree={w} branch={w.branch || w.head.slice(0,8) || 'HEAD'} />
            <span className="git-meta git-latest">{w.head ? formatRelativeTime(w.committedAt) || '—' : t('git.noCommits')}</span>
            {!w.main && <span className="git-meta git-tree-path">
              {prefix && w.path.startsWith(prefix) ? w.path.slice(prefix.length) : w.path}
            </span>}
          </button>
        ))}
        {picker === 'compare' && bases?.refs.map(ref => <button key={ref} className="git-dd-item"
          aria-pressed={target === ref} onClick={() => selectBase(ref)}>{ref}{target === ref && <CheckIcon />}</button>)}
      </div>
    </ActionSheet>
  </>;
}

function Commits({visible,repo,branch,open,revision,hidden}: {visible:boolean;repo:string;branch:string;open:(hash:string)=>void;revision:number;hidden:boolean}) {
  const [limit,setLimit] = useState(20);
  const [rows,setRows] = useState<GitCommitSummary[] | null>(null);
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    setFailed(false);
    gitLog(repo,{limit,...(branch ? {ref:branch} : {})}).then(parseGitLog).then(next => {
      if (live) setRows(next);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [visible,repo,branch,limit,revision,retry]);
  const more = !failed && rows && rows.length >= limit && limit < 500;
  return <div hidden={hidden} className="git-scroll git-history" onScroll={event => {
    const el = event.currentTarget;
    if (more && el.scrollHeight - el.scrollTop - el.clientHeight < 80) setLimit(limit + 20);
  }}>
    {failed && <div className="git-error" role="alert">{t('git.historyFailed')}{' '}
      <button type="button" className="fontbtn" onClick={() => setRetry(n => n + 1)}>{t('common.retry')}</button>
    </div>}
    {!rows ? !failed && <div className="git-loading">{t('common.loading')}</div>
      : !rows.length ? !failed && <div className="git-empty">{t('git.noCommits')}</div>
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
