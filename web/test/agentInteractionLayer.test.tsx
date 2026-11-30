import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamAgentInteractions } from '../src/agentInteractionApi.js';
import AgentInteractionLayer from '../src/components/AgentInteractionLayer.js';
import { useAgentInteraction, type AgentInteractionController } from '../src/hooks/useAgentInteraction.js';
import type { PendingAgentInteraction } from '../src/agentInteractionTypes.js';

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

    expect(screen.getByRole('dialog').textContent).toContain('允许执行这个命令吗？');
    expect(screen.getByRole('dialog').textContent).toContain('Tests must pass.');
    expect(screen.getByRole('dialog').textContent).toContain('npm test');
    expect(screen.getByRole('dialog').textContent).toContain('/work/project');
    expect(screen.getByRole('dialog').textContent).not.toContain('native fallback');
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
    const value = controller([interaction]);
    const { container } = render(<AgentInteractionLayer controller={value} />);
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    const other = screen.getByLabelText('Choose or enter') as HTMLInputElement;
    expect(password.type).toBe('password');

    fireEvent.change(password, { target: { value: ' correct horse battery staple ' } });
    fireEvent.change(other, { target: { value: 'Mauve' } });
    expect(container.textContent).not.toContain('correct horse battery staple');
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(value.respond).toHaveBeenCalledWith(interaction, {
      type: 'form', answers: {
        'field:0': ' correct horse battery staple ',
        'field:1': 'Mauve',
      },
    }));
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

  it('shows a stable localized error without leaking rejected response details or codes', async () => {
    const interaction: PendingAgentInteraction = {
      id: 'interaction-3', runId: 'run-1', resolutionToken: 'resolution-3',
      type: 'approval', intent: 'permission_approval', prompt: 'native fallback',
      options: [{ id: 'allow', label: 'Allow' }],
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
