import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Changelog from '../src/components/Changelog.jsx';

afterEach(() => {
  cleanup();
  vi.doUnmock('../src/changelog.js');
});

it('keeps the back button and unread badge when the release chunk cannot load', async () => {
  vi.doMock('../src/changelog.js', () => { throw new Error('Offline'); });
  const onRead = vi.fn();
  const onClose = vi.fn();
  render(<Changelog open onRead={onRead} onClose={onClose} />);
  expect((await screen.findByRole('alert')).textContent).toContain('重新加载应用');
  fireEvent.click(screen.getByRole('button', {name:'返回'}));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onRead).not.toHaveBeenCalled();
});

it('does not mark the page read when closed before the chunk arrives', async () => {
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  vi.doMock('../src/changelog.js', () => slow);
  const onRead = vi.fn();
  const view = render(<Changelog open onRead={onRead} onClose={vi.fn()} />);
  expect(screen.getByRole('status')).toBeTruthy();
  view.rerender(<Changelog open={false} onRead={onRead} onClose={vi.fn()} />);
  await act(async () => { finish({ CHANGELOG: [] }); await vi.dynamicImportSettled(); });
  expect(onRead).not.toHaveBeenCalled();
});
