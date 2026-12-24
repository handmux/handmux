// web/test/fileManager.test.jsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';

// fetchDir tracks the requested dir so we can assert the browser restores it across a tab switch.
vi.mock('../src/api.js', () => ({
  fetchDir: vi.fn(async (p) => {
    const path = p || '/home/u';
    const entries = path === '/home/u'
      ? [{ name: 'docs', type: 'dir' }, { name: 'a.md', type: 'doc' }]
      : [{ name: 'nested.md', type: 'doc' }];
    return { path, home: '/home/u', parent: path === '/home/u' ? null : '/home/u', entries };
  }),
  // No pane passed in these tests → cwd null, so the open-seed leaves the browser at $HOME.
  fetchPaneCwd: vi.fn(async () => ({ cwd: null })),
  fetchEditableDoc: vi.fn(), saveEditableDoc: vi.fn(),
}));
vi.mock('../src/storage.js', () => ({
  getRecentDocs: vi.fn(() => []), removeRecentDoc: vi.fn(),
  getBrowseDir: vi.fn(() => null), setBrowseDir: vi.fn(),
  getBrowserSort: vi.fn(() => 'default'), setBrowserSort: vi.fn(),
  getBrowserCollapseHidden: vi.fn(() => false), setBrowserCollapseHidden: vi.fn(),
  // DocView (rendered for the active doc tab) reads these; provide them so the mock is complete.
  getDocFontIndex: vi.fn(() => 4), setDocFontIndex: vi.fn(), DOC_FONT_SIZES: [10, 11, 12, 13, 14, 16, 18, 20, 22],
  getDocScrollRatio: vi.fn(() => 0), setDocScrollRatio: vi.fn(),
}));

import FileManager from '../src/components/FileManager.jsx';
import { fetchPaneCwd, fetchDir, fetchEditableDoc, saveEditableDoc } from '../src/api.js';
import { t } from '../src/i18n';
import { setBrowseDir } from '../src/storage.js';
import { HOME_TAB } from '../src/hooks/useDocTabs.js';

const popBack = () => act(async () => window.dispatchEvent(new PopStateEvent('popstate')));

// The sheet renders through a portal on <body>, so query the document, not the mount container.
let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });
const render = (props) => act(async () => root.render(<FileManager {...props} />));
const settle = async () => { await act(async () => {}); await act(async () => {}); };
const click = (node) => act(async () => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];
const editButton = (key) => qa('.doc-text-edit-actions > button').find((element) => element.getAttribute('aria-label') === t(key));
const toolbarButton = (key) => qa('.doc-toolbar button').find((element) => element.getAttribute('aria-label') === t(key));
const markdownEditor = () => EditorView.findFromDOM(q('.doc-live-panel:not([hidden]) .cm-editor'));
const enterMarkdownEdit = (button) => act(async () => {
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await import('../src/components/MarkdownLiveEditor.js');
});
const replaceMarkdown = (from, to, insert) => act(async () => {
  markdownEditor().dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of('full') });
});
const seg = (label) => qa('.file-seg-btn').find((b) => b.textContent.includes(label));

const docTab = { key: '/home/u/a.md', type: 'markdown', name: 'a.md', content: '# a', path: '/home/u/a.md' };
const base = {
  open: true, tabs: [HOME_TAB, docTab], active: '/home/u/a.md',
  onActivate: vi.fn(), onCloseTab: vi.fn(), onMinimize: vi.fn(), onOpenDoc: vi.fn(),
};

describe('FileManager', () => {
  it('prefers the last readable folder on a phone, with the live cwd as fallback', async () => {
    const { getBrowseDir } = await import('../src/storage.js');
    const props = { ...base, windowId: '@1', pane: '%1', active: 'home' };
    getBrowseDir.mockReturnValueOnce('/home/u/docs');
    await render(props);
    expect(q('.browse-input').value).toBe('docs/');
    expect(fetchPaneCwd).not.toHaveBeenCalled();
    await render({...props,open:false});
    getBrowseDir.mockReturnValueOnce('/gone');
    const read = fetchDir.getMockImplementation();
    fetchDir.mockImplementation(async path => {
      if (path === '/gone') throw new Error('not found');
      return read(path);
    });
    fetchPaneCwd.mockResolvedValueOnce({cwd:'/home/u/w1'});
    try {
      await render(props);
      expect(q('.browse-input').value).toBe('w1/');
    } finally { fetchDir.mockImplementation(read); }
  });

  it('keeps same-name tabs compact on a phone and adds folder hints only on desktop', async () => {
    const props = {...base, tabs:[...base.tabs, {...docTab,key:'/work/a.md',path:'/work/a.md'}]};
    await render(props);
    expect(qa('.file-tab-name').map(tab => tab.textContent)).toEqual(['a.md','a.md']);
    await render({...props, desktop:true, docked:true});
    expect(qa('.file-tab-name small').map(hint => hint.textContent)).toEqual([' · u',' · work']);
  });

  it('anchors the open file tool to its original pane, then refreshes from the new cwd', async () => {
    const props = { ...base, docked:true, windowId:'@2', pane:'%1', active:'home' };
    fetchPaneCwd.mockResolvedValueOnce({cwd:'/home/u/w1'}).mockResolvedValueOnce({cwd:'/home/u/w2'});
    const { getBrowseDir } = await import('../src/storage.js');
    getBrowseDir.mockReturnValueOnce('/home/u/stale');
    await render(props);
    await render({...props,pane:'%2'});
    expect(q('.browse-input').value).toBe('w1/');
    await render({...props,pane:'%2',open:false});
    await render({...props,pane:'%2'});
    expect(q('.browse-input').value).toBe('w2/');
    getBrowseDir.mockReset().mockReturnValue(null);
  });

  it('unwinds only the rejected preview and leaves the next browser Back balanced', async () => {
    const initial = history.state;
    const home = { ...base, active: 'home', windowId: '@1' };
    await render(home);
    await click(qa('.browse-entry').find(button => button.textContent.includes('docs')));
    const directory = history.state;
    const go = vi.spyOn(history, 'go');
    try {
      for (let i = 0; i < 2; i++) {
        await render({ ...home, active: docTab.key, tabs: [HOME_TAB, { ...docTab, loading: true }] });
        expect(history.state).not.toEqual(directory);
        await render({ ...home, tabs: [HOME_TAB] });
        await vi.waitFor(() => expect(history.state).toEqual(directory));
        expect(go).toHaveBeenLastCalledWith(-1);
      }
      await render({ ...home, active: docTab.key });
      history.back();
      await vi.waitFor(() => expect(home.onActivate).toHaveBeenCalledWith('home'));
      await render(home);
      expect(go).toHaveBeenCalledTimes(2);
      expect(history.state).toEqual(directory);
      await act(async () => {
        history.back();
        await vi.waitFor(() => expect(history.state).not.toEqual(directory));
      });
      expect(q('.browse-input').value).toBe('');
      expect(home.onMinimize).not.toHaveBeenCalled();
      // Wait for the base sheet to unwind before another tool takes history ownership.
      await render({ ...home, open: false });
      await vi.waitFor(() => expect(history.state).toEqual(initial));
    } finally { go.mockRestore(); }
  });

  it('keeps docked directory navigation and document selection out of workspace history and focus', async () => {
    const initial = history.state;
    const props = {...base, docked:true, focusModal:true};
    const editor = document.createElement('textarea');
    container.after(editor);
    try {
      editor.focus();
      await render({...props, active:'home'});
      await settle();
      expect(q('.desktop-tool-sheet.open')).toBeTruthy();
      expect(q('[aria-modal=true], .file-min')).toBeNull();
      expect(document.activeElement).toBe(editor);
      await click(qa('.browse-entry').find(row => row.textContent.includes('docs')));
      await render(props);
      expect(q('.doc-md h1').textContent).toBe('a');
      expect(history.state).toEqual(initial);
      const esc = new KeyboardEvent('keydown', {key:'Escape', cancelable:true});
      window.dispatchEvent(esc);
      expect(esc.defaultPrevented).toBe(false);
      await render({...props, open:false});
      expect(q('.desktop-tool-sheet').hasAttribute('inert')).toBe(true);
      expect(history.state).toEqual(initial);
    } finally { editor.remove(); }
  });

  it('retains a dirty docked editor on tool switch and cancels a pending discard independently', async () => {
    const initial = history.state;
    const props = {...base, docked:true, onSavedDoc:vi.fn()};
    fetchEditableDoc.mockResolvedValue({type:'markdown', name:'a.md', revision:'before', content:'# a'});
    await render(props);
    await enterMarkdownEdit(editButton('doc.edit'));
    await vi.waitFor(() => expect(markdownEditor()).not.toBeNull());
    const editor = markdownEditor();
    await replaceMarkdown(0,3,'# Unsaved');
    await render({...props,open:false});
    await render(props);
    expect(markdownEditor()).toBe(editor);
    expect(editor.state.doc.toString()).toBe('# Unsaved');
    await click(q('.file-tab-x'));
    expect(q('[role="alertdialog"]')).toBeTruthy();
    await act(async () => {
      const popped = new Promise(resolve => window.addEventListener('popstate', resolve, {once:true}));
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true}));
      await popped;
    });
    await vi.waitFor(() => expect(q('[role="alertdialog"]')).toBeNull());
    expect(history.state).toEqual(initial);
    expect(editor.state.doc.toString()).toBe('# Unsaved');
    expect(base.onCloseTab).not.toHaveBeenCalled();
  });

  it('keeps Markdown read-only until Edit and reuses one toolbar row for editing', async () => {
    fetchEditableDoc.mockResolvedValue({ type: 'markdown', name: 'a.md', revision: 'before', content: '# a' });
    await render({ ...base, onSavedDoc: vi.fn() });
    expect(q('.cm-editor')).toBeNull();
    expect(q('.doc-text-edit-bar')).toBeNull();
    const edit = editButton('doc.edit');
    expect(edit?.closest('.doc-toolbar')).not.toBeNull();
    expect(edit?.matches('.doc-zoom-icon:has(svg)')).toBe(true);
    expect(edit.textContent).toBe('');
    expect(q('.doc-toolbar').classList.contains('doc-toolbar-editable')).toBe(false);
    await enterMarkdownEdit(edit);
    expect(qa('.doc-toolbar')).toHaveLength(1);
    await vi.waitFor(() => expect(q('.cm-editor')).not.toBeNull());
    expect(q('.doc-text-edit-bar')).toBeNull();
    for (const key of ['common.save', 'common.undo', 'common.redo', 'common.cancel']) {
      expect(editButton(key)?.matches('.doc-zoom-icon:has(svg)')).toBe(true);
      expect(editButton(key).textContent).toBe('');
    }
    const editor = markdownEditor();
    editor.focus();
    await render({ ...base, open: false, onSavedDoc: vi.fn() });
    expect(editor.state.readOnly).toBe(true);
    expect(editor.contentDOM.getAttribute('contenteditable')).toBe('false');
    expect(editor.hasFocus).toBe(false);
    await render({ ...base, onSavedDoc: vi.fn() });
    expect(markdownEditor()).toBe(editor);
    expect(editor.state.readOnly).toBe(false);
  });

  it('hides a dirty Markdown draft while its tab is read-only and restores it for saving', async () => {
    const snapshot = { type: 'markdown', name: 'a.md', revision: 'before', content: '# a' };
    const changed = '# Unsaved title';
    fetchEditableDoc.mockResolvedValue(snapshot);
    saveEditableDoc.mockResolvedValue({ ...snapshot, revision: 'after', content: changed });
    const onSavedDoc = vi.fn();
    await render({ ...base, onSavedDoc });
    await enterMarkdownEdit(editButton('doc.edit'));
    await vi.waitFor(() => expect(markdownEditor()).not.toBeNull());
    await replaceMarkdown(0, snapshot.content.length, changed);
    const editor = markdownEditor();

    await render({ ...base, onSavedDoc, tabs: [HOME_TAB, { ...docTab, readOnlyPaths: [docTab.path] }] });
    expect(q('.doc-live-panel:not([hidden]) .cm-editor')).toBeNull();
    expect(editor.state.readOnly).toBe(true);
    expect(q('.doc-md h1')?.textContent).toBe('a');
    expect(editButton('doc.edit')).toBeUndefined();
    expect(editButton('common.save')).toBeUndefined();
    expect(saveEditableDoc).not.toHaveBeenCalled();

    await render({ ...base, onSavedDoc });
    expect(markdownEditor()).toBe(editor);
    expect(editor.state.doc.toString()).toBe(changed);
    await click(editButton('common.save'));
    expect(saveEditableDoc).toHaveBeenCalledWith(docTab.path, snapshot.revision, changed);
  });

  it('can enter Markdown editing from the existing file info menu', async () => {
    fetchEditableDoc.mockResolvedValue({ type: 'markdown', name: 'a.md', revision: 'before', content: '# a' });
    await render({ ...base, onSavedDoc: vi.fn() });
    await click(q(`.doc-toolbar button[aria-label="${t('doc.fileInfo')}"]`));
    const menuEdit = qa('.doc-info-action').find((element) => element.textContent === t('doc.edit'));
    expect(menuEdit?.querySelector('svg')).not.toBeNull();
    await enterMarkdownEdit(menuEdit);
    await vi.waitFor(() => expect(q('.cm-editor')).not.toBeNull());
    expect(q('.doc-info-pop')).toBeNull();
  });

  it('undoes and redoes preview edits without saving and clears redo after a new edit', async () => {
    fetchEditableDoc.mockResolvedValue({ type: 'markdown', name: 'a.md', revision: 'before', content: '# a\n\nb' });
    const onSavedDoc = vi.fn();
    await render({ ...base, onSavedDoc });
    const button = editButton;
    await enterMarkdownEdit(button('doc.edit'));
    await vi.waitFor(() => expect(q('.cm-editor')).not.toBeNull());
    expect(button('common.undo')?.disabled).toBe(true);
    await replaceMarkdown(2, 3, 'longer title');
    const paragraph = markdownEditor().state.doc.line(3);
    await replaceMarkdown(paragraph.from, paragraph.to, 'new paragraph');
    await click(button('common.undo'));
    expect(markdownEditor().state.doc.toString()).toBe('# longer title\n\nb');
    await click(button('common.undo'));
    expect(markdownEditor().state.doc.toString()).toBe('# a\n\nb');
    expect(button('common.save').disabled).toBe(true);
    await click(button('common.redo'));
    expect(markdownEditor().state.doc.toString()).toBe('# longer title\n\nb');
    await replaceMarkdown(paragraph.from, paragraph.to, 'different paragraph');
    expect(button('common.redo').disabled).toBe(true);
    const editor = markdownEditor();
    await render({ ...base, active: 'home', onSavedDoc });
    await render({ ...base, onSavedDoc });
    expect(markdownEditor()).toBe(editor);
    expect(editor.state.doc.line(3).text).toBe('different paragraph');
    expect(saveEditableDoc).not.toHaveBeenCalled();
  });

  it('saves Markdown syntax edits explicitly, retaining the draft after a conflict', async () => {
    const snapshot = { type: 'markdown', name: 'a.md', revision: 'before', content: '# a' };
    fetchEditableDoc.mockResolvedValue(snapshot);
    const changed = '## **updated**\n\n- item';
    saveEditableDoc.mockResolvedValue({ ...snapshot, revision: 'after', content: changed });
    const onSavedDoc = vi.fn();
    await render({ ...base, onSavedDoc });
    const button = (key) => editButton(key) ?? qa('button').find((element) => element.textContent === t(key));
    await enterMarkdownEdit(button('doc.edit'));
    await vi.waitFor(() => expect(q('.cm-editor')).not.toBeNull());
    expect(button('common.save').disabled).toBe(true);
    await replaceMarkdown(0, snapshot.content.length, changed);
    expect(q('.cm-line strong').textContent).toBe('updated');
    expect(saveEditableDoc).not.toHaveBeenCalled();
    await render({ ...base, active: 'home', onSavedDoc });
    await render({ ...base, onSavedDoc });
    expect(markdownEditor().state.doc.toString()).toBe(changed);
    saveEditableDoc.mockRejectedValueOnce({ status: 409 });
    await click(button('common.save'));
    expect(markdownEditor().state.doc.toString()).toBe(changed);
    expect(q('[role="alert"]').textContent).toBe(t('doc.editConflict'));
    await click(button('doc.editCopyDraft'));
    expect(q('.file-copy-text').value).toBe(changed);
    await click(q('.file-copy-text').closest('.action-sheet').querySelector('.settings-close'));
    expect(button('doc.reload')).toBeDefined();
    await click(button('common.save'));
    expect(saveEditableDoc).toHaveBeenLastCalledWith(docTab.path, 'before', changed);
    expect(onSavedDoc).toHaveBeenCalledWith(docTab.key, expect.objectContaining({ content: changed }));
    expect(q('.cm-editor')).toBeNull();
    expect(qa('.doc-toolbar')).toHaveLength(1);
  });

  it('accepts HTML text changes only from its isolated editor and writes back one text range', async () => {
    await import('../src/htmlDocEdit.js');
    const raw = '<!doctype html><p>Same</p><button class="pill">Same</button>';
    const htmlTab = { key: '/home/u/a.html', path: '/home/u/a.html', type: 'html', name: 'a.html', content: raw };
    const snapshot = { type: 'html', name: 'a.html', revision: 'before', content: raw };
    const saved = raw.replace('>Same</button>', '>New &amp; different</button>');
    fetchEditableDoc.mockResolvedValue(snapshot);
    saveEditableDoc.mockResolvedValue({ ...snapshot, revision: 'after', content: saved });
    const onSavedDoc = vi.fn();
    await render({ ...base, tabs: [HOME_TAB, htmlTab], active: htmlTab.key, onSavedDoc });
    const button = editButton;
    expect(q('.file-tabs .doc-text-edit-actions')).toBeNull();
    expect(button('doc.edit').closest('.doc-toolbar')).not.toBeNull();
    expect(toolbarButton('doc.fileInfo')).toBeDefined();
    for (const key of ['doc.toc', 'doc.read', 'doc.find', 'doc.fontSmaller', 'doc.fontLarger']) {
      expect(toolbarButton(key)).toBeUndefined();
    }
    const previewFrame = q('iframe');
    await click(toolbarButton('preview.pcView'));
    expect(previewFrame.closest('.doc-html-viewport').style.width).toBe('1280px');
    await click(toolbarButton('preview.mobileView'));
    expect(toolbarButton('preview.mobileView').getAttribute('aria-pressed')).toBe('true');
    expect(previewFrame.closest('.doc-html-viewport').style.width).toBe('390px');
    expect(q('iframe')).toBe(previewFrame);
    await click(button('doc.edit'));
    await settle();
    expect(button('common.save').closest('.doc-toolbar')).not.toBeNull();
    expect(qa('.doc-toolbar')).toHaveLength(1);
    expect(q('.doc-text-edit-bar')).toBeNull();
    expect(q(`iframe[title="${t('doc.editHtmlTitle')}"]`)).not.toBeNull();
    const frame = q('iframe');
    expect(frame.closest('.doc-html-viewport').style.width).toBe('390px');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const document = new DOMParser().parseFromString(frame.getAttribute('srcdoc'), 'text/html');
    const channel = JSON.parse(document.querySelector('script[data-channel]').getAttribute('data-channel'));
    const id = document.querySelectorAll('[data-html-doc-edit]')[1].getAttribute('data-html-doc-edit');
    const send = (source, origin, text, revision = 0) => act(async () => window.dispatchEvent(new MessageEvent('message', {
      source, origin, data: { channel, id, text, revision },
    })));
    await send(window, 'null', 'Ignore');
    await send(frame.contentWindow, 'https://example.test', 'Ignore');
    expect(button('common.save').disabled).toBe(true);
    await render({ ...base, tabs: [HOME_TAB, htmlTab], active: HOME_TAB.key, onSavedDoc });
    expect(frame.closest('.doc-text-edit-frame').hidden).toBe(true);
    await send(frame.contentWindow, 'null', 'New');
    await render({ ...base, tabs: [HOME_TAB, htmlTab], active: htmlTab.key, onSavedDoc });
    expect(q('iframe')).toBe(frame);
    expect(button('common.save').disabled).toBe(false);
    await click(toolbarButton('preview.pcView'));
    expect(frame.closest('.doc-html-viewport').style.width).toBe('1280px');
    expect(q('iframe')).toBe(frame);
    expect(button('common.save').disabled).toBe(false);
    expect(saveEditableDoc).not.toHaveBeenCalled();
    const post = vi.spyOn(frame.contentWindow, 'postMessage').mockImplementation(({ request, requestId, freeze }) => {
      if (request !== 'snapshot') return;
      expect(freeze).toBe(true);
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow, origin: 'null', data: { channel, requestId, changes: { [id]: 'New & different' } },
      }));
    });
    await click(button('common.undo'));
    expect(post).toHaveBeenLastCalledWith({ channel, request: 'restore', id, text: 'Same', revision: 1 }, '*');
    await send(frame.contentWindow, 'null', 'Stale input');
    expect(button('common.save').disabled).toBe(true);
    await click(button('common.redo'));
    expect(post).toHaveBeenLastCalledWith({ channel, request: 'restore', id, text: 'New', revision: 2 }, '*');
    await click(button('common.save'));
    expect(saveEditableDoc).toHaveBeenCalledWith(htmlTab.path, 'before', saved);
    expect(onSavedDoc).toHaveBeenCalledWith(htmlTab.key, expect.objectContaining({ content: saved }));
  });
  it('gets the .open class when open and renders a tab per entry', async () => {
    await render({ ...base });
    expect(q('.file-sheet').classList.contains('open')).toBe(true);
    expect(qa('.file-tab').length).toBe(2);
  });
  it('renders the loading page for a tab whose bytes are still on their way', async () => {
    const loadingTab = { key: '/home/u/big.md', type: 'markdown', name: 'big.md', path: '/home/u/big.md', loading: true };
    await render({ ...base, tabs: [HOME_TAB, loadingTab], active: '/home/u/big.md' });
    await settle();
    expect(q('.doc-loading')).not.toBeNull();
    expect(q('.doc-md')).toBeNull(); // nothing half-rendered while the fetch is in flight
    expect(q('.doc-loading-name')?.textContent).toBe('big.md');
  });

  it('caps the tab label so a long file name cannot take over the strip', async () => {
    const longTab = {
      key: '/home/u/very-long-name.md', type: 'markdown', name: 'a-very-long-file-name-that-would-stretch.md',
      content: '# a', path: '/home/u/very-long-name.md',
    };
    await render({ ...base, tabs: [HOME_TAB, longTab], active: '/home/u/very-long-name.md' });
    // the name lives in its own element, which is what the max-width/ellipsis rule targets
    expect(q('.file-tab-name')?.textContent).toBe('a-very-long-file-name-that-would-stretch.md');
  });

  it('drops the .open class when minimized', async () => {
    await render({ ...base, open: false });
    expect(q('.file-sheet').classList.contains('open')).toBe(false);
  });
  it('renders the active doc tab content (DocView)', async () => {
    await render({ ...base });
    expect(q('.doc-md')?.querySelector('h1')?.textContent).toBe('a');
  });
  it('forwards document file links to the existing opener with an absolute target and anchor',async()=>{
    const onOpenDoc=vi.fn();await render({...base,onOpenDoc,tabs:[HOME_TAB,{...docTab,content:'[Read](docs/next.md#intro)'}]});
    let prevented;document.addEventListener('click',event=>{prevented=event.defaultPrevented;event.preventDefault();},{once:true});
    await act(()=>q('.doc-md a').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})));
    expect(onOpenDoc).toHaveBeenCalledWith('/home/u/docs/next.md','intro');expect(prevented).toBe(true);
  });

  it('home tab opens on the 目录 segment (session dir) by default', async () => {
    await render({ ...base, active: 'home' });
    await settle();
    expect(q('.browse-view')).not.toBeNull();
    expect(q('.home-view')).toBeNull();
  });
  it('switches between 最近 and 目录 via the segmented control', async () => {
    await render({ ...base, active: 'home' });
    await settle();                 // opens on 目录
    await click(seg('最近'));
    expect(q('.home-view')).not.toBeNull();
    expect(q('.browse-view')).toBeNull();
    await click(seg('目录'));
    await settle();
    expect(q('.browse-view')).not.toBeNull();
    expect(q('.home-view')).toBeNull();
  });
  it('keeps the browsed directory after switching to a doc tab and back', async () => {
    // Opens on 目录 at $HOME; navigate into docs/.
    await render({ ...base, active: 'home' });
    await settle();
    await click(qa('.browse-entry').find((b) => b.textContent.includes('docs')));
    await settle();
    expect(q('.browse-input').value).toBe('docs/');
    // Switch to a doc tab (FileBrowser unmounts) then back to home.
    await render({ ...base, active: '/home/u/a.md' });
    await settle();
    await render({ ...base, active: 'home' });
    await settle();
    // Still on 新增, still in docs/ — not reset to $HOME.
    expect(q('.browse-input').value).toBe('docs/');
    expect(document.body.textContent).toContain('nested.md');
  });
  it('re-fetches the directory listing on reopen, even at the same dir (no stale content)', async () => {
    await render({ ...base, active: 'home' });
    await settle();                                        // first open → browser fetched $HOME
    const before = fetchDir.mock.calls.length;
    await render({ ...base, active: 'home', open: false }); // minimize — the sheet/browser stay mounted
    await settle();
    await render({ ...base, active: 'home', open: true });  // reopen → refreshKey bump forces a fresh fetch
    await settle();
    expect(fetchDir.mock.calls.length).toBeGreaterThan(before);
  });
  it('re-seeds to the new window\'s cwd when the window changes while the sheet stays open', async () => {
    // seed is async (fetchPaneCwd → setBrowsePath → FileBrowser fetchDir) — poll until it lands.
    const waitForInput = async (val) => { for (let i = 0; i < 12; i += 1) { await settle(); if (q('.browse-input')?.value === val) return; } };
    fetchPaneCwd.mockImplementation(async (p) => ({ cwd: p === '%1' ? '/home/u/w1' : '/home/u/w2' }));
    await render({ ...base, active: 'home', pane: '%1', windowId: '@1' });
    await waitForInput('w1/');
    expect(q('.browse-input').value).toBe('w1/'); // landed on window @1's cwd
    // Window switches under an open sheet (e.g. a notification-tap navigation).
    await render({ ...base, active: 'home', pane: '%2', windowId: '@2' });
    await waitForInput('w2/');
    expect(q('.browse-input').value).toBe('w2/'); // re-seeded to window @2's cwd, not stranded on w1
  });
  it('fires onActivate when a tab is tapped and onCloseTab on its ✕', async () => {
    await render({ ...base, active: 'home' });
    const labelBtn = qa('.file-tab-label').find((t) => t.textContent.includes('a.md'));
    await click(labelBtn);
    expect(base.onActivate).toHaveBeenCalledWith('/home/u/a.md');
    const closeBtn = labelBtn.closest('.file-tab').querySelector('.file-tab-x');
    await click(closeBtn);
    expect(base.onCloseTab).toHaveBeenCalledWith('/home/u/a.md');
  });
  it('fires onMinimize on the minimize button', async () => {
    await render({ ...base });
    await click(q('.file-min'));
    expect(base.onMinimize).toHaveBeenCalled();
  });

  it('Back on a doc opened directly (sheet was closed) minimizes — never invents a browse level', async () => {
    // The user never browsed here: the sheet opened straight into the preview. Back must retrace the
    // REAL path (one step: open → minimized), not force the 目录 page and strand an unbalanced history.
    const onActivate = vi.fn();
    const onMinimize = vi.fn();
    await render({ ...base, open: false, active: 'home', windowId: '@1', onActivate, onMinimize });
    await settle();
    await render({ ...base, open: true, active: '/home/u/docs/nested.md', windowId: '@1', onActivate, onMinimize });
    await settle();
    await popBack();
    expect(onMinimize).toHaveBeenCalled();                        // direct open → Back just hides
    expect(onActivate).not.toHaveBeenCalledWith('home');          // no forced trip to the home tab
  });

  it('Back on a doc opened from the browser returns to home as it was (retraces the path)', async () => {
    const onActivate = vi.fn();
    const onMinimize = vi.fn();
    // Open on home first (sheet already open), THEN a preview activates — that's a browsed-into doc.
    await render({ ...base, active: 'home', windowId: '@1', onActivate, onMinimize });
    await settle();
    await render({ ...base, active: '/home/u/docs/nested.md', windowId: '@1', onActivate, onMinimize });
    await settle();
    await popBack();
    expect(onActivate).toHaveBeenCalledWith('home');              // leave the preview → home, unchanged
    expect(onMinimize).not.toHaveBeenCalled();                    // sheet stays open
    await popBack();
    expect(onMinimize).toHaveBeenCalled();                        // at the base → hide
  });

  it('Back steps to the previous path while browsing, then closes the sheet at the base', async () => {
    const onMinimize = vi.fn();
    await render({ ...base, active: 'home', windowId: '@1', onMinimize });
    await settle();                                               // opens on 目录 at $HOME
    await click(qa('.browse-entry').find((b) => b.textContent.includes('docs')));
    await settle();
    expect(q('.browse-input').value).toBe('docs/');               // navigated into docs/
    await popBack();
    await settle();
    expect(q('.browse-input').value).toBe('');                    // back → previous path ($HOME)
    expect(onMinimize).not.toHaveBeenCalled();
    await popBack();
    expect(onMinimize).toHaveBeenCalled();                        // back at base → close
  });
});
