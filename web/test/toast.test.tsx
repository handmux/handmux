import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { ToastProvider, useToast } from '../src/overlays/Toast.js';
import { useCopyFeedback } from '../src/hooks/useCopyFeedback.js';
import { copyText } from '../src/clipboard.js';

vi.mock('../src/clipboard.js', () => ({ copyText: vi.fn() }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function Controls({ label }: { label: string }) {
  const toast = useToast();
  return <>
    <button onClick={() => toast.success(label)}>{label}</button>
    <button onClick={() => toast.error(label)}>error {label}</button>
    <button onClick={toast.dismiss}>clear {label}</button>
  </>;
}
const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }));
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
it('shares one slot with App and overlay children, respects priority and renews the current timeout', () => {
  render(<ToastProvider><Controls label="outer" /><OverlayProvider keyboardInset={230}><Controls label="inner" /></OverlayProvider></ToastProvider>);
  click('outer');
  tick(1200); click('outer'); tick(1000);
  expect(screen.getByRole('status').textContent).toBe('outer');
  click('error inner'); click('outer'); click('clear outer');
  expect(screen.queryByRole('status')).toBeNull();
  const error = screen.getByRole('alert');
  expect(error.textContent).toBe('inner');
  expect(error.parentElement?.style.getPropertyValue('--overlay-keyboard-inset')).toBe('230px');
  tick(3999); expect(error.isConnected).toBe(true);
  tick(1); expect(error.isConnected).toBe(false);
});
it('clears only its own message on unmount and permits manual error dismissal', () => {
  const view = render(<OverlayProvider><Controls label="keep"/><Controls label="drop"/></OverlayProvider>);
  click('error keep'); fireEvent.click(screen.getByRole('alert'));
  expect(screen.queryByRole('alert')).toBeNull();
  click('drop');
  view.rerender(<OverlayProvider><Controls label="keep"/></OverlayProvider>);
  expect(screen.queryByRole('status')).toBeNull();
  click('keep'); tick(2000); expect(screen.queryByRole('status')).toBeNull();
});
function Copy({ text }: {text: string}) {
  const { copy, copied } = useCopyFeedback(text);
  return <button onClick={() => void copy(text)}>{copied ? 'copied' : text}</button>;
}
it('rejects stale copy results and removes the old check mark on failure', async () => {
  let finish!: (ok: boolean) => void;
  vi.mocked(copyText).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const view = render(<Copy text="A" />, { wrapper: OverlayProvider });
  click('A'); view.rerender(<Copy text="B" />);
  await act(async () => finish(false));
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async () => { click('B'); });
  await act(async () => { click('copied'); });
  expect(screen.getByRole('button').textContent).toBe('B');
  expect(screen.getByRole('alert')).toBeTruthy();
});
