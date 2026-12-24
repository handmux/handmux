import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import AgentConversationComposer from '../src/components/AgentConversationComposer.js';
import type { AgentConversationComposerHandle } from '../src/components/AgentConversationComposer.js';
import type { AgentConversationController } from '../src/hooks/useAgentConversation.js';
import { beginConversationDraftSend, getConversationDraft, getConversationDraftEntry, saveConversationDraft, settleConversationDraftSend } from '../src/conversationDraftStore.js';
const voice = vi.hoisted(() => ({ state: 'idle', partial: '', level: 0, error: null,
  start: vi.fn(), stop: vi.fn(), onText: (_text: string) => {} }));
vi.mock('../src/voice/usePushToTalk.js', () => ({
  usePushToTalk: ({ onText }: { onText: (text: string) => void }) => { voice.onText = onText; return voice; },
}));
vi.mock('../src/hooks/useUpload.js', () => ({ useUpload: () => ({ uploadFiles: vi.fn() }) }));
afterEach(() => { cleanup(); voice.state = 'idle'; voice.partial = ''; vi.clearAllMocks(); });
const pending = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes,no) => { resolve = yes; reject=no; });
  return { promise, resolve,reject };
};
function model(): AgentConversationController {
  return { status: 'ready', descriptor: { capabilities: { history: true, send: ['prompt'] } },
    sending: false, send: vi.fn(async () => {}) } as unknown as AgentConversationController;
}
function tapMic(container: HTMLElement) {
  const mic = container.querySelector('.input-mic')!;
  fireEvent.pointerDown(mic); fireEvent.pointerUp(mic);
}
describe('retained conversation editor ownership', () => {
  it('restores a confirmed reverted draft when the same displayed pane is temporarily offline', () => {
    const run = { agentId: 'new-agent', sessionId: 'offline-reverted-draft', runId: 'revert-run', paneId: '%5' };
    const conversation = model();
    const composer = createRef<AgentConversationComposerHandle>();
    render(<AgentConversationComposer busy={false} agentId={run.agentId} sessionId={run.sessionId}
      ref={composer} conversation={conversation} paneId={run.paneId} deliveryPaused />);
    act(() => { expect(composer.current?.restoreRevertedPrompt(run, 'original prompt')).toBe(true); });
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('original prompt');
    expect(conversation.send).not.toHaveBeenCalled();
    act(() => saveConversationDraft(run.agentId, run.sessionId, ''));
  });

  it('overwrites the matching composer draft with a reverted prompt without focusing or sending', () => {
    const conversation = model();
    const run = { agentId: 'new-agent', sessionId: 'reverted-draft', runId: 'revert-run', paneId: '%5' };
    const composer = createRef<AgentConversationComposerHandle>();
    const { container } = render(<AgentConversationComposer busy={false} agentId={run.agentId} sessionId={run.sessionId}
      ref={composer} conversation={conversation} scheduledRun={run} micAvailable />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'existing draft' } });
    expect(composer.current?.restoreRevertedPrompt({ ...run, runId: 'stale' }, 'stale prompt')).toBe(false);
    expect(input.value).toBe('existing draft');
    expect(getConversationDraft(run.agentId, run.sessionId)).toBe('existing draft');
    tapMic(container);
    const lateVoiceResult = voice.onText;
    act(() => { expect(composer.current?.restoreRevertedPrompt(run, 'original prompt')).toBe(true); });
    act(() => { lateVoiceResult('late dictation'); });
    expect(input.value).toBe('original prompt');
    expect(getConversationDraft(run.agentId, run.sessionId)).toBe('original prompt');
    expect(localStorage.getItem('tw_agent_conversation_drafts_v1')).toContain('original prompt');
    expect(document.activeElement).not.toBe(input);
    expect(conversation.send).not.toHaveBeenCalled();
    act(() => saveConversationDraft(run.agentId, run.sessionId, ''));
  });
  it.each(['roundtrip','permission','remount'].flatMap(boundary=>
    ['handled','unhandled','rejected'].map(result=>({boundary,result}))))(
    'never persists an expired $result slash after $boundary',async({boundary,result})=>{
      const old=pending<boolean>(),conversation=model(),composer=createRef<AgentConversationComposerHandle>();
      const props={agentId:'new-agent',sessionId:`expired-slash-${boundary}-${result}`,busy:false,conversation,ref:composer,
        attachmentAccess:{key:'access-A',allowed:true},onSlashCommand:()=>old.promise};
      let view=render(<AgentConversationComposer {...props}/>);
      let input=screen.getByRole('textbox') as HTMLTextAreaElement;
      fireEvent.change(input,{target:{value:'/old command'}});fireEvent.click(view.container.querySelector('.cc-send')!);
      if(result!=='rejected')act(()=>composer.current!.fill('old deferred'));
      if(boundary==='remount'){
        view.unmount();view=render(<AgentConversationComposer {...props}/>);input=screen.getByRole('textbox') as HTMLTextAreaElement;
      }else{
        view.rerender(<AgentConversationComposer {...props} {...(boundary==='roundtrip'
          ?{sessionId:`${props.sessionId}-B`}:{attachmentAccess:{key:'access-A',allowed:false}})}/>);
        view.rerender(<AgentConversationComposer {...props}/>);
      }
      fireEvent.change(input,{target:{value:'current draft'}});
      const currentInput=input;
      await act(async()=>{
        if(result==='rejected')old.reject(new Error('old slash failure'));else old.resolve(result==='handled');
        await old.promise.catch(()=>{});
      });
      expect(conversation.send).not.toHaveBeenCalled();
      expect(getConversationDraft(props.agentId,props.sessionId)).toBe('current draft');
      expect(screen.getByRole('textbox')).toBe(currentInput);expect(input.value).toBe('current draft');
      expect(input.getAttribute('aria-readonly')).not.toBe('true');
      expect(screen.queryByRole('alert')).toBeNull();view.unmount();
  });

  it('isolates pending pane edits and merges them into the confirmed session without moving focus', () => {
    const agentId = 'new-agent';
    const old = beginConversationDraftSend(agentId, 'previous', 'previous request', false);
    saveConversationDraft(agentId, 'confirmed', 'existing typed more');
    const composer = createRef<AgentConversationComposerHandle>();
    const props = { agentId, sessionId: 'previous', busy: false, conversation: model(), ref: composer };
    const view = render(<AgentConversationComposer {...props} submissionScope="previous" />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    input.focus();
    view.rerender(<AgentConversationComposer {...props} pendingTarget deliveryPaused submissionScope="next"
      conversation={{ ...props.conversation, sending: true }}
      shortcuts={{ command: [], chat: [{ type: 'text', text: 'fill', enter: false }] }} />);
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-readonly')).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fill' }));
    expect(input.value).toBe('fill');
    fireEvent.change(input, { target: { value: 'typed' } });
    act(() => composer.current!.fill('more'));
    expect(input.value).toBe('typed more');
    fireEvent.click(view.container.querySelector('.cc-send')!);
    expect(props.conversation.send).not.toHaveBeenCalled();
    expect(getConversationDraftEntry(agentId, 'previous')).toEqual({ text: 'previous request', pending: old });
    act(() => settleConversationDraftSend(agentId, 'previous', old.id, true));
    expect(input.value).toBe('typed more');
    view.rerender(<AgentConversationComposer {...props} sessionId="confirmed" submissionScope="next" />);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('existing typed more\ntyped more');
    expect(getConversationDraft(agentId, 'confirmed')).toBe(input.value);
  });

  it('defers local text behind a pending send for the confirmed pane only', () => {
    const agentId = 'new-agent';
    const pending = beginConversationDraftSend(agentId, 'destination', 'in flight', false);
    const props = { agentId, sessionId: 'source', busy: false, conversation: model() };
    const view = render(<AgentConversationComposer {...props} pendingTarget submissionScope="skipped" />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(input, { target: { value: 'skipped pane' } });
    view.rerender(<AgentConversationComposer {...props} pendingTarget submissionScope="destination" />);
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'destination draft' } });
    expect(getConversationDraft(agentId, 'source')).toBe('');
    view.rerender(<AgentConversationComposer {...props} sessionId="destination" submissionScope="destination" />);
    expect(input.value).toBe('in flight');
    act(() => settleConversationDraftSend(agentId, 'destination', pending.id, true));
    expect(input.value).toBe('destination draft');
  });

  it('keeps composition across confirmation but never merges a skipped pane into another scope', () => {
    const props = { agentId: 'new-agent', sessionId: 'ime-source', busy: false, conversation: model() };
    const view = render(<AgentConversationComposer {...props} pendingTarget submissionScope="skip" />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(input, { target: { value: 'skipped' } });
    view.rerender(<AgentConversationComposer {...props} sessionId="ime-destination" submissionScope="confirmed" />);
    expect(input.value).toBe('');
    view.rerender(<AgentConversationComposer {...props} pendingTarget submissionScope="next" />);
    fireEvent.compositionStart(input);
    view.rerender(<AgentConversationComposer {...props} sessionId="ime-next" submissionScope="next" />);
    fireEvent.change(input, { target: { value: '下一页' } });
    fireEvent.compositionEnd(input, { data: '下一页' });
    expect(getConversationDraft(props.agentId, 'ime-next')).toBe('下一页');
  });

  it('keeps dictation in the same displayed conversation through delivery and attachment outages', () => {
    const props = { agentId: 'new-agent', sessionId: 'voice-outage', busy: false, micAvailable: true,
      submissionScope: 'display', attachmentAccess: { key: 'run', allowed: true }, conversation: model() };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(input, { target: { value: '正文' } });
    tapMic(view.container);
    const final = voice.onText;
    voice.state = 'recording';
    voice.partial = '片段';
    view.rerender(<AgentConversationComposer {...props} deliveryPaused attachmentAccess={{ key: 'offline', allowed: false }} />);
    expect(input.value).toBe('正文片段');
    view.rerender(<AgentConversationComposer {...props} />);
    act(() => final('最终结果'));
    expect(input.value).toBe('正文最终结果');
    expect(getConversationDraft(props.agentId, props.sessionId)).toBe(input.value);
    expect(props.conversation.send).not.toHaveBeenCalled();
  });

  it('keeps manual edits over late partial and final results while dictation finishes offline', () => {
    const props = { agentId: 'new-agent', sessionId: 'voice-manual', busy: false, micAvailable: true,
      submissionScope: 'display', attachmentAccess: { key: 'run', allowed: true }, conversation: model() };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    tapMic(view.container);
    const final = voice.onText;
    voice.state = 'recording';
    voice.partial = '语音';
    view.rerender(<AgentConversationComposer {...props} />);
    voice.state = 'finalizing';
    voice.partial = '语音片段';
    view.rerender(<AgentConversationComposer {...props} deliveryPaused attachmentAccess={{ key: 'offline', allowed: false }} />);
    expect(input.value).toBe('语音片段');
    fireEvent.change(input, { target: { value: '手动修订' } });
    voice.partial = '迟到的片段';
    view.rerender(<AgentConversationComposer {...props} />);
    expect(input.value).toBe('手动修订');
    act(() => final('迟到的结果'));
    expect(input.value).toBe('手动修订');
    expect(getConversationDraft(props.agentId, props.sessionId)).toBe('手动修订');
  });

  it('retains composition and focus through hydration within the displayed conversation', () => {
    const props = { agentId: 'new-agent', sessionId: 'ime-outage', busy: false, submissionScope: 'display', conversation: model() };
    const view = render(<AgentConversationComposer {...props} deliveryPaused attachmentAccess={{ key: 'offline', allowed: false }} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    input.focus();
    fireEvent.compositionStart(input);
    view.rerender(<AgentConversationComposer {...props} attachmentAccess={{ key: 'run', allowed: true }} />);
    fireEvent.change(input, { target: { value: '中文' } });
    fireEvent.compositionEnd(input, { data: '中文' });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('中文');
    expect(getConversationDraft(props.agentId, props.sessionId)).toBe('中文');
  });

  it('rejects late voice and composition after switching away and back to the same display', () => {
    const props = { agentId: 'new-agent', sessionId: 'display-return', busy: false, micAvailable: true,
      submissionScope: 'display', conversation: model() };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    tapMic(view.container);
    const final = voice.onText;
    fireEvent.compositionStart(input);
    view.rerender(<AgentConversationComposer {...props} submissionScope="other" />);
    view.rerender(<AgentConversationComposer {...props} />);
    act(() => final('旧语音'));
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '旧输入' } });
    fireEvent.compositionEnd(input, { data: '旧输入' });
    expect(input.value).toBe('');
    expect(getConversationDraft(props.agentId, props.sessionId)).toBe('');
  });

  it.each(['switch', 'roundtrip', 'permission'] as const)('rejects old voice partial/final after %s without replacing the textarea', (boundary) => {
    const conversation = model();
    const props = { agentId: 'new-agent', sessionId: `voice-${boundary}-A`, busy: false, micAvailable: true, conversation };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'A draft' } }); tapMic(view.container);
    const oldFinal = voice.onText;
    voice.state = 'recording'; voice.partial = 'old partial';
    const other = boundary === 'permission' ? { ...props, deliveryPaused: true }
      : { ...props, sessionId: `voice-${boundary}-B` };
    view.rerender(<AgentConversationComposer {...other} />);
    if (boundary !== 'switch') view.rerender(<AgentConversationComposer {...props} />);
    fireEvent.change(input, { target: { value: 'current draft' } }); voice.partial = 'late partial';
    view.rerender(<AgentConversationComposer {...(boundary === 'switch' ? other : props)} />);
    expect(input.value).toBe('current draft');
    act(() => { oldFinal('old final'); voice.onText('late final'); });
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('current draft');
    expect(getConversationDraft(props.agentId, boundary === 'switch' ? other.sessionId : props.sessionId)).toBe('current draft');
  });
  it('keeps an old final callback from borrowing a new recording anchor', () => {
    const props = { agentId: 'new-agent', sessionId: 'voice-callback-A', busy: false, micAvailable: true, conversation: model() };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    tapMic(view.container); const oldFinal = voice.onText;
    view.rerender(<AgentConversationComposer {...props} sessionId="voice-callback-B" />);
    fireEvent.change(input, { target: { value: 'B draft' } }); tapMic(view.container);
    act(() => oldFinal('old A result'));
    expect(input.value).toBe('B draft');
    expect(getConversationDraft('new-agent', 'voice-callback-A')).toBe('');
    act(() => voice.onText('new B result'));
    expect(input.value).toBe('B draftnew B result');
  });
  it.each([true, false])('keeps old slash result %s away from B input and deferred edits', async (handled) => {
    const first = pending<boolean>(); const second = pending<boolean>(); const conversation = model();
    const composer = createRef<AgentConversationComposerHandle>();
    const props = { agentId: 'new-agent', sessionId: `slash-${handled}-A`, busy: false, conversation, ref: composer,
      onSlashCommand: () => first.promise };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '/old' } }); fireEvent.click(view.container.querySelector('.cc-send')!);
    view.rerender(<AgentConversationComposer {...props} sessionId={`slash-${handled}-B`} onSlashCommand={() => second.promise} />);
    fireEvent.change(input, { target: { value: '/current' } }); fireEvent.click(view.container.querySelector('.cc-send')!);
    act(() => composer.current?.fill('B deferred'));
    await act(async () => { first.resolve(handled); await first.promise; });
    expect(input.value).toBe('/current'); expect(input.getAttribute('aria-readonly')).toBe('true');
    expect(conversation.send).not.toHaveBeenCalled();
    await act(async () => { second.resolve(true); await second.promise; });
    expect(input.value).toBe('B deferred');
    expect(getConversationDraft('new-agent', `slash-${handled}-B`)).toBe('B deferred');
  });
  it.each(['roundtrip', 'permission'])('does not unlock the current edit owner after %s when an old slash finishes', async (boundary) => {
    const old = pending<boolean>(); const current = pending<boolean>();
    const props = { agentId: 'new-agent', sessionId: `slash-${boundary}-new-owner-A`, busy: false, conversation: model() };
    const view = render(<AgentConversationComposer {...props} onSlashCommand={() => old.promise} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '/old' } }); fireEvent.click(view.container.querySelector('.cc-send')!);
    view.rerender(<AgentConversationComposer {...props} {...(boundary === 'permission'
      ? { deliveryPaused: true } : { sessionId: 'slash-roundtrip-B' })} />);
    view.rerender(<AgentConversationComposer {...props} onSlashCommand={() => current.promise} />);
    fireEvent.change(input, { target: { value: '/current' } }); fireEvent.click(view.container.querySelector('.cc-send')!);
    await act(async () => { old.resolve(true); await old.promise; });
    expect(input.value).toBe('/current'); expect(input.getAttribute('aria-readonly')).toBe('true');
    await act(async () => { current.resolve(true); await current.promise; });
  });
  it('drops a slash false continuation and voice final after unmount', async () => {
    const slash = pending<boolean>(); const conversation = model();
    const props = { agentId: 'new-agent', sessionId: 'unmounted-owner', busy: false, micAvailable: true, conversation };
    const view = render(<AgentConversationComposer {...props} onSlashCommand={() => slash.promise} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    tapMic(view.container); const final = voice.onText;
    fireEvent.change(input, { target: { value: '/old' } }); fireEvent.click(view.container.querySelector('.cc-send')!);
    view.unmount(); saveConversationDraft('new-agent', props.sessionId, 'new mount draft');
    await act(async () => { final('late voice'); slash.resolve(false); await slash.promise; });
    expect(conversation.send).not.toHaveBeenCalled();
    expect(getConversationDraft('new-agent', props.sessionId)).toBe('new mount draft');
  });
  it('rejects composition updates that began in a previous editor owner', () => {
    const props = { agentId: 'new-agent', sessionId: 'ime-owner-A', busy: false, conversation: model() };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.compositionStart(input);
    view.rerender(<AgentConversationComposer {...props} sessionId="ime-owner-B" />);
    fireEvent.change(input, { target: { value: 'old composition' } }); fireEvent.compositionEnd(input, { data: 'old composition' });
    expect(input.value).toBe(''); expect(getConversationDraft('new-agent', 'ime-owner-B')).toBe('');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'B edit' } });
    fireEvent.compositionEnd(input, { data: 'B edit' });
    expect(input.value).toBe('B edit');
  });
});

it('inserts an idea into only the original selection and rejects a stale editor', () => {
  const conversation = model();
  const composer = createRef<AgentConversationComposerHandle>();
  const field = (id: string) => <AgentConversationComposer busy={false} agentId="other" sessionId={id}
    ref={composer} conversation={conversation} paneId="%5" />;
  const view = render(field('idea-a'));
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, {target:{value:'before middle after'}});
  input.setSelectionRange(7,13);
  const original = composer.current!;
  act(() => { expect(original.insert?.('idea')).toBe(true); });
  expect(input.value).toBe('before idea after');
  view.rerender(field('idea-b'));
  expect(original.insert?.('stale')).toBe(false);
  expect(input.value).toBe('');
  expect(conversation.send).not.toHaveBeenCalled();
});
