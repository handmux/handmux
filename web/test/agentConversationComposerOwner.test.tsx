import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import AgentConversationComposer from '../src/components/AgentConversationComposer.js';
import type { AgentConversationComposerHandle } from '../src/components/AgentConversationComposer.js';
import type { AgentConversationController } from '../src/hooks/useAgentConversation.js';
import { getConversationDraft, saveConversationDraft } from '../src/conversationDraftStore.js';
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
