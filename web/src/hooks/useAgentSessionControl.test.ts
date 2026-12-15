import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readAgentModelControl,
  updateAgentModelControl,
} from '../agentSessionControlApi.js';
import type { AgentModelControlSnapshot } from '../agentSessionControlApi.js';
import { UnauthorizedError } from '../apiErrors.js';
import { useAgentSessionControl } from './useAgentSessionControl.js';

vi.mock('../agentSessionControlApi.js', () => ({
  readAgentModelControl: vi.fn(),
  updateAgentModelControl: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const run = { agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
const first: AgentModelControlSnapshot = {
  canUpdate: true,
  models: [{ id: 'p/one', label: 'One', efforts: [{ id: 'low' }] }],
  selected: { model: 'p/one', effort: 'low' },
};
const updated: AgentModelControlSnapshot = {
  canUpdate: true,
  models: [{ id: 'p/two', label: 'Two', efforts: [{ id: 'high' }] }],
  selected: { model: 'p/two', effort: 'high' },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useAgentSessionControl', () => {
  it('allows retry after a failed write supersedes a slow refresh', async () => {
    const pending = deferred<AgentModelControlSnapshot>();
    vi.mocked(readAgentModelControl).mockResolvedValueOnce(first)
      .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(updated);
    vi.mocked(updateAgentModelControl).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => { void result.current.refresh(); });
    await act(async () => { await expect(result.current.update({ effort: 'low' })).rejects.toThrow('offline'); });
    await act(async () => { pending.resolve(updated); await pending.promise; });
    expect(result.current.status).toBe('error');
    expect(result.current.modelControl).toEqual(first);
    await act(async () => result.current.refresh());
    expect(result.current.modelControl).toEqual(updated);
  });

  it.each(['refresh', 'update'])('coalesces notifications during %s into one local read', async operation => {
    const pending = deferred<AgentModelControlSnapshot>();
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(first).mockResolvedValue(updated);
    if (operation === 'refresh') read.mockReturnValueOnce(pending.promise);
    else vi.mocked(updateAgentModelControl).mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    let complete!: Promise<void>;
    act(() => {
      complete = operation === 'refresh' ? result.current.refresh() : result.current.update({ effort: 'low' });
      result.current.onModelChanged(run);
      result.current.onModelChanged(run);
    });
    expect(read).toHaveBeenCalledTimes(operation === 'refresh' ? 2 : 1);
    await act(async () => {
      pending.resolve(first);
      await complete;
    });
    expect(read).toHaveBeenCalledTimes(operation === 'refresh' ? 3 : 2);
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    expect(result.current.modelControl).toEqual(updated);
  });

  it('coalesces catalog opens and reads the latest selection after an in-flight notification', async () => {
    const partial = { ...first, currentOnly: true };
    const pending = deferred<AgentModelControlSnapshot>();
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(partial)
      .mockReturnValueOnce(pending.promise).mockResolvedValue(updated);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => {
      void result.current.loadCatalog!();
      void result.current.loadCatalog!();
      result.current.onModelChanged(run);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('loading');
    await act(async () => pending.resolve(first));
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    expect(result.current.modelControl?.selected).toEqual(updated.selected);
  });

  it('drops late catalogs and pending changes when the run is replaced', async () => {
    const pending = deferred<AgentModelControlSnapshot>();
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce({ ...first, currentOnly: true })
      .mockReturnValueOnce(pending.promise).mockResolvedValue(updated);
    const { result, rerender } = renderHook(active => useAgentSessionControl(active), { initialProps: run });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => {
      void result.current.loadCatalog!();
      result.current.onModelChanged(run);
    });
    rerender({ ...run, runId: 'new' });
    await act(async () => pending.resolve(first));
    expect(read).toHaveBeenCalledTimes(3);
    await result.current.loadCatalog?.();
    expect(read).toHaveBeenCalledTimes(3);
    expect(result.current.modelControl).toEqual(updated);
  });

  it('drops pending and late changes for a replaced run', async () => {
    const pending = deferred<AgentModelControlSnapshot>();
    const read = vi.mocked(readAgentModelControl).mockReturnValueOnce(pending.promise).mockResolvedValue(updated);
    const { result, rerender } = renderHook(active => useAgentSessionControl(active), { initialProps: run });
    act(() => result.current.onModelChanged(run));
    rerender({ ...run, runId: 'new' });
    await act(async () => {
      result.current.onModelChanged(run);
      pending.resolve(first);
      await pending.promise;
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.modelControl).toEqual(updated);
  });

  it('exposes no control for a legacy Connector without affecting the run', async () => {
    vi.mocked(readAgentModelControl).mockResolvedValue(null);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(result.current.modelControl).toBeNull();
  });

  it('keeps a read-only control visible and rejects writes without calling the API', async () => {
    vi.mocked(readAgentModelControl).mockResolvedValue({ ...first, canUpdate: false });
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await expect(result.current.update({ effort: 'high' }))
      .rejects.toThrow('session_control_read_only');
    expect(result.current.modelControl).toEqual({ ...first, canUpdate: false });
    expect(updateAgentModelControl).not.toHaveBeenCalled();
  });

  it('forgets a conversation immediately when visiting another, even before the next read resolves', async () => {
    const replacement = deferred<AgentModelControlSnapshot>();
    const back = deferred<AgentModelControlSnapshot>();
    vi.mocked(readAgentModelControl).mockResolvedValueOnce(first)
      .mockReturnValueOnce(replacement.promise).mockReturnValueOnce(back.promise);
    const { result, rerender } = renderHook(active => useAgentSessionControl(active), { initialProps: run });
    await waitFor(() => expect(result.current.modelControl).toEqual(first));
    rerender({ ...run, runId: 'run-2', sessionId: 'other' });
    expect(result.current.modelControl).toBeNull();
    rerender(run);
    await act(async () => replacement.resolve(first));
    expect(result.current.status).toBe('loading');
    expect(result.current.modelControl).toBeNull();
    await act(async () => back.resolve(updated));
    expect(result.current.modelControl).toEqual(updated);
  });

  it('clears a disconnected display when navigating elsewhere and back', async () => {
    vi.mocked(readAgentModelControl).mockResolvedValueOnce(first);
    const { result, rerender } = renderHook(({ online, display }) =>
      useAgentSessionControl(online ? run : null, undefined, display),
    { initialProps: { online: true, display: run } });
    await waitFor(() => expect(result.current.modelControl).toEqual(first));
    rerender({ online: false, display: run });
    expect(result.current.modelControl?.canUpdate).toBe(false);
    rerender({ online: false, display: { ...run, sessionId: 'other' } });
    expect(result.current.modelControl).toBeNull();
    rerender({ online: false, display: run });
    expect(result.current.modelControl).toBeNull();
  });

  it('updates the displayed snapshot when a background refresh finds a change', async () => {
    const refreshRead = deferred<AgentModelControlSnapshot>();
    vi.mocked(readAgentModelControl)
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(refreshRead.promise);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(readAgentModelControl).toHaveBeenCalledTimes(2));
    expect(result.current.modelControl).toEqual(first);
    await act(async () => {
      refreshRead.resolve(updated);
      await refreshRead.promise;
    });
    await waitFor(() => expect(result.current.modelControl).toEqual(updated));
    expect(result.current.status).toBe('ready');
  });

  it('keeps the displayed snapshot when a background refresh fails', async () => {
    vi.mocked(readAgentModelControl)
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error('temporary failure'));
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.modelControl).toEqual(first);
  });

  it('clears models at auth and explicit display boundaries', async () => {
    vi.mocked(readAgentModelControl)
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new UnauthorizedError())
      .mockResolvedValueOnce(updated);
    const onAuthFail = vi.fn();
    const initialProps: { display: typeof run | null } = { display: run };
    const { result, rerender } = renderHook(
      ({ display }) => useAgentSessionControl(run, onAuthFail, display), { initialProps },
    );
    await waitFor(() => expect(result.current.modelControl).toEqual(first));
    await act(async () => result.current.refresh());
    expect(onAuthFail).toHaveBeenCalledOnce();
    expect(result.current.modelControl).toBeNull();
    rerender({ display: null });
    expect(result.current.modelControl).toBeNull();
    rerender({ display: run });
    expect(result.current.modelControl).toBeNull();
    await waitFor(() => expect(result.current.modelControl).toEqual(updated));
  });

  it('retains a read-only model only for the same conversation until a replacement run has a snapshot', async () => {
    const replacementRead = deferred<AgentModelControlSnapshot>();
    vi.mocked(readAgentModelControl).mockResolvedValueOnce(first).mockReturnValueOnce(replacementRead.promise);
    const { result, rerender } = renderHook<ReturnType<typeof useAgentSessionControl>, {
      active: typeof run | null;
      display: typeof run;
    }>(
      ({ active, display }) => (
        useAgentSessionControl(active, undefined, display)
      ),
      { initialProps: { active: run, display: run } },
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));

    rerender({ active: null, display: run });
    expect(result.current.modelControl).toEqual({ ...first, canUpdate: false });
    await result.current.refresh();
    await result.current.update({ effort: 'high' });
    expect(readAgentModelControl).toHaveBeenCalledTimes(1);
    expect(updateAgentModelControl).not.toHaveBeenCalled();

    const replacement = { ...run, runId: 'run-2' };
    rerender({ active: replacement, display: replacement });
    expect(result.current.modelControl).toEqual({ ...first, canUpdate: false });
    await expect(result.current.update({ effort: 'high' })).rejects.toThrow('session_control_read_only');
    expect(updateAgentModelControl).not.toHaveBeenCalled();
    await act(async () => { replacementRead.resolve(updated); });
    expect(result.current.modelControl).toEqual(updated);
  });

  it('keeps the same run read-only across a reconnect until the server confirms its settings', async () => {
    const reconnected = deferred<AgentModelControlSnapshot>();
    vi.mocked(readAgentModelControl).mockResolvedValueOnce(first).mockReturnValueOnce(reconnected.promise);
    const { result, rerender } = renderHook(online => useAgentSessionControl(online ? run : null, undefined, run),
      { initialProps: true });
    await waitFor(() => expect(result.current.modelControl).toEqual(first));
    rerender(false);
    rerender(true);
    expect(result.current.modelControl).toEqual({ ...first, canUpdate: false });
    await expect(result.current.update({ effort: 'low' })).rejects.toThrow('session_control_read_only');
    await act(async () => reconnected.resolve(updated));
    expect(result.current.modelControl).toEqual(updated);
  });

  it('combines a picker open and live changes during a write into a single catalog read', async () => {
    const model = { ...first, catalogOnOpen: true };
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(model).mockResolvedValue(updated);
    const pending = deferred<AgentModelControlSnapshot>();
    vi.mocked(updateAgentModelControl).mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => {
      void result.current.update({ effort: 'low' });
      result.current.onModelChanged(run);
      void result.current.loadCatalog!();
      result.current.onModelChanged(run);
    });
    expect(read).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(model));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
    expect(result.current.modelControl).toEqual(updated);
  });

  it('serializes writes so a double activation cannot dispatch twice', async () => {
    vi.mocked(readAgentModelControl).mockResolvedValue(first);
    const pending = deferred<AgentModelControlSnapshot>();
    vi.mocked(updateAgentModelControl).mockReturnValue(pending.promise);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    let one!: Promise<void>;
    let two!: Promise<void>;
    act(() => {
      one = result.current.update({ effort: 'high' });
      two = result.current.update({ effort: 'high' });
    });
    expect(updateAgentModelControl).toHaveBeenCalledTimes(1);
    pending.resolve(updated);
    await act(async () => { await Promise.all([one, two]); });
    expect(result.current.modelControl).toEqual(updated);
  });

  it('does not let an older read overwrite the authoritative update response', async () => {
    const staleRead = deferred<AgentModelControlSnapshot | null>();
    vi.mocked(readAgentModelControl)
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(staleRead.promise);
    vi.mocked(updateAgentModelControl).mockResolvedValue(updated);
    const { result } = renderHook(() => useAgentSessionControl(run));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => { void result.current.refresh(); });
    await waitFor(() => expect(readAgentModelControl).toHaveBeenCalledTimes(2));
    await act(async () => { await result.current.update({ model: 'p/two', effort: 'high' }); });
    expect(result.current.modelControl).toEqual(updated);
    staleRead.resolve(first);
    await act(async () => { await staleRead.promise; });
    expect(result.current.modelControl).toEqual(updated);
  });

  it('ignores a late update after switching to a replacement run', async () => {
    vi.mocked(readAgentModelControl).mockResolvedValue(first);
    const pending = deferred<AgentModelControlSnapshot>();
    vi.mocked(updateAgentModelControl).mockReturnValue(pending.promise);
    const { result, rerender } = renderHook(
      ({ active }) => useAgentSessionControl(active),
      { initialProps: { active: run } },
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    let write!: Promise<void>;
    act(() => { write = result.current.update({ effort: 'high' }); });
    rerender({ active: { ...run, runId: 'run-2' } });
    await waitFor(() => expect(readAgentModelControl).toHaveBeenCalledTimes(2));
    pending.resolve(updated);
    await act(async () => { await write; });
    expect(result.current.modelControl).toEqual(first);
  });
});
