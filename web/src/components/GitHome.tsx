import { useEffect, useState } from 'react';
import { gitWorktree, gitBranches, gitLog, gitStats, gitStatus } from '../api.js';
import { parseGitBranches, parseGitLog, parseGitStats, parseGitStatus, type GitBranch, type GitChange, type GitCommitSummary } from '../gitContracts.js';
import { gitBases, gitCompare, gitWorktrees, type GitWorktree } from '../gitReview.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { GitChanges, workingEntries } from './GitChanges.js';
import type { GitEntry } from './GitReader.js';
import ActionSheet from './ActionSheet.js';
import { RefreshIcon } from './icons.jsx';

interface HomeProps {
  root: string;
  history: boolean;
  onHistory: (history: boolean) => void;
  onCommit: (repo: string, hash: string) => void;
  onRead: (repo: string, entries: GitEntry[], index: number) => void;
}

type Picker = 'trees' | 'history' | 'compare';
type Bases = Awaited<ReturnType<typeof gitBases>>;
type Comparison = Awaited<ReturnType<typeof gitCompare>>;

export function GitHome(props: HomeProps) {
  const [root, setRoot] = useState<string | null>(null);
  const [selected, select] = useState('');
  const [branch, setBranch] = useState('');
  const [target, setTarget] = useState('');
  // Older saved bindings may point at a nested directory. Resolve before opening files.
  useEffect(() => {
    let live = true;
    gitWorktree(props.root).then(tree => {
      if (live) setRoot(tree?.path || props.root);
    }).catch(() => { if (live) setRoot(props.root); });
    return () => { live = false; };
  }, [props.root]);
  const repo = selected || root;
  const [revision, setRevision] = useState(0);
  const [trees, setTrees] = useState<GitWorktree[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    if (!root) return;
    gitWorktrees(root, controller.signal).then(list => {
      if (!controller.signal.aborted) { setTrees(list); setFailed(false); }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [root, revision]);

  if (!root || !repo) return <div className="git-loading">{t('common.loading')}</div>;
  return <Repository key={JSON.stringify([repo,revision])} {...props} root={root} repo={repo} trees={trees}
    branch={branch} setBranch={setBranch} target={target} setTarget={setTarget}
    failed={failed} select={path => {
      if (path === repo) return;
      setBranch(''); setTarget(''); select(path);
    }} refresh={() => setRevision(n => n + 1)} />;
}

interface RepoProps extends HomeProps {
  branch: string;
  setBranch: (branch:string) => void;
  target: string;
  setTarget: (target:string) => void;
  repo: string;
  trees: GitWorktree[];
  failed: boolean;
  select: (repo: string) => void;
  refresh: () => void;
}

function Repository({repo,root,branch,setBranch,target,setTarget,trees,failed,select,refresh,history,onHistory,onCommit,onRead}: RepoProps) {
  const [changes, setChanges] = useState<GitChange[] | null>(null);
  const [branches, setBranches] = useState<GitBranch[]>([]);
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
    gitStatus(repo).then(parseGitStatus).then(list => {
      if (signal.aborted) return;
      setChanges(list);
      if (!list.some(c => c.x !== '?')) return;
      // Stats are optional and must never block the file list.
      void (async () => {
        const stats = new Map(parseGitStats(await gitStats(repo)).map(stat => [stat.path,stat]));
        if (!signal.aborted) setChanges(list.map(c => ({...c,...stats.get(c.path)})));
      })().catch(() => {});
    }).catch(() => { if (!signal.aborted) setError(true); });
    gitBranches(repo).then(parseGitBranches).then(list => {
      if (!signal.aborted) setBranches(list);
    }).catch(() => { if (!signal.aborted) setError(true); });
    gitBases(repo,signal).then(data => {
      if (signal.aborted) return;
      let saved = '';
      try { saved = localStorage.getItem(key) || ''; } catch { /* storage disabled */ }
      setBases(data.refs.includes(saved) ? {...data,preferred:saved} : data);
    }).catch(() => { if (!signal.aborted) setBasesFailed(true); });
    return () => controller.abort();
  }, [repo,key]);

  // The list is inexpensive. Only scan other working directories when the picker opens.
  useEffect(() => {
    if (picker !== 'trees') return;
    let stopped = false;
    const queue = trees.filter(w => w.path !== repo);
    async function scan() {
      while (!stopped) {
        const next = queue.shift();
        if (!next) return;
        const count = await gitStatus(next.path).then(parseGitStatus).then(items => items.length).catch(() => null);
        if (!stopped) setCounts(prev => new Map(prev).set(next.path,count));
      }
    }
    void scan(); void scan();
    return () => { stopped = true; };
  }, [picker, trees, repo]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    gitCompare(repo,target,controller.signal).then(result => {
      if (!controller.signal.aborted) setComparison(result);
    }).catch(reason => {
      if (!controller.signal.aborted) setCompareError(t(
        ['no common ancestor','ambiguous base','no commits'].includes(reason?.message) ? 'git.noBase' : 'git.compareFailed'));
    });
    return () => controller.abort();
  }, [repo,target,attempt]);

  function compare(ref: string) {
    setPicker(null);
    if (target === ref && !compareError) return;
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
  const shown = history && branch ? branch : name;
  const info = branches.find(b => b.name === shown);
  const showTrees = trees.length > 1 || repo !== root;
  return <>
    <div className="git-branch-bar">
      <span className="git-branch-bar-name">
        <span className="git-branch-glyph">⎇</span>
        <span className="git-row-path" title={shown}>{shown}</span>
        {!!info?.ahead && <span className="git-ahead">↑{info.ahead}</span>}
        {!!info?.behind && <span className="git-behind">↓{info.behind}</span>}
      </span>
      {showTrees && <button className="git-action git-trees" onClick={() => setPicker('trees')}>{t('git.trees')} {trees.length} ⌄</button>}
      <button className="git-action git-refresh" aria-label={t('git.refresh')} onClick={refresh}><RefreshIcon /></button>
    </div>
    <div className="git-segments">
      <button aria-pressed={!history} onClick={() => onHistory(false)}>{t('git.changes')}{!!changes?.length && !target && ' ' + changes.length}</button>
      <button aria-pressed={history} onClick={() => onHistory(true)}>{t('git.commits')}</button>
    </div>
    {failed && <div className="git-notice">{t('git.treeFailed')}</div>}
    {error && <div className="git-error">{t('git.statusFailed')} <button className="fontbtn" onClick={refresh}>{t('common.retry')}</button></div>}
    {history ? <>
      <button className="git-action git-branch-trigger" onClick={() => setPicker('history')}>{t('git.history')} ⌄</button>
      <Commits key={branch} repo={repo} branch={branch} open={hash => onCommit(repo,hash)} />
    </> : <>
      {basesFailed && <div className="git-notice">{t('git.compareFailed')}</div>}
      {(target || !!bases?.refs.length) && <div className="git-range">
        {target && <button className="git-action" onClick={() => compare('')}>‹ {t('git.local')} {changes?.length}</button>}
        <button className="git-action git-compare" aria-pressed={!!target} onClick={() => !target && bases?.preferred ? compare(bases.preferred) : setPicker('compare')}>
          {target ? t('git.against',{ref:target}) + ' ⌄' : bases?.preferred ? t('git.against',{ref:bases.preferred}) : t('git.compare') + ' ⌄'}
        </button>
      </div>}
      <div key={target} className="git-scroll">
        {target ? compareError ? <div className="git-error">{compareError}</div>
          : !comparison ? <div className="git-loading">{t('common.loading')}</div>
          : !comparison.files.length ? <div className="git-empty">{t('git.noDiff')}</div>
          : <GitChanges repo={repo} entries={comparison.files.map(file => ({...file,base:comparison.base,head:comparison.head}))} onRead={read} />
        : changes === null ? !error && <div className="git-loading">{t('common.loading')}</div>
          : changes.length ? <GitChanges repo={repo} entries={workingEntries(changes)} onRead={read} />
          : <div className="git-empty">{t('git.cleanTree')} <button className="git-action" onClick={() => {setBranch(''); onHistory(true);}}>{t('git.recent')} ›</button></div>}
      </div>
    </>}
    <ActionSheet open={!!picker} title={picker ? t('git.' + picker) : ''} onClose={() => setPicker(null)}>
        <div className="git-dd-menu">
          {picker === 'trees' && trees.map(w => {
            const count = w.path === repo ? changes?.length : counts.get(w.path);
            return <button key={w.path} className="git-dd-item" aria-pressed={w.path === repo} onClick={() => { setPicker(null); select(w.path); }}>
              <span className="git-commit-main">
                <strong>{w.branch || w.head.slice(0,8)} {w.main && t('git.mainTree')} {w.locked && t('git.locked')}</strong>
                <span className="git-tree-path">{w.path}</span>
              </span>
              <span>{count == null ? count === null ? '—' : '…' : count ? t('git.items',{n:count}) : t('git.cleanTree')}</span>
            </button>;
          })}
          {picker === 'history' && <>
            {!current && <button className="git-dd-item" onClick={() => {setBranch(''); setPicker(null);}}>HEAD</button>}
            {branches.map(b => <button key={b.name} className="git-dd-item" aria-pressed={shown === b.name}
              onClick={() => {setBranch(b.current ? '' : b.name); setPicker(null);}}>
              <span className="git-row-path">{b.name}</span>{b.current && t('git.currentBranch')}
              {b.upstream && <span className="git-branch-up">{b.upstream} ↑{b.ahead} ↓{b.behind}</span>}
            </button>)}
          </>}
          {picker === 'compare' && bases?.refs.map(ref => <button key={ref} className="git-dd-item"
            aria-pressed={target === ref} onClick={() => compare(ref)}>{ref}</button>)}
        </div>
    </ActionSheet>
  </>;
}

function Commits({repo,branch,open}: {repo:string;branch:string;open:(hash:string)=>void}) {
  const [limit,setLimit] = useState(20);
  const [rows,setRows] = useState<GitCommitSummary[] | null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    gitLog(repo,{limit,...(branch ? {ref:branch} : {})}).then(parseGitLog).then(next => {
      if (live) setRows(next);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [repo,branch,limit]);
  const more = rows && rows.length >= limit && limit < 500;
  return <div className="git-scroll git-history" onScroll={event => {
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
        </button>)}
    {more && <button className="git-action git-more" onClick={() => setLimit(limit+20)}>{t('git.pullToLoadMore')}</button>}
  </div>;
}
