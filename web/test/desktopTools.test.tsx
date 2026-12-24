import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchDir, fetchDoc, gitDiff } from '../src/api.js';
import FileManager from '../src/components/FileManager.js';
import { GitReader } from '../src/components/GitReader.js';
import { useDocumentReader } from '../src/features/files/useDocumentReader.js';

vi.mock('../src/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/api.js')>(),
  gitDiff: vi.fn(), fetchDoc: vi.fn(), fetchDir: vi.fn(),
}));

let width = 1000;
const listeners = new Set<() => void>();
function resize(value: number) {
  width = value;
  act(() => { for (const cb of listeners) cb(); });
}
beforeEach(() => {
  width = 1000;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('git-reader-content') && this.closest('.git-review')?.querySelector('.git-review-files')
      ? width - 208 : width;
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(public callback: () => void) {}
    observe() { listeners.add(this.callback); }
    unobserve() { this.disconnect(); }
    disconnect() { listeners.delete(this.callback); }
  });
});
afterEach(() => {
  cleanup();
  listeners.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('desktop right tools', () => {
  it('pairs unequal changes, preserves an old line across layout changes and keeps list visibility local', async () => {
    vi.mocked(gitDiff).mockResolvedValue({
      diff:'diff --git a/old.py b/new.js\n@@ -4,4 +5,3 @@\n foo\n-first\n-second\n+new\n tail\n', truncated:false,
    });
    const onIndex = vi.fn();
    const entries = [
      {x:'R',y:' ',oldPath:'old.py',path:'src/new.js',staged:true},
      {x:'M',y:' ',path:'test/new.js',staged:true},
    ];
    const {container} = render(<GitReader desktop docked repo="/project" entries={entries} index={0} onIndex={onIndex} />);
    await screen.findByText('second');
    const pairs = container.querySelectorAll('.git-diff-pair');
    expect(pairs).toHaveLength(4);
    expect(pairs[1]?.querySelector('.git-diff-del')?.textContent).toContain('first');
    expect(pairs[1]?.querySelector('.git-diff-add')?.textContent).toContain('new');
    expect(pairs[2]?.lastElementChild?.querySelector('button')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/old.py:6/}));
    resize(790);
    expect(container.querySelector('.git-diff-pair')).toBeNull();
    expect(screen.getByRole('button',{name:/old.py:6/}).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(container.querySelector('.git-review-mode')!);
    expect(container.querySelector('.git-diff-pair .git-reader-gutter')).toBeTruthy();
    fireEvent.click(container.querySelector('.git-review-files button[title="test/new.js"]')!);
    expect(onIndex).toHaveBeenCalledWith(1);
    fireEvent.click(container.querySelector('.git-review-toggle')!);
    resize(320);
    expect(container.querySelector('.git-review-mode')).toBeNull();
    resize(1100);
    expect(container.querySelector('.git-review-files')).toBeNull();
    expect(vi.mocked(gitDiff)).toHaveBeenCalledTimes(1);
  });

  it('keeps mobile diffs unified even on a wide viewport', async () => {
    vi.mocked(gitDiff).mockResolvedValue({diff:'diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+new\n', truncated:false});
    const {container} = render(<GitReader docked repo="/project" entries={[{x:'M',y:' ',path:'a'}]} index={0} onIndex={vi.fn()} />);
    await screen.findByText('old');
    expect(container.querySelector('.git-review-mode, .git-diff-pair')).toBeNull();
  });

  it('loads directory children on demand and preserves pinned tabs through a late response and a narrow layout', async () => {
    const projectDirectory = { owner: 'project', path: '/work' };
    vi.mocked(fetchDir).mockImplementation(async path => ({
      path: path || '/work', home:'/work', parent:null,
      entries:path === '/work/src' ? [{name:'x.md',type:'doc'}] : [{name:'src',type:'dir'}, {name:'x.md',type:'doc'}, {name:'y.md',type:'doc'}],
    }));
    let finish!: () => void;
    vi.mocked(fetchDoc).mockImplementation(path => path === '/work/x.md'
      ? new Promise(resolve => { finish = () => resolve({type:'markdown',name:'x.md',content:'stale'}); })
      : Promise.resolve({type:'markdown',name:'x.md',content:path}));
    function Host() {
      const reader = useDocumentReader();
      return <FileManager desktop docked open projectDirectory={projectDirectory} {...reader.fileProps}
        onMinimize={vi.fn()} onOpenDoc={path=>reader.openAbsDoc({prepareDocument:()=>true,setFileManagerOpen:vi.fn()},path)} />;
    }
    render(<Host />);
    const q = (path: string) => document.querySelector<HTMLButtonElement>('.file-tree button[title="'+path+'"]')!;
    await waitFor(() => expect(q('/work/src')).toBeTruthy());
    expect(vi.mocked(fetchDir).mock.calls).toEqual([['/work']]);
    fireEvent.click(q('/work/x.md'));
    fireEvent.click(q('/work/src'));
    await waitFor(() => expect(q('/work/src/x.md')).toBeTruthy());
    await act(async () => { fireEvent.click(q('/work/src/x.md')); });
    await act(async () => finish());
    expect(document.querySelector('.doc-md')?.textContent).toContain('/work/src/x.md');
    expect(document.querySelectorAll('.file-tab')).toHaveLength(2);
    expect(document.querySelector('.file-tab.preview')).toBeTruthy();
    await act(async () => { fireEvent.doubleClick(q('/work/src/x.md')); });
    await act(async () => { fireEvent.click(q('/work/y.md')); });
    await waitFor(() => expect(document.querySelectorAll('.file-tab')).toHaveLength(3));
    expect(document.querySelectorAll('.file-tab.preview')).toHaveLength(1);
    resize(420);
    expect(document.querySelector('.file-tree')).toBeNull();
    resize(1000);
    await waitFor(() => expect(q('/work/src/x.md')).toBeTruthy());
    expect(document.querySelectorAll('.file-tab')).toHaveLength(3);
    await act(async () => { fireEvent.click(q('/work/src/x.md')); });
    expect(document.querySelector('.file-tab.active.preview')).toBeNull();
    expect(document.querySelector('.doc-md')?.textContent).toContain('/work/src/x.md');
  });
});
