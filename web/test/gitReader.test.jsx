import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GitReader } from '../src/components/GitReader.jsx';
import { fetchDoc, gitDiff } from '../src/api.js';
import { ApiError } from '../src/apiErrors.js';
import { copyText } from '../src/clipboard.js';
import { t } from '../src/i18n';

vi.mock('../src/api.js', () => ({ fetchDoc: vi.fn(), gitDiff: vi.fn() }));
vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn() }));
const entry = { x: '?', y: '?', path: 'devtools/console/css/theme.css', untracked: true };
const props = { repo: '/project', entries: [entry], index: 0, onIndex: vi.fn() };
const added = { diff: 'diff --git a/a b/a\n@@ -0,0 +1 @@\n+body {}\n', truncated: false };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('GitReader', () => {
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
    const { rerender } = render(<GitReader {...props} entries={entries} />);
    expect(screen.getByRole('button', { name: t('git.reader.prev') }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: t('git.reader.next') }));
    expect(props.onIndex).toHaveBeenCalledWith(1);
    rerender(<GitReader {...props} entries={entries} index={1} />);
    await screen.findByText(/body/);
    resolve({ diff: added.diff.replace('body', 'stale'), truncated: false });
    await Promise.resolve();
    expect(gitDiff.mock.calls.map(c => c[1])).toEqual(entries);
    expect(screen.getByRole('button', { name: t('git.reader.next') }).disabled).toBe(true);
    expect(screen.queryByText(/stale/)).toBeNull();
    expect(screen.getByText(t('git.staged') + ' · 2 / 2')).toBeTruthy();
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
    openMenu();
    const oldSize = container.querySelector('.git-reader-content').style.fontSize;
    fireEvent.click(screen.getByRole('button', { name: t('git.fontLarger') }));
    expect(container.querySelector('.git-reader-content').style.fontSize).not.toEqual(oldSize);
    fireEvent.click(screen.getByText(t('doc.copyPath')));
    await screen.findByText(t('git.reader.manual'));
    expect(copyText).toHaveBeenCalledWith(entry.path);
    fireEvent.click(screen.getByText(t('git.reader.open')));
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
    openMenu();
    fireEvent.click(screen.getByText(t('git.reader.open')));
    await screen.findByText(t(key));
    fireEvent.click(screen.getByRole('button', { name: t('common.back') }));
    expect(screen.getByText(/body/)).toBeTruthy();
  });

  it('does not open a link through the file viewer', async () => {
    gitDiff.mockResolvedValueOnce({ diff: '', truncated: false, kind: 'link' });
    render(<GitReader {...props} />);
    await screen.findByText(t('git.reader.link'));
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
