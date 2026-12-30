import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, UnauthorizedError } from '../apiErrors.js';
import {
  activateConversation,
  describeConversationActivation,
} from '../agentConversationActivationApi.js';
import AgentConversationActivationGuide from '../components/AgentConversationActivationGuide.js';
import { OverlayProvider } from '../overlays/OverlayHost.js';
import ConversationRecoveryGuide from '../components/ConversationRecoveryGuide.js';
import { useConversationActivationTarget } from '../conversationActivationTarget.js';
import { useAgentConversationActivation } from './useAgentConversationActivation.js';

vi.mock('../agentConversationActivationApi.js', () => ({
  activateConversation: vi.fn(),
  describeConversationActivation: vi.fn(),
}));

const run = { agentId: 'future-agent', paneId: '%1', runId: 'run-1' };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('useAgentConversationActivation', () => {
  it('rechecks managed preparation promptly without reporting an unavailable native session', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation)
      .mockResolvedValueOnce({ state: 'pending' })
      .mockResolvedValueOnce({ effect: 'replace-process-preserve-session' });
    const discover = vi.fn(async () => null);
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover));
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toMatchObject({ status: 'loading', error: null, descriptor: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(result.current.status).toBe('ready');
  });

  it('ends uncertain preparation at the elapsed deadline even when a GET never completes', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation).mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, vi.fn()));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current).toMatchObject({ status: 'error', error: 'connection_timeout', descriptor: null });
  });

  it('keeps transient preparation errors retrying but cancels reads when disabled', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation).mockRejectedValue(new Error('offline'));
    const { result, rerender } = renderHook(({ enabled }) => useAgentConversationActivation(run, enabled, vi.fn()), {
      initialProps: { enabled: true },
    });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.status).toBe('loading');
    rerender({ enabled: false });
    const calls = vi.mocked(describeConversationActivation).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(result.current.status).toBe('idle');
    expect(describeConversationActivation).toHaveBeenCalledTimes(calls);
  });

  it('stops preparation when discovery reports an authentication failure', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation).mockResolvedValue({ state: 'pending' });
    const auth = vi.fn();
    const discover = vi.fn(async () => { throw new UnauthorizedError(); });
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover, auth));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(auth).toHaveBeenCalledOnce();
    expect(result.current.status).toBe('error');
    const count = discover.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(discover).toHaveBeenCalledTimes(count);
  });

  it('does not complete activation when discovery publishes a different recovery session', async () => {
    const recovery = { kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc' };
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockResolvedValue(recovery);
    const discover = vi.fn(async () => ({ ...run, runId: 'replacement', sessionId: 'different' }));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.activate(); });
    expect(result.current).toMatchObject({ status: 'error', error: 'stale_run' });
  });

  it('confirms activation and waits until discovery publishes a managed session', async () => {
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockResolvedValue(null);
    const discover = vi.fn(async () => ({ ...run, runId: 'run-2', sessionId: 'session-1' }));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.activate(); });
    expect(activateConversation).toHaveBeenCalledWith(run, expect.any(AbortSignal));
    expect(discover).toHaveBeenCalledWith(run, expect.any(AbortSignal));
  });

  it('never exposes a ready descriptor as belonging to a replacement run or pane', async () => {
    const runOne = { ...run, agentId: 'codex', paneId: '%1', runId: 'run-1' };
    const runTwo = { ...runOne, runId: 'run-2' };
    const runThree = { ...runOne, paneId: '%2', runId: 'run-3' };
    let resolveSecond!: (value: { effect: 'replace-process-preserve-session' }) => void;
    let resolveThird!: (value: { effect: 'replace-process-preserve-session' }) => void;
    vi.mocked(describeConversationActivation)
      .mockResolvedValueOnce({ effect: 'replace-process-preserve-session' })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveThird = resolve; }));
    const { result, rerender } = renderHook(({ active }) => (
      useAgentConversationActivation(active, true, vi.fn())
    ), { initialProps: { active: runOne } });
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', owner: runOne }));

    rerender({ active: runTwo });
    expect(result.current).toMatchObject({ status: 'loading', descriptor: null, owner: null });
    await act(async () => resolveSecond({ effect: 'replace-process-preserve-session' }));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', owner: runTwo }));

    rerender({ active: runThree });
    expect(result.current).toMatchObject({ status: 'loading', descriptor: null, owner: null });
    await act(async () => resolveThird({ effect: 'replace-process-preserve-session' }));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', owner: runThree }));
  });

  it('maps a stale run to a retryable friendly state', async () => {
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockRejectedValue(new ApiError(
      'stale agent run', 409, 'stale agent run', 'stale_run',
    ));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, vi.fn()));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.activate(); });
    expect(result.current).toMatchObject({ status: 'error', error: 'stale_run' });
  });

  it('keeps an unverified native Codex session retryable without calling it an App Server outage', async () => {
    vi.mocked(describeConversationActivation).mockResolvedValue(null);
    const { result } = renderHook(() => useAgentConversationActivation(
      { ...run, agentId: 'codex' }, true, vi.fn(),
    ));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));

    act(() => result.current.retry());
    await waitFor(() => expect(describeConversationActivation).toHaveBeenCalledTimes(2));
    expect(result.current.status).toBe('unavailable');
  });

  it('preserves a trusted recovery command returned by activation failure', async () => {
    const recovery = {
      kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
    };
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockRejectedValue(new ApiError(
      'activation unavailable', 503, 'activation unavailable', 'unavailable', null, recovery,
    ));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, vi.fn()));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => { await result.current.activate(); });
    expect(result.current).toMatchObject({ status: 'error', error: 'activation_failed', recovery });
  });

  it('times out discovery without exposing a provider response', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockResolvedValue(null);
    const discover = vi.fn(async () => null);
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.status).toBe('ready');
    let activation!: Promise<void>;
    act(() => { activation = result.current.activate(); });
    await act(async () => { await vi.runAllTimersAsync(); await activation; });
    expect(result.current).toMatchObject({ status: 'error', error: 'discovery_timeout' });
    expect(discover).toHaveBeenCalledTimes(75);
  });

  it('keeps the verified recovery command when post-activation discovery times out', async () => {
    vi.useFakeTimers();
    const recovery = {
      kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
    };
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockResolvedValue(recovery);
    const { result } = renderHook(() => useAgentConversationActivation(run, true, vi.fn(async () => null)));
    await act(async () => { await Promise.resolve(); });
    let activation!: Promise<void>;
    act(() => { activation = result.current.activate(); });
    await act(async () => { await vi.runAllTimersAsync(); await activation; });
    expect(result.current).toMatchObject({ status: 'error', error: 'discovery_timeout', recovery });
  });

  it('ignores a stale discovery result that settles after the elapsed timeout', async () => {
    vi.useFakeTimers();
    vi.mocked(describeConversationActivation).mockResolvedValue({ effect: 'replace-process-preserve-session' });
    vi.mocked(activateConversation).mockResolvedValue(null);
    let settle!: (value: typeof run) => void;
    const discover = vi.fn(() => new Promise<typeof run>((resolve) => { settle = resolve; }));
    const { result } = renderHook(() => useAgentConversationActivation(run, true, discover));
    await act(async () => { await Promise.resolve(); });
    let activation!: Promise<void>;
    act(() => { activation = result.current.activate(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.error).toBe('discovery_timeout');
    await act(async () => { settle({ ...run, agentId: 'replacement' }); await activation; });
    expect(result.current.error).toBe('discovery_timeout');
  });

  it('aborts an in-flight activation when the selected run is left', async () => {
    vi.mocked(describeConversationActivation).mockResolvedValue({
      effect: 'replace-process-preserve-session',
    });
    let signal: AbortSignal | undefined;
    vi.mocked(activateConversation).mockImplementation(async (_run, nextSignal) => {
      signal = nextSignal;
      await new Promise<void>((_resolve, reject) => {
        nextSignal?.addEventListener('abort', () => reject(nextSignal.reason), { once: true });
      });
      return null;
    });
    const { result, unmount } = renderHook(() => useAgentConversationActivation(run, true, vi.fn()));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => { void result.current.activate(); });
    await waitFor(() => expect(signal).toBeTruthy());
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('AgentConversationActivationGuide', () => {
  const readyController = () => ({
    status: 'ready' as const,
    descriptor: { effect: 'replace-process-preserve-session' as const },
    owner: { ...run, agentId: 'codex' },
    error: null,
    activate: vi.fn(async () => {}),
    retry: vi.fn(),
  });

  it('keeps desktop activation confirmation above the pane and cancels it with Escape', () => {
    const controller = readyController();
    const { container } = render(<OverlayProvider device="desktop">
      <div className="desktop-grid">
        <AgentConversationActivationGuide run={run} controller={controller} onActivationChange={vi.fn()} onTerminal={vi.fn()} />
      </div>
    </OverlayProvider>);
    const trigger = screen.getByRole('button', { name: '启用对话视图' });
    fireEvent.click(trigger);
    const alert = screen.getByRole('alertdialog');
    expect(container.contains(alert)).toBe(false);
    expect(alert.closest('.overlay-layer .settings-confirm-backdrop')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(controller.activate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it.each(['codex','future-agent'])('restores the managed page for %s and requires destructive confirmation', async (agentId) => {
    const controller = readyController();
    const onActivationChange = vi.fn();
    render(<AgentConversationActivationGuide run={{ ...run, agentId }} controller={controller}
      onActivationChange={onActivationChange} onTerminal={() => {}} />);
    expect(screen.getByRole('heading', { name: '启用对话视图' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '启用对话视图' }));
    expect(controller.activate).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog').textContent).not.toContain('Codex');
    expect(screen.getByRole('heading', { name: '重启 Agent 并启用对话视图？' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重启并启用' }));
    await waitFor(() => expect(controller.activate).toHaveBeenCalledOnce());
    expect(onActivationChange).toHaveBeenCalledWith({ ...run, agentId }, true);
  });

  it('shows an accurate retryable state when the native Codex session cannot be verified', () => {
    const retry = vi.fn();
    const { container } = render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'unavailable', descriptor: null, owner: null, retry,
    }} onActivationChange={() => {}} onTerminal={() => {}} />);

    expect(screen.getByRole('heading', { name: '无法安全确认当前对话' })).toBeTruthy();
    expect(screen.getByText('尚未确认能否继续原对话。请在终端继续，或稍后重试。')).toBeTruthy();
    expect(container.textContent).not.toContain('App Server');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps a Terminal escape while starting and reveals the reminder only after thirty seconds', async () => {
    vi.useFakeTimers();
    const controller = { ...readyController(), status: 'waiting' as const };
    render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={controller}
      onActivationChange={() => {}} onTerminal={() => {}} />);
    expect(screen.getByRole('heading', { name: '正在启用对话视图' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '前往终端' })).toBeTruthy();
    expect(screen.queryByText(/对话尚未打开/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(29_999); });
    expect(screen.queryByText(/对话尚未打开/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('button', { name: '前往终端' })).toBeTruthy();
    expect(screen.getByText(/对话尚未打开/)).toBeTruthy();
  });

  it('keeps the timeout page pinned but clears the pin on activation failure', async () => {
    const onActivationChange = vi.fn();
    const { rerender } = render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'error', error: 'discovery_timeout',
    }} onActivationChange={onActivationChange} onTerminal={() => {}} />);
    expect(screen.getByRole('heading', { name: '对话视图尚未就绪' })).toBeTruthy();
    expect(onActivationChange).not.toHaveBeenCalled();
    rerender(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'error', error: 'activation_failed',
    }} onActivationChange={onActivationChange} onTerminal={() => {}} />);
    await waitFor(() => expect(onActivationChange)
      .toHaveBeenCalledWith({ ...run, agentId: 'codex' }, false));
  });

  it('does not submit twice and exposes explicit Terminal exit', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const controller = { ...readyController(), activate: vi.fn(() => pending) };
    const onTerminal = vi.fn();
    render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={controller}
      onActivationChange={() => {}} onTerminal={onTerminal} />);
    fireEvent.click(screen.getByRole('button', { name: '前往终端' }));
    expect(onTerminal).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '启用对话视图' }));
    const confirm = screen.getByRole('button', { name: '重启并启用' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(controller.activate).toHaveBeenCalledOnce();
    release();
    await act(async () => { await pending; });
  });

  it('keeps a failed takeover page after releasing ownership, then re-pins on retry', async () => {
    const codexRun = { ...run, agentId: 'codex' };
    const controller = {
      ...readyController(), status: 'error' as const, error: 'activation_failed' as const,
    };
    function Harness() {
      const activation = useConversationActivationTarget({
        paneId: '%1', rootView: 'session', lens: 'chat', runs: [],
        isConversationEnabled: () => true,
      });
      return <>
        <button type="button" onClick={() => activation.setPending(codexRun, true)}>begin</button>
        <span data-testid="ownership">{activation.ownershipPin ? 'owned' : 'released'}</span>
        {activation.displayTarget ? <AgentConversationActivationGuide run={activation.displayTarget.run}
          controller={controller} onActivationChange={activation.setPending}
          onTerminal={activation.clear} /> : null}
      </>;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'begin' }));
    await waitFor(() => expect(screen.getByTestId('ownership').textContent).toBe('released'));
    expect(screen.getByText('未能启用对话视图。你可以重试，或前往终端查看当前状态。'))
      .toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '启用对话视图' }));
    fireEvent.click(screen.getByRole('button', { name: '重启并启用' }));
    await waitFor(() => expect(screen.getByTestId('ownership').textContent).toBe('owned'));
    expect(controller.activate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '前往终端' }));
    await waitFor(() => expect(screen.queryByText('未能启用对话视图。你可以重试，或前往终端查看当前状态。'))
      .toBeNull());
  });

  it('shows and copies a trusted recovery command on the failed page', async () => {
    const originalClipboard = navigator.clipboard;
    const originalSecureContext = window.isSecureContext;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    const recovery = {
      kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
    };
    render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'error', error: 'activation_failed', recovery,
    }} onActivationChange={() => {}} onTerminal={() => {}} />);
    expect(screen.getByText(recovery.command)).toBeTruthy();
    const copy = screen.getByRole('button', { name: '复制恢复命令' });
    expect(copy.textContent).toBe('');
    expect(copy.querySelector('svg')).toBeTruthy();
    expect(copy.previousElementSibling?.tagName).toBe('CODE');
    expect(copy.title).toBe('复制恢复命令');
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(recovery.command));
    const copied = screen.getByRole('button', { name: '已复制' });
    expect(copied.textContent).toBe('');
    expect(copied.querySelector('svg')).toBeTruthy();
    expect(copied.title).toBe('已复制');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: originalSecureContext });
  });

  it('copies the recovery command over LAN HTTP with the textarea fallback', async () => {
    const originalClipboard = navigator.clipboard;
    const originalSecureContext = window.isSecureContext;
    const originalExecCommand = document.execCommand;
    const execCommand = vi.fn(() => true);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    const recovery = {
      kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
    };
    render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'error', error: 'activation_failed', recovery,
    }} onActivationChange={() => {}} onTerminal={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: '复制恢复命令' }));
    await waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'));
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy();
    expect(document.querySelector('textarea[aria-hidden="true"]')).toBeNull();

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: originalSecureContext });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: originalExecCommand });
  });

  it('does not claim the recovery command was copied when every clipboard path fails', async () => {
    const originalClipboard = navigator.clipboard;
    const originalSecureContext = window.isSecureContext;
    const originalExecCommand = document.execCommand;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
    const recovery = {
      kind: 'codex_resume' as const,
      sessionId: '12345678-1234-1234-1234-123456789abc',
      command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
    };
    render(<AgentConversationActivationGuide run={{ ...run, agentId: 'codex' }} controller={{
      ...readyController(), status: 'error', error: 'activation_failed', recovery,
    }} onActivationChange={() => {}} onTerminal={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: '复制恢复命令' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '复制恢复命令' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: '已复制' })).toBeNull();

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: originalSecureContext });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: originalExecCommand });
  });
});

describe('ConversationRecoveryGuide', () => {
  const recovery = {
    kind: 'codex_resume' as const,
    sessionId: '12345678-1234-1234-1234-123456789abc',
    command: 'handmux codex resume 12345678-1234-1234-1234-123456789abc',
  };

  it('offers automatic recovery only for a current safe receipt', () => {
    const recover = vi.fn(async () => {});
    const base = {
      status: 'ready' as const,
      receipt: {
        operationId: 'a'.repeat(64), recovery, phase: 'interrupted' as const,
        state: 'current' as const, canResume: true,
      },
      recover,
      retry: vi.fn(),
    };
    const { rerender } = render(<ConversationRecoveryGuide controller={base} operation="activation"
      onTerminal={() => {}} />);
    expect(screen.getByRole('heading', { name: '继续原对话' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试启动' }));
    expect(recover).toHaveBeenCalledOnce();

    rerender(<ConversationRecoveryGuide controller={{
      ...base,
      receipt: { ...base.receipt, state: 'stale', canResume: false },
    }} operation="activation" onTerminal={() => {}} />);
    expect(screen.queryByRole('button', { name: '重试启动' })).toBeNull();
    const copy = screen.getByRole('button', { name: '复制恢复命令' });
    expect(copy.textContent).toBe('');
    expect(copy.querySelector('svg')).toBeTruthy();
    expect(copy.previousElementSibling?.tagName).toBe('CODE');
    expect(screen.getByRole('button', { name: '前往终端' })).toBeTruthy();
  });
});

describe('AgentConversationActivationGuide', () => {
  it('shows neutral connection confirmation before an operation starts and keeps a Terminal exit', () => {
    const onTerminal = vi.fn();
    render(<AgentConversationActivationGuide run={run} controller={{
      status: 'loading', descriptor: null, owner: null, error: null,
      activate: vi.fn(), retry: vi.fn(),
    }} onTerminal={onTerminal} onActivationChange={() => {}} />);
    expect(screen.getByRole('heading', { name: '正在连接对话' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '启用对话视图' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '前往终端' }));
    expect(onTerminal).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Codex/)).toBeNull();
  });
  it('offers retry after failure without rendering a private provider message', () => {
    const retry = vi.fn();
    const { container } = render(<AgentConversationActivationGuide controller={{
      status: 'error', descriptor: null, owner: null,
      error: 'activation_failed', activate: vi.fn(), retry,
    }} run={run} onTerminal={() => {}} onActivationChange={() => {}} />);
    expect(container.textContent).not.toContain('/Users/private');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
