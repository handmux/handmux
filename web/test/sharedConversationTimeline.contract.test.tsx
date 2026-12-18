import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgentConversationView from '../src/components/AgentConversationView.js';
import { formatMessageTime } from '../src/components/ConversationEntry.js';
import { projectConversationMessages } from '../src/conversationPresentation.js';
import { ConversationSendError, type AgentConversationController } from '../src/hooks/useAgentConversation.js';

afterEach(cleanup);

const sourceCreatedAt = new Date(2026, 7, 29, 9, 7).getTime();

it('keeps reported answer metadata separate from message creation and inferred status', () => {
  const project = (role: 'user' | 'assistant', data: Record<string, string | number>) =>
    projectConversationMessages([{ key: 'a', provisional: false, item: {
      id: 'a', sessionId: 's', status: 'complete', kind: 'message', role, sourceCreatedAt,
      content: [{ type: 'text', text: '**answer**' }],
      extensions: { 'conversation.answerInfo': data },
    } }])[0]!;
  const info = { phase: 'final_answer', turnStartedAtMs: sourceCreatedAt - 250, completedAtMs: sourceCreatedAt + 1000, durationMs: 1250, status: 'completed' };
  expect(project('assistant', info).answerInfo).toEqual(info);
  expect(project('user', info).answerInfo).toBeUndefined();
  expect(project('assistant', { phase: 'commentary', durationMs: -1, turnStartedAtMs: -1, completedAtMs: 9e15, status: 'other' })
    .answerInfo).toEqual({ phase: 'commentary' });
  expect(project('assistant', { model: 'unknown', completedAtMs: 'bad' }).answerInfo).toBeUndefined();
});

function transcript(): AgentConversationController['items'] {
  return [
    {
      key: 'user-1', provisional: false,
      item: {
        id: 'user-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'message', role: 'user', content: [{ type: 'text', text: '检查项目' }],
      },
    },
    {
      key: 'assistant-1', provisional: false,
      item: {
        id: 'assistant-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'message', role: 'assistant', content: [{
          type: 'text', text: '| 文件 | 状态 |\n| --- | --- |\n| README.md | 正常 |',
        }],
      },
    },
    {
      key: 'tool-call-1', provisional: false,
      item: {
        id: 'tool-call-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'tool_call', callId: 'call-1', name: 'exec_command',
        summary: '检查仓库', input: { cmd: 'git status --short' },
      },
    },
    {
      key: 'tool-result-1', provisional: false,
      item: {
        id: 'tool-result-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'tool_result', callId: 'call-1',
        content: [{ type: 'text', text: 'tool output only inside detail' }],
      },
    },
    {
      key: 'compaction-1', provisional: false,
      item: {
        id: 'compaction-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'compaction', summary: 'private retained summary',
      },
    },
    {
      key: 'error-1', provisional: false,
      item: {
        id: 'error-1', sessionId: 'session-1', status: 'complete', sourceCreatedAt,
        kind: 'notice', level: 'error', code: 'provider_error', message: '请求失败，请重试',
      },
    },
    {
      key: 'assistant-live', provisional: true,
      item: {
        kind: 'message', role: 'assistant', content: [{ type: 'text', text: '' }],
      },
    },
  ] as AgentConversationController['items'];
}

function controller(agentId: string): AgentConversationController {
  return {
    status: 'ready', error: null,
    descriptor: {
      session: { agentId, sessionId: 'session-1' },
      viewId: 'view-1', historyVersion: 'history-1',
      capabilities: { history: true, live: 'delta', send: ['prompt'], interrupt: true },
    },
    items: transcript(), hasMore: false, loadingOlder: false, sending: false, interrupting: false,
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}),
    loadOlder: vi.fn(async () => {}), downloadResource: vi.fn(async () => {}),
  };
}

function timelineSignature(agentId: string): string {
  const view = render(<AgentConversationView conversation={controller(agentId)} />);
  const html = view.container.querySelector('.chat-scroll')?.innerHTML ?? '';
  view.unmount();
  return html;
}

describe('shared Conversation Timeline contract', () => {
  it('reviews the recorded selection from either side without allowing edits or resubmission', () => {
    const conversation = controller('other-agent');
    conversation.items = [
      { key: 'q', provisional: false, item: { kind: 'message', role: 'assistant', content: [],
        questions: [{ id: 'region', prompt: 'Which direction?', options: ['South', 'North'], answered: true }] } },
      { key: 'ordinary', provisional: false, item: { kind: 'message', role: 'user', content: [{ type: 'text', text: 'North' }] } },
      { key: 'a', provisional: false, item: { kind: 'message', role: 'user', content: [{ type: 'text', text: 'North' }],
        extensions: { 'conversation.questionReplies': [{ questionId: 'region', prompt: 'Which', answer: 'North' }] } } },
    ];
    const openTool = vi.fn();
    const view = render(<AgentConversationView conversation={conversation} displayOnly onOpenTool={openTool} />);
    const marker = screen.getByRole('button', { name: '查看问答' });
    expect(marker.closest('.chat-me')?.textContent).toBe('North');
    for (const button of [screen.getByRole('button', { name: '已回答 Which direction?' }), marker]) {
      fireEvent.click(button);
      expect(screen.getByRole('dialog', { name: '查看回答' }).parentElement).toBe(view.container);
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText('Which direction?')).toBeTruthy();
      expect(dialog.getByRole<HTMLButtonElement>('radio', { name: 'North', checked: true }).disabled).toBe(true);
      const other = dialog.getByRole<HTMLButtonElement>('radio', { name: 'South', checked: false });
      expect(other.disabled).toBe(true);
      fireEvent.click(other);
      expect(dialog.queryByRole('textbox')).toBeNull();
      expect(dialog.queryByText('确认')).toBeNull();
      const close = dialog.getByRole('button', { name: '关闭' });
      expect(close.closest('.settings-head')).toBeTruthy();
      fireEvent.click(button === marker ? view.container.querySelector('.chat-gate-backdrop')! : close);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(openTool).toHaveBeenCalledTimes(2);
    expect(conversation.send).not.toHaveBeenCalled();
    view.unmount();
  });

  it('reviews grouped replies before the original question page is loaded and clears on view change', () => {
    const conversation = controller('other-agent');
    conversation.items = [{ key: 'answers', provisional: false, item: { kind: 'message', role: 'user',
      content: [{ type: 'text', text: 'one\n\ntwo' }], extensions: { 'conversation.questionReplies': [
        { messageId: 'legacy', prompt: 'First?', answer: 'one' },
        { messageId: 'legacy', prompt: 'Second?', answer: 'two' },
      ] } } }];
    const view = render(<AgentConversationView conversation={conversation} />);
    fireEvent.click(screen.getByRole('button', { name: '查看问答' }));
    const dialog = within(screen.getByRole('dialog'));
    for (const value of ['First?', 'one', 'Second?', 'two']) expect(dialog.getByText(value)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
    conversation.items = [{ key: 'old', provisional: false, item: {
      kind: 'message', role: 'assistant', id: 'legacy', status: 'complete', sessionId: 'session-1', content: [],
      questions: [{ id: 'second', prompt: 'Second?', options: ['one', 'two'], answered: true },
        { id: 'first', prompt: 'First?', answered: true }],
    } }, ...conversation.items];
    view.rerender(<AgentConversationView conversation={conversation} />);
    fireEvent.click(screen.getByRole('button', { name: '已回答 Second?' }));
    const group = within(screen.getByRole('dialog'));
    expect(group.queryByRole('radio')).toBeNull();
    expect(group.getByText('one')).toBeTruthy();
    expect(group.getByText('two')).toBeTruthy();
    view.rerender(<AgentConversationView conversation={{ ...conversation, descriptor: { ...conversation.descriptor!, viewId: 'new' } }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([true, false])('preserves multiline drafts, submissions and reviews with options=%s', async hasOptions => {
    const conversation = controller('other-agent');
    const question = { id: 'region', prompt: 'Which?', ...(hasOptions ? { options: ['North'] } : {}) };
    const answer = '第一行\n第二行\n\n第四行\n第五行';
    conversation.items = [{ key: 'q', provisional: false, item: { kind: 'message', role: 'assistant', content: [],
      questions: [question] } }];
    const view = render(<AgentConversationView conversation={conversation} />);
    const open = () => fireEvent.click(screen.getByRole('button', { name: '回答 Which?' }));
    open();
    const field = screen.getByRole('textbox');
    expect(field).toBeInstanceOf(HTMLTextAreaElement);
    fireEvent.change(field, { target: { value: answer } });
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    open();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(answer);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(conversation.send).toHaveBeenCalledWith(answer, { questionId: 'region' });
    view.rerender(<AgentConversationView conversation={{ ...conversation, items: [{ key: 'q', provisional: false,
      item: { kind: 'message', role: 'assistant', content: [], questions: [{ ...question, answered: true }],
        extensions: { 'conversation.questionReplies': [{ questionId: 'region', prompt: 'Which?', answer }] } } }] }} />);
    fireEvent.click(screen.getByRole('button', { name: '已回答 Which?' }));
    expect(screen.getByRole('dialog').querySelector('.chat-answer-text')?.textContent).toBe(answer);
  });

  it('shows a live freeform answer, never the local draft, before its user message arrives', () => {
    const conversation = controller('other-agent');
    conversation.items = [{ key: 'q', provisional: false, item: { kind: 'message', role: 'assistant', content: [],
      questions: [{ id: 'region', prompt: 'Which?', options: ['North'], answered: true }],
      extensions: { 'conversation.questionReplies': [{ questionId: 'region', prompt: 'Which?', answer: 'Other route' }] } } }];
    render(<AgentConversationView conversation={{ ...conversation, localSubmissions: [{
      clientRequestId: 'question-answer:region', text: 'a draft', owner: 'timeline', status: 'unknown', createdAt: 1,
    }] }} />);
    fireEvent.click(screen.getByRole('button', { name: '已回答 Which?' }));
    expect(screen.getByText('Other route').classList.contains('on')).toBe(true);
    expect(screen.getByRole('radio', { checked: false })).toBeTruthy();
    expect(screen.queryByText('a draft')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps the known Answer and the same editable input through a write-access gap', async () => {
    const conversation = controller('other-agent');
    const run = { agentId: 'other-agent', paneId: '%1', runId: 'old-run', sessionId: 'session-1' };
    conversation.descriptor = { ...conversation.descriptor!, run };
    conversation.items = [{ key: 'question', provisional: false, item: { kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: 'Why?' }], questions: [{ id: 'reason', prompt: 'Why?' }],
    } }];
    const { container, rerender } = render(<AgentConversationView conversation={conversation} />);
    fireEvent.click(screen.getByRole('button', { name: '回答 Why?' }));
    expect(screen.getByRole('dialog').parentElement).toBe(container);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'first draft' } });
    const reconnecting = { ...conversation, descriptor: null, displayDescriptor: conversation.descriptor,
      status: 'reconnecting' as const, canonicalReady: true };
    rerender(<AgentConversationView conversation={reconnecting} displayOnly />);
    expect(screen.getByRole('button', { name: '回答 Why?' })).toBeTruthy();
    expect(screen.getByRole('textbox')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('first draft');
    fireEvent.change(input, { target: { value: 'keep editing' } });
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '确认' });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await screen.findByText('没有发送成功，请重试或在终端中继续。');
    expect(conversation.send).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('keep editing');
    rerender(<AgentConversationView conversation={{ ...reconnecting, items: [] }} displayOnly />);
    expect(screen.getByRole('textbox')).toBe(input);
    const reconnected = { ...conversation, descriptor: { ...conversation.descriptor, run: { ...run, runId: 'new-run' } },
      send: vi.fn(async () => {}) };
    rerender(<AgentConversationView conversation={reconnected} />);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('keep editing');
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(conversation.send).not.toHaveBeenCalled();
    expect(reconnected.send).toHaveBeenCalledWith('keep editing', { questionId: 'reason' });
  });

  it('keeps the answer draft after rejected and unknown submissions and retries in place', async () => {
    const conversation = controller('other-agent');
    conversation.items = [{ key: 'question', provisional: false, item: { kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: 'Why?' }], questions: [{ id: 'reason', prompt: 'Why?' }],
    } }];
    let accept!: () => void;
    const send = vi.fn<AgentConversationController['send']>()
      .mockRejectedValueOnce(new ConversationSendError('rejected', false))
      .mockRejectedValueOnce(new ConversationSendError('unknown', true))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve; }));
    const ready = { ...conversation, send };
    const view = render(<AgentConversationView conversation={ready} />);
    fireEvent.click(screen.getByRole('button', { name: '回答 Why?' }));
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'the answer' } });
    const confirm = screen.getByRole('button', { name: '确认' });
    fireEvent.click(confirm);
    await screen.findByText('没有发送成功，请重试或在终端中继续。');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('the answer');
    fireEvent.click(confirm);
    view.rerender(<AgentConversationView conversation={{ ...ready, localSubmissions: [{
      clientRequestId: 'question-answer:reason', text: 'the answer', owner: 'timeline', status: 'unknown', createdAt: 1,
    }] }} />);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('the answer');
    await screen.findByText('无法确认消息是否送达，请检查对话后再重试');
    fireEvent.change(input, { target: { value: 'edited uncertain reply' } });
    expect(input.value).toBe('the answer');
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(send).toHaveBeenCalledTimes(3);
    view.rerender(<AgentConversationView conversation={{ ...ready, sending: true }} />);
    expect(document.activeElement).toBe(input);
    expect(input.disabled).toBe(false);
    expect(input.getAttribute('aria-readonly')).toBe('true');
    fireEvent.change(input, { target: { value: 'edit during submit' } });
    expect(input.value).toBe('the answer');
    expect(send).toHaveBeenLastCalledWith('the answer', { questionId: 'reason' });
    await act(async () => { accept(); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['session', 'history'] as const)('closes the previous answer on a %s replacement and ignores late completion', async (boundary) => {
    const previous = controller('other-agent');
    previous.items = [{ key: 'question', provisional: false, item: { kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: 'Why?' }], questions: [{ id: 'reason', prompt: 'Why?' }],
    } }];
    let accept!: () => void;
    previous.send = vi.fn(() => new Promise<void>((resolve) => { accept = resolve; }));
    const { rerender } = render(<AgentConversationView conversation={previous} />);
    const open = (): void => { fireEvent.click(screen.getByRole('button', { name: '回答 Why?' })); };
    open();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'first answer' } });
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    const descriptor = previous.descriptor!;
    const replacement = { ...previous, send: vi.fn(async () => {}), descriptor: boundary === 'session'
      ? { ...descriptor, session: { ...descriptor.session, sessionId: 'session-2' } }
      : { ...descriptor, viewId: 'view-2' } };
    rerender(<AgentConversationView conversation={replacement} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(input, { target: { value: 'new answer' } });
    await act(async () => { accept(); });
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('new answer');
    expect(replacement.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(replacement.send).toHaveBeenCalledWith('new answer', { questionId: 'reason' });
  });

  it('confirms an async answer directly while the Agent is working and preserves drafts across dismissal', async () => {
    const conversation = controller('other-agent');
    conversation.items = [{ key: 'q', provisional: false, item: { kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: 'Choose' }], questions: [
        { id: 'region', prompt: 'Choose', options: ['South', 'North'] }, { id: 'reason', prompt: 'Why?' },
      ] } }];
    const view = render(<AgentConversationView conversation={conversation} working />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const open = (index: number) => fireEvent.click(screen.getAllByRole('button', { name: /回答/ })[index]!);
    open(0);
    fireEvent.click(screen.getByRole('radio', { name: 'South' }));
    expect(screen.getByRole('dialog', { name: '回答问题' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(conversation.send).not.toHaveBeenCalled();
    open(0);
    expect(screen.getByRole('radio', { name: 'South', checked: true })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'West' } });
    fireEvent.click(view.container.querySelector('.chat-gate-backdrop')!);
    open(1);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('');
    const header = view.container.querySelector('.chat-gate-header')!;
    fireEvent.touchStart(header, { touches: [{ clientX: 50, clientY: 10 }] });
    fireEvent.touchEnd(header, { changedTouches: [{ clientX: 55, clientY: 100 }] });
    expect(screen.queryByRole('dialog')).toBeNull();
    open(0);
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('West');
    expect(conversation.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(conversation.send).toHaveBeenCalledWith('West', { questionId: 'region' });
    open(0);
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
    view.rerender(<AgentConversationView conversation={{ ...conversation,
      submissionReceipts: [{ id: 'question-answer:region' }],
    }} queueItems={[{ id: 'ordinary', text: 'Ordinary message', createdAt: 10, state: 'queued' }]} />);
    expect(screen.getByText('已发送')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    open(0);
    expect(screen.getByRole('textbox').tagName).toBe('TEXTAREA');
    const msg = conversation.items[0]!.item;
    if (msg.kind !== 'message') throw new Error('expected message');
    msg.questions![1]!.answered = true;
    view.rerender(<AgentConversationView conversation={{ ...conversation, items: [...conversation.items] }} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('已回答')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '已回答 Why?' }));
    expect(screen.getByText('暂未找到回答内容。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    view.rerender(<AgentConversationView conversation={conversation} displayOnly />);
    expect(screen.getByRole('button', { name: '回答 Choose' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '回答 Why?' })).toBeNull();
  });

  it('keeps provider turn grouping separate from submission correlation', () => {
    const items: AgentConversationController['items'] = [
      {
        key: 'user-correlated', provisional: false,
        item: {
          id: 'user-correlated', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'user', groupingId: 'turn-1', correlationId: 'request-1',
          content: [{ type: 'text', text: '开始任务' }],
        },
      },
      {
        key: 'assistant-grouped', provisional: false,
        item: {
          id: 'assistant-grouped', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'assistant', groupingId: 'turn-1',
          content: [{ type: 'text', text: '正在处理' }],
        },
      },
      {
        key: 'tool-grouped', provisional: false,
        item: {
          id: 'tool-grouped', sessionId: 'session-1', status: 'complete',
          kind: 'tool_call', callId: 'call-grouped', name: 'exec_command',
          groupingId: 'turn-1', input: { cmd: 'git status --short' },
        },
      },
      {
        key: 'legacy-correlated', provisional: false,
        item: {
          id: 'legacy-correlated', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'user', correlationId: 'legacy-turn',
          content: [{ type: 'text', text: '兼容旧适配器' }],
        },
      },
    ];

    const projected = projectConversationMessages(items);
    expect(projected.slice(0, 3).map((message) => message.turnId))
      .toEqual(['turn-1', 'turn-1', 'turn-1']);
    expect(projected[3]?.turnId).toBe('legacy-turn');
  });

  it('is provider-neutral for the same normalized transcript', () => {
    expect(timelineSignature('pi')).toBe(timelineSignature('codex'));
    expect(timelineSignature('third-party-agent')).toBe(timelineSignature('codex'));
  });

  it('coalesces one callId into one collapsed ToolChip and keeps its result out of the top level', () => {
    const { container } = render(<AgentConversationView conversation={controller('pi')} />);

    expect(container.querySelectorAll('.chat-tool')).toHaveLength(1);
    expect(container.querySelector('.agent-conversation-tool-result')).toBeNull();
    expect(container.querySelector('.chat-scroll')?.textContent)
      .not.toContain('tool output only inside detail');

    fireEvent.click(container.querySelector('.chat-tool-head')!);
    expect(screen.getByRole('dialog').textContent).toContain('tool output only inside detail');
    expect(screen.getByRole('dialog').querySelector('.tool-truncation-note')).toBeNull();
  });

  it.each([
    { summary: '检查项目配置', label: '检查项目配置' },
    { summary: undefined, label: '调用工具 REPL' },
  ])('shows $label for a normalized REPL call', ({ summary, label }) => {
    const conversation = controller('codebuddy');
    conversation.items = [{
      key: 'repl', provisional: false,
      item: {
        id: 'repl', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
        callId: 'repl-call', name: 'REPL', input: { code: '1+1' }, ...(summary ? { summary } : {}),
      },
    }];
    const { container } = render(<AgentConversationView conversation={conversation} />);
    expect(container.querySelector('.chat-tool-head-text')?.textContent).toBe(label);
    fireEvent.click(container.querySelector('.chat-tool-head')!);
    expect(screen.getByRole('dialog').querySelector('.tool-sheet-cmd')?.textContent).toContain('1+1');
  });

  it.each(['codex', 'third-party-agent'])('shows question tool text without opening the chip for %s', (agentId) => {
    const conversation = controller(agentId);
    conversation.items = [{
      key: 'question', provisional: false,
      item: {
        id: 'question', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
        callId: 'question-call', name: 'request_user_input_async', input: { questions: [
          { title: '文字在什么位置？', options: ['图标下面', '屏幕底部'] },
          { question: '恢复哪个图标？', options: [{ label: '旧 Logo', description: '保留原来的样式' }] },
        ] },
      },
    }];
    const { container } = render(<AgentConversationView conversation={conversation} />);
    const timeline = container.querySelector('.chat-scroll')!;
    expect(timeline.textContent).toContain('文字在什么位置？');
    expect(timeline.textContent).toContain('屏幕底部');
    expect(timeline.textContent).toContain('恢复哪个图标？');
    expect(timeline.textContent).toContain('保留原来的样式');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '屏幕底部' })).toBeNull();
  });

  it.each([
    { questions: 'invalid' },
    { questions: [null, 12, [], { title: '' }, { question: '   ' }] },
  ])('does not invent question copy for invalid tool arguments %j', (input) => {
    const conversation = controller('third-party-agent');
    conversation.items = [{ key: 'unknown', provisional: false, item: {
      id: 'unknown', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
      callId: 'unknown-call', name: 'unknown_tool', input,
    } }];
    const { container } = render(<AgentConversationView conversation={conversation} />);
    expect(container.querySelector('.chat-tool-questions')).toBeNull();
    expect(container.querySelector('.chat-tool-head')?.textContent).toContain('unknown_tool');
  });

  it('keeps input truncation with the tool input and removes the generic outer notice', () => {
    const items = [
      {
        key: 'truncated-call', provisional: false,
        item: {
          id: 'truncated-call', sessionId: 'session-1', status: 'truncated' as const,
          kind: 'tool_call' as const, callId: 'truncated-input', name: 'exec_command',
          input: { cmd: 'git status --short' },
          truncation: { reason: 'size_limit' as const, originalBytes: 22_989 },
        },
      },
      {
        key: 'complete-result', provisional: false,
        item: {
          id: 'complete-result', sessionId: 'session-1', status: 'complete' as const,
          kind: 'tool_result' as const, callId: 'truncated-input',
          content: [{ type: 'text' as const, text: 'complete output' }],
        },
      },
    ] as AgentConversationController['items'];

    const [projected] = projectConversationMessages(items);
    expect(projected?.tool).toMatchObject({
      inputTruncation: { reason: 'size_limit', originalBytes: 22_989 },
    });
    expect(projected?.tool).not.toHaveProperty('outputTruncation');

    const { container } = render(<AgentConversationView conversation={{
      ...controller('pi'), items,
    }} />);
    expect(container.textContent).not.toContain('部分内容已截断');
    expect(container.querySelector('.tool-truncation-note')).toBeNull();

    fireEvent.click(container.querySelector('.chat-tool-head')!);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.tool-truncation-input')?.textContent)
      .toContain('工具执行时使用了完整输入');
    expect(dialog.querySelector('.tool-truncation-output')).toBeNull();
  });

  it('keeps output truncation with the tool output only', () => {
    const items = [
      {
        key: 'complete-call', provisional: false,
        item: {
          id: 'complete-call', sessionId: 'session-1', status: 'complete' as const,
          kind: 'tool_call' as const, callId: 'truncated-output', name: 'exec_command',
          input: { cmd: 'git status --short' },
        },
      },
      {
        key: 'truncated-result', provisional: false,
        item: {
          id: 'truncated-result', sessionId: 'session-1', status: 'truncated' as const,
          kind: 'tool_result' as const, callId: 'truncated-output',
          content: [{ type: 'text' as const, text: 'retained output' }],
          truncation: { reason: 'size_limit' as const, originalBytes: 80_000 },
        },
      },
    ] as AgentConversationController['items'];

    const [projected] = projectConversationMessages(items);
    expect(projected?.tool).toMatchObject({
      outputTruncation: { reason: 'size_limit', originalBytes: 80_000 },
    });
    expect(projected?.tool).not.toHaveProperty('inputTruncation');

    const { container } = render(<AgentConversationView conversation={{
      ...controller('pi'), items,
    }} />);
    fireEvent.click(container.querySelector('.chat-tool-head')!);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.tool-truncation-output')?.textContent)
      .toContain('工具执行不受影响');
    expect(dialog.querySelector('.tool-truncation-input')).toBeNull();
  });

  it('moves normalized diff truncation onto its native edit tool', () => {
    const items = [
      {
        key: 'native-edit', provisional: false,
        item: {
          id: 'native-edit', sessionId: 'session-1', status: 'complete' as const,
          kind: 'tool_call' as const, callId: 'call-edit', name: 'apply_patch',
          correlationId: 'turn-edit',
          extensions: { 'conversation.tool': {
            name: 'apply_patch', input: { file_path: '/work/a.ts' }, result: 'Done!',
            isError: false, outcome: 'success', diff: {
              added: 1, removed: 1,
              hunks: [{ oldStart: 1, newStart: 1, lines: ['-old', '+new'] }],
            },
          } },
        },
      },
      {
        key: 'truncated-diff', provisional: false,
        item: {
          id: 'truncated-diff', sessionId: 'session-1', status: 'truncated' as const,
          kind: 'diff' as const, correlationId: 'turn-edit', path: '/work/a.ts',
          patch: '-old\n+new', truncation: { reason: 'size_limit' as const },
        },
      },
    ] as AgentConversationController['items'];

    const projected = projectConversationMessages(items);
    expect(projected).toHaveLength(1);
    expect(projected[0]?.tool?.diffTruncation).toEqual({ reason: 'size_limit' });

    const { container } = render(<AgentConversationView conversation={{
      ...controller('codex'), items,
    }} />);
    fireEvent.click(container.querySelector('.chat-tool-head')!);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.es-diff')).toBeTruthy();
    expect(dialog.querySelector('.es-diff + .tool-truncation-diff')?.textContent)
      .toContain('实际修改不受影响');
  });

  it('does not over-promise when the provider already truncated a tool record', () => {
    const items = [{
      key: 'provider-truncated-call', provisional: false,
      item: {
        id: 'provider-truncated-call', sessionId: 'session-1', status: 'truncated' as const,
        kind: 'tool_call' as const, callId: 'provider-truncated', name: 'exec_command',
        input: { cmd: 'retained command' },
        truncation: { reason: 'provider_truncated' as const },
      },
    }] as AgentConversationController['items'];
    const { container } = render(<AgentConversationView conversation={{
      ...controller('third-party-agent'), items,
    }} />);

    fireEvent.click(container.querySelector('.chat-tool-head')!);
    const note = screen.getByRole('dialog').querySelector('.tool-truncation-input');
    expect(note?.textContent).toContain('当前记录可能不完整');
    expect(note?.textContent).not.toContain('工具执行不受影响');
    expect(note?.textContent).not.toContain('实际修改不受影响');
    expect(note?.textContent).not.toContain('完整输入');
  });

  it('renders a normalized Pi command through the shared command presentation', () => {
    const conversation = controller('pi');
    conversation.items = [transcript().find((item) => item.key === 'tool-call-1')!];
    const { container } = render(<AgentConversationView conversation={conversation} />);

    expect(container.querySelector('.chat-tool-head')?.textContent).toContain('git status --short');
    expect(container.querySelector('.chat-tool-head')?.textContent).not.toContain('{"cmd"');
    fireEvent.click(container.querySelector('.chat-tool-head')!);
    expect(screen.getByRole('dialog').querySelector('.tool-sheet-cmd')?.textContent)
      .toBe('git status --short');
  });

  it('uses the shared TypingIndicator for a generic provisional assistant item', () => {
    const { container } = render(<AgentConversationView conversation={controller('pi')} />);

    expect(container.querySelectorAll('.chat-typing')).toHaveLength(1);
    expect(container.querySelector('.chat-typing-dots')).toBeTruthy();
    expect(container.querySelector('.agent-conversation-pending')).toBeNull();
    expect(container.textContent).not.toContain('•••');
  });

  it('uses the shared timestamp formatter for durable items and never invents provisional time', () => {
    const { container } = render(<AgentConversationView conversation={controller('pi')} />);
    const durable = container.querySelector('[data-completed-entry-key="user-1"] .chat-ts');
    const provisional = container.querySelector('[data-completed-entry-key="assistant-live"] .chat-ts');

    expect(durable).toBeTruthy();
    expect(durable?.textContent)
      .toBe(formatMessageTime(new Date(sourceCreatedAt).toISOString()));
    expect(provisional).toBeNull();
  });

  it('keeps an orphan result hidden until its cross-page tool call is present', () => {
    const result = transcript().find((value) => value.key === 'tool-result-1')!;
    const call = transcript().find((value) => value.key === 'tool-call-1')!;

    expect(projectConversationMessages([result])).toEqual([]);
    const reunited = projectConversationMessages([result, call]);
    const tools = reunited.filter((message) => message.type === 'tool');
    expect(tools).toHaveLength(1);
    expect(tools[0]?.tool?.result).toBe('tool output only inside detail');
  });

  it.each([true, false])('shows each unresolved parallel tool and updates its detail (grouped: %s)', (grouped) => {
    const conversation = controller('example-agent');
    const call = (id: string, outcome?: 'completed'): AgentConversationController['items'][number] => ({
      key: id, provisional: false,
      item: {
        kind: 'tool_call', id, callId: id, name: id, status: 'complete', sessionId: 'session-1',
        ...(grouped ? { groupingId: id === 'old' ? 'old-turn' : 'current-turn' } : {}),
        extensions: { 'conversation.tool': {
          name: id, input: {}, result: null, isError: false, ...(outcome ? { outcome } : {}),
        } },
      },
    });
    const user = transcript()[0]!;
    const beforeCurrentTurn = grouped ? [user, call('old')] : [call('old'), user];
    const items = [...beforeCurrentTurn, call('first'), call('middle'), call('last', 'completed')];
    const { container, rerender } = render(
      <AgentConversationView conversation={{ ...conversation, items }} working />,
    );
    const running = () => [...container.querySelectorAll('.chat-tool-running')]
      .map((node) => node.closest('[data-completed-entry-key]')?.getAttribute('data-completed-entry-key'));
    expect(running()).toEqual(['first', 'middle']);

    fireEvent.click(container.querySelector('[data-completed-entry-key="middle"] .chat-tool-head')!);
    expect(screen.getByRole('dialog').querySelector('.tool-sheet-state.run')).toBeTruthy();
    const result: AgentConversationController['items'][number] = {
      key: 'middle-result', provisional: false,
      item: {
        kind: 'tool_result', id: 'middle-result', callId: 'middle', status: 'complete', sessionId: 'session-1',
        content: [{ type: 'text', text: 'middle finished' }],
      },
    };
    rerender(<AgentConversationView conversation={{ ...conversation, items: [...items, result] }} working />);
    expect(running()).toEqual(['first']);
    expect(screen.getByRole('dialog').textContent).toContain('middle finished');

    rerender(<AgentConversationView conversation={{ ...conversation, items: [...items, result] }} />);
    expect(running()).toEqual([]);
  });

  it('lets the canonical normalized result complete a native tool shell', () => {
    const call = transcript().find((value) => value.key === 'tool-call-1')!;
    const result = transcript().find((value) => value.key === 'tool-result-1')!;
    call.item.extensions = { 'conversation.tool': {
      name: 'exec_command', input: { cmd: 'git status --short' }, result: null,
      isError: false, outcome: 'running',
    } };
    result.item = {
      id: 'tool-result-1', sessionId: 'session-1',
      kind: 'tool_result', callId: 'call-1',
      content: [{ type: 'text', text: 'tool output only inside detail' }],
      status: 'error', isError: true,
      error: { code: 'tool_failed', message: '命令执行失败' },
    };

    const [tool] = projectConversationMessages([call, result]);
    expect(tool?.tool).toMatchObject({
      result: 'tool output only inside detail', isError: true, outcome: 'failed',
    });
    const { container } = render(<AgentConversationView conversation={{
      ...controller('pi'), items: [call, result],
    }} />);
    expect(container.querySelector('.chat-tool-err')).toBeTruthy();
    expect(container.querySelector('.chat-turn-error')?.textContent).toBe('命令执行失败');
  });

  it('preserves durable message error and truncation status in the shared renderer', () => {
    const conversation = controller('pi');
    conversation.items = [
      {
        key: 'partial-error', provisional: false,
        item: {
          id: 'partial-error', sessionId: 'session-1', status: 'error',
          kind: 'message', role: 'assistant', content: [{ type: 'text', text: '部分回复' }],
          error: { code: 'provider_failed', message: '回复中断，请重试' },
        },
      },
      {
        key: 'partial-truncated', provisional: false,
        item: {
          id: 'partial-truncated', sessionId: 'session-1', status: 'truncated',
          kind: 'message', role: 'assistant', content: [{ type: 'text', text: '截断回复' }],
          truncation: { reason: 'provider_truncated' },
        },
      },
    ];
    const { container } = render(<AgentConversationView conversation={conversation} />);
    expect(container.textContent).toContain('部分回复');
    expect(container.querySelector('.chat-turn-error')?.textContent).toBe('回复中断，请重试');
    expect(container.textContent).toContain('内容已截断');
  });

  it('shows working for a provisional orphan and a friendly empty state after it settles', () => {
    const orphan = transcript().find((value) => value.key === 'tool-result-1')!;
    const provisional = { ...orphan, key: 'orphan-live', provisional: true };
    const { container, rerender } = render(<AgentConversationView conversation={{
      ...controller('pi'), items: [provisional],
    }} />);
    expect(container.querySelector('.chat-typing')).toBeTruthy();
    expect(container.querySelector('.agent-conversation-state')).toBeNull();

    rerender(<AgentConversationView conversation={{
      ...controller('pi'), items: [{ ...orphan, key: 'orphan-settled' }],
    }} />);
    expect(container.querySelector('.chat-new')).toBeTruthy();
  });

  it('deduplicates native Codex diffs by matching operation, not by swallowing a whole turn', () => {
    const nativeTool = (key: string, callId: string, path: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'tool_call' as const, callId, name: 'apply_patch', correlationId: 'turn-diff',
        extensions: { 'conversation.tool': {
          name: 'apply_patch', input: { file_path: path }, result: 'Done!', isError: false,
          outcome: 'success', diff: {
            added: 1, removed: 1,
            hunks: [{ oldStart: 1, newStart: 1, lines: ['-old', '+new'] }],
          },
        } },
      },
    });
    const normalizedDiff = (key: string, path: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'diff' as const, correlationId: 'turn-diff', path, patch: '-old\n+new',
      },
    });
    const items: AgentConversationController['items'] = [
      nativeTool('native-a', 'call-a', '/work/a.ts'),
      normalizedDiff('normalized-a', '/work/a.ts'),
      nativeTool('native-b', 'call-b', '/work/b.ts'),
      normalizedDiff('normalized-b', '/work/b.ts'),
      // Same turn, but no native tool owns c.ts: this independent diff must remain visible.
      normalizedDiff('normalized-c', '/work/c.ts'),
    ];

    const projected = projectConversationMessages(items);
    const tools = projected.filter((message) => message.type === 'tool');
    expect(tools).toHaveLength(3);
    expect(tools.filter((message) => message.tool?.diff)).toHaveLength(2);
    expect(tools.map((message) => Array.isArray(message.tool?.input)
      ? null : message.tool?.input.file_path)).toEqual([
      '/work/a.ts', '/work/b.ts', '/work/c.ts',
    ]);
  });

  it('renders the same normalized rows for Codex, Pi, and third-party adapters', () => {
    expect(timelineSignature('codex')).toBe(timelineSignature('pi'));
    expect(timelineSignature('third-party-agent')).toBe(timelineSignature('pi'));
  });

  it('uses quiet error styling only for error notices, never for info or warning', () => {
    const conversation = controller('pi');
    conversation.items = ['info', 'warning', 'error'].map((level) => ({
      key: `notice-${level}`, provisional: false,
      item: {
        id: `notice-${level}`, sessionId: 'session-1', status: 'complete' as const,
        kind: 'notice' as const, level: level as 'info' | 'warning' | 'error',
        message: `${level} notice`,
      },
    }));
    const { container } = render(<AgentConversationView conversation={conversation} />);

    expect(container.querySelector('[data-completed-entry-key="notice-info"] .chat-turn-error'))
      .toBeNull();
    expect(container.querySelector('[data-completed-entry-key="notice-warning"] .chat-turn-error'))
      .toBeNull();
    expect(container.querySelector('[data-completed-entry-key="notice-error"] .chat-turn-error'))
      .toBeTruthy();
  });

  it('retains shared Markdown, compaction disclosure, and quiet error presentation', () => {
    const { container } = render(<AgentConversationView conversation={controller('pi')} />);

    expect(container.querySelector('.chat-md table')).toBeTruthy();
    expect(container.textContent).not.toContain('private retained summary');
    fireEvent.click(screen.getByRole('button', { name: /上下文已压缩.*查看详情/ }));
    expect(screen.getByRole('dialog', { name: '上下文压缩' }).textContent)
      .toContain('private retained summary');
    const error = container.querySelector('.chat-turn-error[role="status"]');
    expect(error).toBeTruthy();
    expect(error?.textContent).toContain('请求失败，请重试');
    expect(container.querySelector('.agent-conversation-notice.is-error')).toBeNull();
  });
});

it('keeps generic recovery in live and canonical projections and never infers it from user text', () => {
  const recovery = { kind: 'usage_limit' as const, retryAt: 1792543980000 };
  for (const provisional of [true, false]) {
    const [notice] = projectConversationMessages([{ key: 'limit', provisional, item: { id: 'limit', sessionId: 'session', status: 'complete', kind: 'notice', level: 'warning', message: 'usage limit', recovery } }]);
    expect(notice?.recovery).toEqual(recovery);
  }
  expect(projectConversationMessages([{ key: 'quoted', provisional: false, item: { id: 'quoted', sessionId: 'session', status: 'complete', kind: 'message', role: 'user', content: [{ type: 'text', text: 'usage limit; try again in 2 minutes' }] } }])[0]?.recovery).toBeUndefined();
});

it.each([true, false])('offers recovery only when this unknown Agent can send (%s)', sendable => {
  const conversation = controller('new-agent');
  conversation.descriptor!.capabilities = { history: true, live: 'poll', ...(sendable ? { sendable: true as const } : {}) };
  conversation.items = [{ key: 'limit', provisional: false, item: { id: 'limit', sessionId: 'session-1', status: 'complete', kind: 'notice', level: 'warning', message: 'limit warning', recovery: { kind: 'usage_limit', retryAt: 1792543980000 } } }];
  const open = vi.fn();
  const { container } = render(<AgentConversationView conversation={conversation} onScheduleRecovery={open} scheduledClock={{ key: 'scope', now: 1792540000000, sampledAt: performance.now() }} />);
  const button = container.querySelector<HTMLButtonElement>('.chat-notice-recovery');
  expect(!!button).toBe(sendable);
  if (button) { fireEvent.click(button); expect(open).toHaveBeenCalledWith({ kind: 'usage_limit', retryAt: 1792543980000 }); }
});
