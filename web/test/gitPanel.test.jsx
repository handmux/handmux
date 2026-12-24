// web/test/gitPanel.test.jsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { t } from '../src/i18n';
import { formatRelativeTime } from '../src/format.js';
import { waitFor } from '@testing-library/react';
import { useExitConfirm } from '../src/hooks/useExitConfirm.js';
import { createRoot } from 'react-dom/client';

vi.mock('../src/gitReview.js', () => ({
  gitFetch: vi.fn(),
  gitWorktrees: vi.fn(async () => []),
  gitBases: vi.fn(async () => ({refs:[],preferred:null})),
  gitCompare: vi.fn(),
  gitWatch: vi.fn(async () => 'stable'),
}));

vi.mock('../src/api.js', () => ({
  UnauthorizedError: class extends Error {},
  fetchPaneCwd: vi.fn(async () => ({ cwd: '/home/u/proj' })),
  gitWorktree: vi.fn(async path => ({path})),
  gitRepos: vi.fn(async () => ({ repos: [{ name: 'proj', path: '/home/u/proj', branch: 'main', dirty: false }] })),
  gitStats: vi.fn(async () => ({stats:[]})),
  gitStatus: vi.fn(async () => ({ changes: [{ x: 'M', y: ' ', path: 'src/a.js' }] })),
  gitLog: vi.fn(async () => ({ commits: [{ hash: 'abc123', short: 'abc123', subject: 'init', author: 'me', relDate: '1d' }] })),
  gitBranches: vi.fn(async () => ({ branches: [{ name: 'main', current: true, upstream: 'origin/main', ahead: 1, behind: 0 }] })),
  gitDiff: vi.fn(async () => ({ diff: 'diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new\n', truncated: false })),
  gitCommit: vi.fn(async () => ({ message: 'init', files: [{ x: 'A', y: ' ', path: 'src/a.js' }] })),
  // DirPicker (embedded) → FileBrowser reads fetchDir.
  fetchDir: vi.fn(async (p) => ({ path: p || '/home/u', home: '/home/u', parent: null, entries: [] })),
  downloadFile: vi.fn(async () => {}),
  uploadFile: vi.fn(async () => ({ name: 'x', size: 1 })),
}));

let store = [];
vi.mock('../src/storage.js', () => ({
  getGitRepos: vi.fn((_win) => store),
  addGitRepos: vi.fn((_win, paths) => { for (const p of paths) if (!store.includes(p)) store.push(p); return [...store]; }),
  removeGitRepo: vi.fn((_win, p) => { store = store.filter((x) => x !== p); return [...store]; }),
  replaceGitRepo: vi.fn((_win, path, root) => { store = store.map(p => p === path ? root : p); }),
  // FileBrowser (inside DirPicker) touches these.
  getBrowseDir: vi.fn(() => null), setBrowseDir: vi.fn(),
  getBrowserSort: vi.fn(() => 'default'), setBrowserSort: vi.fn(),
  getBrowserCollapseHidden: vi.fn(() => false), setBrowserCollapseHidden: vi.fn(),
  // DiffView's font-size stepper. DOC_FONT_SIZES is read at module-eval time, so it must be a real array.
  getDiffFontIndex: vi.fn(() => 4), setDiffFontIndex: vi.fn(),
  DOC_FONT_SIZES: [10, 11, 12, 13, 14, 16, 18, 20, 22],
}));

import GitPanel, { basename } from '../src/components/GitPanel.jsx';

let container, root, initialHistoryState;
beforeEach(() => { initialHistoryState = history.state; store = []; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => {
  act(() => root.unmount()); container.remove(); vi.clearAllMocks();
  await waitFor(() => expect(history.state).toEqual(initialHistoryState));
});

const render = (props) => act(async () => root.render(<GitPanel onClose={vi.fn()} windowId="w1" {...props} />));
const settle = async () => { await act(async () => {}); await act(async () => {}); await act(async () => {}); };
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];
// Faithful hardware-Back: actually traverse jsdom history (which fires popstate), not a bare dispatch.
const back = async () => {
  await act(async () => {
    await new Promise((res) => {
      const h = () => { window.removeEventListener('popstate', h); res(); };
      window.addEventListener('popstate', h);
      window.history.back();
      setTimeout(res, 150); // fallback so a boundary no-op back can't hang the suite
    });
  });
  await settle();
};


describe('GitPanel', () => {
  it('keeps Git on the opening pane until explicitly reopened, including a cd on the same pane', async () => {
    const api = await import('../src/api.js');
    api.fetchPaneCwd.mockResolvedValueOnce({cwd:'/home/u/proj'}).mockResolvedValueOnce({cwd:'/backend'}).mockResolvedValueOnce({cwd:'/docs'});
    await render({open:true, pane:'%1', docked:true});
    await render({open:true, pane:'%2', docked:true});
    expect(api.fetchPaneCwd).toHaveBeenCalledTimes(1);
    expect(q('.git-tab.active').textContent).toContain('proj');
    await render({open:false, pane:'%2', docked:true});
    await render({open:true, pane:'%2', docked:true});
    expect(q('.git-tab.active').textContent).toContain('backend');
    await render({open:false, pane:'%2', docked:true});
    await render({open:true, pane:'%2', docked:true});
    expect(q('.git-tab.active').textContent).toContain('docs');
  });

  it('discovers child repositories at the new pane directory even with an older binding', async () => {
    store = ['/old'];
    const api = await import('../src/api.js');
    api.fetchPaneCwd.mockResolvedValueOnce({cwd:'/workspace'});
    api.gitWorktree.mockResolvedValueOnce(null);
    api.gitRepos.mockResolvedValueOnce({repos:[{path:'/workspace/api',name:'api'},{path:'/workspace/web',name:'web'}]});
    await render({open:true,pane:'%2',docked:true});
    expect(api.gitRepos).toHaveBeenCalledWith('/workspace');
    expect(q('.git-tab.active').textContent).toContain('api');
    expect(qa('.git-tab-label').map(tab => tab.textContent)).toEqual(['old','api','web']);
  });

  it('keeps commits on a paging failure and retries only the failed read', async () => {
    const api = await import('../src/api.js');
    store = ['/repo'];
    const commits = Array.from({length:20},(_,i)=>({hash:String(i),short:String(i),subject:'commit '+i,author:'a',relDate:'today'}));
    api.gitLog.mockResolvedValueOnce({commits}).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({commits:[...commits,{...commits[0],hash:'new'}]});
    await render({open:true,docked:true});
    await act(async () => q('.git-history .git-more').click());
    expect(qa('.git-commit-row')).toHaveLength(20);
    await act(async () => q('.git-history .git-error button').click());
    expect(qa('.git-commit-row')).toHaveLength(21);
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:40});
  });

  it('navigates a docked diff locally and keeps its selection when switching tools', async () => {
    store = ['/home/u/proj'];
    const onClose = vi.fn();
    await render({open:true,docked:true,onClose});
    expect(q('.desktop-tool-sheet.git-sheet.open')).toBeTruthy();
    expect(q('.file-min')).toBeNull();
    await act(async () => q('.git-row').click());
    const diff = q('.git-reader-content');
    await act(async () => diff.querySelector('.git-reader-gutter').click());
    expect(q('.git-diff-line.selected')).toBeTruthy();
    expect(history.state).toEqual(initialHistoryState);
    await render({open:false,docked:true,onClose});
    expect(q('.desktop-tool-sheet').hasAttribute('inert')).toBe(true);
    await render({open:true,docked:true,onClose});
    expect(q('.git-reader-content')).toBe(diff);
    expect(q('.git-diff-line.selected')).toBeTruthy();
    await act(async () => q('.git-back').click());
    expect(q('.git-row')).toBeTruthy();
    expect(q('.git-reader-content')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(history.state).toEqual(initialHistoryState);
  });

  it('pauses docked Git requests while hidden and refreshes once on return', async () => {
    const api = await import('../src/api.js');
    store = ['/home/u/proj'];
    await render({open:true,docked:true});
    api.gitStatus.mockClear();
    api.gitLog.mockClear();
    await render({open:false,docked:true});
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(api.gitStatus).not.toHaveBeenCalled();
    expect(api.gitLog).not.toHaveBeenCalled();
    await render({open:true,docked:true});
    expect(api.gitStatus).toHaveBeenCalledTimes(1);
    expect(api.gitLog).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'failure'])('ignores late repo picker %s after switching session windows', async outcome => {
    const api = await import('../src/api.js');
    const storage = await import('../src/storage.js');
    let finish;
    api.gitRepos.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === 'success'
        ? resolve({repos:[{name:'old',path:'/home/u/old',branch:'main',dirty:false}]})
        : reject(new Error('offline'));
    }));
    await render({open:true,docked:true});
    await act(async () => q('.git-tab-add').click());
    await act(async () => q('.browse-pick-confirm').click());
    expect(q('.dirpick-card')).toBeNull();
    expect(api.gitRepos).toHaveBeenCalledTimes(1);
    store = ['/home/u/new'];
    await render({open:true,docked:true,windowId:'w2'});
    await act(async () => finish());
    expect(storage.addGitRepos).not.toHaveBeenCalled();
    expect(qa('.git-tab-label').map(button => button.title)).toEqual(['/home/u/new']);
    expect(q('.git-error, .git-notice')).toBeNull();
  });

  it('does not resume a docked diff from a different window after hiding', async () => {
    store = ['/home/u/proj'];
    await render({open:true,docked:true});
    await act(async () => q('.git-row').click());
    expect(q('.git-reader-content')).toBeTruthy();
    await render({open:false,docked:true});
    store = ['/home/u/other'];
    await render({open:false,docked:true,windowId:'w2'});
    await render({open:true,docked:true,windowId:'w2'});
    expect(q('.git-reader-content')).toBeNull();
    expect(q('.git-row')).toBeTruthy();
  });

  it('restores one mobile Back level per docked Git page after narrowing', async () => {
    store = ['/home/u/proj'];
    await render({open:true,docked:true});
    await act(async () => q('.git-row').click());
    await render({open:true,docked:false});
    expect(q('.git-reader-content')).toBeTruthy();
    expect(q('.file-min')).toBeTruthy();
    await back();
    expect(q('.git-reader-content')).toBeNull();
    expect(history.state?.gitOverlay).toBe(true);
    await render({open:true,docked:true});
    await waitFor(()=>expect(history.state).toEqual(initialHistoryState));
  });

  it('expands untracked folders on demand and returns to the open folder', async () => {
    const api = await import('../src/api.js');
    store = ['/home/u/proj'];
    const folder = 'devtools/console/css/';
    const file = folder + 'theme.css';
    api.gitStatus.mockResolvedValueOnce({changes:[folder,'devtools/console/js/'].map(path => ({x:'?',y:'?',path}))})
      .mockResolvedValueOnce({changes:[{x:'?',y:'?',path:file}]});
    api.gitDiff.mockResolvedValueOnce({diff:'diff --git a/theme.css b/theme.css\n@@ -0,0 +1 @@\n+body {}\n',truncated:false});
    await render({open:true});
    await act(async () => q('.git-row').click());
    expect(api.gitStatus).toHaveBeenLastCalledWith(store[0],folder);
    expect(api.gitDiff).not.toHaveBeenCalled();
    await act(async () => qa('.git-row')[1].click());
    expect(api.gitDiff).toHaveBeenCalledWith(store[0],expect.objectContaining({path:file,untracked:true}));
    expect(q('.git-diff-add').textContent).toContain('body {}');
    await back();
    expect(q('.git-row').getAttribute('aria-expanded')).toBe('true');
    expect(qa('.git-row')[1].textContent).toContain('theme.css');
  });

  it.each(['success', 'failure'])('ignores a late folder refresh %s after collapse and reopen', async outcome => {
    const api = await import('../src/api.js');
    store = ['/repo'];
    const status = path => ({changes:[{x:'?', y:'?', path}]});
    const folder = 'src/';
    api.gitStatus.mockResolvedValueOnce(status(folder)).mockResolvedValueOnce(status('src/initial.ts'));
    await render({open:true});
    const toggle = () => act(async () => q('.git-row').click());
    await toggle();
    expect(q('.git-list').textContent).toContain('initial.ts');

    let finish;
    const delayed = new Promise((resolve, reject) => {
      finish = () => outcome === 'success' ? resolve(status('src/stale.ts')) : reject(new Error('offline'));
    });
    const refresh = (_, path) => path === folder ? delayed : Promise.resolve(status(folder));
    api.gitStatus.mockImplementationOnce(refresh).mockImplementationOnce(refresh)
      .mockResolvedValueOnce(status('src/current.ts'));
    await act(async () => q('.git-refresh').click());
    await toggle();
    await toggle();
    expect(q('.git-list').textContent).toContain('current.ts');
    await act(async () => finish());
    expect(q('.git-list').textContent).toContain('current.ts');
  });

  it('keeps partially staged changes separate with matching line counts', async () => {
    const api = await import('../src/api.js');
    store = ['/repo'];
    api.gitStatus.mockResolvedValueOnce({changes:[{path:'same.ts',x:'M',y:'M'}]});
    api.gitStats.mockResolvedValueOnce({summary:{added:3,removed:2},stats:[{path:'same.ts',added:2,removed:1,stagedAdded:4,stagedRemoved:3}]});
    await render({open:true});
    expect(q('.git-total').textContent).toBe('+3 −2');
    expect(qa('.git-numbers').map(el => el.textContent)).toEqual(['+2 −1','+4 −3']);
    await act(async () => qa('.git-row')[0].click());
    expect(api.gitDiff).toHaveBeenLastCalledWith('/repo',expect.objectContaining({unstaged:true}));
    await act(async () => qa('.git-reader-toolbar button')[1].click());
    expect(api.gitDiff).toHaveBeenLastCalledWith('/repo',expect.objectContaining({staged:true}));
  });

  it('opens the comparison page before choosing a base and reopens it with the saved selection', async () => {
    const review = await import('../src/gitReview.js');
    store = ['/repo'];
    review.gitBases.mockResolvedValueOnce({refs:['new-target'],preferred:null});
    await render({open:true});
    await act(async () => qa('.git-fold')[1].click());
    expect(q('.git-history').hidden).toBe(true);
    expect(q('.git-work-list').hidden).toBe(false);
    expect(q('.git-compare').textContent).toBe(t('git.compare'));
    expect(q('.git-compare svg')).toBeNull();
    await act(async () => q('.git-compare').click());
    expect(q('.git-comparison')).not.toBeNull();
    expect(q('.git-base').textContent).toContain(t('git.chooseBase'));
    expect(q('.git-comparison .git-loading')).toBeNull();
    expect(q('.git-dd-menu')).toBeNull();
    expect(review.gitCompare).not.toHaveBeenCalled();
    await act(async () => q('.git-base').click());
    expect(q('.git-dd-item').textContent).toBe('new-target');
    await back();
    expect(q('.git-dd-menu')).toBeNull();
    expect(q('.git-comparison')).not.toBeNull();
    await act(async () => q('.git-base').click());
    review.gitCompare.mockResolvedValue({base:'aa',head:'bb',commitCount:1,files:[]});
    await act(async () => q('.git-dd-item').click());
    expect(review.gitCompare).toHaveBeenCalledWith('/repo','new-target',expect.anything());
    expect(q('.git-result').textContent).toContain('1');
    await waitFor(() => expect(history.state?.gitOverlay).toBe(true));
    await back();
    expect(q('.git-comparison')).toBeNull();
    await act(async () => q('.git-compare').click());
    expect(q('.git-base').textContent).toContain('new-target');
    expect(q('.git-dd-menu')).toBeNull();
    expect(review.gitCompare).toHaveBeenCalledTimes(2);
    localStorage.removeItem('hm.git.base./repo');
  });

  it('selects a linked worktree for both the list and the pinned comparison, including refresh', async () => {
    const review = await import('../src/gitReview.js');
    const api = await import('../src/api.js');
    store = ['/main'];
    const trees = ['/main','/side'].map((path,i) => ({path,main:!i,branch:i?'topic':'main',head:'abc',locked:false,committedAt:Date.now()-7200000}));
    review.gitWorktrees.mockResolvedValueOnce(trees).mockResolvedValueOnce(trees);
    const bases = {refs:['origin/main'],preferred:'origin/main'};
    review.gitBases.mockResolvedValueOnce(bases).mockResolvedValueOnce(bases).mockResolvedValueOnce(bases);
    review.gitCompare.mockResolvedValue({base:'aa',head:'bb',commitCount:3,files:[{added:7,removed:1,x:'A',y:'',path:'new.ts'}]});
    await render({open:true});
    expect(api.gitStatus).not.toHaveBeenCalledWith('/side');
    await act(async () => q('.git-trees').click());
    expect(qa('.git-latest')[1].textContent).toBe(formatRelativeTime(trees[1].committedAt));
    const label = qa('.git-dd-item')[1].textContent;
    expect(label).toContain('topic');
    expect(q('.git-tree-path').textContent).toBe('/side');
    expect(label).not.toContain('init');
    expect(api.gitStatus).not.toHaveBeenCalledWith('/side');
    expect(api.gitLog).toHaveBeenCalledTimes(1);
    await act(async () => qa('.git-dd-item')[1].click());
    expect(q('.git-compare').textContent).toBe(t('git.compare'));
    expect(q('.git-compare svg')).toBeNull();
    await act(async () => q('.git-compare').click());
    expect(review.gitCompare).toHaveBeenCalledWith('/side','origin/main',expect.anything());
    await act(async () => q('.git-refresh').click());
    expect(review.gitCompare).toHaveBeenCalledTimes(2);
    expect(q('.git-result').textContent).toContain('3');
    expect(q('.git-result .git-total').textContent).toBe('+7 −1');
    await act(async () => q('.git-local-link').click());
    await act(async () => q('.git-local .git-list .git-row').click());
    expect(api.gitDiff).toHaveBeenCalledWith('/side',expect.objectContaining({path:'src/a.js'}));
    await back();
    expect(q('.git-local')).not.toBeNull();
    await back();
    expect(q('.git-comparison').hidden).toBe(false);
    await act(async () => q('.git-comparison .git-list .git-row').click());
    expect(api.gitDiff).toHaveBeenCalledWith('/side',expect.objectContaining({path:'new.ts',base:'aa',head:'bb'}));
  });

  it('shows paths relative to the main directory and keeps same-name branch pills after selection', async () => {
    const review = await import('../src/gitReview.js');
    const api = await import('../src/api.js');
    store = ['/repo'];
    const trees = [
      {path:'/repo/.worktrees/topic',branch:'topic',main:false},
      {path:'/repo',branch:'main',main:true},
      {path:'/repo-other/fix',branch:'release',main:false},
    ].map(tree => ({...tree,head:'abc',locked:false}));
    review.gitWorktrees.mockResolvedValueOnce(trees);
    await render({open:true});
    await act(async () => q('.git-trees').click());
    const rows = qa('.git-tree-item');
    expect(rows.map(row => row.querySelector('.git-tree-path')?.textContent)).toEqual([
      '.worktrees/topic', undefined, '/repo-other/fix',
    ]);
    expect(rows[1].getAttribute('aria-pressed')).toBe('true');
    expect(q('.git-tree-item > svg')).toBeNull();
    expect(rows[0].querySelector('.git-branch-same svg')).not.toBeNull();
    expect(rows[2].querySelector('.git-branch-pill').textContent).toBe('release');
    api.gitBranches.mockResolvedValueOnce({branches:[{name:'topic',current:true}]});
    await act(async () => rows[0].click());
    expect(q('.git-trees .git-branch-same').textContent).toBe(rows[0].querySelector('.git-branch-same').textContent);
    expect(q('.git-trees .git-tree-path')).toBeNull();
  });

  it('validates linked worktrees before reloading their data on foreground', async () => {
    const review = await import('../src/gitReview.js');
    const api = await import('../src/api.js');
    store = ['/main'];
    const trees = ['/main','/side'].map((path,i) => ({path,main:!i,branch:i?'topic':'main',head:'abc',locked:false}));
    review.gitWorktrees.mockResolvedValueOnce(trees).mockResolvedValueOnce(trees.slice(0,1));
    await render({open:true});
    await act(async () => q('.git-trees').click());
    await act(async () => qa('.git-dd-item')[1].click());
    api.gitStatus.mockClear();
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(api.gitStatus).not.toHaveBeenCalledWith('/side');
    expect(api.gitStatus).toHaveBeenCalledWith('/main');
    expect(q('.git-trees')).toBeNull();
    expect(q('.git-notice')).not.toBeNull();
  });

  it('does not restore a comparison if the selected worktree disappears and reappears', async () => {
    const review = await import('../src/gitReview.js');
    store = ['/main'];
    const trees = ['/main','/side'].map((path,i) => ({path,main:!i,branch:i?'topic':'main',head:'abc',locked:false}));
    review.gitWorktrees.mockResolvedValueOnce(trees).mockResolvedValueOnce(trees.slice(0,1)).mockResolvedValueOnce(trees);
    const bases = {refs:['main'],preferred:'main'};
    review.gitBases.mockResolvedValueOnce(bases).mockResolvedValueOnce(bases).mockResolvedValueOnce(bases);
    review.gitCompare.mockResolvedValueOnce({base:'aa',head:'bb',commitCount:1,files:[]});
    await render({open:true});
    await act(async () => q('.git-trees').click());
    await act(async () => qa('.git-dd-item')[1].click());
    await act(async () => q('.git-compare').click());
    expect(q('.git-result')).not.toBeNull();
    await act(async () => q('.git-refresh').click());
    await act(async () => q('.git-refresh').click());
    expect(q('.git-notice')).not.toBeNull();
    expect(q('.git-comparison')).toBeNull();
    await back();
    expect(q('.git-dashboard').hidden).toBe(false);
    expect(q('.git-trees')).not.toBeNull();
  });

  it('shows the live pane worktree and batches large lists', async () => {
    const api = await import('../src/api.js');
    store = ['/previous'];
    api.fetchPaneCwd.mockResolvedValueOnce({cwd:'/active/src'});
    api.gitWorktree.mockResolvedValueOnce({path:'/active'});
    api.gitStatus.mockResolvedValueOnce({changes:Array.from({length:105},(_,i)=>({x:'?',y:'?',path:i+'.txt'}))});
    await render({open:true,pane:'%1'});
    expect(api.gitStatus).toHaveBeenCalledWith('/active');
    expect(qa('.git-work-list .git-row')).toHaveLength(100);
    await act(async () => q('.git-more').click());
    expect(qa('.git-work-list .git-row')).toHaveLength(105);
  });

  it('retains the history filter across refresh until current branch is selected', async () => {
    const api = await import('../src/api.js');
    store = ['/repo'];
    api.gitBranches.mockResolvedValueOnce({branches:[{name:'main',current:true},{name:'topic',current:false}]});
    api.gitStatus.mockResolvedValueOnce({changes:[]}).mockResolvedValueOnce({changes:[]});
    await render({open:true});
    expect(q('.git-work-list .git-clean').textContent).toBe(t('git.cleanTree'));
    await act(async () => q('.git-branch-trigger').click());
    await act(async () => qa('.git-dd-item')[1].click());
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:20,ref:'refs/heads/topic'});
    await act(async () => q('.git-refresh').click());
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:20,ref:'refs/heads/topic'});
    await act(async () => q('.git-branch-trigger').click());
    await act(async () => q('.git-dd-item').click());
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:20});
  });

  it.each(['timeout', 'missing'])('retries root discovery after %s without reading an unconfirmed ancestor', async outcome => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/one/nested'];
    if (outcome === 'timeout') api.gitWorktree.mockRejectedValueOnce(new Error('timeout'));
    else api.gitWorktree.mockResolvedValueOnce(null);
    await render({open:true});
    expect(api.gitStatus).not.toHaveBeenCalled();
    expect(review.gitWorktrees).not.toHaveBeenCalled();
    api.gitWorktree.mockResolvedValueOnce({path:'/one'});
    await act(async () => q('.git-error button').click());
    expect(api.gitWorktree).toHaveBeenCalledTimes(2);
    expect(q('.git-notice').textContent).toContain('/one');
    expect(api.gitStatus).not.toHaveBeenCalled();
    await act(async () => q('.git-notice button').click());
    expect(api.gitStatus).toHaveBeenCalledWith('/one');
    await act(async () => q('.git-refresh').click());
    expect(api.gitWorktree).toHaveBeenCalledTimes(3);
    expect(api.gitStatus).toHaveBeenCalledTimes(2);
  });

  it('requires confirmation before replacing a nested or retired worktree binding with its parent', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/one/nested','/two'];
    let finish;
    api.gitWorktree.mockResolvedValueOnce({path:'/one'});
    api.gitStatus.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render({open:true});
    expect(api.gitStatus).not.toHaveBeenCalled();
    expect(api.gitLog).not.toHaveBeenCalled();
    expect(review.gitWorktrees).not.toHaveBeenCalled();
    expect(q('.git-notice').textContent).toContain('/one');
    expect(store).toEqual(['/one/nested','/two']);
    await act(async () => q('.git-notice button').click());
    expect(store).toContain('/one');
    expect(store).not.toContain('/one/nested');
    expect(q('.git-tab.active .git-tab-label').title).toBe('/one');
    expect(api.gitStatus).toHaveBeenCalledWith('/one');
    await act(async () => q('.git-tab-label[title="/two"]').click());
    await act(async () => finish({changes:[{x:'?',y:'?',path:'stale.txt'}]}));
    expect(q('.git-row-path[title="stale.txt"]')).toBeNull();
    await act(async () => q('.git-row').click());
    expect(api.gitDiff).toHaveBeenLastCalledWith('/two',expect.objectContaining({path:'src/a.js'}));
  });

  it('stays mounted but not open when closed (so it can slide up)', async () => {
    await render({ open: false });
    const sheet = q('.git-sheet');
    expect(sheet).not.toBeNull();
    expect(sheet.classList.contains('open')).toBe(false);
    expect(sheet.getAttribute('aria-hidden')).toBe('true');
  });

  it('basename returns the last path segment', () => {
    expect(basename('/home/u/proj')).toBe('proj');
    expect(basename('/home/u/proj/')).toBe('proj');
  });

  it('renders a repo tab per bound repo (from getGitRepos)', async () => {
    store = ['/home/u/proj', '/home/u/other'];
    await render({ open: true });
    await settle();
    const labels = qa('.git-tab-label').map((b) => b.textContent);
    expect(labels).toEqual(['proj', 'other']);
  });

  it('lists changes for the active repo and drills into a diff', async () => {
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    const row = q('.git-row');
    expect(row.textContent).toContain('src/a.js');
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    // Insertions and deletions retain separate styles.
    expect(q('.git-diff')).not.toBeNull();
    expect(q('.git-diff-add')?.textContent).toContain('new');
    expect(q('.git-diff-del')?.textContent).toContain('old');
  });

  it('routes malformed Git API data to the error state', async () => {
    const api = await import('../src/api.js');
    api.gitStatus.mockResolvedValueOnce({ changes: [{ x: 'M', y: '', path: 7 }] });
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    expect(q('.git-error')).not.toBeNull();
    expect(q('.git-work-list .git-row')).toBeNull();
  });

  it('shows the truncation banner when the diff is capped', async () => {
    const api = await import('../src/api.js');
    api.gitDiff.mockResolvedValueOnce({ diff: 'diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new\n', truncated: true });
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    act(() => q('.git-row').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-diff-trunc')).not.toBeNull();
  });

  it('Back steps one drill level at a time, closing only at the repo home', async () => {
    const onClose = vi.fn();
    store = ['/home/u/proj'];
    await render({ open: true, onClose });
    await settle();
    act(() => q('.git-commit-row').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-commit-msg')).not.toBeNull();       // level 1: commit detail
    act(() => q('.git-row').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-diff')).not.toBeNull();             // level 2: file diff

    await back();                                      // → level 1: commit detail
    expect(q('.git-diff')).toBeNull();
    expect(q('.git-commit-msg')).not.toBeNull();
    await back();                                      // → home (branch picker visible), panel still open
    expect(q('.git-dashboard')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await back();                                      // → close (return to main page)
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the selected local divergence and keeps remote history separate even for identical short names', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/repo'];
    api.gitBranches.mockResolvedValueOnce({
      branches:[
        {name:'main',current:true,upstream:'origin/main',ahead:3,behind:2},
        {name:'origin/main',current:false},
        {name:'topic',current:false,upstream:'origin/topic',upstreamGone:true},
      ],
      remoteBranches:['origin/main'],remotes:['origin'],
    });
    await render({open:true});
    const trigger = q('.git-branch-trigger');
    expect(trigger.querySelector('.git-branch-name').textContent).toBe('main');
    expect(trigger.querySelector('.git-ahead').textContent).toBe('3');
    expect(trigger.querySelector('.git-behind').textContent).toBe('2');
    await act(async () => trigger.click());
    const items = qa('.git-branch-item');
    expect(items[1].textContent).toContain(t('git.localOnly'));
    expect(items[2].textContent).toContain(t('git.upstreamGone'));
    expect(items[2].querySelector('.git-divergence')).toBeNull();
    await act(async () => items[3].click());
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:20,ref:'refs/remotes/origin/main'});
    expect(trigger.textContent).toContain(t('git.remote'));
    expect(trigger.querySelector('.git-divergence')).toBeNull();
    expect(q('.git-branch-bar-name').textContent).toBe('main');
    await act(async () => trigger.click());
    expect(qa('.git-branch-item[aria-pressed=true]')).toHaveLength(1);
    await act(async () => qa('.git-branch-item')[1].click());
    expect(api.gitLog).toHaveBeenLastCalledWith('/repo',{limit:20,ref:'refs/heads/origin/main'});
    expect(review.gitFetch).not.toHaveBeenCalled();
  });

  it('fetches only after explicit confirmation and refreshes divergence for the selected remote', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/repo'];
    const listing = behind => ({
      branches:[{name:'main',current:true,upstream:'mirror/main',ahead:0,behind}],
      remoteBranches:[], remotes:['mirror','origin'],
    });
    api.gitBranches.mockResolvedValueOnce(listing(0)).mockResolvedValueOnce(listing(0)).mockResolvedValueOnce(listing(4));
    await render({open:true});
    await act(async () => q('.git-refresh').click());
    expect(q('.git-branch-trigger .git-divergence')).toBeNull();
    await act(async () => q('.git-branch-trigger').click());
    expect(q('.git-fetch').textContent).toBe('');
    expect(q('.git-fetch svg')).not.toBeNull();
    expect(q('.git-fetch').getAttribute('aria-label')).toBe(t('git.fetch'));
    await act(async () => q('.git-fetch').click());
    expect(q('[role=alertdialog]').textContent).toContain('git fetch');
    expect(q('#git-fetch-body').textContent).toContain('mirror');
    expect(q('.git-fetch-path').textContent).toBe('/repo');
    await back();
    expect(q('[role=alertdialog]')).toBeNull();
    expect(q('.git-dd-menu')).not.toBeNull();
    await act(async () => q('.git-fetch').click());
    await act(async () => q('.settings-confirm-actions button').click());
    expect(review.gitFetch).not.toHaveBeenCalled();
    await act(async () => q('.git-fetch').click());
    await act(async () => q('.git-fetch-remotes button:last-child').click());
    expect(q('#git-fetch-body').textContent).toContain('origin');
    await act(async () => q('.git-fetch-remotes button').click());
    expect(q('#git-fetch-body').textContent).toContain('mirror');
    let finish;
    review.gitFetch.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const confirm = q('.settings-confirm-actions button:last-child');
    await act(async () => { confirm.click(); confirm.click(); });
    expect(review.gitFetch).toHaveBeenCalledTimes(1);
    expect(review.gitFetch).toHaveBeenCalledWith('/repo','mirror',expect.anything());
    expect(confirm.disabled).toBe(true);
    await act(async () => finish());
    expect(q('[role=alertdialog]')).toBeNull();
    expect(q('.git-branch-trigger .git-behind').textContent).toBe('4');
    expect(q('.git-fetch-row [role=status]').textContent).toContain('mirror');
  });

  it('retries only local verification if the linked tree list fails after a successful fetch', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/main'];
    const trees = ['/main','/side'].map((path,i) => ({path,main:!i,branch:i?'topic':'main',head:'abc',locked:false}));
    review.gitWorktrees.mockResolvedValueOnce(trees).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(trees);
    const listing = behind => ({ branches:[{name:'topic',current:true,upstream:'origin/topic',behind}], remotes:['origin'] });
    api.gitBranches.mockResolvedValueOnce(listing(0)).mockResolvedValueOnce(listing(1)).mockResolvedValueOnce(listing(4));
    await render({open:true});
    await act(async () => q('.git-trees').click());
    await act(async () => qa('.git-tree-item')[1].click());
    await act(async () => q('.git-branch-trigger').click());
    await act(async () => q('.git-fetch').click());
    await act(async () => q('.settings-confirm-actions button:last-child').click());
    expect(q('.git-fetch-row').textContent).toContain(t('git.treeFailed'));
    expect(q('.git-fetch-row').textContent).not.toContain(t('git.fetched',{remote:'origin'}));
    expect(q('.git-branch-trigger .git-behind').textContent).toBe('1');
    await act(async () => q('.git-fetch-row button').click());
    expect(review.gitFetch).toHaveBeenCalledTimes(1);
    expect(q('.git-branch-trigger .git-behind').textContent).toBe('4');
    expect(q('.git-fetch-row').textContent).toContain(t('git.fetched',{remote:'origin'}));
  });

  it('shows a short reason for each fetch error without exposing raw Git output', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/repo'];
    api.gitBranches.mockResolvedValueOnce({branches:[],remotes:['origin']});
    await render({open:true});
    await act(async () => q('.git-branch-trigger').click());
    await act(async () => q('.git-fetch').click());
    for (const [reason,key] of [
      ['fetch auth','git.fetchAuth'], ['fetch network','git.fetchNetwork'],
      ['fetch access','git.fetchAccess'], ['fetch host key','git.fetchHostKey'],
      ['fetch timed out','git.fetchTimeout'], ['private details','git.fetchFailed'],
    ]) {
      review.gitFetch.mockRejectedValueOnce(new Error(reason));
      await act(async () => q('.settings-confirm-actions button:last-child').click());
      expect(q('.git-fetch-dialog [role=alert]').textContent).toBe(t(key));
    }
    await back();
    expect(q('[role=alertdialog]')).toBeNull();
  });

  it('keeps a failed fetch actionable and aborts an in-flight retry on cancel', async () => {
    const api = await import('../src/api.js');
    const review = await import('../src/gitReview.js');
    store = ['/repo'];
    api.gitBranches.mockResolvedValueOnce({branches:[],remotes:['origin']});
    review.gitFetch.mockRejectedValueOnce(new Error('unsupported remote')).mockImplementationOnce(() => new Promise(() => {}));
    await render({open:true});
    await act(async () => q('.git-branch-trigger').click());
    await act(async () => q('.git-fetch').click());
    await act(async () => q('.settings-confirm-actions button:last-child').click());
    expect(q('.git-fetch-dialog [role=alert]').textContent).toBe(t('git.fetchUnsupported'));
    await act(async () => q('.settings-confirm-actions button:last-child').click());
    const signal = review.gitFetch.mock.calls[1][2];
    expect(signal.aborted).toBe(false);
    await act(async () => q('.settings-confirm-actions button').click());
    expect(signal.aborted).toBe(true);
    expect(api.gitBranches).toHaveBeenCalledTimes(2);
  });

  it('shows changes and history together with one branch picker', async () => {
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    expect(q('.git-branch-bar-name').textContent).toContain('main'); // current branch on the left
    expect(q('.git-trees')).toBeNull();
    expect(q('.git-row .git-row-path')?.textContent).toContain('src/a.js');
    expect(q('.git-commit-row')).not.toBeNull();
    expect(q('.git-dd-menu')).toBeNull();
    act(() => q('.git-branch-trigger').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-dd-menu')).not.toBeNull();
  });

  it('picking a branch from the dropdown re-points 提交 (read-only, no checkout)', async () => {
    const api = await import('../src/api.js');
    api.gitBranches.mockResolvedValue({ branches: [
      { name: 'main', current: true, upstream: 'origin/main', ahead: 0, behind: 0 },
      { name: 'feature', current: false, upstream: null, ahead: 0, behind: 0 },
    ] });
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    api.gitLog.mockClear();
    act(() => q('.git-branch-trigger').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    const featureItem = qa('.git-dd-item .git-row-path').find((s) => s.textContent === 'feature');
    act(() => featureItem.closest('.git-dd-item').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    // commits re-fetched for the picked branch via the read-only ref arg (never a checkout)
    expect(api.gitLog).toHaveBeenCalledWith('/home/u/proj', { ref: 'refs/heads/feature', limit: 20 });
    expect(q('.git-branch-bar-name').textContent).toContain('main');
    expect(q('.git-branch-trigger').textContent).toContain('feature');
    expect(q('.git-dd-menu')).toBeNull();                              // menu closes after picking
  });

  it('re-picking the branch already shown is a no-op (提交 stays, never stuck on 加载中)', async () => {
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    expect(q('.git-commit-row')).not.toBeNull();
    act(() => q('.git-branch-trigger').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    // default branches = [main(current)] → tap main, the branch already on screen
    const mainItem = qa('.git-dd-item .git-row-path').find((s) => s.textContent === 'main');
    act(() => mainItem.closest('.git-dd-item').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-dd-menu')).toBeNull();          // menu closed
    expect(q('.git-loading')).toBeNull();          // NOT hung on 加载中
    expect(q('.git-commit-row')).not.toBeNull();   // commits still there
  });

  // The reported bug: open → drill ONE level → Back to home → Back should close the panel (return to
  // the main page), NOT exit the whole app. Faithful history traversal so the entry accounting is real.
  it('after a 1-level drill, Back→home then Back closes (not exit app)', async () => {
    const onClose = vi.fn();
    store = ['/home/u/proj'];
    await render({ open: true, onClose });
    await settle();
    act(() => q('.git-row').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settle();
    expect(q('.git-diff')).not.toBeNull();             // detail
    await back();                                      // → home
    expect(q('.git-diff')).toBeNull();
    expect(q('.git-dashboard')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();            // home-back must NOT close yet
    await back();                                      // → close panel (return to main page)
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('serializes an open branch menu and custom owner cleanup before rapid reopen', async () => {
    const onHint=vi.fn(); const onClose=vi.fn();
    function Guard(){useExitConfirm(true,onHint);return null;}
    await act(async()=>root.render(<Guard/>)); const guardEntry=history.state;
    store=['/home/u/proj'];
    await act(async()=>root.render(<><Guard/><GitPanel key="old" open onClose={()=>{}} windowId="w1"/></>));
    act(()=>q('.git-branch-trigger').click());await settle();expect(q('.git-dd-menu')).not.toBeNull();
    await act(async()=>root.render(<Guard/>));
    await act(async()=>root.render(<><Guard/><GitPanel key="new" open onClose={onClose} windowId="w1"/></>));
    await settle();act(()=>q('.git-row').click());await settle();expect(q('.git-diff')).not.toBeNull();
    // Let asynchronous cleanup finish; no synthetic pop or mocked history is used.
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});
    await back();expect(q('.git-diff')).toBeNull();expect(q('.git-dashboard')).not.toBeNull();expect(onClose).not.toHaveBeenCalled();
    await back();expect(onClose).toHaveBeenCalledTimes(1);
    await act(async()=>root.render(<Guard/>));await waitFor(()=>expect(history.state).toEqual(guardEntry));
    expect(onHint).not.toHaveBeenCalled();await back();expect(onHint).toHaveBeenCalledWith(true);
    history.replaceState(initialHistoryState,'');
  });

  it('does not commit a delayed custom history push after its owner unmounts', async () => {
    const base=history.state; store=['/home/u/proj'];
    await render({open:true});act(()=>q('.git-branch-trigger').click());await settle();
    await act(async()=>root.render(null));
    await render({open:true});
    await act(async()=>root.render(null));
    await waitFor(()=>expect(history.state).toEqual(base));
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,30));});
    expect(history.state).toEqual(base);
  });

  it('提交 starts at 20 and pulls the next page when scrolled to the bottom', async () => {
    const api = await import('../src/api.js');
    const page = (n) => Array.from({ length: n }, (_, i) => ({ hash: `h${i}`, short: `h${i}`, subject: `c${i}`, author: 'me', relDate: '1d' }));
    api.gitLog.mockResolvedValue({ commits: page(20) }); // a full page → there may be more
    store = ['/home/u/proj'];
    await render({ open: true });
    await settle();
    expect(api.gitLog).toHaveBeenCalledWith('/home/u/proj', { limit: 20 });
    expect(q('.git-more')).not.toBeNull();              // "下拉加载更多" footer on a full page
    api.gitLog.mockClear();
    // jsdom has no layout (scrollHeight/clientHeight = 0) → the handler reads "at the bottom".
    const body = q('.git-history');
    act(() => body.dispatchEvent(new Event('scroll', { bubbles: true })));
    await settle();
    expect(api.gitLog).toHaveBeenCalledWith('/home/u/proj', { limit: 40 });
  });
});
