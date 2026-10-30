import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getConversationRestartAvailability,
  getConversationRestartRecovery,
  recoverConversationRestart,
  restartConversation,
} from '../agentConversationRestartApi.js';
import { ApiError } from '../apiErrors.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { useConversationRestart } from './useConversationRestart.js';

vi.mock('../agentConversationRestartApi.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agentConversationRestartApi.js')>()),
  getConversationRestartAvailability: vi.fn(),
  getConversationRestartRecovery: vi.fn(),
  recoverConversationRestart: vi.fn(),
  restartConversation: vi.fn(),
}));

const sessionId = '12345678-1234-1234-1234-123456789abc';
const run: AgentRunRef = { agentId: 'codex', paneId: '%8', runId: 'run-8', sessionId };
const receipt = {
  agentId: 'codex', paneId: '%8',
  operationId: 'a'.repeat(64),
  recovery: { kind: 'codex_resume' as const, sessionId, command: `handmux codex resume ${sessionId}` },
  phase: 'stopped' as const,
  state: 'current' as const,
  canResume: true,
};
const readyReceipt = { ...receipt, phase: 'ready' as const, canResume: false };

beforeEach(() => {
  vi.mocked(getConversationRestartAvailability).mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('useConversationRestart', () => {
  it('keeps durable recovery when this live carrier cannot restart', async () => {
    vi.mocked(getConversationRestartAvailability).mockResolvedValue(false);
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    const { result } = renderHook(() => useConversationRestart(run, true));
    await waitFor(() => expect(result.current.receipt).toEqual(receipt));
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await result.current.restart(); });
    expect(restartConversation).not.toHaveBeenCalled();
    expect(result.current.receipt).toEqual(receipt);
  });

  it('rejects late availability from an old run and never carries true across a new run', async () => {
    let resolveOld!: (value: boolean) => void;
    vi.mocked(getConversationRestartAvailability)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    const { result, rerender } = renderHook(({ active }) => useConversationRestart(active, true), {
      initialProps: { active: run },
    });
    rerender({ active: { ...run, runId: 'new-run' } });
    await act(async () => { resolveOld(true); });
    expect(result.current.canRestart).toBe(false);
    rerender({ active: { ...run, runId: 'third-run' } });
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await result.current.restart(); });
    expect(restartConversation).not.toHaveBeenCalled();
  });

  it('cancels the availability request and retry when disabled or unmounted', async () => {
    vi.useFakeTimers();
    vi.mocked(getConversationRestartAvailability).mockResolvedValue(false);
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    const { result, rerender, unmount } = renderHook(({ enabled }) => useConversationRestart(run, enabled), {
      initialProps: { enabled: true },
    });
    await act(async () => { await Promise.resolve(); });
    const firstSignal = vi.mocked(getConversationRestartAvailability).mock.calls[0]![1]!;
    rerender({ enabled: false });
    expect(firstSignal.aborted).toBe(true);
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(getConversationRestartAvailability).toHaveBeenCalledTimes(1);
    rerender({ enabled: true });
    await act(async () => { await Promise.resolve(); });
    const secondSignal = vi.mocked(getConversationRestartAvailability).mock.calls[1]![1]!;
    unmount();
    expect(secondSignal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(getConversationRestartAvailability).toHaveBeenCalledTimes(2);
  });

  it('rechecks temporarily unavailable carriers and clears a prior true synchronously on run change', async () => {
    vi.useFakeTimers();
    vi.mocked(getConversationRestartAvailability).mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    const { result, rerender } = renderHook(({ active }) => useConversationRestart(active, true), {
      initialProps: { active: run },
    });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(result.current.canRestart).toBe(true);
    rerender({ active: { ...run, runId: 'replacement' } });
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await result.current.restart(); });
    expect(restartConversation).not.toHaveBeenCalled();
  });

  it('retries failed read-only availability without sending a restart', async () => {
    vi.useFakeTimers();
    vi.mocked(getConversationRestartAvailability).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    const { result } = renderHook(() => useConversationRestart(run, true));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.canRestart).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(result.current.canRestart).toBe(true);
    expect(restartConversation).not.toHaveBeenCalled();
  });

  it('allows a different supported Agent through the same restart hook', async () => {
    const piRun: AgentRunRef = { ...run, agentId: 'pi', sessionId: 'session-1' };
    const piReceipt = { ...receipt, agentId: 'pi',
      recovery: { kind: 'resume_command', sessionId: 'session-1', command: 'pi resume session-1' },
      phase: 'ready' as const, canResume: false };
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    vi.mocked(restartConversation).mockResolvedValue(piReceipt);
    const { result } = renderHook(() => useConversationRestart(piRun, true, undefined, '%8'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.restart(); });
    expect(restartConversation).toHaveBeenCalledWith(piRun, expect.any(AbortSignal));
    expect(result.current.status).toBe('ready');
  });

  it('ignores an older session receipt when the pane has a new live run', async () => {
    const newRun: AgentRunRef = { ...run, sessionId: '99999999-9999-4999-9999-999999999999' };
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    const { result } = renderHook(() => useConversationRestart(newRun, true, undefined, '%8'));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', receipt: null }));
  });

  it('discovers a durable shell-gap receipt without local Agent memory', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    const { result } = renderHook(() => useConversationRestart(null, true, undefined, '%8', null));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'error', receipt }));
  });

  it('loads a pending operation from the selected pane without automatically resuming it', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));

    await waitFor(() => expect(result.current).toMatchObject({ status: 'error', receipt }));
    expect(recoverConversationRestart).not.toHaveBeenCalled();
  });

  it('clears a pending receipt only after recovery returns the same operation and command', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    vi.mocked(recoverConversationRestart).mockResolvedValue(readyReceipt);
    const { result } = renderHook(() => useConversationRestart(null, true, undefined, '%8', 'codex'));
    await waitFor(() => expect(result.current.receipt).toEqual(receipt));
    await act(async () => { await result.current.recover(); });
    expect(result.current).toMatchObject({ status: 'ready', receipt: null });
  });

  it('keeps the original recovery command if the recover response or error changes identity', async () => {
    const changed = { ...readyReceipt, recovery: { ...receipt.recovery, command: 'other command' } };
    vi.mocked(getConversationRestartRecovery).mockResolvedValueOnce(receipt).mockResolvedValue(null);
    vi.mocked(recoverConversationRestart).mockResolvedValueOnce(changed);
    const { result, unmount } = renderHook(() => useConversationRestart(null, true, undefined, '%8', 'codex'));
    await waitFor(() => expect(result.current.receipt).toEqual(receipt));
    await act(async () => { await result.current.recover(); });
    expect(result.current).toMatchObject({ status: 'error', receipt });
    unmount();

    vi.mocked(getConversationRestartRecovery).mockResolvedValueOnce(receipt).mockResolvedValue(null);
    vi.mocked(recoverConversationRestart).mockRejectedValueOnce(new ApiError(
      'provider recovery failed', 503, 'provider recovery failed', 'unavailable', null, null, changed,
    ));
    const second = renderHook(() => useConversationRestart(null, true, undefined, '%8', 'codex'));
    await waitFor(() => expect(second.result.current.receipt).toEqual(receipt));
    await act(async () => { await second.result.current.recover(); });
    expect(second.result.current).toMatchObject({ status: 'error', receipt });
  });

  it('posts the confirmed run once and clears the receipt only after the same-session ready result', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    vi.mocked(restartConversation).mockResolvedValue(readyReceipt);
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => { await result.current.restart(); });

    expect(restartConversation).toHaveBeenCalledTimes(1);
    expect(restartConversation).toHaveBeenCalledWith(run, expect.any(AbortSignal));
    expect(result.current).toMatchObject({ status: 'ready', receipt: null });
  });

  it('keeps the confirmed restart alive while Runtime temporarily loses the run', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    let resolveRestart!: (value: typeof readyReceipt) => void;
    vi.mocked(restartConversation).mockImplementation(() => new Promise((resolve) => {
      resolveRestart = resolve;
    }));
    const { result, rerender } = renderHook(
      ({ currentRun }) => useConversationRestart(currentRun, true, undefined, '%8', 'codex'),
      { initialProps: { currentRun: run as AgentRunRef | null } },
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));

    let restartPromise!: Promise<void>;
    await act(async () => {
      restartPromise = result.current.restart();
      await Promise.resolve();
    });
    expect(result.current.status).toBe('restarting');
    const signal = vi.mocked(restartConversation).mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);

    await act(async () => {
      rerender({ currentRun: null });
      await Promise.resolve();
    });

    expect(signal?.aborted).toBe(false);
    expect(result.current.status).toBe('restarting');
    await act(async () => {
      resolveRestart(readyReceipt);
      await restartPromise;
    });
    expect(result.current).toMatchObject({ status: 'ready', receipt: null });
  });

  it('keeps the server recovery receipt when restart reports an error after an uncertain stop', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    vi.mocked(restartConversation).mockRejectedValue(new ApiError(
      'Codex restart could not be completed', 503, 'Codex restart could not be completed',
      'unavailable', null, null, receipt,
    ));
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => { await result.current.restart(); });

    expect(result.current).toMatchObject({ status: 'error', receipt });
  });

  it('keeps the conversation when the server confirms restart never stopped Codex', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    vi.mocked(restartConversation).mockRejectedValue(new ApiError(
      'The managed Codex process could not be verified', 409,
      'The managed Codex process could not be verified', 'not_started',
    ));
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => { await result.current.restart(); });

    expect(result.current).toMatchObject({
      status: 'error', receipt: null,
      error: 'The managed Codex process could not be verified',
    });
    expect(getConversationRestartRecovery).toHaveBeenCalledTimes(1);
  });

  it.each(['stale_run', 'unsupported'])(
    'keeps the conversation when the route rejects the restart as %s before dispatch', async (code) => {
      vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
      vi.mocked(restartConversation).mockRejectedValue(new ApiError(
        'The current run cannot restart', 409, 'The current run cannot restart', code,
      ));
      const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
      await waitFor(() => expect(result.current.status).toBe('ready'));

      await act(async () => { await result.current.restart(); });

      expect(result.current).toMatchObject({
        status: 'error', receipt: null, error: 'The current run cannot restart',
      });
    },
  );

  it('shows another browser’s pending restart when this browser submits a stale run', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
    vi.mocked(restartConversation).mockRejectedValue(new ApiError(
      'stale agent run', 409, 'stale agent run', 'stale_run',
    ));
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    await act(async () => { await result.current.restart(); });

    expect(result.current).toMatchObject({ status: 'error', receipt, error: null });
    expect(getConversationRestartRecovery).toHaveBeenCalledTimes(2);
  });

  it('returns to the conversation after a stale-run lookup failure is later confirmed empty', async () => {
    vi.useFakeTimers();
    vi.mocked(getConversationRestartRecovery)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('temporarily offline'))
      .mockResolvedValueOnce(null);
    vi.mocked(restartConversation).mockRejectedValue(new ApiError(
      'stale agent run', 409, 'stale agent run', 'stale_run',
    ));
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await act(async () => { await Promise.resolve(); });

    await act(async () => { await result.current.restart(); });
    expect(result.current.receipt).toMatchObject({ state: 'unknown' });

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

    expect(result.current).toMatchObject({ status: 'error', receipt: null, error: 'stale agent run' });
    expect(getConversationRestartRecovery).toHaveBeenCalledTimes(3);
  });

  it('clears a confirmed pre-stop error before retrying and when changing panes', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(null);
    vi.mocked(restartConversation).mockRejectedValueOnce(new ApiError(
      'Codex identity changed', 409, 'Codex identity changed', 'not_started',
    )).mockResolvedValueOnce(readyReceipt);
    const { result, rerender } = renderHook(({ activePaneId }) => (
      useConversationRestart(run, true, undefined, activePaneId)
    ), { initialProps: { activePaneId: '%8' } });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.restart(); });
    expect(result.current.error).toBe('Codex identity changed');

    await act(async () => { await result.current.restart(); });
    expect(result.current).toMatchObject({ status: 'ready', receipt: null, error: null });

    vi.mocked(restartConversation).mockRejectedValueOnce(new ApiError(
      'Codex identity changed', 409, 'Codex identity changed', 'not_started',
    ));
    await act(async () => { await result.current.restart(); });
    rerender({ activePaneId: '%9' });
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', receipt: null, error: null }));
  });

  it('keeps checking the original pane read-only after a lost restart response', async () => {
    vi.useFakeTimers();
    vi.mocked(getConversationRestartRecovery)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(receipt)
      .mockResolvedValueOnce(readyReceipt);
    vi.mocked(restartConversation).mockRejectedValue(new Error('connection lost'));
    const { result } = renderHook(() => useConversationRestart(run, true, undefined, '%8'));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await result.current.restart(); });
    expect(result.current).toMatchObject({ status: 'error', receipt });

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

    expect(getConversationRestartRecovery).toHaveBeenCalledTimes(3);
    expect(result.current).toMatchObject({ status: 'ready', receipt: null });
    expect(recoverConversationRestart).not.toHaveBeenCalled();
  });

  it('does not carry a previous pane receipt across navigation to a pane without a Codex run', async () => {
    let resolveOld!: (value: typeof receipt) => void;
    vi.mocked(getConversationRestartRecovery)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(({ activePaneId }) => (
      useConversationRestart(run, true, undefined, activePaneId)
    ), { initialProps: { activePaneId: '%8' as string | null } });

    rerender({ activePaneId: '%9' });
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', receipt: null }));
    await act(async () => { resolveOld(receipt); });
    expect(result.current).toMatchObject({ status: 'ready', receipt: null });
    expect(getConversationRestartRecovery).toHaveBeenCalledWith('%9', expect.any(AbortSignal));
    expect(recoverConversationRestart).not.toHaveBeenCalled();
  });

  it('keeps the old receipt hidden when the user disables the capability', async () => {
    vi.mocked(getConversationRestartRecovery).mockResolvedValue(receipt);
    const { result, rerender } = renderHook(({ enabled }) => (
      useConversationRestart(run, enabled, undefined, '%8')
    ), { initialProps: { enabled: true } });
    await waitFor(() => expect(result.current.receipt).toEqual(receipt));

    rerender({ enabled: false });
    expect(result.current).toMatchObject({ status: 'idle', receipt: null });
  });
});
