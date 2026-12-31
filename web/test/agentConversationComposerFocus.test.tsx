import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../src/i18n';
import AgentConversationComposer from '../src/components/AgentConversationComposer.js';
import { ConversationSendError, type AgentConversationController } from '../src/hooks/useAgentConversation.js';
import { beginConversationDraftSend, expireConversationDraftSend, saveConversationDraft } from '../src/conversationDraftStore.js';

let completeUpload: (paths: string[]) => void;
vi.mock('../src/hooks/useUpload.js', () => ({
  useUpload: ({onPaths}: {onPaths: typeof completeUpload}) => {
    completeUpload = onPaths;
    return { uploadFiles: vi.fn(async () => {}) };
  },
}));
vi.mock('../src/voice/usePushToTalk.js', () => ({
  usePushToTalk: () => ({
    state: 'idle', partial: '', start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
  }),
}));

const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
  if (originalVisualViewport) Object.defineProperty(window, 'visualViewport', originalVisualViewport);
  else Reflect.deleteProperty(window, 'visualViewport');
});

function installVisualViewport(): { height: number; width: number; offsetTop: number } {
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  const viewport = { height: 800, width: 390, offsetTop: 0 };
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  return viewport;
}

function conversation(send = vi.fn(async () => {})): AgentConversationController {
  return {
    status: 'ready', error: null, canonicalReady: true,
    descriptor: {
      session: { agentId: 'pi', sessionId: 'focus-session' },
      viewId: 'focus-view', historyVersion: 'focus-history',
      capabilities: { history: true, live: 'poll', send: ['prompt'] },
    },
    items: [], hasMore: false, loadingOlder: false, sending: false, interrupting: false,
    send, interrupt: vi.fn(async () => {}), loadOlder: vi.fn(async () => {}),
    downloadResource: vi.fn(async () => {}), retryOutgoing: vi.fn(async () => false),
  } as AgentConversationController;
}

function PanelControl() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>打开功能</button>
    {open && <div data-conversation-overlay data-testid="panel-backdrop"
      role="dialog" aria-label="功能面板" onClick={() => setOpen(false)} />}
  </>;
}

function pointerDown(target: Element): Event {
  const event = new Event('pointerdown', { bubbles: true, cancelable: true });
  fireEvent(target, event);
  return event;
}

it.each([false,true])('sends only on tablet Command+Enter and preserves native newlines (tablet %s)',async commandEnter=>{
  const send=vi.fn(async()=>{});
  render(<AgentConversationComposer agentId="pi" sessionId="external-keyboard" commandEnter={commandEnter}
    busy={false} conversation={conversation(send)}/>);
  const input=screen.getByRole('textbox');
  fireEvent.change(input,{target:{value:'first\nsecond'}});
  for(const modifiers of [{},{shiftKey:true},{metaKey:true,keyCode:229},{metaKey:true,isComposing:true},{ctrlKey:true}]){
    expect(fireEvent.keyDown(input,{key:'Enter',...modifiers})).toBe(true);
  }
  expect(send).not.toHaveBeenCalled();
  await act(async()=>{expect(fireEvent.keyDown(input,{key:'Enter',metaKey:true})).toBe(!commandEnter);});
  expect(send).toHaveBeenCalledTimes(commandEnter?1:0);
  if(commandEnter)expect(send).toHaveBeenCalledWith('first\nsecond',expect.anything());
});

it('leaves the Enter used to commit IME text in the desktop conversation composer', async () => {
  const send = vi.fn(async () => {});
  render(<AgentConversationComposer agentId="pi" sessionId="ime" desktop busy={false} conversation={conversation(send)} />);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '确认内容' } });
  const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
  await act(async () => { fireEvent(input, imeEnter); });
  expect(imeEnter.defaultPrevented).toBe(false);
  expect(send).not.toHaveBeenCalled();

  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(send.mock.calls).toEqual([['确认内容', expect.objectContaining({ queueHint: false })]]));
});

it.each(['timeline', 'queue'] as const)('hands the draft to the %s once and restores it only on rejection', async (owner) => {
  const model = conversation();
  let reject!: (error: Error) => void;
  model.send = (text, options) => {
    model.localSubmissions = [{ clientRequestId: options!.clientRequestId!, text, owner, status: 'sending', createdAt: Date.now() }];
    return new Promise<void>((_, fail) => { reject = fail; });
  };
  const composer = () => <AgentConversationComposer agentId="pi" sessionId={`handoff-${owner}`}
    desktop busy={owner === 'queue'} conversation={{ ...model }} />;
  const { rerender } = render(composer());
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  input.focus();
  fireEvent.change(input, { target: { value: 'my message' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  rerender(composer());
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
  const submission = model.localSubmissions?.[0];
  if (!submission) throw new Error('Expected a local submission');
  submission.status = 'unknown';
  await act(async () => { reject(new ConversationSendError('timeout', true, 'sendUnknown')); });
  rerender(composer());
  expect(input.value).toBe('');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(model.localSubmissions?.[0]?.clientRequestId).toBe(submission.clientRequestId);
  model.localSubmissions = [];
  await act(async () => { reject(new ConversationSendError('rejected', false, 'sendFailed')); });
  rerender(composer());
  expect(input.value).toBe('my message');
  expect(document.activeElement).toBe(input);
});

it('keeps expired original text editable and checks its original ID on an unchanged retry', async () => {
  const now = Date.now();
  const time = vi.spyOn(Date, 'now').mockReturnValue(now - 24 * 60 * 60 * 1_000);
  const pending = beginConversationDraftSend('pi', 'expired-send', 'unconfirmed original', false, 'past-window');
  time.mockRestore();
  const send = vi.fn(async () => {});
  const retryOutgoing = vi.fn(async () => true);
  const { container } = render(<AgentConversationComposer agentId="pi" sessionId="expired-send"
    busy={false} conversation={{ ...conversation(send), retryOutgoing }} />);
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(input.value).toBe('unconfirmed original');
  expect(input.getAttribute('aria-readonly')).toBe('false');
  fireEvent.click(container.querySelector('.cc-send')!);
  expect(retryOutgoing).toHaveBeenCalledWith(pending.id);
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'new deliberate draft' } });
  fireEvent.click(container.querySelector('.cc-send')!);
  await waitFor(() => expect(send).toHaveBeenCalledWith('new deliberate draft', expect.objectContaining({ retry: false })));
});

it('explains a blocked quick send after expiry without resending either message', () => {
  const pending = beginConversationDraftSend('pi', 'expired-quick', 'unconfirmed', false);
  expireConversationDraftSend('pi', 'expired-quick', pending.id);
  const model = conversation();
  render(<AgentConversationComposer agentId="pi" sessionId="expired-quick" busy={false} conversation={model}
    shortcuts={{ command: [], chat: [{ type: 'text', text: 'send now', enter: true },
      { type: 'text', text: 'new draft', enter: false }] }} />);
  expect(screen.getByRole('alert').textContent).toContain(t('chat.sendRetryExpired'));
  const quick = screen.getByRole<HTMLButtonElement>('button', { name: 'send now' });
  expect(quick.disabled).toBe(false);
  fireEvent.click(quick);
  expect(screen.getByRole('alert').textContent).toContain(t('chat.quickSendRetryExpired'));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('unconfirmed');
  expect(model.send).not.toHaveBeenCalled();
  expect(model.retryOutgoing).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'new draft' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('new draft');
});

it('shows the pending shortcut separately from the draft before retrying it', async () => {
  saveConversationDraft('pi', 'pending-shortcut', 'my independent draft');
  const pending = beginConversationDraftSend('pi', 'pending-shortcut', 'pending shortcut', true, 'held-window');
  const send = vi.fn(async () => {});
  const { container } = render(<AgentConversationComposer agentId="pi" sessionId="pending-shortcut"
    busy={false} conversation={conversation(send)} />);
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(input.value).toBe('my independent draft');
  expect(screen.getByRole('alert').textContent).toContain('pending shortcut');
  fireEvent.click(container.querySelector('.cc-send')!);
  await waitFor(() => expect(send).toHaveBeenCalledWith('pending shortcut', expect.objectContaining({
    clientRequestId: pending.id, retry: true,
  })));
  expect(input.value).toBe('my independent draft');
});

describe('AgentConversationComposer mobile focus ownership', () => {
  it('puts schedules first for any sendable Agent and hides them without send capability', () => {
    const supported = conversation();
    const { container, rerender } = render(<AgentConversationComposer agentId="new-agent" sessionId="session"
      tmuxSession="work" paneId="%1" scheduledRun={{ agentId: 'new-agent', paneId: '%1', runId: 'run', sessionId: 'session' }} busy={false} conversation={supported} />);
    expect(container.querySelector('.cc-quick button')).toBe(screen.getByRole('button', {name: t('scheduled.title')}));
    const unsupported = { ...supported, descriptor: { ...supported.descriptor!, capabilities: { history: true as const, live: 'poll' as const } } };
    rerender(<AgentConversationComposer agentId="new-agent" sessionId="session" tmuxSession="work" paneId="%1" busy={false} conversation={unsupported} />);
    expect(screen.queryByRole('button', { name: t('scheduled.title') })).toBeNull();
  });

  it('releases stale textarea focus when the iOS keyboard is already closed', () => {
    installVisualViewport();
    const { container } = render(<AgentConversationComposer agentId="pi"
      sessionId="closed-keyboard" busy={false} conversation={conversation()}
      actionContent={<PanelControl />} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.focus(); // iOS can leave this focus behind after dismissing the real keyboard.
    const blur = vi.spyOn(input, 'blur');

    const open = screen.getByRole('button', { name: '打开功能' });
    const openPointer = pointerDown(open);
    fireEvent.click(open);

    expect(openPointer.defaultPrevented).toBe(false);
    expect(blur).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(input);
    const backdrop = container.querySelector('[data-testid="panel-backdrop"]')!;
    const closePointer = pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(closePointer.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(input);
    expect(screen.queryByRole('dialog', { name: '功能面板' })).toBeNull();
  });

  it.each(['mouse','touch'])('preserves the focused composer and normal %s send while the soft keyboard is physically up', async pointerType => {
    const viewport = installVisualViewport();
    const send = vi.fn(async () => {});
    const { container } = render(<AgentConversationComposer agentId="pi"
      sessionId="open-keyboard" busy={false} conversation={conversation(send)} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '继续' } });
    input.focus();
    const blur = vi.spyOn(input, 'blur');
    viewport.height = 430;

    const sendButton = container.querySelector('button.cc-send')!;
    const sendPointer = Object.assign(new Event('pointerdown',{bubbles:true,cancelable:true}),{pointerType});
    fireEvent(sendButton,sendPointer);
    expect(sendPointer.defaultPrevented).toBe(pointerType !== 'touch');
    if (pointerType === 'touch') expect(fireEvent.mouseDown(sendButton)).toBe(false);
    fireEvent.click(sendButton);

    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    await waitFor(() => expect(send).toHaveBeenCalledWith('继续', expect.objectContaining({ queueHint: false })));
    expect(send).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);
  });

  it('ignores a click that started on the editor and drifted onto Send', async () => {
    const send = vi.fn(async () => {});
    const { container } = render(<AgentConversationComposer agentId="example"
      sessionId="drift" busy={false} conversation={conversation(send)} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input,{target:{value:'keep this'}});
    const button = container.querySelector('button.cc-send')!;
    fireEvent(input,Object.assign(new Event('pointerdown',{bubbles:true}),{pointerType:'touch'}));
    fireEvent.click(button,{detail:1});
    expect(send).not.toHaveBeenCalled();
    fireEvent(button,Object.assign(new Event('pointerdown',{bubbles:true}),{pointerType:'touch'}));
    fireEvent.click(button,{detail:1});
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
  });

  it.each([false,true])('keeps portal controls independent and protects mobile backdrop focus (desktop %s)', desktop => {
    const viewport = installVisualViewport();
    render(<AgentConversationComposer agentId="example" sessionId="portal" busy={false} desktop={desktop}
      conversation={conversation()} actionContent={createPortal(<>
        <div data-testid="backdrop" />
        <button>OK</button>
        <textarea aria-label="Edit" />
      </>,document.body)} />);
    viewport.height = 430;
    const touch = () => Object.assign(new Event('pointerdown',{bubbles:true,cancelable:true}),{pointerType:'touch'});
    for (const control of [screen.getByRole('button',{name:'OK'}),screen.getByRole('textbox',{name:'Edit'})]) {
      expect(fireEvent(control,touch())).toBe(true);
      expect(fireEvent.mouseDown(control)).toBe(true);
    }
    const backdrop = screen.getByTestId('backdrop');
    expect(pointerDown(backdrop).defaultPrevented).toBe(!desktop);
    expect(fireEvent(backdrop,touch())).toBe(true);
    expect(fireEvent.mouseDown(backdrop)).toBe(desktop);
  });

  it('does not reopen the composer after a conversation hydration repaint', async () => {
    const viewport = installVisualViewport();
    const model = conversation();
    const view = render(<AgentConversationComposer agentId="pi"
      sessionId="hydrating-focus" busy={false} conversation={model} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.focus();
    const focus = vi.spyOn(input, 'focus');
    viewport.height = 430;
    input.blur(); // simulate a browser repaint that transiently moves focus away

    view.rerender(<AgentConversationComposer agentId="pi"
      sessionId="hydrating-focus" busy={false}
      conversation={{ ...model, items: [{ key: 'loaded', type: 'text', role: 'assistant', content: 'loaded' }] } as unknown as AgentConversationController} />);
    await waitFor(() => expect(focus).not.toHaveBeenCalled());
    expect(document.activeElement).not.toBe(input);
  });
});

it('keeps interrupt failures inside the confirmation and supports retry', async () => {
  const chat = conversation();
  Object.assign(chat.descriptor!.capabilities, {interrupt:true});
  vi.mocked(chat.interrupt).mockRejectedValueOnce(new Error('stop failed'));
  render(<AgentConversationComposer agentId="pi" sessionId="stop" desktop busy activity="working" conversation={chat} />);
  fireEvent.click(screen.getByRole('button',{name:'停止'}));
  const button = screen.getByRole('alertdialog').querySelector('button.danger')!;
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole('alertdialog').textContent).toContain('stop failed'));
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(chat.interrupt).toHaveBeenCalledTimes(2);
});

it('does not focus an old desktop composer on asynchronous attachment completion', async () => {
  render(<><AgentConversationComposer agentId="pi" sessionId="upload-owner" desktop busy={false}
    conversation={conversation()}/><input aria-label="other pane"/></>);
  const other = screen.getByLabelText('other pane');
  other.focus();
  act(() => completeUpload(['/tmp/example.png']));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(screen.getByDisplayValue('/tmp/example.png')).toBeTruthy();
  expect(document.activeElement).toBe(other);
});
