import { useEffect, useRef, useState } from 'react';
import { gitStatus } from '../api.js';
import { parseGitStatus } from '../gitContracts.js';
import { ChevronDownIcon, ChevronRightIcon, FolderIcon } from './icons.js';
import { t } from '../i18n';
import type { GitEntry } from './GitReader.js';

// A partially staged path is reviewable twice, against different snapshots.
function conflict({x,y}: GitEntry) {
  return ['DD','AU','UD','UA','DU','AA','UU'].includes(x+y);
}

export function workingEntries(changes: GitEntry[]) {
  const conflicts: GitEntry[] = [], staged: GitEntry[] = [], unstaged: GitEntry[] = [], untracked: GitEntry[] = [];
  for (const file of changes) {
    if (conflict(file)) conflicts.push(file);
    else if (file.x === '?') untracked.push({...file,untracked:true});
    else {
      if (file.y.trim()) {
        const {oldPath,...rest} = file;
        unstaged.push({...rest,unstaged:true,...(oldPath && file.y === 'R' ? {oldPath} : {})});
      }
      if (file.x.trim()) staged.push({...file,staged:true});
    }
  }
  return [...conflicts,...unstaged,...staged,...untracked];
}

function group(entry: GitEntry) {
  if (entry.commit || entry.head) return '';
  if (conflict(entry)) return 'conflicts';
  if (entry.untracked) return 'untracked';
  return entry.staged ? 'staged' : 'unstaged';
}

type Folder = GitEntry[] | 'pending' | 'error' | 'large';
type Props = {
  repo: string;
  entries: GitEntry[];
  revision?: number;
  onRead: (entries: GitEntry[], index: number) => void;
};

export function GitChanges({repo, entries, onRead, revision = 0}: Props) {
  const [limits, setLimits] = useState(new Map<string,number>());
  const [folders, setFolders] = useState(new Map<string, Folder>());
  function update(path: string, state?: Folder) {
    setFolders(prev => {
      if (state && state !== 'pending' && !prev.has(path)) return prev;
      const next = new Map(prev);
      if (state) next.set(path, state);
      else for (const key of next.keys()) if (key.startsWith(path)) next.delete(key);
      return next;
    });
  }
  const generation = useRef(revision);
  const pending = useRef(new Map<string, symbol>());
  useEffect(() => {
    if (generation.current === revision) return;
    generation.current = revision;
    for (const path of folders.keys()) void load(path);
  }, [revision]);

  function toggle(path: string) {
    const previous = folders.get(path);
    if (previous === 'pending') return;
    if (Array.isArray(previous)) { update(path); return; }
    update(path, 'pending');
    void load(path);
  }
  async function load(path: string) {
    // A folder can be collapsed and reopened during a refresh of the same revision.
    const request = Symbol();
    pending.current.set(path, request);
    let result: Folder;
    try {
      const children = parseGitStatus(await gitStatus(repo, path));
      if (children.some(c => !c.path.startsWith(path) || c.path === path || c.x !== '?')) throw Error();
      result = children.map(c => ({...c, untracked: true}));
    } catch (err) {
      result = (err as {status?:number})?.status === 413 ? 'large' : 'error';
    }
    if (pending.current.get(path) !== request) return;
    pending.current.delete(path);
    if (generation.current === revision) update(path, result);
  }

  const files: GitEntry[] = [];
  const grouped = entries.some(c => c.staged || conflict(c));
  function rows(items: GitEntry[], parent = '', depth = 0): React.ReactNode {
    const limit = limits.get(parent) ?? 100;
    return <>{items.slice(0,limit).map((entry,i) => {
      const {path} = entry;
      const directory = entry.untracked && path.endsWith('/');
      const children = folders.get(path);
      const index = directory ? -1 : files.push(entry) - 1;
      const status = conflict(entry) ? 'U' : entry.unstaged ? entry.y : entry.x.trim() || entry.y.trim();
      const label = group(entry);
      const added = entry.staged ? entry.stagedAdded : entry.added;
      const removed = entry.staged ? entry.stagedRemoved : entry.removed;
      return <div key={label + '/' + path}>
        {!depth && label && grouped && (!i || group(items[i-1]!) !== label) &&
          <div className="git-group">{t('git.' + label)}</div>}
        <button className="git-row" style={{paddingInlineStart: 14 + Math.min(depth, 5)*14}}
          aria-expanded={directory ? Array.isArray(children) : undefined}
          onClick={() => directory ? void toggle(path) : onRead(files, index)}>
          <span className={'git-badge git-badge-' + (status === '?' ? 'q' : status.toLowerCase())}
            title={entry.untracked ? t('git.untracked') : undefined}>{directory ? <FolderIcon /> : status}</span>
          <span className="git-row-path" title={path}>{entry.oldPath && entry.oldPath + ' → '}{path.slice(parent.length)}</span>
          {added != null && removed != null && (added > 0 || removed > 0) &&
            <span className="git-numbers"><span className="git-badge-a">+{added}</span> <span className="git-badge-d">−{removed}</span></span>}
          {entry.untracked && !depth && !grouped && <span className="git-meta">{t('git.untracked')}</span>}
          <span className="git-chevron">{children === 'pending' ? '…' : Array.isArray(children) ? <ChevronDownIcon /> : <ChevronRightIcon />}</span>
        </button>
        {children === 'large' && <div className="git-notice">{t('git.folderLarge')}</div>}
        {children === 'error' && <button className="fontbtn" onClick={() => void toggle(path)}>{t('git.errReadDir')} · {t('common.retry')}</button>}
        {Array.isArray(children) && (children.length ? rows(children, path, depth+1) : <div className="git-empty">{t('git.reader.missing')}</div>)}
      </div>;
    })}
      {items.length > limit && <button className="git-action git-more"
        onClick={() => setLimits(prev => new Map(prev).set(parent,limit+100))}>{t('git.more')}</button>}
    </>;
  }
  return <div className="git-list">{rows(entries)}</div>;
}
