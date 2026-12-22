import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { requestJson } from '../src/apiRequest.js';
import { useDefaultShell } from '../src/useDefaultShell.js';

vi.mock('../src/apiRequest.js', () => ({ requestJson: vi.fn() }));

it('reads once on demand, ignores old targets and falls back without blocking creation', async () => {
  let finish;
  requestJson.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ shell: 'fish' }).mockRejectedValueOnce(new Error('offline'));
  const { result, rerender } = renderHook(({ enabled, id }) => useDefaultShell(enabled, id),
    { initialProps: { enabled: false } });
  expect(requestJson).not.toHaveBeenCalled();
  rerender({ enabled: true });
  expect(requestJson.mock.calls[0][0]).toBe('/api/default-shell');
  rerender({ enabled: true, id: '$3' });
  expect(requestJson.mock.calls[0][1].signal.aborted).toBe(true);
  expect(requestJson.mock.calls[1][0]).toBe('/api/default-shell?session=%243');
  await waitFor(() => expect(result.current).toBe('fish'));
  await act(async () => finish({ shell: 'bash' }));
  rerender({ enabled: true, id: '$3' });
  expect(requestJson).toHaveBeenCalledTimes(2);
  expect(result.current).toBe('fish');
  rerender({ enabled: true, id: '$4' });
  expect(result.current).toBeUndefined();
  rerender({ enabled: false });
  expect(requestJson).toHaveBeenCalledTimes(3);
});
