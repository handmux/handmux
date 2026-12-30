import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import * as clipboard from '../src/clipboard.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentConversationActionControls,
  AgentConversationContextControl,
  AgentConversationPermissionControl,
  AgentConversationQueueControl,
} from '../src/components/AgentConversationCapabilityControls.js';
import {
  ConversationControlsUnavailableError,
  type AgentConversationControlsController,
} from '../src/hooks/useAgentConversationControls.js';
import type { AgentConversationController } from '../src/hooks/useAgentConversation.js';
import { ApiError } from '../src/apiErrors.js';
import { useAgentConversationControls } from '../src/hooks/useAgentConversationControls.js';
import * as controlsApi from '../src/agentConversationControlsApi.js';

afterEach(() => cleanup());

function controller(overrides: Partial<AgentConversationControlsController> = {}): AgentConversationControlsController {
  return {
    status: 'ready', error: null, busy: false,
    snapshot: { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1, revision: 2 }],
      canSteer: true, canEdit: false, canRemove: true } },
    refresh: vi.fn(async () => {}), queueAction: vi.fn(async () => null),
    goalAction: vi.fn(async () => null),
    setPermission: vi.fn(async () => ({
      mode: 'default' as const, options: ['default' as const],
    })), command: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('Agent Conversation controls UI', () => {
  it('keeps desktop queue editing and removal inside the active dialog', async () => {
    const control = controller({snapshot:{queue:{
      canEdit:true, canSteer:false, canRemove:true, items:[{id:'q1',text:'queued',createdAt:1}],
    }}});
    render(<OverlayProvider device="desktop">
      <AgentConversationQueueControl controller={control}/>
    </OverlayProvider>);
    fireEvent.click(screen.getByRole('button', {name:'queued'}));
    const textarea = screen.getByRole('textbox');
    expect(document.activeElement).toBe(textarea);
    fireEvent.keyDown(textarea, {key:'Tab', shiftKey:true});
    expect(document.activeElement).toBe(screen.getByRole('button', {name:'取消'}));
    fireEvent.click(screen.getByRole('button', {name:'取消'}));
    fireEvent.click(screen.getByRole('button', {name:'删除排队消息'}));
    expect(document.activeElement).toBe(screen.getByRole('button', {name:'取消'}));
    fireEvent.click(screen.getByRole('button', {name:'取消'}));
    await act(async () => {});
    expect(control.queueAction).not.toHaveBeenCalledWith('remove','q1');
  });

  it('offers only declared commands beside restart and confirms new sessions at the top layer', async () => {
    const command = vi.fn(async () => {});
    render(<AgentConversationContextControl sessionId="session-1" controller={controller({
      command, snapshot: { context: { activity: 'idle' }, commands: ['compact', 'clear'] },
    })} restartEnabled restartController={{ status: 'ready', canRestart: true, receipt: null, error: null,
      restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() }} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const buttons = screen.getByRole('button', { name: '重启 Agent' }).closest('.cc-context-restart-row')!.querySelectorAll('button');
    expect(Array.from(buttons).map(b => b.textContent)).toEqual(['重启 Agent', '压缩上下文', '新对话']);
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }));
    await waitFor(() => expect(command).toHaveBeenCalledWith('compact'));
    fireEvent.click(screen.getByRole('button', { name: '新对话' }));
    const confirm = screen.getByRole('alertdialog', { name: '开始新对话？' });
    expect(confirm.closest('.overlay-layer')).toBeTruthy();
    expect(confirm.closest('.cc-context-popover')).toBeNull();
    expect(command).not.toHaveBeenCalledWith('clear');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(command).not.toHaveBeenCalledWith('clear');
    fireEvent.click(screen.getByRole('button', { name: '新对话' }));
    fireEvent.click(screen.getAllByRole('button', { name: '新对话' })[1]!);
    await waitFor(() => expect(command).toHaveBeenCalledWith('clear'));
  });

  it('exposes commands without Context or Restart and hides unsupported commands', () => {
    render(<AgentConversationActionControls sessionId="session-1" showPermission={false} showContext={false}
      controller={controller({ snapshot: { commands: ['compact'] } })} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.getByRole('button', { name: '压缩上下文' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '新对话' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重启 Agent' })).toBeNull();
  });

  it('resets the status copy check on failure and session changes', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    try {
      const control = controller({ snapshot: { context: { activity: 'idle' } } });
      const view = render(<AgentConversationContextControl sessionId="one" controller={control} />, { wrapper: OverlayProvider });
      const open = () => fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
      open();
      await act(async () => { fireEvent.click(screen.getByText('one')); });
      expect(document.querySelector('.cc-context-copy-icon.copied')).toBeTruthy();
      view.rerender(<AgentConversationContextControl sessionId="two" controller={control} />);
      open();
      expect(document.querySelector('.cc-context-copy-icon.copied')).toBeNull();
      await act(async () => { fireEvent.click(screen.getByText('two')); });
      expect(copy).toHaveBeenLastCalledWith('two');
      expect(screen.getByRole('alert').textContent).toContain('复制失败');
      expect(document.querySelector('.cc-context-copy-icon.copied')).toBeNull();
    } finally {
      copy.mockRestore();
    }
  });

  it('blocks duplicate command submissions and shows a transient error outside the popover', async () => {
    let reject!: (cause: Error) => void;
    const command = vi.fn(() => new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; }));
    render(<AgentConversationContextControl sessionId="session-1" controller={controller({
      command, snapshot: { context: { activity: 'idle' }, commands: ['compact', 'clear'] },
    })} />, { wrapper: OverlayProvider });
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const compact = screen.getByRole<HTMLButtonElement>('button', { name: '压缩上下文' });
    fireEvent.click(compact);
    expect(compact.disabled).toBe(true);
    expect(compact.textContent).toBe('压缩中');
    fireEvent.click(compact);
    expect(command).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: '新对话' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { reject(new Error('private provider error')); });
    expect(compact.disabled).toBe(false);
    expect(compact.textContent).toBe('压缩上下文');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('未能压缩上下文，请稍后重试。');
    expect(alert.closest('.cc-context-popover')).toBeNull();
  });
  it('keeps compact disabled after acknowledgement until the session finishes compacting', async () => {
    const command = vi.fn(async () => {});
    const control = (activity: 'idle' | 'compacting') => <AgentConversationContextControl sessionId="one"
      controller={controller({ command, snapshot: { activity, commands: ['compact'] } })} />;
    const view = render(control('idle'));
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const compact = screen.getByRole<HTMLButtonElement>('button', { name: '压缩上下文' });
    await act(async () => { fireEvent.click(compact); });
    view.rerender(control('compacting'));
    expect(compact.disabled).toBe(true);
    expect(compact.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(compact);
    expect(command).toHaveBeenCalledTimes(1);
    view.rerender(control('idle'));
    expect(compact.disabled).toBe(false);
  });
  it('does not re-enable compact from stale idle state when the post-command read fails', async () => {
    const idle: controlsApi.ConversationControlsSnapshot = { activity: 'idle', commands: ['compact', 'clear'] };
    const read = vi.spyOn(controlsApi, 'readConversationControls')
      .mockResolvedValueOnce(idle).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(idle);
    const command = vi.spyOn(controlsApi, 'executeConversationCommand').mockResolvedValue(undefined);
    function Harness() {
      const controls = useAgentConversationControls({ agentId: 'future-agent', paneId: '%1', runId: 'r1', sessionId: 's1' }, true);
      return <AgentConversationContextControl controller={controls} sessionId="s1" />;
    }
    try {
      render(<Harness />);
      fireEvent.click(await screen.findByRole('button', { name: '上下文状态，用量暂不可用' }));
      const compact = screen.getByRole<HTMLButtonElement>('button', { name: '压缩上下文' });
      await act(async () => { fireEvent.click(compact); });
      expect(read).toHaveBeenCalledTimes(2);
      expect(compact.disabled).toBe(true);
      expect(screen.getByRole<HTMLButtonElement>('button', { name: '新对话' }).disabled).toBe(false);
      fireEvent.click(compact);
      expect(command).toHaveBeenCalledOnce();
      await act(async () => { window.dispatchEvent(new Event('online')); });
      expect(compact.disabled).toBe(false);
    } finally {
      read.mockRestore();
      command.mockRestore();
    }
  });
  it('does not carry an old session command or its late error into the next session', async () => {
    let reject!: (cause: Error) => void;
    const oldCommand = vi.fn(() => new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; }));
    const snapshot = { context: { activity: 'idle' as const }, commands: ['compact' as const] };
    const view = render(<AgentConversationContextControl sessionId="old" controller={controller({ command: oldCommand, snapshot })} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }));
    const nextCommand = vi.fn(async () => {});
    view.rerender(<AgentConversationContextControl sessionId="next" controller={controller({ command: nextCommand, snapshot })} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect((screen.getByRole('button', { name: '压缩上下文' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { reject(new Error('old request failure')); });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }));
    await waitFor(() => expect(nextCommand).toHaveBeenCalledWith('compact'));
  });

  it('keeps Permission left of Context in the shared composer action slot', () => {
    const { container } = render(<AgentConversationActionControls
      controller={controller({
        snapshot: {
          permission: { mode: 'default', options: ['default'] },
          permissionCanUpdate: true,
          context: { activity: 'idle', usedTokens: 25, totalTokens: 100 },
        },
      })}
      sessionId="session-1" showPermission showContext />);

    const actions = Array.from(container.children);
    expect(actions[0]).toBe(screen.getByRole('button', { name: '权限模式' }));
    expect(actions[1]).toBe(screen.getByRole('button', { name: '对话状态，上下文占用 25%' }));
  });

  it('renders the same session action for a Restart-only Agent without Context binding', () => {
    render(<AgentConversationActionControls controller={controller({ snapshot: null })}
      sessionId="session-1" showPermission={false} showContext={false}
      restartEnabled restartController={{ status: 'ready', canRestart: true, receipt: null, error: null,
        restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() }} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.getByRole('button', { name: '重启 Agent' })).toBeTruthy();
    expect(screen.getByText('对话 ID')).toBeTruthy();
  });

  it('shows the current Agent version immediately before Session ID and hides stale or missing versions', () => {
    const action = (version?: string, current = true) => <AgentConversationActionControls
      controller={controller({ snapshotIsCurrent: current, snapshot: controlsApi.parseConversationControls({
        context: { activity: 'idle', agentVersion: version },
      }) })} sessionId="session-1" agentLabel="Future" showPermission={false} showContext />;
    const view = render(action('0.177.4'));
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const session = screen.getByText('对话 ID').closest('.cc-context-row');
    expect(session?.previousElementSibling).toBe(screen.getByText('Future 版本').closest('.cc-context-row'));
    expect(session?.previousElementSibling?.textContent).toContain('0.177.4');
    for (const next of [action('0.177.4', false), action(), action('client/1.0 (host)')]) {
      view.rerender(next);
      expect(screen.queryByText('Future 版本')).toBeNull();
      expect(screen.getByText('对话 ID')).toBeTruthy();
    }
  });

  it('uses a same-size neutral Context ring while usage is unavailable and updates it in place', () => {
    const initial = controller({ snapshot: { context: { activity: 'idle' } } });
    const view = render(<AgentConversationContextControl sessionId="session-1" controller={initial} />);
    const trigger = screen.getByRole('button', { name: '上下文状态，用量暂不可用' });
    expect(trigger.querySelector('.cc-context-ring.is-placeholder')).toBeTruthy();
    expect(trigger.querySelector('.cc-context-value')).toBeNull();
    expect(view.container.textContent).not.toContain('•••');
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: '对话状态' })).toBeTruthy();
    fireEvent.click(trigger);

    view.rerender(<AgentConversationContextControl sessionId="session-1" controller={controller({
      snapshot: { context: { activity: 'idle', usedTokens: 40, totalTokens: 100 } },
    })} />);
    const recovered = screen.getByRole('button', { name: '对话状态，上下文占用 40%' });
    expect(recovered).toBe(trigger);
    expect(recovered.querySelector('.cc-context-ring.is-placeholder')).toBeNull();
    expect(recovered.querySelector('.cc-context-value')).toBeTruthy();
  });

  it('shows restart under Session ID as a right-aligned Operation and confirms above the context popover', () => {
    const restart = vi.fn(async () => {});
    const restartController = { status: 'unknown', canRestart: true, receipt: null, restart, recover: vi.fn(), retry: vi.fn() };
    render(createElement(AgentConversationContextControl, {
      controller: controller({ snapshot: { context: { activity: 'unknown' } } }),
      sessionId: 'session-1', restartController, restartEnabled: true,
    } as never));

    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const dialog = screen.getByRole('dialog', { name: '对话状态' });
    const restartButton = screen.getByRole('button', { name: '重启 Agent' });
    const sessionRow = screen.getByText('对话 ID').closest('.cc-context-row');
    expect(sessionRow!.compareDocumentPosition(restartButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const restartRow = restartButton.closest('.cc-context-restart-row');
    expect(restartRow?.querySelector('span')?.textContent).toBe('操作');
    expect(restartRow?.lastElementChild).toBe(restartButton);

    fireEvent.click(restartButton);
    const confirm = screen.getByRole('alertdialog', { name: '重启 Agent？' });
    expect(confirm.closest('.cc-context-popover')).toBeNull();
    expect(confirm.closest('.overlay-layer')).toBeTruthy();
    expect(confirm.closest('.cc-context-restart-confirm-backdrop')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(restart).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '重启 Agent' }));
    fireEvent.click(screen.getAllByRole('button', { name: '重启 Agent' })[1]!);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(dialog).toBeTruthy();
  });

  it('closes an old restart confirmation when the current run loses availability', () => {
    const props = {
      controller: controller({ snapshot: { context: { activity: 'idle' } } }),
      sessionId: 'session-1', restartEnabled: true,
      restartController: { status: 'ready', canRestart: true, receipt: null, error: null,
        restart: vi.fn(), recover: vi.fn(), retry: vi.fn() },
    };
    const { rerender } = render(createElement(AgentConversationContextControl, props as never));
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    fireEvent.click(screen.getByRole('button', { name: '重启 Agent' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    rerender(createElement(AgentConversationContextControl, { ...props,
      restartController: { ...props.restartController, canRestart: false } } as never));
    rerender(createElement(AgentConversationContextControl, props as never));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([false, undefined])('hides unsupported or unknown restart availability (%s) without hiding other controls', (canRestart) => {
    render(createElement(AgentConversationContextControl, {
      controller: controller({ snapshot: { context: { activity: 'idle' }, commands: ['compact'] } }),
      sessionId: 'session-1', restartEnabled: true,
      restartController: { status: 'ready', canRestart, receipt: null, error: null,
        restart: vi.fn(), recover: vi.fn(), retry: vi.fn() },
    } as never));
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.queryByRole('button', { name: '重启 Agent' })).toBeNull();
    expect(screen.getByRole('button', { name: '压缩上下文' })).toBeTruthy();
    expect(screen.getByText('对话 ID')).toBeTruthy();
  });

  it('does not show the restart action when the Codex restart capability is absent', () => {
    render(<AgentConversationContextControl controller={controller({
      snapshot: { context: { activity: 'idle' } },
    })} sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.queryByRole('button', { name: '重启 Agent' })).toBeNull();
  });

  it('keeps a pre-stop failure out of the context popover and allows retry', () => {
    render(createElement(AgentConversationContextControl, {
      controller: controller({ snapshot: { context: { activity: 'idle' } } }),
      sessionId: 'session-1', restartEnabled: true,
      restartController: { status: 'error', canRestart: true, receipt: null,
        error: 'The managed Codex process could not be verified',
        restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() },
    } as never));

    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    const dialog = screen.getByRole('dialog', { name: '对话状态' });
    expect(dialog.textContent).not.toContain('The managed Codex process could not be verified');
    expect((screen.getByRole('button', { name: '重启 Agent' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['degraded', 'error'] as const)(
    'keeps last-good controls without a global banner while status is %s',
    (status) => {
      const { container } = render(<AgentConversationActionControls
        controller={controller({
          status,
          error: '/Users/private/provider.sock',
          snapshot: {
            permission: { mode: 'default', options: ['default'] },
            permissionCanUpdate: true,
            context: { activity: 'idle', usedTokens: 25, totalTokens: 100 },
          },
        })}
        sessionId="session-1" showPermission showContext />);
      expect(screen.getByRole('button', { name: '权限模式' })).toBeTruthy();
      expect(container.textContent).not.toContain('部分会话控制');
      expect(container.textContent).not.toContain('暂时不可用');
      expect(container.textContent).not.toContain('/Users/private');
    },
  );

  it('keeps the delete confirmation open and visible after failure', async () => {
    const queueAction = vi.fn(async () => { throw new Error('/private/rpc'); });
    render(<AgentConversationQueueControl controller={controller({ queueAction })} />);
    fireEvent.click(screen.getByRole('button', { name: '删除排队消息' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
    expect(screen.getByText('没有处理成功，请稍后重试')).toBeTruthy();
    expect(document.body.textContent).not.toContain('/private/rpc');
  });

  it('uses Activity and Adapter steer support for the guide-now button', () => {
    const compacting = render(<AgentConversationQueueControl activity="compacting"
      controller={controller()} />);
    expect((screen.getByRole('button', { name: '立刻引导' }) as HTMLButtonElement).disabled).toBe(true);
    // A gate is the other state a steer must not fire in: the pane's screen is the permission menu, so the
    // write would land in that menu instead of an editor.
    compacting.rerender(<AgentConversationQueueControl activity="waiting" controller={controller()} />);
    expect((screen.getByRole('button', { name: '立刻引导' }) as HTMLButtonElement).disabled).toBe(true);
    compacting.rerender(<AgentConversationQueueControl activity="unknown" controller={controller()} />);
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
    compacting.rerender(<AgentConversationQueueControl activity="working" controller={controller({
      snapshot: { queue: {
        items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
        canSteer: false, canEdit: false, canRemove: true,
      } },
    })} />);
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
  });

  it('keeps the last queue visible without observing it or creating a steer receipt when unavailable', async () => {
    const observeQueueSnapshot = vi.fn();
    const observeSubmissionSnapshot = vi.fn();
    const beginQueueSteer = vi.fn();
    const settleQueueSteer = vi.fn();
    const conversation = {
      observeQueueSnapshot, observeSubmissionSnapshot, beginQueueSteer, settleQueueSteer,
    } as unknown as AgentConversationController;
    const queueAction = vi.fn(async () => { throw new ConversationControlsUnavailableError(); });
    const unavailable = controller({
      queueAction,
      snapshotIsCurrent: false,
      snapshot: { ...controller().snapshot, submissions: [] },
    });
    render(<AgentConversationQueueControl controller={unavailable} conversation={conversation} activity="working" />);
    expect(screen.getByText('queued')).toBeTruthy();
    expect(observeQueueSnapshot).not.toHaveBeenCalled();
    expect(observeSubmissionSnapshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '立刻引导' }));
    expect((await screen.findByRole('status')).textContent).toContain('没有处理成功，请稍后重试');
    expect(beginQueueSteer).not.toHaveBeenCalled();
    expect(settleQueueSteer).not.toHaveBeenCalled();
  });

  it('keeps public edit and delete actions when an Adapter cannot steer', () => {
    render(<AgentConversationQueueControl activity="working" controller={controller({
      snapshot: { queue: {
        items: [{ id: 'pi-queue', text: 'pi queued', createdAt: 1, state: 'queued' }],
        canSteer: false, canEdit: true, canRemove: true,
      } },
    })} />);

    expect(screen.getByRole('button', { name: 'pi queued' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '删除排队消息' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
  });

  it('enables public mutations after a local Queue receipt but not while it is sending', () => {
    const queueSnapshot = { queue: {
      items: [], canSteer: false, canEdit: true, canRemove: true,
    } };
    const localItem = {
      id: 'local-queue', requestId: 'local-queue', text: 'local queued', createdAt: 1,
      state: 'queued' as const,
    };
    const view = render(<AgentConversationQueueControl activity="working"
      controller={controller({ snapshot: queueSnapshot })}
      items={[localItem]}
      conversation={{
        items: [],
        localSubmissions: [{
          clientRequestId: 'local-queue', text: 'local queued', owner: 'queue',
          status: 'accepted', createdAt: 1,
        }],
      } as never} />);

    expect(screen.getByRole('button', { name: 'local queued' })).toBeTruthy();
    expect((screen.getByRole('button', { name: '删除排队消息' }) as HTMLButtonElement).disabled)
      .toBe(false);

    view.rerender(<AgentConversationQueueControl activity="working"
      controller={controller({ snapshot: queueSnapshot })}
      items={[localItem]}
      conversation={{
        items: [],
        localSubmissions: [{
          clientRequestId: 'local-queue', text: 'local queued', owner: 'queue',
          status: 'sending', createdAt: 1,
        }],
      } as never} />);
    expect(screen.queryByRole('button', { name: 'local queued' })).toBeNull();
    expect((screen.getByRole('button', { name: '删除排队消息' }) as HTMLButtonElement).disabled)
      .toBe(true);
  });

  it('starts Queue-to-Timeline ownership before waiting for the steer response', () => {
    const beginQueueSteer = vi.fn();
    const queueAction = vi.fn(() => new Promise<null>(() => {}));
    render(<AgentConversationQueueControl activity="working" controller={controller({ queueAction })}
      conversation={{
        items: [], localSubmissions: [], beginQueueSteer, settleQueueSteer: vi.fn(),
      } as never} />);
    fireEvent.click(screen.getByRole('button', { name: '立刻引导' }));
    expect(beginQueueSteer).toHaveBeenCalledWith(expect.objectContaining({ id: 'q1' }));
    expect(queueAction).toHaveBeenCalledWith('steer', 'q1');
  });

  it('refreshes an unversioned row without moving it to the timeline or steering revision zero', () => {
    const control = controller();
    const beginQueueSteer = vi.fn();
    render(<AgentConversationQueueControl activity="working" controller={control}
      items={[{ id: 'q1', text: 'queued', createdAt: 1 }]}
      conversation={{ beginQueueSteer } as never} />);
    fireEvent.click(screen.getByRole('button', { name: '立刻引导' }));
    expect(beginQueueSteer).not.toHaveBeenCalled();
    expect(control.queueAction).not.toHaveBeenCalled();
    expect(control.refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toContain('队列');
  });

  it('forwards settled identities with the same authoritative submission snapshot', async () => {
    const observeQueueSnapshot = vi.fn();
    const observeSubmissionSnapshot = vi.fn();
    render(<AgentConversationQueueControl controller={controller({
      snapshot: {
        queue: {
          items: [], settled: [{ id: 'settled-1', nativeId: 'native-turn-1' }],
          canSteer: true, canEdit: true, canRemove: true,
        },
        submissions: [],
      },
    })} conversation={{
      items: [], localSubmissions: [], observeQueueSnapshot, observeSubmissionSnapshot,
    } as never} />);

    await waitFor(() => expect(observeSubmissionSnapshot).toHaveBeenCalledWith([], {
      authoritative: true,
      queue: [],
      settled: [{ id: 'settled-1', nativeId: 'native-turn-1' }],
    }));
    expect(observeQueueSnapshot).toHaveBeenCalledWith([]);
  });

  it('keeps a 500 steer failure as unknown instead of rolling it back', async () => {
    const settleQueueSteer = vi.fn();
    const queueAction = vi.fn(async () => {
      throw new ApiError('server failed', 500, 'server failed');
    });
    render(<AgentConversationQueueControl activity="working" controller={controller({ queueAction })}
      conversation={{
        descriptor: { viewId: 'view-1' }, items: [], localSubmissions: [],
        beginQueueSteer: () => ({
          submissionId: 'q1', actionId: 'action-1', baseRevision: 2,
          anchor: { viewId: 'view-1' },
        }),
        settleQueueSteer,
      } as never} />);
    fireEvent.click(screen.getByRole('button', { name: '立刻引导' }));
    await waitFor(() => expect(settleQueueSteer).toHaveBeenCalledWith('q1', {
      status: 'unknown', actionId: 'action-1', nativeMutation: 'unknown',
    }, 'server failed'));
    expect(screen.queryByText('没有处理成功，请稍后重试')).toBeNull();
    expect(queueAction).toHaveBeenCalledWith('steer', 'q1', {
      actionId: 'action-1', baseRevision: 2, anchor: { viewId: 'view-1' },
    });
  });

  it('removes local Queue ownership only after an explicit delete succeeds', async () => {
    const removeQueueSubmission = vi.fn();
    render(<AgentConversationQueueControl controller={controller()}
      conversation={{ items: [], localSubmissions: [], removeQueueSubmission } as never} />, {wrapper: OverlayProvider});
    fireEvent.click(screen.getByRole('button', { name: '删除排队消息' }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(removeQueueSubmission).toHaveBeenCalledWith('q1'));
    expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('排队消息已删除');
  });

  it('keeps dispatching Queue rows visible but removes edit, steer, and delete actions', () => {
    render(<AgentConversationQueueControl activity="working" controller={controller({
      snapshot: { queue: {
        items: [{
          id: 'q1', text: 'dispatching', createdAt: 1,
          state: 'dispatching', dispatchOrigin: 'queue', revision: 3,
        }],
        canSteer: true, canEdit: true, canRemove: true,
      } },
    })} />);
    expect(screen.getByText('dispatching')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'dispatching' })).toBeNull();
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除排队消息' })).toBeNull();
  });

  it('explains a terminal draft conflict without dropping the queued message', async () => {
    const control = controller({ snapshot: { queue: {
      items: [{ id: 'q1', text: 'keep queued', createdAt: 1, state: 'queued', revision: 3,
        dispatchOrigin: 'queue', autoDispatchBlockedReason: 'terminal_draft_conflict' }],
      canSteer: true, canEdit: true, canRemove: true,
    } } });
    render(<AgentConversationQueueControl activity="idle" controller={control} />);
    expect(screen.getByText('keep queued')).toBeTruthy();
    expect(screen.getByText('终端有未确认的草稿，请先在终端处理，然后点「重新发送」')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
    expect(screen.getByRole('button', { name: '删除排队消息' })).toBeTruthy();
    // A refused row is never replayed on its own, so it carries its own way back. Tapping it hands the
    // row back to the queue — the same thing editing and saving does, without opening the editor.
    fireEvent.click(screen.getByRole('button', { name: '重新发送' }));
    await waitFor(() => expect(control.queueAction).toHaveBeenCalledWith('retry', 'q1'));
  });

  it('shows progress for a refused message without claiming it has been delivered', async () => {
    let finish!: (value: null) => void;
    const queueAction = vi.fn(() => new Promise<null>((resolve) => { finish = resolve; }));
    render(<AgentConversationQueueControl controller={controller({ queueAction, snapshot: { queue: {
      items: [{ id: 'q1', text: 'refused', createdAt: 1, state: 'queued', revision: 3,
        autoDispatchBlockedReason: 'provider_rejected' }],
      canSteer: true, canEdit: true, canRemove: true,
    } } })} />);
    const retry = screen.getByRole('button', { name: '重新发送' });
    fireEvent.keyDown(retry, { key: 'Enter' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(queueAction).toHaveBeenCalledOnce();
    expect(queueAction).toHaveBeenCalledWith('retry', 'q1');
    expect(screen.getByRole('status').textContent).toBe('正在重新排队…');
    await act(async () => finish(null));
    expect(screen.queryByText('已发送')).toBeNull();
    expect(screen.getByText('未发送，可点「重新发送」，或编辑后再发')).toBeTruthy();
  });

  it('checks an unknown row once, explains an unresolved check and isolates late results by session', async () => {
    let finish!: (value: boolean) => void;
    const retryOutgoing = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const renderQueue = (sessionId: string) => <AgentConversationQueueControl controller={controller()}
      items={[{ id: 'q1', text: 'unknown', createdAt: 1, state: 'unknown', dispatchOrigin: 'queue' }]}
      conversation={{ descriptor: { session: { agentId: 'agent', sessionId } }, retryOutgoing } as never} />;
    const view = render(renderQueue('a'));
    const retry = screen.getByRole('button', { name: '重试' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(retryOutgoing).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('正在核对发送结果…');
    await act(async () => finish(true));
    expect(screen.getByRole('status').textContent).toContain('请检查对话');
    fireEvent.click(retry);
    expect(retryOutgoing).toHaveBeenCalledTimes(2);
    view.rerender(renderQueue('b'));
    await act(async () => finish(true));
    expect(screen.getByText('发送状态待确认，不会自动重发')).toBeTruthy();
    expect(screen.queryByText(/请检查对话/)).toBeNull();
  });

  it('shows neutral terminal guidance and reports a failed retry of an unknown Queue row', async () => {
    const retryOutgoing = vi.fn(async () => { throw new Error('offline'); });
    const view = render(<AgentConversationQueueControl activity="idle" controller={controller({
      snapshot: { queue: {
        items: [{
          id: 'q1', text: 'rejected', createdAt: 1, state: 'queued', revision: 3,
          dispatchOrigin: 'queue', autoDispatchBlockedReason: 'provider_rejected',
        }],
        canSteer: true, canEdit: true, canRemove: true,
      } },
    })} />);
    expect(screen.getByText('未发送，可点「重新发送」，或编辑后再发')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
    expect(screen.getByRole('button', { name: '删除排队消息' })).toBeTruthy();

    view.rerender(<AgentConversationQueueControl activity="idle" controller={controller({
      snapshot: { queue: {
        items: [{
          id: 'q1', text: 'unknown', createdAt: 1, state: 'unknown', revision: 4,
          dispatchOrigin: 'queue',
        }],
        canSteer: true, canEdit: true, canRemove: true,
      } },
    })} conversation={{ items: [], localSubmissions: [], retryOutgoing } as never} />);
    expect(screen.getByText('发送状态待确认，不会自动重发')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '立刻引导' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除排队消息' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(retryOutgoing).toHaveBeenCalledWith('q1'));
    expect((await screen.findByRole('status')).textContent).toBe('没有处理成功，请稍后重试');
  });

  it('reacquires an expired queue edit lease after foregrounding and preserves the draft', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-31T00:00:00Z'));
      let begins = 0;
      const queueAction = vi.fn(async (action: string) => {
        if (action === 'begin_edit') {
          begins += 1;
          return { token: `lease-${begins}`, text: 'queued', expiresAt: Date.now() + 30_000 };
        }
        if (action === 'commit_edit') return null;
        return null;
      });
      render(<AgentConversationQueueControl controller={controller({
        queueAction: queueAction as AgentConversationControlsController['queueAction'],
        snapshot: { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
          canSteer: true, canEdit: true, canRemove: true } },
      })} />);
      fireEvent.keyDown(screen.getByRole('button', { name: 'queued' }), { key: 'Enter' });
      await act(async () => { await Promise.resolve(); });
      const input = screen.getByRole('textbox') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: 'preserved edit' } });
      vi.setSystemTime(new Date('2026-08-31T00:01:00Z'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve(); await Promise.resolve();
      });

      expect(queueAction.mock.calls.filter(([action]) => action === 'begin_edit')).toHaveLength(2);
      expect(input.value).toBe('preserved edit');
      expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await act(async () => { await Promise.resolve(); });
      expect(queueAction).toHaveBeenCalledWith('commit_edit', 'q1', {
        token: 'lease-2', text: 'preserved edit',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the queue editor at the end and preserves its selection during lease renewal', async () => {
    vi.useFakeTimers();
    let finishRenew!: (value: controlsApi.ConversationQueueEditLease) => void;
    let finishCommit!: () => void;
    const snapshot = { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
      canSteer: true, canEdit: true, canRemove: true } };
    const read = vi.spyOn(controlsApi, 'readConversationControls').mockResolvedValue(snapshot);
    const action = vi.spyOn(controlsApi, 'conversationQueueAction').mockImplementation(async (_run, request) => {
      if (request.action === 'begin_edit') return { token: 'lease', text: 'queued', expiresAt: Date.now() + 30_000 };
      if (request.action === 'renew_edit') return new Promise((resolve) => { finishRenew = resolve; });
      if (request.action === 'commit_edit') return new Promise((resolve) => { finishCommit = () => resolve(null); });
      return null;
    });
    function Harness() {
      const controls = useAgentConversationControls({ agentId: 'codex', paneId: '%1', runId: 'r1', sessionId: 's1' }, true);
      return <AgentConversationQueueControl controller={controls} />;
    }
    try {
      render(<Harness />);
      await act(async () => {});
      fireEvent.keyDown(screen.getByRole('button', { name: 'queued' }), { key: 'Enter' });
      await act(async () => {});
      const input = screen.getByRole('textbox') as HTMLTextAreaElement;
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(input.value.length);
      expect(input.selectionEnd).toBe(input.value.length);
      fireEvent.change(input, { target: { value: 'unsaved draft' } });
      input.focus();
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(action.mock.calls.some(([, request]) => request.action === 'renew_edit')).toBe(true);
      expect(input.disabled).toBe(false);
      expect(screen.getByRole('textbox')).toBe(input);
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: 'typing during renewal' } });
      input.setSelectionRange(3, 6);
      await act(async () => { finishRenew({ token: 'lease', text: 'queued', expiresAt: Date.now() + 30_000 }); });
      expect(input.value).toBe('typing during renewal');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(3);
      expect(input.selectionEnd).toBe(6);
      const save = screen.getByRole('button', { name: '保存' });
      fireEvent.click(save);
      expect(input.readOnly).toBe(true);
      expect(input.disabled).toBe(false);
      expect((save as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(save);
      expect(action.mock.calls.filter(([, request]) => request.action === 'commit_edit')).toHaveLength(1);
      await act(async () => { finishCommit(); });
      expect(screen.queryByRole('textbox')).toBeNull();
    } finally { cleanup(); read.mockRestore(); action.mockRestore(); vi.useRealTimers(); }
  });

  it('keeps the draft open on outside presses and when the queue snapshot becomes empty', async () => {
    const queueAction = vi.fn(async (action: string) => action === 'begin_edit'
      ? { token: 'lease-1', text: 'queued' } : null);
    const controls = controller({ queueAction: queueAction as AgentConversationControlsController['queueAction'],
      snapshot: { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
        canSteer: true, canEdit: true, canRemove: true } } });
    const view = render(<AgentConversationQueueControl controller={controls} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'queued' }), { key: 'Enter' });
    await act(async () => {});
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'keep my draft' } });
    input.focus();
    const backdrop = screen.getByRole('dialog').parentElement!;
    expect(fireEvent.pointerDown(backdrop)).toBe(false);
    fireEvent.click(backdrop);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(queueAction.mock.calls.some(([action]) => action === 'cancel_edit')).toBe(false);
    view.rerender(<AgentConversationQueueControl controller={controls} items={[]} />);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('keep my draft');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(queueAction).toHaveBeenCalledWith('cancel_edit', 'q1', { token: 'lease-1' });
  });

  it('grows the queue editor with content and leaves overflow to the textarea', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get() { return this.value.length > 20 ? 300 : 140; },
    });
    try {
      const queueAction = vi.fn(async (action: string) => action === 'begin_edit'
        ? { token: 'lease-1', text: 'queued', expiresAt: Date.now() + 30_000 } : null);
      render(<AgentConversationQueueControl controller={controller({
        queueAction: queueAction as AgentConversationControlsController['queueAction'],
        snapshot: { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
          canSteer: true, canEdit: true, canRemove: true } },
      })} />);
      fireEvent.keyDown(screen.getByRole('button', { name: 'queued' }), { key: 'Enter' });
      await act(async () => { await Promise.resolve(); });
      const input = screen.getByRole('textbox') as HTMLTextAreaElement;
      expect(input.style.height).toBe('140px');
      fireEvent.change(input, { target: { value: 'a sufficiently long queued message for growth' } });
      expect(input.style.height).toBe('300px');
    } finally {
      if (original) Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', original);
      else delete (HTMLTextAreaElement.prototype as unknown as { scrollHeight?: number }).scrollHeight;
    }
  });

  it('preserves the draft and reports a real queue edit revision conflict', async () => {
    const queueAction = vi.fn(async (action: string) => {
      if (action === 'begin_edit') {
        return { token: 'lease-1', text: 'queued', expiresAt: Date.now() + 30_000 };
      }
      if (action === 'commit_edit') {
        throw new ApiError('request failed', 409, 'Queue item changed', 'invalid_request');
      }
      return null;
    });
    render(<AgentConversationQueueControl controller={controller({
      queueAction: queueAction as AgentConversationControlsController['queueAction'],
      snapshot: { queue: { items: [{ id: 'q1', text: 'queued', createdAt: 1 }],
        canSteer: true, canEdit: true, canRemove: true } },
    })} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'queued' }), { key: 'Enter' });
    await act(async () => { await Promise.resolve(); });
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'my preserved draft' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await screen.findByText('这条排队消息已在其他页面更新。草稿已保留，请关闭后确认最新内容。');
    expect(input.value).toBe('my preserved draft');
  });

  it('renders context without requiring a permission capability', () => {
    render(<AgentConversationContextControl sessionId="session-1" controller={controller({
      snapshot: { context: { activity: 'idle', branch: 'main' } },
    })} />);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.getByRole('dialog', { name: '对话状态' }).textContent).toContain('main');
    expect(screen.queryByRole('button', { name: '权限模式' })).toBeNull();
  });

  it('renders and updates permission without requiring a context capability', async () => {
    const setPermission = vi.fn(async () => ({
      mode: 'auto-review' as const, options: ['default' as const, 'auto-review' as const],
    }));
    render(<AgentConversationPermissionControl controller={controller({
      setPermission,
      snapshot: {
        permission: { mode: 'default', options: ['default', 'auto-review'] },
        permissionCanUpdate: true,
      },
    })} />);
    fireEvent.click(screen.getByRole('button', { name: '权限模式' }));
    fireEvent.click(screen.getByRole('radio', { name: /^自动/ }));
    await waitFor(() => expect(setPermission).toHaveBeenCalledWith('auto-review'));
  });

  it('shows feedback if the permission response returns a different mode', async () => {
    const permission = { mode: 'default' as const, options: ['default', 'auto-review'] as const };
    const snapshot = { ...permission, options: [...permission.options] };
    render(<AgentConversationPermissionControl controller={controller({
      setPermission: vi.fn(async () => snapshot),
      snapshot: { permission: snapshot, permissionCanUpdate: true },
    })} />);
    fireEvent.click(screen.getByRole('button', { name: '权限模式' }));
    fireEvent.click(screen.getByRole('radio', { name: /^自动/ }));
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '权限模式' })).toBeTruthy();
  });

  it('closes without rewriting settings when the selected permission is tapped', () => {
    const setPermission = vi.fn();
    render(<AgentConversationPermissionControl controller={controller({
      setPermission,
      snapshot: {
        permission: { mode: 'auto-review', options: ['default', 'auto-review'] },
        permissionCanUpdate: true,
      },
    })} />);

    fireEvent.click(screen.getByRole('button', { name: '权限模式' }));
    fireEvent.click(screen.getByRole('radio', { name: /^自动/ }));
    expect(setPermission).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: '权限模式' })).toBeNull();
  });
});
