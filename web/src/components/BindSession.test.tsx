import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getSessions: vi.fn(),
  createSession: vi.fn(),
  onBound: vi.fn(),
}));

vi.mock('../api.js', () => ({
  getSessions: mocks.getSessions,
  createSession: mocks.createSession,
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock('../hooks/useBackButton.js', () => ({ useBackButton: () => {} }));
vi.mock('./DirPicker.jsx', () => ({ default: () => null }));
vi.mock('./StartupCmdPicker.jsx', () => ({ default: () => null }));

import BindSession from './BindSession.jsx';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('BindSession bottom sheet', () => {
  it('uses project ownership regardless of session name and allows binding released sessions', async () => {
    const released = 'hm-a-e467e220-1fe4-48c1-925a-c2b203658ef6';
    const shell = 'hm-t-main-shell-abcdef12';
    const managed = ['renamed', 'hm-a-研发-评审-1a2b3c4d', 'hm-t-32f92234-b63c-4780-aedf-bae771164a8a'];
    mocks.getSessions.mockResolvedValue([
      ...managed.map(name => ({ name, projectOwned: true })),
      { name: released }, { name: shell },
    ]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} />);
    const row = await screen.findByRole('button', { name: released });
    expect(screen.getByRole('button', { name: shell })).toBeTruthy();
    for (const name of managed) expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.click(row);
    expect(mocks.onBound).toHaveBeenCalledWith(released);
  });

  it('lists unbound sessions and binds one directly from the picker', async () => {
    mocks.getSessions.mockResolvedValue([
      { id: 'main-id', name: 'main' },
      { id: 'dev-id', name: 'dev' },
      { id: 'owned', name: 'hm-private', projectOwned: true },
    ]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={['main']} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'dev' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'main' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'hm-private' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'dev' }));
    await waitFor(() => expect(mocks.onBound).toHaveBeenCalledWith('dev'));
  });

  it('shows a separate Rex badge after the name and binds by the full reference', async () => {
    const binding = 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    mocks.getSessions.mockResolvedValue([
      { id: '$1', name: 'main' },
      { id: 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', name: binding, backend: 'rex', displayName: 'main' },
    ]);
    const props = { open: true, onClose: vi.fn(), onBound: mocks.onBound };
    const view = render(<BindSession {...props} bound={[]} />);
    const rexRow = await screen.findByRole('button', { name: 'main Rex' });
    const badge = within(rexRow).getByText('Rex');
    expect(badge.previousElementSibling).toBe(within(rexRow).getByText('main'));
    expect(within(screen.getByRole('button', { name: 'main' })).queryByText('Rex')).toBeNull();

    view.rerender(<BindSession {...props} bound={['main']} />);
    expect(screen.queryByRole('button', { name: 'main' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'main Rex' }));
    expect(mocks.onBound).toHaveBeenCalledWith(binding, 'main · Rex');
  });

  it('keeps the full accessible name and uses the badge alone for an unnamed Rex session', async () => {
    const longName = 'long-session-name-'.repeat(8);
    mocks.getSessions.mockResolvedValue([
      { name: 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', backend: 'rex', displayName: longName },
      { name: 'rex:session:2f3e281d-81b1-4dbd-bc89-dba19bbdf43f', backend: 'rex', displayName: '  ' },
    ]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} />);

    const longRow = await screen.findByRole('button', { name: `${longName} Rex` });
    expect(within(longRow).getByText(longName).nextElementSibling).toBe(within(longRow).getByText('Rex'));
    const unnamed = screen.getByRole('button', { name: 'Rex' });
    expect(unnamed.textContent).toBe('Rex');
  });

  it('opens the existing create flow from its own list action', async () => {
    mocks.getSessions.mockResolvedValue([]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} />);

    await waitFor(() => expect(screen.getByRole('button', { name: '新建终端' })).toBeTruthy());
    expect(screen.getByRole('dialog', {name:'添加终端会话'})).toBeTruthy();
    expect(screen.queryByText('新建')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '新建终端' }));
    expect(screen.getByRole('dialog', {name:'新建终端'})).toBeTruthy();
    expect(screen.getByText('handmux open <终端名>')).toBeTruthy();
    const name = screen.getByLabelText('终端名称');
    fireEvent.change(name, {target:{value:'bad name'}});
    expect(screen.getByText('handmux open <终端名>')).toBeTruthy();
    fireEvent.change(name, {target:{value:'--help'}});
    expect(screen.getByText(/不支持 handmux open/)).toBeTruthy();
    expect(screen.queryByText('handmux open --help')).toBeNull();
    expect((screen.getByRole('button',{name:'新建并打开'}) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(name, {target:{value:'dev-1'}});
    expect(screen.getByText('handmux open dev-1')).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: '终端后端' })).toBeNull();
    expect(screen.getByText('创建后，在电脑上打开此终端')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name:'返回'}));
    expect(screen.getByRole('dialog', {name:'添加终端会话'})).toBeTruthy();
  });

  it('offers Rex even with no Rex sessions and binds the created Rex session by its reference', async () => {
    const binding = 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    mocks.getSessions.mockResolvedValue([{ id: '$1', name: 'shared' }]);
    mocks.createSession.mockResolvedValue({ id: 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', name: 'shared', backend: 'rex', binding });
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={['shared']} canCreateRex />);
    await screen.findByText('暂无可添加的终端');
    fireEvent.click(screen.getByRole('button', { name: '新建终端' }));
    const backends = within(screen.getByRole('group', { name: '终端后端' }));
    expect(backends.getByRole('button', { name: 'Tmux', pressed: true })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('终端名称'), { target: { value: 'shared' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    expect(screen.getByRole('alert').textContent).toBe('该终端名称已存在');
    expect(mocks.createSession).not.toHaveBeenCalled();

    fireEvent.click(backends.getByRole('button', { name: 'Rex' }));
    expect(backends.getByRole('button', { name: 'Rex', pressed: true })).toBeTruthy();
    expect(screen.getByText('在电脑的 Rex 中打开此终端')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    await waitFor(() => expect(mocks.onBound).toHaveBeenCalledWith(binding));
    expect(mocks.createSession).toHaveBeenCalledWith('shared', undefined, undefined, 'rex');
  });

  it('checks the Rex display name within Rex and rejects a malformed returned binding', async () => {
    mocks.getSessions.mockResolvedValue([{ name: 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', backend: 'rex', displayName: 'shared' }]);
    mocks.createSession.mockResolvedValue({ name: 'unique', backend: 'rex', binding: 'rex:session:invalid' });
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} canCreateRex />);
    await screen.findByRole('button', { name: 'shared Rex' });
    fireEvent.click(screen.getByRole('button', { name: '新建终端' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rex' }));
    fireEvent.change(screen.getByLabelText('终端名称'), { target: { value: 'shared' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    expect(screen.getByRole('alert').textContent).toBe('该终端名称已存在');
    expect(mocks.createSession).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('终端名称'), { target: { value: 'bad name' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    expect(screen.getByRole('alert').textContent).toBe('只能用字母、数字、横线(≤16)');
    expect(mocks.createSession).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('终端名称'), { target: { value: 'unique' } });
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    expect((await screen.findByRole('alert')).textContent).toBe('新建失败,请重试');
    expect(mocks.onBound).not.toHaveBeenCalled();
  });

  it('keeps an explicit Rex choice when the server capability disappears', async () => {
    mocks.getSessions.mockResolvedValue([]);
    mocks.createSession.mockRejectedValueOnce(new Error('Rex unavailable'));
    const props = { open: true, onClose: vi.fn(), onBound: mocks.onBound, bound: [] };
    const view = render(<BindSession {...props} canCreateRex />);
    await screen.findByText('暂无可添加的终端');
    fireEvent.click(screen.getByRole('button', { name: '新建终端' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rex' }));
    fireEvent.change(screen.getByLabelText('终端名称'), { target: { value: 'keep-target' } });

    view.rerender(<BindSession {...props} />);
    expect(screen.getByRole('button', { name: 'Rex', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '新建并打开' }));
    expect((await screen.findByRole('alert')).textContent).toBe('新建失败,请重试');
    expect(mocks.createSession.mock.calls).toEqual([['keep-target', undefined, undefined, 'rex']]);
    expect(mocks.onBound).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tmux' }));
    expect(screen.queryByRole('group', { name: '终端后端' })).toBeNull();
    expect(screen.getByText('创建后，在电脑上打开此终端')).toBeTruthy();
  });

  it('shows a friendly empty state and animates between picker and create pages', async () => {
    mocks.getSessions.mockResolvedValue([]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} />);

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').querySelector('svg')).toBeTruthy();
    expect(screen.getByText('暂无可添加的终端')).toBeTruthy();
    expect(screen.getByText('已添加到本机或由项目使用的终端不会显示在这里。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '新建终端' }));
    expect(document.querySelector('.bind-sheet-page-new')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(document.querySelector('.bind-sheet-page-picker')).toBeTruthy();
  });
});

it.each(['success','failure','unconfirmed'])('isolates a late %s from a reopened creation form', async outcome => {
  mocks.getSessions.mockResolvedValue([]);
  let finish!: () => void;
  mocks.createSession.mockReturnValueOnce(new Promise((resolve, reject) => {
    finish = () => outcome === 'failure' ? reject(new Error('offline')) : resolve({ startupUnconfirmed: outcome === 'unconfirmed' });
  }));
  const warn = vi.fn();
  const form = (open: boolean) => <BindSession onStartupUnconfirmed={warn} open={open} bound={[]} onClose={vi.fn()} onBound={mocks.onBound}/>;
  const view = render(form(true));
  const create = async (name: string) => {
    await screen.findByText('暂无可添加的终端');
    fireEvent.click(screen.getByRole('button', {name:'新建终端'}));
    fireEvent.change(screen.getByLabelText('终端名称'), {target:{value:name}});
  };
  await create('first');
  fireEvent.click(screen.getByRole('button', {name:'新建并打开'}));
  expect(mocks.createSession).toHaveBeenCalledOnce();
  view.rerender(form(false));
  view.rerender(form(true));
  await create('second');
  await act(async () => finish());
  expect(warn).toHaveBeenCalledTimes(outcome === 'unconfirmed' ? 1 : 0);
  expect(mocks.onBound).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByDisplayValue('second')).toBeTruthy();
});
