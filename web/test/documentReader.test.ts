import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchDoc, fetchImageUrl } from '../src/api.js';
import { useDocumentReader } from '../src/features/files/useDocumentReader.js';

vi.mock('../src/api.js', () => ({ fetchDoc: vi.fn(), fetchImageUrl: vi.fn() }));
vi.mock('../src/storage.js', () => ({ pushRecentDoc: vi.fn() }));

function host(open = false) {
  return { prepareDocument: () => open, setFileManagerOpen: vi.fn() };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('document reader', () => {
  it.each([true, false])('undoes only the reveal owned by a failed read (already open: %s)', async open => {
    const tools = host(open);
    const { result } = renderHook(useDocumentReader);
    vi.mocked(fetchDoc).mockRejectedValueOnce(new Error('missing'));
    await act(async () => {
      await expect(result.current.openAbsDoc(tools, '/missing.md')).rejects.toThrow('missing');
    });
    expect(tools.setFileManagerOpen.mock.calls).toEqual(open ? [] : [[true], [false]]);
    expect(result.current.fileProps.active).toBe('home');
    expect(result.current.fileProps.tabs.map(tab => tab.key)).toEqual(['home']);
  });

  it('retains saved bytes when an earlier read finishes', async () => {
    const { result } = renderHook(useDocumentReader);
    const doc = { type: 'markdown', name: 'a.md', content: 'saved', revision: 'new' } as const;
    vi.mocked(fetchDoc).mockResolvedValueOnce({ ...doc, content: 'stale' });
    await act(async () => {
      const pending = result.current.openAbsDoc(host(), '/a.md');
      result.current.fileProps.onSavedDoc('/a.md', doc);
      await pending;
    });
    expect(result.current.fileProps.tabs[1]).toMatchObject({ key: '/a.md', content: 'saved', loading: false });
  });

  it('revokes a late image URL without reopening a dismissed tab', async () => {
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { revokeObjectURL });
    const { result } = renderHook(useDocumentReader);
    vi.mocked(fetchImageUrl).mockResolvedValueOnce({ url: 'blob:old', mtimeMs: 1 });
    await act(async () => {
      const pending = result.current.openAbsDoc(host(), '/a.png');
      result.current.fileProps.onCloseTab('/a.png');
      await pending;
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:old');
    expect(result.current.fileProps.tabs.map(tab => tab.key)).toEqual(['home']);
  });
});
