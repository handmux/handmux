import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GitReader } from '../src/components/GitReader.jsx';
import { fetchDoc, gitDiff } from '../src/api.js';
import { ApiError } from '../src/apiErrors.js';
import { gitWatch } from '../src/gitReview.js';
import { copyText } from '../src/clipboard.js';
import { t } from '../src/i18n';

vi.mock('../src/api.js', () => ({ fetchDoc: vi.fn(), gitDiff: vi.fn() }));
vi.mock('../src/gitReview.js', () => ({ gitWatch: vi.fn() }));
vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn() }));
const entry = { x: '?', y: '?', path: 'devtools/console/css/theme.css', untracked: true };
const props = { repo: '/project', entries: [entry], index: 0, onIndex: vi.fn() };
const added = { diff: 'diff --git a/a b/a\n@@ -0,0 +1 @@\n+body {}\n', truncated: false };
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

describe('GitReader', () => {
  it('opens current source inside the docked reader without creating a modal layer', async () => {
    const initial = history.state;
    gitDiff.mockResolvedValueOnce(added);
    fetchDoc.mockResolvedValueOnce({ name:'theme.css', type:'text', content:'source' });
    const {container} = render(<GitReader {...props} docked />);
    fireEvent.click(await screen.findByRole('button', {name:t('git.reader.open')}));
    await screen.findByText('source', {}, {timeout:5000});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(history.state).toEqual(initial);
    fireEvent.click(screen.getByRole('button', {name:t('common.back')}));
    expect(container.querySelector('.git-reader-current')).toBeNull();
    expect(container.querySelector('.git-reader-content')).toBeTruthy();
  });

  it('highlights Java without interpreting source as markup or changing the copied line', async () => {
    const code = 'public final class Main implements Runnable { protected boolean b = true; } // <img src=x>';
    gitDiff.mockResolvedValueOnce({ ...added, diff: added.diff.replace('body {}', code) });
    const { container } = render(<GitReader {...props} entries={[{ ...entry, path: 'src/Main.java' }]} />);
    await waitFor(() => expect(container.querySelector('.git-diff-add .hljs-keyword')).not.toBeNull());
    const row = container.querySelector('.git-diff-add');
    expect(row.lastElementChild.textContent).toBe(code);
    expect(row.querySelector('img')).toBeNull();
    expect([...row.querySelectorAll('.hljs-keyword, .hljs-type')].map(tag => tag.textContent))
      .toEqual(expect.arrayContaining(['final', 'implements', 'protected', 'boolean']));
    copyText.mockResolvedValueOnce(true);
    fireEvent.contextMenu(row);
    const sheet = within(screen.getByRole('dialog'));
    await act(async () => fireEvent.click(sheet.getByText(t('git.reader.code'))));
    expect(copyText).toHaveBeenCalledWith(code);
  });

  it('preserves the trailing carriage return on highlighted CRLF lines', async () => {
    const code = 'public class Main {}\r';
    gitDiff.mockResolvedValueOnce({ ...added, diff: added.diff.replace('body {}', code) });
    const { container } = render(<GitReader {...props} entries={[{ ...entry, path: 'Main.java' }]} />);
    await waitFor(() => expect(container.querySelector('.git-diff-add .hljs-keyword')).not.toBeNull());
    expect(container.querySelector('.git-diff-add').lastElementChild.textContent).toBe(code);
  });

  it('uses the old language on deletions when a rename changes language', async () => {
    gitDiff.mockResolvedValueOnce({ ...added, diff: 'diff --git a/a b/b\n@@ -1 +1 @@\n-# gone\n+SELECT 42;\n' });
    const change = { x: 'R', y: ' ', oldPath: 'old.py', path: 'new.sql' };
    const { container } = render(<GitReader {...props} entries={[change]} />);
    await waitFor(() => {
      expect(container.querySelector('.git-diff-del .hljs-comment')?.textContent).toBe('# gone');
      expect(container.querySelector('.git-diff-add .hljs-keyword')?.textContent).toBe('SELECT');
    });
  });

  it('explains a large patch without losing its added lines', async () => {
    gitDiff.mockResolvedValueOnce({ ...added, diff: added.diff.replace('body {}', 'body {}\n+'.repeat(15000)) });
    const { container } = render(<GitReader {...props} />);
    await screen.findByText(t('doc.largeDiff'));
    expect(container.querySelector('.git-diff-add').textContent).toContain('body {}');
  });

  it('previews an untracked file as added lines', async () => {
    gitDiff.mockResolvedValueOnce(added);
    const { container } = render(<GitReader {...props} />);
    await screen.findByText(/body/);
    expect(container.querySelector('.git-diff-add').textContent).toContain('body {}');
    expect(gitDiff).toHaveBeenCalledWith('/project', expect.objectContaining({ path: entry.path, untracked: true }));
  });

  it.each(['empty', 'binary', 'missing', 'link', 'large', 'conflict', 'metadata'])('explains %s results', async kind => {
    gitDiff.mockResolvedValueOnce({ kind, diff: '', truncated: false });
    render(<GitReader {...props} />);
    await screen.findByText(t('git.reader.' + kind));
    expect(screen.queryByText(t('git.noDiff'))).toBeNull();
  });

  it('shares wrapping with the nested source reader and preserves the diff and its selection', async () => {
    localStorage.removeItem('tw_doc_wrap');
    gitDiff.mockResolvedValueOnce(added);
    fetchDoc.mockResolvedValueOnce({ name: 'theme.css', type: 'text', content: 'source' });
    const { container } = render(<GitReader {...props} />);
    await screen.findByText(/body/);
    const diff = container.querySelector('.git-reader-content');
    const toggle = screen.getByRole('button', { name: t('doc.wordWrap') });
    const row = diff.querySelector('.git-diff-add');
    fireEvent.click(row.querySelector('.git-reader-gutter'));
    row.getBoundingClientRect = () => diff.dataset.wrap === 'true'
      ? {top: -100, bottom: 80, height: 180} : {top: 20, bottom: 40, height: 20};
    fireEvent.click(toggle);
    expect(diff.dataset.wrap).toBe('false');
    expect(diff.scrollTop).toBe(20);
    expect(row.classList.contains('selected')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: t('common.more') }));
    fireEvent.click(within(screen.getByRole('dialog')).getByText(t('git.reader.open')));
    await screen.findByText('source', {}, { timeout: 5000 });
    const file = container.querySelector('.git-reader-current');
    expect(file.querySelector('.doc-text').dataset.wrap).toBe('false');
    fireEvent.click(within(file).getByRole('button', { name: t('doc.wordWrap') }));
    fireEvent.click(within(file).getByRole('button', { name: t('common.back') }));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(diff.dataset.wrap).toBe('true');
    expect(row.classList.contains('selected')).toBe(true);
    expect(gitDiff).toHaveBeenCalledTimes(1);
  });

  it('offers a retry for failed requests', async () => {
    gitDiff.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(added);
    render(<GitReader {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: t('common.retry') }));
    await screen.findByText(/body/);
  });
});

describe('mobile review', () => {
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: t('common.more') }));
  it('navigates between separate staged and unstaged reviews without showing stale details', async () => {
    let resolve;
    gitDiff.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValueOnce(added);
    const file = { path: 'file.ts', x: 'M', y: 'M' };
    const entries = [{ ...file, unstaged: true }, { ...file, staged: true }];
    const titleHost = document.createElement('span');
    const { rerender } = render(<GitReader {...props} titleHost={titleHost} entries={entries} />);
    expect(titleHost.textContent).toContain(t('git.unstaged'));
    expect(screen.getByRole('button', { name: t('git.reader.prev') }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: t('git.reader.next') }));
    expect(props.onIndex).toHaveBeenCalledWith(1);
    rerender(<GitReader {...props} titleHost={titleHost} entries={entries} index={1} />);
    await screen.findByText(/body/);
    resolve({ diff: added.diff.replace('body', 'stale'), truncated: false });
    await Promise.resolve();
    expect(gitDiff.mock.calls.map(c => c[1])).toEqual(entries);
    expect(screen.getByRole('button', { name: t('git.reader.next') }).disabled).toBe(true);
    expect(screen.queryByText(/stale/)).toBeNull();
    expect(titleHost.textContent).toContain(t('git.staged'));
    expect(screen.getByText('2/2')).toBeTruthy();
  });

  it('shows both paths and mode changes even without a text hunk', async () => {
    gitDiff.mockResolvedValueOnce({ kind: 'metadata', diff: 'old mode 100644\nnew mode 100755\n', truncated: false });
    render(<GitReader {...props} entries={[{ x: 'R', y: ' ', path: 'new.ts', oldPath: 'old.ts' }]} />);
    await screen.findByText('old.ts → new.ts');
    expect(screen.getByText('100644 → 100755')).toBeTruthy();
  });

  it('lets users copy a relative path and read current source without rendering markup', async () => {
    gitDiff.mockResolvedValueOnce(added);
    fetchDoc.mockResolvedValueOnce({ name: 'theme.css', type: 'html', content: '<i>source</i>' });
    copyText.mockResolvedValueOnce(false);
    const { container } = render(<GitReader {...props} />);
    await screen.findByText(/body/);
    const oldSize = container.querySelector('.git-reader-content').style.fontSize;
    fireEvent.click(screen.getByRole('button', { name: t('git.fontLarger') }));
    expect(container.querySelector('.git-reader-content').style.fontSize).not.toEqual(oldSize);
    openMenu();
    fireEvent.click(within(screen.getByRole('dialog')).getByText(t('doc.copyPath')));
    await screen.findByText(t('git.reader.manual'));
    expect(copyText).toHaveBeenCalledWith(entry.path);
    fireEvent.click(within(screen.getByRole('dialog')).getByText(t('git.reader.open')));
    await screen.findByText('<i>source</i>', {}, { timeout: 5000 });
    expect(fetchDoc).toHaveBeenCalledWith('/project/' + entry.path);
    expect(container.querySelector('iframe')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('common.back') }));
    expect(screen.getByText(/body/)).toBeTruthy();
    expect(gitDiff).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new ApiError('File unavailable', 404), 'app.docNotFound'],
    [new ApiError('Request failed -> 500', 413), 'app.docTooLarge'],
    [new ApiError('Not text', 415), 'app.docUnsupported'],
    [new Error('/api/file -> 400'), 'app.docUnsupported'],
    [new Error('offline'), 'app.docOpenFailed'],
  ])('prefers the API status over message text when opening the current file (%s)', async (reason, key) => {
    gitDiff.mockResolvedValueOnce(added);
    fetchDoc.mockRejectedValueOnce(reason);
    render(<GitReader {...props} />);
    await screen.findByText(/body/);
    fireEvent.click(screen.getByRole('button', { name: t('git.reader.open') }));
    await screen.findByText(t(key));
    fireEvent.click(screen.getByRole('button', { name: t('common.back') }));
    expect(screen.getByText(/body/)).toBeTruthy();
  });

  it('does not open a link through the file viewer', async () => {
    gitDiff.mockResolvedValueOnce({ diff: '', truncated: false, kind: 'link' });
    render(<GitReader {...props} />);
    await screen.findByText(t('git.reader.link'));
    expect(screen.queryByRole('button', { name: t('git.reader.open') })).toBeNull();
    openMenu();
    expect(screen.queryByText(t('git.reader.open'))).toBeNull();
  });

  it('limits initial DOM size for patches with many short lines', async () => {
    gitDiff.mockResolvedValueOnce({ diff: added.diff + '+\n'.repeat(600), truncated: false });
    const { container } = render(<GitReader {...props} />);
    await screen.findByText(/body/);
    expect(container.querySelectorAll('.git-diff-add')).toHaveLength(500);
    fireEvent.click(screen.getByText(t('git.reader.more')));
    expect(container.querySelectorAll('.git-diff-add')).toHaveLength(601);
  });
});

describe('review actions', () => {
  const renamed = { path: 'new.ts', oldPath: 'old.ts', x: 'R', y: ' ' };
  const patch = { diff: 'diff --git a/old.ts b/new.ts\n@@ -18 +21 @@\n-  old();\n+  new();\n', truncated: false };

  it('keeps the controls above the diff and copies new or deleted locations after a rename', async () => {
    gitDiff.mockResolvedValueOnce(patch);
    copyText.mockResolvedValue(true);
    const titleHost = document.createElement('span');
    const { container } = render(<GitReader {...props} titleHost={titleHost} entries={[renamed]} />);
    const toolbar = screen.getByRole('group', { name: t('git.diff') });
    const button = key => within(toolbar).getByRole('button', { name: t(key) });
    const deletion = 'old.ts:18 · ' + t('git.reader.old');
    const gutter = await screen.findByRole('button', { name: deletion });
    expect(toolbar.nextElementSibling).toBe(container.querySelector('.git-reader-content'));
    expect(container.querySelector('.git-reader-actions, .git-reader-bar')).toBeNull();
    expect(screen.queryByText(t('doc.copyPath'))).toBeNull();
    expect(titleHost.textContent).toBe('new.ts');
    expect(button('git.reader.open')).toBeTruthy();
    fireEvent.click(gutter);
    expect(gutter.getAttribute('aria-pressed')).toBe('true');
    expect(titleHost.textContent).toBe(deletion);
    expect(within(toolbar).queryByRole('button', { name: t('git.reader.open') })).toBeNull();
    await act(async () => fireEvent.click(button('git.reader.position')));
    expect(copyText).toHaveBeenLastCalledWith(deletion);
    expect(button('common.copied')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('common.more'));
    const menu = within(screen.getByRole('dialog'));
    await act(async () => fireEvent.click(menu.getByText(t('doc.copyPath'))));
    expect(copyText).toHaveBeenLastCalledWith('old.ts');
    fireEvent.click(menu.getByRole('button', { name: t('common.close') }));
    fireEvent.click(screen.getByRole('button', { name: 'new.ts:21' }));
    expect(gutter.getAttribute('aria-pressed')).toBe('false');
    expect(titleHost.textContent).toBe('new.ts:21');
    await act(async () => fireEvent.click(button('git.reader.position')));
    expect(copyText).toHaveBeenLastCalledWith('new.ts:21');
    fireEvent.click(screen.getByRole('button', { name: 'new.ts:21' }));
    expect(titleHost.textContent).toBe('new.ts');
    expect(button('git.reader.open')).toBeTruthy();
  });

  it('offers manual selection when copying a position from the toolbar fails', async () => {
    gitDiff.mockResolvedValueOnce(patch);
    copyText.mockResolvedValueOnce(false);
    render(<GitReader {...props} entries={[renamed]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'new.ts:21' }));
    fireEvent.click(screen.getByRole('button', { name: t('git.reader.position') }));
    expect((await screen.findByRole('textbox')).value).toBe('new.ts:21');
    const menu = within(screen.getByRole('dialog'));
    expect(menu.getByText(t('doc.copyPath'))).toBeTruthy();
    expect(menu.getByText(t('git.reader.open'))).toBeTruthy();
  });

  it('cancels a scrolling press, copies the exact code and offers manual selection', async () => {
    gitDiff.mockResolvedValueOnce(patch);
    copyText.mockResolvedValueOnce(false);
    const { container } = render(<GitReader {...props} entries={[renamed]} />);
    await screen.findByRole('button', { name: 'new.ts:21' });
    vi.useFakeTimers();
    const line = container.querySelector('.git-diff-add');
    fireEvent.pointerDown(line);
    fireEvent.pointerCancel(line);
    act(() => vi.advanceTimersByTime(550));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.pointerDown(line);
    act(() => vi.advanceTimersByTime(550));
    fireEvent.pointerUp(line);
    const sheet = within(screen.getByRole('dialog'));
    await act(async () => fireEvent.click(sheet.getByText(t('git.reader.code'))));
    expect(copyText).toHaveBeenCalledWith('  new();');
    expect(sheet.getByRole('textbox').value).toBe('  new();');
  });

  it('watches only metadata, keeps the snapshot while stale or offline and refreshes on request', async () => {
    const onChanged = vi.fn();
    gitDiff.mockResolvedValueOnce({ ...added, stamp: 'A' }).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...added, diff: added.diff.replace('body', 'changed'), stamp: 'B' });
    gitWatch.mockResolvedValueOnce('A').mockResolvedValue('B');
    const { container, rerender } = render(<GitReader {...props} onChanged={onChanged} />);
    const line = await screen.findByRole('button', { name: entry.path + ':1' });
    fireEvent.click(line);
    const scroller = container.querySelector('.git-reader-content');
    scroller.scrollTop = 200;
    rerender(<GitReader {...props} entries={[{ ...entry }]} onChanged={onChanged} />);
    expect(gitWatch).toHaveBeenCalledWith('/project', entry.path);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(gitDiff).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/body/)).toBeTruthy();
    expect(line.getAttribute('aria-pressed')).toBe('true');
    expect(scroller.scrollTop).toBe(200);
    fireEvent.click(screen.getByText(t('git.reader.refresh')));
    const retry = await screen.findByText(t('git.reader.retry'));
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.getByText(/body/)).toBeTruthy();
    fireEvent.click(retry);
    await screen.findByText(/changed/);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(t('git.reader.refresh'))).toBeNull();
    expect(scroller.scrollTop).toBe(200);
    expect(screen.queryByRole('button', { name: t('git.reader.position') })).toBeNull();
  });

  it('polls on a timer and anchors a selected line after an insertion above it', async () => {
    gitDiff.mockResolvedValueOnce({ ...added, stamp: 'A' })
      .mockResolvedValueOnce({ ...added, diff: added.diff.replace('+body', '+added\n+body'), stamp: 'B' });
    gitWatch.mockResolvedValueOnce('A').mockResolvedValue('B');
    vi.useFakeTimers();
    let view;
    await act(async () => { view = render(<GitReader {...props} />); });
    const scroller = view.container.querySelector('.git-reader-content');
    scroller.scrollTop = 100;
    const line = screen.getByRole('button', { name: entry.path + ':1' });
    fireEvent.click(line);
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 500 });
    const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.textContent.includes('body') && this.previousElementSibling
        ? { top: 60, bottom: 80 } : { top: 40, bottom: 60 };
    });
    try {
      await act(async () => vi.advanceTimersByTimeAsync(15000));
      expect(gitDiff).toHaveBeenCalledTimes(1);
      await act(async () => fireEvent.click(screen.getByText(t('git.reader.refresh'))));
      const moved = screen.getByRole('button', { name: entry.path + ':2' });
      expect(moved.getAttribute('aria-pressed')).toBe('true');
      expect(scroller.scrollTop).toBe(120);
    } finally { bounds.mockRestore(); }
  });

  it('distinguishes an unavailable path from a transient watch failure', async () => {
    gitDiff.mockResolvedValueOnce({ ...added, stamp: 'A' });
    gitWatch.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new ApiError('missing', 404));
    render(<GitReader {...props} />);
    await screen.findByText(/body/);
    expect(screen.queryByText(t('git.reader.refresh'))).toBeNull();
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(screen.getByText(t('git.reader.refresh'))).toBeTruthy();
    expect(gitDiff).toHaveBeenCalledTimes(1);
  });

  it('drops a selection that moved past the loaded page', async () => {
    gitDiff.mockResolvedValueOnce({ ...added, stamp: 'A' })
      .mockResolvedValueOnce({ ...added, diff: added.diff.replace('+body', '+x\n'.repeat(500) + '+body'), stamp: 'B' });
    gitWatch.mockResolvedValue('B');
    render(<GitReader {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: entry.path + ':1' }));
    fireEvent.click(await screen.findByText(t('git.reader.refresh')));
    await screen.findByText(t('git.reader.more'));
    expect(screen.queryByRole('button', { name: t('git.reader.position') })).toBeNull();
  });

  it.each([{commit: '123'}, {base: 'a', head: 'b'}])('does not poll a history or comparison snapshot %j', async source => {
    gitDiff.mockResolvedValueOnce({ ...added, stamp: 'A' });
    render(<GitReader {...props} entries={[{path: 'a.ts', x: 'M', y: ' ', ...source}]} />);
    await screen.findByText(/body/);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(gitWatch).not.toHaveBeenCalled();
  });
});
