// Reproduction: bound git repos must survive close→reopen of the GitPanel.
// Uses REAL storage.js (not mocked) so we exercise the actual persistence path; only api.js is mocked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/api.js', () => ({
  UnauthorizedError: class extends Error {},
  fetchPaneCwd: vi.fn(async () => ({ cwd: '/home/u/proj' })),
  // discovery: cwd → repo proj; the picked subdir → repo other
  gitRepos: vi.fn(async (dir) => {
    if (dir === '/home/u/proj') return { repos: [{ name: 'proj', path: '/home/u/proj' }] };
    if (dir === '/home/u/proj/other') return { repos: [{ name: 'other', path: '/home/u/proj/other' }] };
    return { repos: [] };
  }),
  gitWorktree: vi.fn(async path => ({path})),
  gitStatus: vi.fn(async () => ({ changes: [] })),
  gitLog: vi.fn(async () => ({ commits: [] })),
  gitBranches: vi.fn(async () => ({ branches: [{ name: 'main', current: true }] })),
  gitDiff: vi.fn(async () => ({ diff: '', truncated: false })),
  gitCommit: vi.fn(async () => ({ message: '', files: [] })),
  // FileBrowser inside DirPicker. The cwd lists one subdir 'other' to navigate into and pick.
  fetchDir: vi.fn(async (p) => {
    const path = p || '/home/u/proj';
    const entries = path === '/home/u/proj' ? [{ name: 'other', type: 'dir' }] : [];
    return { path, home: '/home/u', parent: '/home/u', entries };
  }),
  downloadFile: vi.fn(async () => {}),
  uploadFile: vi.fn(async () => ({ name: 'x', size: 1 })),
}));

import GitPanel from '../src/components/GitPanel.jsx';
import { getGitRepos, addGitRepos } from '../src/storage.js';
import { gitRepos, gitWorktree, gitStatus } from '../src/api.js';

let container, root;
beforeEach(() => { localStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });

const render = (props) => act(async () => root.render(<GitPanel onClose={vi.fn()} windowId="@1" pane="%1" {...props} />));
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => {}); };
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)].map((b) => b.textContent);
const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

describe('GitPanel persistence across close→reopen', () => {
  it('restores the chosen project repository between visits independently of the session', async () => {
    const projectDirectory = {owner:'project', path:'/home/u/project'};
    const props = {open:true,pane:null,windowId:'project-view',projectDirectory};
    const found = {repos:[{name:'one',path:'/home/u/one'},{name:'two',path:'/home/u/two'}]};
    gitWorktree.mockResolvedValueOnce(null);
    gitRepos.mockResolvedValueOnce(found);
    await render(props);
    click(document.querySelectorAll('.git-tab-label')[1]);
    await settle();
    await render({open:false});
    gitWorktree.mockResolvedValueOnce(null);
    gitRepos.mockResolvedValueOnce(found);
    await render(props);
    expect(q('.git-tab.active').textContent).toContain('two');
  });

  it('only replaces a legacy nested binding after confirmation and keeps its position on reopen', async () => {
    addGitRepos('@1', ['/repo/nested', '/other']);
    gitWorktree.mockResolvedValueOnce({path:'/repo'});
    await render({open:true,pane:null});
    expect(getGitRepos('@1')).toEqual(['/repo/nested','/other']);
    expect(gitStatus).not.toHaveBeenCalled();
    click(q('.git-notice button'));
    await settle();
    expect(getGitRepos('@1')).toEqual(['/repo','/other']);
    await render({open:false,pane:null});
    await render({open:true,pane:null});
    expect(qa('.git-tab-label')).toEqual(['repo','other']);
    expect(gitStatus).toHaveBeenCalledWith('/repo');
  });

  it('closes the bind picker from an empty Git panel without closing the panel', async () => {
    gitRepos.mockResolvedValueOnce({ repos: [] });
    const onClose = vi.fn();
    await render({ open: true, onClose });
    await settle();
    expect(q('.git-tab-label')).toBeNull();

    click(q('.git-tab-add'));
    await settle();
    expect(q('.dirpick-card')).not.toBeNull();

    click(q('.dirpick-card .settings-close'));
    await settle();
    expect(q('.dirpick-card')).toBeNull();
    expect(q('.git-sheet.open')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('auto-discovered repo persists and reappears on reopen', async () => {
    await render({ open: true });
    await settle();
    expect(qa('.git-tab-label')).toEqual(['proj']);
    expect(getGitRepos('@1')).toEqual(['/home/u/proj']);

    await render({ open: false });
    await settle();
    await render({ open: true });
    await settle();
    expect(qa('.git-tab-label')).toEqual(['proj']);
  });

  it('retains the Session repository selection and folded sections across a project Git visit', async () => {
    addGitRepos('@1', ['/home/u/proj', '/home/u/second']);
    await render({open:true});
    click([...document.querySelectorAll('.git-tab-label')].find(button => button.textContent === 'second'));
    await settle();
    click(q('.git-fold'));
    await render({open:false});
    const projectDirectory = {owner:'work', path:'/home/u/project-area'};
    gitWorktree.mockResolvedValueOnce({path:projectDirectory.path});
    await render({open:true, pane:null, windowId:'project-area', projectDirectory});
    expect(q('.git-tab.active').textContent).toContain('project-area');
    await render({open:false});
    await render({open:true});
    expect(q('.git-tab.active').textContent).toContain('second');
    expect(q('.git-fold').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps external bindings available without opening them for a project directory with no repositories', async () => {
    addGitRepos('workspace', ['/home/u/other']);
    gitWorktree.mockResolvedValueOnce(null);
    const projectDirectory = {owner:'workspace', path:'/home/u/empty'};
    await render({open:true, pane:null, windowId:'workspace', projectDirectory});
    expect(q('.git-empty')).not.toBeNull();
    expect(gitStatus).not.toHaveBeenCalled();
    const bound = q('.git-tab-label');
    expect(bound.textContent).toBe('other');
    click(bound);
    await settle();
    expect(gitStatus).toHaveBeenCalledWith('/home/u/other');
  });

  it('clears a failed bind when the next directory is valid', async () => {
    await render({ open: true });
    await settle();
    const pick = async () => {
      click(q('.git-tab-add'));
      await settle();
      click(q('.browse-pick-confirm'));
      await settle();
    };
    gitRepos.mockRejectedValueOnce(new Error('read failed'));
    await pick();
    expect(q('.git-error')).not.toBeNull();
    await pick();
    expect(q('.git-error')).toBeNull();
    expect(qa('.git-tab-label')).toEqual(['proj']);
  });

  it('a repo added via the + picker APPENDS (not overwrite) and survives reopen', async () => {
    await render({ open: true });
    await settle();
    expect(qa('.git-tab-label')).toEqual(['proj']);

    // tap + → picker opens (seeded at the pane cwd /home/u/proj)
    click(q('.git-tab-add'));
    await settle();
    expect(q('.dirpick-card')).not.toBeNull();

    // navigate into subdir 'other', then confirm-pick it
    const otherEntry = [...document.querySelectorAll('.browse-entry')].find((b) => b.textContent.includes('other'));
    expect(otherEntry).toBeTruthy();
    click(otherEntry);
    await settle();
    click(q('.browse-pick-confirm'));
    await settle();

    // both repos now shown AND persisted — NOT an overwrite
    expect(qa('.git-tab-label')).toEqual(['proj', 'other']);
    expect(getGitRepos('@1')).toEqual(['/home/u/proj', '/home/u/proj/other']);

    // close → reopen: both must still be there
    await render({ open: false });
    await settle();
    await render({ open: true });
    await settle();
    expect(qa('.git-tab-label')).toEqual(['proj', 'other']);
  });
});
