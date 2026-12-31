import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createRef, type ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import AgentConversationComposer, { type AgentConversationComposerHandle } from '../src/components/AgentConversationComposer.js';
import BottomDock, { type BottomDockHandle } from '../src/components/BottomDock.js';
import type { TerminalHandle } from '../src/components/Terminal.js';
import type { AgentConversationController } from '../src/hooks/useAgentConversation.js';
import { useOverlayActivity } from '../src/hooks/useOverlayActivity.js';
import { useWorkspaceInput } from '../src/interaction/useWorkspaceInput.js';
import { ShareDestination } from '../src/features/files/ShareDestination.js';
import { getIdeas } from '../src/storage.js';
import { takeShare } from '../src/shareIntake.js';

vi.mock('../src/shareIntake.js', () => ({clearShareFlag:vi.fn(), takeShare:vi.fn()}));
let finish: () => void;
vi.mock('../src/hooks/useUpload.js', () => ({
  useUpload: ({onPaths}:{onPaths(paths:string[]):void}) => ({
    uploadFiles: () => new Promise<void>(resolve => { finish = () => { onPaths(['/upload/report.txt']); resolve(); }; }),
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(takeShare).mockReset();
  localStorage.clear();
  history.replaceState(null,'','/');
});
function setup(handles?: Pick<ComponentProps<typeof ShareDestination>['handles'], 'dockRef' | 'agentComposerRef'>) {
  history.replaceState(null,'','/?share=abc');
  const insert = vi.fn(() => true);
  const close = vi.fn();
  const props = {
    current:{session:{name:'test',id:'1'},window:{name:'work',id:'@1'},panes:[{id:'%1'}],paneId:'%1'},
    handles:{agentComposerRef:{current:{insert}},dockRef:{current:null}},
    ideas:{ideaSession:'test',ideaWin:'work',setIdeaCount:vi.fn(),setIdeaOpen:close},
    directory:{pending:false,minimize:null,resume:null,open:vi.fn()},openDrawer:vi.fn(),onAuthFail:vi.fn(),
  };
  render(<ShareDestination {...({ ...props, handles:handles ?? props.handles } as unknown as ComponentProps<typeof ShareDestination>)} />);
  return {props,close,insert};
}

it.each(['terminal','mobile','conversation'])('keeps the next share focused when inserting into the %s', async mode => {
  if (mode === 'mobile') vi.stubGlobal('visualViewport',Object.assign(new EventTarget(),{
    width:window.innerWidth, height:window.innerHeight-300,
  }));
  const handles = {dockRef:createRef<BottomDockHandle>(), agentComposerRef:createRef<AgentConversationComposerHandle>()};
  const conversation = {descriptor:{capabilities:{send:['prompt']}}, send:vi.fn()} as unknown as AgentConversationController;
  const {container} = render(mode !== 'conversation'
    ? <BottomDock pane="%1" desktopUnified={mode === 'terminal'} onKey={vi.fn()} onText={vi.fn()} ref={handles.dockRef} />
    : <AgentConversationComposer agentId="example" sessionId="shares" busy={false} desktop
        conversation={conversation} ref={handles.agentComposerRef} />);
  const field = container.querySelector('textarea')!;
  fireEvent.change(field,{target:{value:'(old)'}});
  field.setSelectionRange(1,4);
  const setSelection = vi.spyOn(field,'setSelectionRange');
  const focus = vi.spyOn(field,'focus');
  let receive!: (launch:{targetURL:string})=>void;
  vi.stubGlobal('launchQueue',{setConsumer: (fn:typeof receive) => { receive = fn; }});
  vi.mocked(takeShare).mockResolvedValueOnce([{text:'a\r\nb\rc'},{name:'report.txt',file:new File(['a'],'report.txt')}])
    .mockResolvedValueOnce([{text:'last'}]);
  setup(handles);
  const frame = () => act(async () => { await new Promise(requestAnimationFrame); });
  fireEvent.click(await screen.findByText('填入输入框'));
  await frame();
  expect(field.value).toBe('(a\nb\nc)');
  if (mode === 'mobile') expect(container.querySelector('.dock-page.chat.on')).toBeTruthy();
  expect(focus).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  expect(setSelection).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('上传并填入输入框'));
  await act(async () => { receive({targetURL:'/?share=late'}); });
  await act(async () => finish());
  await frame();
  expect(focus).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  expect(setSelection).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('填入输入框'));
  await frame();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe('(a\nb\nc/upload/report.txtlast)');
  expect(field.selectionStart).toBe(field.value.length-1);
});

it.each(['insert','cancel'])('restores the desktop terminal only if sharing did not focus a draft (%s)', async action => {
  const dockRef = createRef<BottomDockHandle>();
  const {container} = render(<BottomDock pane="%1" desktopUnified onKey={vi.fn()} onText={vi.fn()} ref={dockRef} />);
  const field = container.querySelector('textarea')!;
  const focusInput = vi.fn();
  const termRef = {current:{focusInput} as unknown as TerminalHandle};
  const {result} = renderHook(() => useWorkspaceInput({
    device:'desktop',lens:'terminal',paneId:'%1',overlayOpen:useOverlayActivity(),previewingSidebar:false,termRef,dockRef,
  }));
  act(() => result.current.setTerminalFocused(true));
  vi.mocked(takeShare).mockResolvedValueOnce([{text:'shared'}]);
  setup({dockRef,agentComposerRef:{current:null}});
  fireEvent.click(await screen.findByText(action === 'insert' ? '填入输入框' : '取消'));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(focusInput).toHaveBeenCalledTimes(action === 'insert' ? 0 : 1);
  expect(document.activeElement === field).toBe(action === 'insert');
});

it('only inserts after a choice and closes a stale open ideas panel after saving the next item', async () => {
  vi.mocked(takeShare).mockResolvedValueOnce([{text:'message'},{text:'idea'}]);
  const {insert,close} = setup();
  await screen.findByText('message');
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('填入输入框'));
  expect(insert).toHaveBeenCalledWith('message');
  fireEvent.click(screen.getByText('保存为想法'));
  expect(close).toHaveBeenCalledWith(false);
  expect(getIdeas('test','work')[0]?.text).toBe('idea');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('retains a received file path if the same pane changed conversations during upload', async () => {
  vi.mocked(takeShare).mockResolvedValueOnce([{name:'report.txt',file:new File(['a'],'report.txt')}]);
  const {props,insert} = setup();
  fireEvent.click(await screen.findByText('上传并填入输入框'));
  const replacement = vi.fn(() => true);
  props.handles.agentComposerRef.current = {insert:replacement};
  await act(async () => finish());
  expect(insert).not.toHaveBeenCalled();
  expect(replacement).not.toHaveBeenCalled();
  expect(screen.getByText('/upload/report.txt')).toBeTruthy();
  fireEvent.click(screen.getByText('上传并填入输入框'));
  expect(replacement).toHaveBeenCalledWith('/upload/report.txt');
});
