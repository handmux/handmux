import {afterEach, beforeEach,describe,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {BottomDockHandle} from '../../components/BottomDock.js';
import {usePaneTools} from './PaneTools.js';
import {PaneToolHosts} from './PaneToolHosts.js';
import type {ComponentProps} from 'react';
import {DesktopDraft} from './DesktopDraft.js';
import {sendText} from '../../api.js';

vi.mock('../../api.js',async original => ({
  ...await original<typeof import('../../api.js')>(),sendText:vi.fn(async () => ({ok:true})),
}));

beforeEach(() => {localStorage.clear();vi.clearAllMocks();});
afterEach(cleanup);
function Pane(props:ComponentProps<typeof DesktopDraft>) {
  const tools=usePaneTools({id:props.pane,label:'tools',chat:false,canChange:false,change:vi.fn()});
  return <PaneToolHosts.Provider value={tools.hosts}>
    {tools.toolbar}
    <DesktopDraft {...props}/>
  </PaneToolHosts.Provider>;
}

function setup() {
  const dockRef:{current:BottomDockHandle|null} = {current:null};
  const props = {dockRef,scope:'window',desktopUnified:true,onSent:vi.fn(),onInputError:vi.fn(),onText:vi.fn(),onKey:vi.fn(),onReturnToTerminal:vi.fn()};
  const renderPane = (allowed:boolean) => <Pane pane="a" access={{key:'a',allowed}} {...props}/>;
  const view = render(renderPane(true));
  const editor = () => view.container.querySelector<HTMLTextAreaElement>('textarea.input-text')!;
  const open = () => fireEvent.click(view.container.querySelector('.pane-draft-trigger')!);
  const type = (value:string) => fireEvent.change(editor(),{target:{value}});
  const send = () => act(async () => { fireEvent.keyDown(editor(),{key:'Enter'}); });
  const visible = () => !view.container.querySelector<HTMLElement>('.pane-draft-area')!.hidden;
  return {open,type,editor,send,visible,view,props,revoke:()=>view.rerender(renderPane(false))};
}
describe('desktop terminal editor',() => {
  it('toggles the same editor from its toolbar without discarding text', () => {
    const {view,open,type,editor,visible}=setup();
    const button=view.container.querySelector('.pane-tools .pane-draft-trigger')!;
    open();type('saved');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(visible()).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    open();
    expect(editor().value).toBe('saved');
  });
  it('retains separate drafts across blur, Escape, and restoring one pane',async () => {
    const {open,type,editor,send,visible,view,props}=setup();
    expect(visible()).toBe(false);
    open();type('A');
    const b = render(<Pane {...props} pane="b" dockRef={{current:null}}/>);
    fireEvent.click(b.container.querySelector('.pane-draft-trigger')!);
    const second=b.container.querySelector<HTMLTextAreaElement>('textarea.input-text')!;
    fireEvent.change(second,{target:{value:'B'}});
    expect(visible()).toBe(true);
    expect(document.activeElement).toBe(second);
    expect(view.container.querySelector('.pane-target-map')).toBeNull();
    fireEvent.click(view.container.querySelector('.pane-draft-head button')!);
    expect(visible()).toBe(false);
    open();
    expect(editor().value).toBe('A');
    fireEvent.keyDown(editor(),{key:'Escape'});
    expect(visible()).toBe(false);
    open();await send();
    expect(sendText).toHaveBeenCalledWith('a','A',true);
    expect(visible()).toBe(false);
    expect(second.value).toBe('B');
    expect(b.container.querySelector<HTMLElement>('.pane-draft-area')!.hidden).toBe(false);
  });
  it('retains the original draft on failure and retries only while writable',async () => {
    const {open,type,editor,send,visible,props,revoke,view}=setup();
    open();type('A');
    vi.mocked(sendText).mockRejectedValueOnce(new Error('offline'));
    await send();
    expect(props.onInputError).toHaveBeenCalledWith(expect.any(Error));
    expect(visible()).toBe(true);
    expect(editor().value).toBe('A');
    revoke();
    expect(view.container.querySelector('.pane-draft-unavailable')).not.toBeNull();
    await send();
    expect(sendText).toHaveBeenCalledOnce();
    expect(editor().value).toBe('A');
  });
  it('keeps the sending editor locked without stealing focus on completion',async () => {
    const {open,type,editor,view,visible,props}=setup();
    open();type('once');
    let done!:()=>void;
    vi.mocked(sendText).mockImplementationOnce(()=>new Promise(resolve=>{done=()=>resolve({ok:true});}));
    fireEvent.keyDown(editor(),{key:'Enter'});
    expect(view.container.querySelector<HTMLButtonElement>('.pane-draft-head button')!.disabled).toBe(true);
    fireEvent.keyDown(editor(),{key:'Escape'});
    expect(visible()).toBe(true);
    expect(editor().value).toBe('once');
    await act(async()=>done());
    expect(visible()).toBe(false);
    expect(props.onReturnToTerminal).not.toHaveBeenCalled();
    open();
    expect(editor().value).toBe('');
    expect(sendText).toHaveBeenCalledOnce();
  });
  it('opens on an idea insert and hides the trigger after access is revoked',() => {
    const {editor,visible,props,revoke,view}=setup();
    act(() => { expect(props.dockRef.current?.insert?.('idea')).toBe(true); });
    expect(visible()).toBe(true);
    expect(editor().value).toBe('idea');
    revoke();
    fireEvent.click(view.container.querySelector('.pane-draft-head button')!);
    expect(view.container.querySelector('.pane-draft-trigger')).toBeNull();
    expect(props.dockRef.current?.insert?.('another')).toBe(false);
  });
});
