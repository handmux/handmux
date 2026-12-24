import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { respondAgentInteraction, streamAgentInteractions } from '../src/agentInteractionApi.js';
import { UnauthorizedError } from '../src/apiErrors.js';
import AgentInteractionLayer from '../src/components/AgentInteractionLayer.js';
import { useAgentInteraction, type AgentInteractionController } from '../src/hooks/useAgentInteraction.js';
import type { AgentInteractionEvent, PendingAgentInteraction } from '../src/agentInteractionTypes.js';

vi.mock('../src/agentInteractionApi.js', () => ({
  streamAgentInteractions: vi.fn(),
  respondAgentInteraction: vi.fn(),
}));

afterEach(cleanup);

function controller(
  pending: PendingAgentInteraction[],
  overrides: Partial<AgentInteractionController> = {},
): AgentInteractionController {
  return {
    pending, status: 'ready', error: null, respondingId: null,
    respond: vi.fn(async () => {}),
    ...overrides,
  };
}

function question(): PendingAgentInteraction {
  return {
    id: 'question-1', runId: 'run-1', resolutionToken: 'resolution-1',
    type: 'select', intent: 'input_request', prompt: 'Which color?',
    options: [{ id: 'blue', label: 'Blue' }, { id: 'green', label: 'Green' }],
  };
}

describe('AgentInteractionLayer', () => {
  it('renders normalized approval reason, command, and cwd together without provider branches', () => {
    render(<AgentInteractionLayer controller={controller([{
      id: 'interaction-1', runId: 'run-1', resolutionToken: 'resolution-1',
      type: 'approval', intent: 'command_approval', prompt: 'native fallback',
      details: [
        { kind: 'reason', type: 'text', text: 'Tests must pass.' },
        { kind: 'command', type: 'code', text: 'npm test' },
        { kind: 'working_directory', type: 'path', text: '/work/project' },
      ],
      options: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
    }])} />);

    expect(screen.getByRole('dialog', { name: '授权确认' }).textContent).toContain('允许执行这个命令吗？');
    expect(screen.getByRole('dialog').textContent).toContain('Tests must pass.');
    expect(screen.getByRole('dialog').textContent).toContain('npm test');
    expect(screen.getByRole('dialog').textContent).toContain('/work/project');
    expect(screen.getByRole('dialog').textContent).not.toContain('native fallback');
  });

  it('displays the clarification prompt and sends a single radio option only on confirmation', () => {
    const interaction = question();
    const value = controller([interaction]);
    render(<AgentInteractionLayer controller={value} />);
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '确认' });
    const blue = screen.getByRole('radio', { name: 'Blue' });
    const green = screen.getByRole('radio', { name: 'Green' });

    expect(screen.getByText('Which color?')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(confirm.disabled).toBe(true);
    fireEvent.click(blue);
    fireEvent.click(green);
    expect(blue.getAttribute('aria-checked')).toBe('false');
    expect(green.getAttribute('aria-checked')).toBe('true');
    expect(value.respond).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(value.respond).toHaveBeenCalledOnce();
    expect(value.respond).toHaveBeenCalledWith(interaction, {
      type: 'selection', optionIds: ['green'],
    });
  });

  it('keeps Other and the radio choice mutually exclusive and submits Other as text', () => {
    const interaction = { ...question(), allowOther: true };
    const value = controller([interaction]);
    render(<AgentInteractionLayer controller={value} />);
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '确认' });
    const blue = screen.getByRole('radio', { name: 'Blue' });
    const other = screen.getByRole<HTMLInputElement>('textbox', { name: '输入其他回答' });
    expect(other).toBeInstanceOf(HTMLInputElement);
    expect(document.activeElement).not.toBe(other);

    fireEvent.change(other, { target: { value: '   ' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(blue);
    expect(other.value).toBe('');
    act(() => other.focus());
    expect(blue.getAttribute('aria-checked')).toBe('false');
    expect(confirm.disabled).toBe(true);

    fireEvent.click(blue);
    expect(document.activeElement).toBe(other);
    fireEvent.click(other);
    expect(blue.getAttribute('aria-checked')).toBe('false');
    expect(confirm.disabled).toBe(true);
    fireEvent.change(other, { target: { value: 'Mauve' } });
    expect(blue.getAttribute('aria-checked')).toBe('false');
    expect(value.respond).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(value.respond).toHaveBeenCalledOnce();
    expect(value.respond).toHaveBeenCalledWith(interaction, { type: 'text', text: 'Mauve' });
  });

  it('can cancel a clarification before choosing an answer', () => {
    const interaction = { ...question(), canCancel: true };
    const value = controller([interaction]);
    render(<AgentInteractionLayer controller={value} />);

    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    fireEvent.click(document.querySelector('.chat-gate-backdrop')!);
    expect(screen.getByRole('dialog', { name: '需要你确认' })).toBeTruthy();
    expect(value.respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(value.respond).toHaveBeenCalledOnce();
    expect(value.respond).toHaveBeenCalledWith(interaction, { type: 'cancel' });
  });

  it('commits the next clarification with no answer even when its option IDs repeat', () => {
    const confirmDisabled: boolean[] = [];
    function ObservedCard({ interaction }: { interaction: PendingAgentInteraction }) {
      useLayoutEffect(() => {
        confirmDisabled.push(screen.getByRole<HTMLButtonElement>('button', { name: '确认' }).disabled);
      }, [interaction.id]);
      return <AgentInteractionLayer controller={controller([interaction])} />;
    }
    const interaction = question();
    const { rerender } = render(<ObservedCard interaction={interaction} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));

    rerender(<ObservedCard interaction={{
      ...interaction, id: 'question-2', resolutionToken: 'resolution-2', prompt: 'Which border color?',
    }} />);
    expect(confirmDisabled).toEqual([true, true]);
    expect(screen.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe('false');
  });

  it('keeps unknown approvals local until confirmation and drops selection on token replacement', () => {
    const approval: PendingAgentInteraction = { id:'a',runId:'r',resolutionToken:'old',type:'select',
      intent:'permission_approval',prompt:'Grant access?',options:[{id:'ok',label:'Allow'}] };
    const first = controller([approval]);
    const view = render(<AgentInteractionLayer controller={first} desktop />);
    fireEvent.click(screen.getByRole('radio',{name:'Allow'}));
    expect(first.respond).not.toHaveBeenCalled();
    expect(screen.getByText('授权范围未明确')).toBeTruthy();
    const second = controller([{...approval,resolutionToken:'new'}]);
    view.rerender(<AgentInteractionLayer controller={second} desktop />);
    expect(screen.queryByText('授权范围未明确')).toBeNull();
    fireEvent.click(screen.getByRole('radio',{name:'Allow'}));
    fireEvent.click(screen.getByRole('button',{name:'确认'}));
    expect(second.respond).toHaveBeenCalledTimes(1);
  });
  it('keeps direct submission for a review select and an approval', () => {
    const review: PendingAgentInteraction = {
      id: 'review-1', runId: 'run-1', resolutionToken: 'resolution-1',
      type: 'select', prompt: 'Ready to submit?', options: [{ id: 'submit', label: 'Submit answers' }],
    };
    const approval: PendingAgentInteraction = {
      id: 'approval-1', runId: 'run-1', resolutionToken: 'resolution-2',
      type: 'approval', intent: 'command_approval', prompt: 'Allow command?',
      options: [{ id: 'allow', label: 'Allow', approvalScope: 'once' }],
    };
    const reviewing = controller([review]);
    const allowing = controller([approval]);
    const { rerender } = render(<AgentInteractionLayer controller={reviewing} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Submit answers' }));
    expect(reviewing.respond).toHaveBeenCalledWith(review, {
      type: 'selection', optionIds: ['submit'],
    });

    rerender(<AgentInteractionLayer controller={allowing} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Allow' }));
    expect(allowing.respond).toHaveBeenCalledWith(approval, {
      type: 'approval', optionId: 'allow',
    });
  });

  it('submits multi-field secret and allow-other answers through one normalized response', async () => {
    const interaction: PendingAgentInteraction = {
      id: 'interaction-2', runId: 'run-1', resolutionToken: 'resolution-2',
      type: 'form', intent: 'input_request', prompt: 'native fallback',
      fields: [{
        id: 'field:0', type: 'secret', label: 'Secret', prompt: 'Password',
      }, {
        id: 'field:1', type: 'select', label: 'Color', prompt: 'Choose or enter',
        allowOther: true,
        options: [{ id: 'blue', label: 'Blue', description: 'Calm' }],
      }],
    };
    let finish!: () => void;
    const respond = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const value = controller([interaction], { respond });
    const { container, rerender } = render(<AgentInteractionLayer controller={value} />);
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    const other = screen.getByLabelText('Choose or enter') as HTMLTextAreaElement;
    expect(other).toBeInstanceOf(HTMLTextAreaElement);
    const blue = screen.getByRole('radio', { name: 'Blue Calm' });
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '确认' });
    expect(password.type).toBe('password');

    fireEvent.change(password, { target: { value: ' correct horse battery staple ' } });
    fireEvent.click(blue);
    expect(confirm.disabled).toBe(false);
    act(() => other.focus());
    expect(blue.getAttribute('aria-checked')).toBe('false');
    expect(confirm.disabled).toBe(true);
    fireEvent.change(other, { target: { value: 'Mauve\nBlue' } });
    expect(container.textContent).not.toContain('correct horse battery staple');
    fireEvent.click(confirm);
    rerender(<AgentInteractionLayer controller={{ ...value, respondingId: interaction.id }} />);
    expect(screen.getByLabelText('Choose or enter')).toBe(other);
    expect(document.activeElement).toBe(other);
    expect(other.disabled).toBe(false);
    expect(other.getAttribute('aria-readonly')).toBe('true');
    fireEvent.change(other, { target: { value: 'modified while sending' } });
    expect(other.value).toBe('Mauve\nBlue');

    await waitFor(() => expect(value.respond).toHaveBeenCalledWith(interaction, {
      type: 'form', answers: {
        'field:0': ' correct horse battery staple ',
        'field:1': 'Mauve\nBlue',
      },
    }));
    await act(async () => { finish(); });
    rerender(<AgentInteractionLayer controller={value} />);
    expect(document.activeElement).toBe(other);
    fireEvent.change(other, { target: { value: 'Green' } });
    expect(other.value).toBe('Green');
  });

  it.each(['reconnecting', 'error'] as const)(
    'leaves chat controls visible with stale permission and an empty %s interaction stream',
    (status) => {
      const stalePermission = { waiting: true };
      const { container } = render(<AgentInteractionLayer {...stalePermission}
        controller={controller([], { status, error: 'unavailable' })} />);

      expect(container.firstChild).toBeNull();
    },
  );

  it('opens the terminal for a current native local-only interaction and clears when it resolves', () => {
    const interaction: PendingAgentInteraction = {
      id: 'interaction-local', runId: 'run-1', resolutionToken: 'resolution-local',
      type: 'local_only', prompt: 'Continue in native UI',
    };
    const onOpenTerminal = vi.fn();
    const { rerender } = render(<AgentInteractionLayer onOpenTerminal={onOpenTerminal}
      controller={controller([interaction])} />);
    expect(screen.getByRole('dialog').textContent).toContain('这个操作需要在终端中完成');
    fireEvent.click(screen.getByRole('button', { name: '打开终端' }));
    expect(onOpenTerminal).toHaveBeenCalledOnce();

    rerender(<AgentInteractionLayer onOpenTerminal={onOpenTerminal} controller={controller([])} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('allows one response during snapshot to live promotion without waiting for a second checkpoint',async()=>{
    const run = {agentId:'fixture',paneId:'%1',runId:'run-1',sessionId:'s'};
    const interaction=question();
    vi.mocked(streamAgentInteractions).mockImplementation(async (_run,{signal,onReady,checkpointOnly})=>{
      if (checkpointOnly) {
        onReady({epoch:'first',revision:1,pending:[interaction]});
        return;
      }
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    });
    vi.mocked(respondAgentInteraction).mockClear().mockResolvedValue({status:'accepted'});
    const {result,rerender}=renderHook((live:boolean)=>useAgentInteraction(run,true,undefined,run,live?'live':'snapshot'),{initialProps:false});
    expect(result.current.pending).toEqual([interaction]);
    rerender(true);
    await act(async()=>result.current.respond(interaction,{type:'cancel'}));
    expect(respondAgentInteraction).toHaveBeenCalledOnce();
    expect(result.current.pending).toEqual([]);
  });

  it('keeps native pending during reconnect for the same run only', async () => {
    const run = { agentId: 'new-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    const interaction: PendingAgentInteraction = {
      id: 'interaction-local', runId: run.runId, resolutionToken: 'resolution-local',
      type: 'local_only', prompt: 'Continue in native UI',
    };
    vi.mocked(streamAgentInteractions).mockImplementation(async (target, { onReady, signal }) => {
      if (target.runId === run.runId) {
        onReady({ epoch: 'epoch-1', revision: 0, pending: [interaction] });
        throw new Error('Interaction stream unavailable');
      }
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    const { result, rerender } = renderHook((target) => useAgentInteraction(target, true), {
      initialProps: run,
    });
    await waitFor(() => expect(result.current.status).toBe('reconnecting'));
    expect(result.current.pending).toEqual([interaction]);

    rerender({ ...run, runId: 'run-2', sessionId: 'session-2' });
    expect(result.current.pending).toEqual([]);
  });

  it('keeps pending during a run gap and clears it as soon as a replacement run is known', async () => {
    const run = { agentId: 'new-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    const interaction = question();
    const replacement = { ...run, runId: 'run-2' };
    const next = { ...interaction, runId: replacement.runId, resolutionToken: 'resolution-2' };
    let ready!: Parameters<typeof streamAgentInteractions>[1]['onReady'];
    vi.mocked(streamAgentInteractions).mockImplementation(async (target, { onReady, signal }) => {
      if (target.runId === run.runId) onReady({ epoch: 'first', revision: 0, pending: [interaction] });
      else ready = onReady;
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });
    vi.mocked(respondAgentInteraction).mockClear().mockResolvedValue({ status: 'accepted' });
    const initialProps: { target: typeof run | null; display: typeof run | null } = { target: run, display: run };
    const { result, rerender } = renderHook(
      ({ target, display }) => useAgentInteraction(target, !!target, undefined, display), { initialProps },
    );
    expect(result.current.pending).toEqual([interaction]);
    rerender({ target: null, display: run });
    expect(result.current.pending).toEqual([interaction]);
    await expect(result.current.respond(interaction, { type: 'cancel' })).rejects.toThrow();
    rerender({ target: replacement, display: run });
    expect(result.current.pending).toEqual([]);
    await expect(result.current.respond(next, { type: 'cancel' })).rejects.toThrow();
    expect(respondAgentInteraction).not.toHaveBeenCalled();

    rerender({ target: null, display: run });
    expect(result.current.pending).toEqual([]);
    rerender({ target: replacement, display: run });
    act(() => ready({ epoch: 'second', revision: 0, pending: [next] }));
    expect(result.current.pending).toEqual([next]);
    await expect(result.current.respond(interaction, { type: 'cancel' })).rejects.toThrow();
    await act(async () => result.current.respond(next, { type: 'cancel' }));
    expect(respondAgentInteraction).toHaveBeenCalledWith(replacement, next, { type: 'cancel' });
    expect(result.current.pending).toEqual([]);
  });

  it.each(['accepted', 'rejected', 'unauthorized'] as const)('keeps an in-flight answer locked across a background reconnect (%s)', async outcome => {
    const run = { agentId:'example', paneId:'%1', runId:'run-1', sessionId:'s' };
    const interaction = question();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let finish!: () => void;
    vi.mocked(respondAgentInteraction).mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'unauthorized' ? reject(new UnauthorizedError()) : resolve({ status:outcome });
    }));
    const signals: AbortSignal[] = [];
    vi.mocked(streamAgentInteractions).mockImplementation(async (_target, {onReady, signal}) => {
      signals.push(signal);
      onReady({epoch:'epoch',revision:0,pending:[interaction]});
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true}));
    });
    try {
      const auth = vi.fn();
      const {result} = renderHook(() => useAgentInteraction(run, true, auth));
      let response!: Promise<void>;
      act(() => { response = result.current.respond(interaction, {type:'cancel'}); });
      for (const value of [true, false]) {
        hidden.mockReturnValue(value);
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      }
      expect(signals[0]?.aborted).toBe(true);
      expect(signals).toHaveLength(2);
      expect(result.current.respondingId).toBe(interaction.id);
      await expect(result.current.respond(interaction, {type:'cancel'})).rejects.toThrow();
      await act(async () => {
        finish();
        if (outcome === 'accepted') await response;
        else await expect(response).rejects.toThrow();
      });
      expect(auth).toHaveBeenCalledTimes(outcome === 'unauthorized' ? 1 : 0);
      expect(result.current.pending).toEqual(outcome === 'rejected' ? [interaction] : []);
      if (outcome === 'rejected') expect(result.current.error).toBe('response_failed');
      expect(result.current.respondingId).toBeNull();
    } finally { hidden.mockRestore(); }
  });

  it('ignores a late response after revisiting the same run and clears pending on auth failure', async () => {
    const run = { agentId: 'new-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    const interaction = question();
    let finish!: () => void;
    vi.mocked(respondAgentInteraction).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ status: 'accepted' });
    }));
    vi.mocked(streamAgentInteractions).mockImplementation(async (_target, { onReady, signal }) => {
      onReady({ epoch: 'epoch', revision: 0, pending: [interaction] });
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });
    const onAuthFail = vi.fn();
    const initialProps: { display: typeof run | null } = { display: run };
    const { result, rerender } = renderHook(
      ({ display }) => useAgentInteraction(run, !!display, onAuthFail, display), { initialProps },
    );
    let response!: Promise<void>;
    act(() => { response = result.current.respond(interaction, { type: 'cancel' }); });
    rerender({ display: null });
    expect(result.current.pending).toEqual([]);
    rerender({ display: run });
    expect(result.current.pending).toEqual([interaction]);
    await act(async () => { finish(); await response; });
    expect(result.current.pending).toEqual([interaction]);

    vi.mocked(respondAgentInteraction).mockRejectedValueOnce(new UnauthorizedError());
    await act(async () => {
      await expect(result.current.respond(interaction, { type: 'cancel' })).rejects.toThrow();
    });
    expect(onAuthFail).toHaveBeenCalledOnce();
    expect(result.current.pending).toEqual([]);
  });

  it('keeps a clarification after another client claims it until the stream settles it', async () => {
    const interaction = { ...question(), canCancel: true };
    const run = { agentId: 'new-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    let publish!: (event: AgentInteractionEvent) => void;
    vi.mocked(streamAgentInteractions).mockImplementationOnce(async (_target, { onReady, onEvent, signal }) => {
      publish = onEvent;
      onReady({ epoch: 'epoch-1', revision: 0, pending: [interaction] });
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });
    vi.mocked(respondAgentInteraction).mockResolvedValueOnce({ status: 'already_resolved' });
    const { result } = renderHook(() => useAgentInteraction(run, true));
    await waitFor(() => expect(result.current.pending).toEqual([interaction]));

    await act(async () => result.current.respond(interaction, { type: 'cancel' }));
    expect(respondAgentInteraction).toHaveBeenCalledWith(run, interaction, { type: 'cancel' });
    expect(result.current.pending).toEqual([interaction]);
    expect(result.current.respondingId).toBeNull();
    expect(result.current.error).toBeNull();

    act(() => publish({ type: 'cancelled', revision: 1, interactionId: interaction.id }));
    expect(result.current.pending).toEqual([]);
  });

  it('shows a stable localized error without leaking rejected response details or codes', async () => {
    const interaction: PendingAgentInteraction = {
      id: 'interaction-3', runId: 'run-1', resolutionToken: 'resolution-3',
      type: 'approval', intent: 'permission_approval', prompt: 'native fallback',
      options: [{ id: 'allow', label: 'Allow', approvalScope: 'once' }],
    };
    const value = controller([interaction], {
      respond: vi.fn(async () => {
        throw new Error('provider secret: /private/work interaction_response_failed');
      }),
      error: 'response_failed',
    });
    const { container } = render(<AgentInteractionLayer controller={value} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByRole('status').textContent)
      .toBe('没有发送成功，请重试或在终端中继续。'));
    expect(container.textContent).not.toContain('/private/work');
    expect(container.textContent).not.toContain('interaction_response_failed');
  });

  it('does not steal an already focused conversation composer when an input request arrives', () => {
    const composer = document.createElement('textarea');
    composer.className = 'cc-text';
    document.body.appendChild(composer);
    composer.focus();
    render(<AgentInteractionLayer controller={controller([{
      id: 'interaction-input', runId: 'run-1', resolutionToken: 'resolution-input',
      type: 'text', intent: 'input_request', prompt: '输入补充信息',
    }])} />);

    expect(document.activeElement).toBe(composer);
    expect(document.querySelector('.chat-gate-input')).not.toBe(composer);
    composer.remove();
  });
});

it('keeps a remotely resolved approval in place until dismissed and never confirms the next request', () => {
  const approval: PendingAgentInteraction = {...question(),type:'approval',intent:'command_approval',
    options:[{id:'session',label:'Session',approvalScope:'session'}]};
  const view = render(<AgentInteractionLayer desktop controller={controller([approval])}/>);
  const card = screen.getByRole('region');
  fireEvent.click(screen.getByRole('radio'));
  expect(screen.getByText('授权至会话结束')).toBeTruthy();
  const next = controller([{...question(),id:'second'}], {resolved:approval});
  view.rerender(<AgentInteractionLayer desktop controller={next}/>);
  expect(screen.getByRole('region')).toBe(card);
  expect(screen.queryByRole('button',{name:'确认'})).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('radio').disabled).toBe(true);
  fireEvent.click(screen.getByText(/已处理/));
  expect(screen.getByText('Which color?')).toBeTruthy();
  expect(next.respond).not.toHaveBeenCalled();
});
