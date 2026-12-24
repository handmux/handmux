import { Fragment, useEffect, useState } from 'react';
import { fetchDir } from '../api.js';
import { joinPath } from '../docPath.js';
import { t } from '../i18n';
import { getBrowserCollapseHidden, getBrowserSort } from '../storage.js';
import { isHiddenEntry, parseDirectoryListing, sortEntries, type DirectoryListing } from './FileBrowser.js';
import { ChevronDownIcon, ChevronRightIcon, FileIcon, FolderIcon, ImageIcon } from './icons.js';

interface TreeProps {
  path: string;
  selected: string;
  listing?: DirectoryListing | undefined;
  onFile(path: string, pin: boolean): void;
  expanded: ReadonlySet<string>;
  onExpand(path: string): void;
}

export function FileTree(props: TreeProps) {
  return <nav className="file-tree" aria-label={t('filemanager.directory')}>
    <div className="file-tree-root" title={props.path}><FolderIcon /><span>{props.path}</span></div>
    <Branch {...props} depth={0} />
  </nav>;
}

// Render only explicitly expanded subdirectories. The Files tab already owns
// the root listing while it's visible, including uploads and manual refreshes.
function Branch({path, listing, depth, ...tree}: TreeProps & {depth: number}) {
  const [loaded, setLoaded] = useState<DirectoryListing>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(200);
  useEffect(() => {
    if (listing) return;
    let live = true;
    setFailed(false);
    void fetchDir(path).then(parseDirectoryListing).then(dir => {
      if (live) setLoaded(dir);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [listing, path, attempt]);
  const dir = listing ?? loaded;
  const paddingInlineStart = 8 + Math.min(depth, 7)*13;
  if (failed && !listing) return <button type="button" style={{paddingInlineStart}}
    onClick={() => setAttempt(n => n+1)}>{t('filebrowser.openDirFailed')} · {t('common.retry')}</button>;
  if (!dir) return <small style={{paddingInlineStart}}>{t('common.loading')}</small>;
  const collapseHidden = getBrowserCollapseHidden();
  const entries = sortEntries(collapseHidden ? dir.entries.filter(e => !isHiddenEntry(e.name)) : dir.entries, getBrowserSort());
  if (!entries.length) return <small style={{paddingInlineStart}}>
    {t(dir.entries.length ? 'filebrowser.onlyHidden' : 'filebrowser.emptyDir')}
  </small>;
  return <>{entries.slice(0,limit).map(entry => {
    const child = joinPath(path, entry.name);
    const folder = entry.type === 'dir';
    const expanded = folder && tree.expanded.has(child);
    return <Fragment key={child}>
      <button type="button" title={child} style={{paddingInlineStart}}
        aria-current={tree.selected === child ? 'true' : undefined} aria-expanded={folder ? expanded : undefined}
        onClick={() => folder ? tree.onExpand(child) : tree.onFile(child, false)}
        onDoubleClick={() => { if (!folder) tree.onFile(child, true); }}>
        {folder ? expanded ? <ChevronDownIcon /> : <ChevronRightIcon /> : entry.type === 'image' ? <ImageIcon /> : <FileIcon />}
        <span>{entry.name}</span>
      </button>
      {expanded && <Branch {...tree} path={child} depth={depth+1} />}
    </Fragment>;
  })}
  {entries.length > limit && <button type="button" style={{paddingInlineStart}} onClick={() => setLimit(n => n+200)}>
    {t('git.more')}
  </button>}</>;
}
