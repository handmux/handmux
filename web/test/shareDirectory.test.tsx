import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchDir, uploadFile } from '../src/api.js';
import { useWorkspaceRefs } from '../src/app/useWorkspaceRefs.js';
import type { DeviceKind } from '../src/desktopInput.js';
import { ShareDestination } from '../src/features/files/ShareDestination.js';
import { useDocumentReader } from '../src/features/files/useDocumentReader.js';
import { useWorkspaceFiles } from '../src/features/files/useWorkspaceFiles.js';
import { useWindowIdeas } from '../src/features/ideas/useWindowIdeas.js';
import { useBrowser } from '../src/hooks/useBrowser.js';
import { useWorkspaceTools } from '../src/layout/useWorkspaceTools.js';
import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { takeShare } from '../src/shareIntake.js';

vi.mock('../src/shareIntake.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/shareIntake.js')>(), takeShare: vi.fn(),
}));
vi.mock('../src/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/api.js')>(),
  fetchDir: vi.fn(),
  uploadFile: vi.fn(),
}));

function Workspace({ docked, rootPath, device }: { docked: boolean; rootPath: string | null; device: DeviceKind }) {
  const reader = useDocumentReader();
  const browser = useBrowser({ enabled: false });
  const tools = useWorkspaceTools({
    enabled: true, desktop: device === 'desktop', docked, settingsOpen: false, projectSettingsOpen: false,
    owner: 'docs', rootPath, message: null, navigation: 'home', visibleProjectPageId: 'docs',
    browser, ...reader.layoutCallbacks,
  });
  const files = useWorkspaceFiles({
    current: null, currentRef: { current: null }, windowSwitchRef: { current: 0 },
    currentPaneIsPlaceholder: false, currentPaneCwd: null, projectDocumentPane: null, rootView: 'project',
    retryToolbarDirectory: null, reader, tools, urlPromptOpen: false, onOpenUrl: vi.fn(),
  });
  const ideas = useWindowIdeas({ workspace: { current: null, rootView: 'project' },
    projects: { selectedProject: null, selectedProjectId: 'docs' } });
  const handles = useWorkspaceRefs();
  return <OverlayProvider device={device}>
    <button onClick={() => tools.openTool('files', true)}>Toggle files</button>
    {files.fileManager}
    <ShareDestination current={null} handles={handles} ideas={ideas} directory={files.shareToDirectory}
      openDrawer={vi.fn()} onAuthFail={vi.fn()} />
  </OverlayProvider>;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); localStorage.clear(); history.replaceState(null, '', '/'); });

async function share(docked = true, rootPath: string | null = '/home/u/docs', device: DeviceKind = 'desktop',
  names = ['a.txt', 'b.txt']) {
  history.replaceState(null, '', '/?share=abc');
  vi.mocked(fetchDir).mockResolvedValue({ path: '/home/u/docs', home: '/home/u', parent: '/home/u', entries: [] });
  vi.mocked(takeShare).mockResolvedValueOnce(names.map(name => ({ name, file: new File([name], name) })));
  render(<Workspace docked={docked} rootPath={rootPath} device={device} />);
  await screen.findByText('a.txt');
  fireEvent.click(screen.getByText('上传到目录'));
  if (!rootPath) return;
  await screen.findByText(/把「a.txt」/);
  await waitFor(() => expect(screen.getByRole('button', { name: '上传' }).hasAttribute('disabled')).toBe(false));
}

it('waits for a confirmed directory upload before presenting the next file, including after a failed attempt', async () => {
  await share();
  expect(screen.queryByRole('dialog')).toBeNull();
  vi.mocked(uploadFile).mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  await screen.findByText(/disk full/);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText(/把「a.txt」/)).toBeTruthy();
  vi.mocked(uploadFile).mockResolvedValueOnce({ path: '/home/u/docs/a.txt' });
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('b.txt')).toBeTruthy();
  expect(screen.getByRole('region', { name: '文件' })).toBeTruthy();
  fireEvent.click(within(dialog).getByText('上传到目录'));
  expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
  expect(screen.queryByText(/把「a.txt」/)).toBeNull();
  expect(vi.mocked(uploadFile).mock.calls.map(([, file]) => file.name)).toEqual(['a.txt', 'a.txt']);
});

it.each([true, false])('resumes the current file after hiding Files and skips only that file on explicit cancel (docked=%s)', async docked => {
  await share(docked);
  fireEvent.click(screen.getByRole('tab', { name: '最近' }));
  fireEvent.click(screen.getByRole('button', { name: docked ? 'Toggle files' : '最小化' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /分享至/ }));
  expect(screen.getByRole('button', { name: '上传' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('b.txt')).toBeTruthy();
  if (!docked) expect(screen.queryByRole('button', { name: '最小化' })).toBeNull();
  await act(async () => { fireEvent.click(within(dialog).getByText('上传到目录')); });
  expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.queryByText(/把「b.txt」/)).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(uploadFile).not.toHaveBeenCalled();
});

it.each(['desktop', 'tablet', 'mobile'] as const)('retires full-screen Files before the next choice and keeps Back with the active file on %s', async device => {
  await share(false, '/home/u/docs', device);
  await waitFor(() => expect(history.state?.fileOverlay).toBe(true));
  vi.mocked(uploadFile).mockResolvedValueOnce({ path: '/home/u/docs/a.txt' });
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  await screen.findByRole('dialog');
  expect(screen.queryByRole('button', { name: '最小化' })).toBeNull();
  await waitFor(() => expect(history.state?.overlay).toBe(true));
  expect(within(screen.getByRole('dialog')).getByText('b.txt')).toBeTruthy();
  fireEvent.click(screen.getByText('上传到目录'));
  await waitFor(() => expect(history.state?.fileOverlay).toBe(true));
  history.back();
  fireEvent.click(await screen.findByRole('button', { name: /分享至/ }));
  expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
  vi.mocked(uploadFile).mockResolvedValueOnce({ path: '/home/u/docs/b.txt' });
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  await waitFor(() => expect(screen.queryByText(/把「b.txt」/)).toBeNull());
  expect(screen.getByRole('button', { name: '最小化' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('lets the user skip a share even when the project has no directory', async () => {
  await share(true, null);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(within(screen.getByRole('dialog')).getByText('b.txt')).toBeTruthy();
  expect(uploadFile).not.toHaveBeenCalled();
});

it('reveals a second launch received while the only file in the first launch is uploading', async () => {
  let receive!: (launch: { targetURL: string }) => void;
  vi.stubGlobal('launchQueue', { setConsumer(handler: typeof receive) { receive = handler; } });
  await share(false, '/home/u/docs', 'mobile', ['a.txt']);
  let finish!: () => void;
  vi.mocked(uploadFile).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ path: '/home/u/docs/a.txt' });
  }));
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  vi.mocked(takeShare).mockResolvedValueOnce([{ name: 'b.txt', file: new File(['b'], 'b.txt') }]);
  await act(async () => receive({ targetURL: '/?share=def' }));
  const whileUploading = screen.queryByRole('dialog');
  await act(async () => finish());
  expect(whileUploading).toBeNull();
  expect(within(screen.getByRole('dialog')).getByText('b.txt')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '最小化' })).toBeNull();
});

it('does not carry a skipped upload error into the next file', async () => {
  await share();
  vi.mocked(uploadFile).mockRejectedValueOnce(new Error('disk full'));
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  await screen.findByText(/disk full/);
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  fireEvent.click(screen.getByText('上传到目录'));
  expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
  expect(screen.queryByText(/disk full/)).toBeNull();
});

it('keeps the same transfer in control across directory tab switches', async () => {
  await share();
  let finish!: () => void;
  vi.mocked(uploadFile).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ path: '/home/u/docs/a.txt' });
  }));
  fireEvent.click(screen.getByRole('button', { name: '上传' }));
  fireEvent.click(screen.getByRole('tab', { name: '最近' }));
  fireEvent.click(screen.getByRole('tab', { name: '目录' }));
  const cancel = screen.getByRole('button', { name: '取消' });
  try {
    expect(cancel.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    await act(async () => finish());
  }
  expect(within(screen.getByRole('dialog')).getByText('b.txt')).toBeTruthy();
});

it('retires a confirmed share even if the post-upload directory refresh stalls', async () => {
  await share();
  let finish!: () => void;
  vi.mocked(fetchDir).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ path: '/home/u/docs', home: '/home/u', parent: '/home/u', entries: [] });
  }));
  vi.mocked(uploadFile).mockResolvedValueOnce({ path: '/home/u/docs/a.txt' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '上传' })); });
  try {
    expect(screen.queryByText(/把「a.txt」/)).toBeNull();
    fireEvent.click(screen.getByText('上传到目录'));
    expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '上传' }).hasAttribute('disabled')).toBe(false);
  } finally {
    await act(async () => finish());
  }
  expect(screen.getByText(/把「b.txt」/)).toBeTruthy();
  expect(uploadFile).toHaveBeenCalledTimes(1);
});
