import { useEffect, useRef, useState } from 'react';
import type { GitBranch } from '../gitContracts.js';
import { gitFetch } from '../gitReview.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { t } from '../i18n';
import ActionSheet from './ActionSheet.js';
import { ArrowUpIcon, ChevronDownIcon, GitIcon, GlobeIcon, RefreshIcon } from './icons.js';

interface Props {
  repo: string;
  name: string;
  selected: string;
  branches: GitBranch[];
  remoteBranches: string[];
  remotes: string[];
  onSelect: (ref: string) => void;
  onRefresh: () => void;
  refreshState: 'pending' | 'failed' | 'ready';
}

function Difference({branch}: {branch: GitBranch}) {
  if (branch.upstreamGone || !branch.upstream) {
    return <span className="git-meta">{t(branch.upstreamGone ? 'git.upstreamGone' : 'git.localOnly')}</span>;
  }
  if (!branch.ahead && !branch.behind) return null;
  const description = [branch.upstream, t('project.page.gitAhead', {count: branch.ahead}),
    t('project.page.gitBehind', {count: branch.behind})].join(' · ');
  return <span className="git-divergence" role="img" title={description} aria-label={description}>
    {branch.ahead > 0 && <span className="git-ahead"><ArrowUpIcon />{branch.ahead}</span>}
    {branch.behind > 0 && <span className="git-behind"><ArrowUpIcon />{branch.behind}</span>}
  </span>;
}

export function GitBranches({repo,name,selected,branches,remoteBranches,remotes,onSelect,onRefresh,refreshState}: Props) {
  const [open,setOpen] = useState(false);
  const [confirming,setConfirming] = useState(false);
  const [updated,setUpdated] = useState('');
  const current = branches.find(b => b.current);
  const remote = selected.startsWith('refs/remotes/');
  const label = selected ? selected.slice(remote ? 'refs/remotes/'.length : 'refs/heads/'.length) : name;
  const local = remote ? undefined : selected ? branches.find(b => b.name === label) : current;
  const tracking = remote ? label : local?.upstream;
  const preferred = remotes.find(r => tracking?.startsWith(r + '/'));
  const close = () => { setOpen(false); setUpdated(''); setConfirming(false); };
  useBackButton(open, close);
  const choose = (ref: string) => { close(); onSelect(ref); };
  return <>
    <button className="git-action git-branch-trigger" aria-haspopup="dialog" title={t('git.history')}
      onClick={() => setOpen(true)}>
      <GitIcon /><span className="git-branch-name">{label}</span>
      {local && <Difference branch={local} />}
      {remote && <span className="git-meta">{t('git.remote')}</span>}
      <ChevronDownIcon />
    </button>
    <ActionSheet open={open} title={t('git.history')} onClose={close}>
      {remotes.length > 0 && <div className="git-fetch-row">
        <span className="git-meta" role="status">{refreshState === 'failed' ? t('git.treeFailed')
          : refreshState === 'pending' ? t('common.loading') : updated ? t('git.fetched',{remote:updated}) : t('git.cached')}</span>
        {refreshState === 'failed' ? <button className="git-action" onClick={onRefresh}>{t('common.retry')}</button>
          : <button className="git-action git-fetch" aria-label={t('git.fetch')} title={t('git.fetch')}
            disabled={refreshState === 'pending'} onClick={() => { setUpdated(''); setConfirming(true); }}><RefreshIcon /></button>}
      </div>}
      <div className="git-dd-menu">
        <div className="git-group">{t('git.localBranches')}</div>
        {!current && <button className="git-dd-item git-branch-item" aria-pressed={!selected} onClick={() => choose('')}>
          <GitIcon />{name}
        </button>}
        {branches.map(b => <button key={b.name} className="git-dd-item git-branch-item"
          aria-pressed={!remote && local === b} onClick={() => choose(b.current ? '' : 'refs/heads/' + b.name)}>
          <GitIcon />
          <span className="git-commit-main">
            <span className="git-row-path">{b.name}</span>
            {b.upstream && <span className="git-meta">{b.upstream}</span>}
          </span>
          {b.current && <span className="git-meta">{t('git.currentBranch')}</span>}
          <Difference branch={b} />
        </button>)}
        {!!remoteBranches.length && <div className="git-group">{t('git.remoteBranches')}</div>}
        {remoteBranches.map(ref => <button key={'refs/remotes/'+ref} className="git-dd-item git-branch-item"
          aria-pressed={remote && label === ref} onClick={() => choose('refs/remotes/' + ref)}>
          <GlobeIcon /><span className="git-row-path">{ref}</span>
        </button>)}
      </div>
    </ActionSheet>
    {confirming && <FetchDialog repo={repo} remotes={remotes} preferred={preferred}
      onClose={pending => { setConfirming(false); if (pending) onRefresh(); }}
      onSuccess={ref => { setConfirming(false); setUpdated(ref); onRefresh(); }} />}
  </>;
}

function fetchFailure(reason: unknown) {
  switch (reason instanceof Error ? reason.message : '') {
    case 'fetch auth': return t('git.fetchAuth');
    case 'fetch network': return t('git.fetchNetwork');
    case 'fetch access': return t('git.fetchAccess');
    case 'fetch host key': return t('git.fetchHostKey');
    case 'fetch busy': return t('git.fetchBusy');
    case 'fetch timed out':
    case '/api/git/fetch -> timeout': return t('git.fetchTimeout');
    case 'unsupported remote': return t('git.fetchUnsupported');
    case 'bad remote':
    case 'repository unavailable': return t('git.fetchMissing');
    default: return t('git.fetchFailed');
  }
}

function FetchDialog({repo,remotes,preferred,onClose,onSuccess}: {
  repo: string; remotes: string[]; preferred: string | undefined; onClose: (pending: boolean) => void; onSuccess: (remote: string) => void;
}) {
  const [remote,setRemote] = useState(preferred ?? (remotes.includes('origin') ? 'origin' : remotes[0] ?? ''));
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const cancel = () => { const pending = request.current; pending?.abort(); onClose(!!pending); };
  useBackButton(true, cancel);
  useModalFocusTrap({active:true,dialogRef,initialFocusRef:cancelRef,returnFocusRef:triggerRef});
  useEffect(() => () => request.current?.abort(), []);
  const available = remotes.includes(remote);
  async function confirm() {
    if (!available || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      await gitFetch(repo, remote, controller.signal);
      if (!controller.signal.aborted) onSuccess(remote);
    } catch (reason) {
      if (!controller.signal.aborted) { setError(fetchFailure(reason)); setBusy(false); }
    } finally { request.current = null; }
  }
  return <div className="settings-confirm-backdrop" onClick={e => { if (e.target === e.currentTarget) cancel(); }}>
    <section className="settings-confirm git-fetch-dialog" role="alertdialog" aria-modal="true"
      aria-labelledby="git-fetch-title" aria-describedby="git-fetch-body" ref={dialogRef} tabIndex={-1}>
      <h2 id="git-fetch-title">{t('git.fetch')}</h2>
      <p className="git-fetch-path">{repo}</p>
      {remotes.length > 1 && <div className="git-fetch-remotes" role="group" aria-label={t('git.remote')}>
        {remotes.map(r => <button className="fontbtn" key={r} aria-pressed={remote === r} disabled={busy}
          onClick={() => { setRemote(r); setError(''); }}>{r}</button>)}
      </div>}
      <p id="git-fetch-body">{t('git.fetchConfirm',{remote})}</p>
      {(!available || error) && <p role="alert">{available ? error : t('git.fetchMissing')}</p>}
      <div className="settings-confirm-actions">
        <button ref={cancelRef} onClick={cancel}>{t('common.cancel')}</button>
        <button disabled={busy || !available} onClick={confirm}>{t(busy ? 'git.fetching' : 'git.fetchRun')}</button>
      </div>
    </section>
  </div>;
}
