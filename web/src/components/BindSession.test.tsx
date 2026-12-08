import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
vi.mock('../storage.js', () => ({ getLastStartupCmd: () => '', setLastStartupCmd: vi.fn() }));
vi.mock('../hooks/useBackButton.js', () => ({ useBackButton: () => {} }));
vi.mock('./DirPicker.jsx', () => ({ default: () => null }));
vi.mock('./StartupCmdPicker.jsx', () => ({ default: () => null }));

import BindSession from './BindSession.jsx';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('BindSession bottom sheet', () => {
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

    await waitFor(() => expect(screen.getByRole('button', { name: '新建会话' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '新建会话' }));
    expect(screen.getByLabelText('会话名称')).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回' })).toBeTruthy();
  });

  it('shows a friendly empty state and animates between picker and create pages', async () => {
    mocks.getSessions.mockResolvedValue([]);
    render(<BindSession open onClose={vi.fn()} onBound={mocks.onBound} bound={[]} />);

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').querySelector('svg')).toBeTruthy();
    expect(screen.getByText('暂无可绑定的会话')).toBeTruthy();
    expect(screen.getByText('已绑定到此设备的会话不会重复显示。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '新建会话' }));
    expect(document.querySelector('.bind-sheet-page-new')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(document.querySelector('.bind-sheet-page-picker')).toBeTruthy();
  });
});
