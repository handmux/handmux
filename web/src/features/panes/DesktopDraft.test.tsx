import {afterEach, beforeEach,describe,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import type {BottomDockHandle} from '../../components/BottomDock.js';
import {DesktopDraft,type DraftGrid} from './DesktopDraft.js';
import {sendText} from '../../api.js';

vi.mock('../../api.js',async original => ({
  ...await original<typeof import('../../api.js')>(),sendText:vi.fn(async () => ({ok:true})),
}));

beforeEach(() => {localStorage.clear();vi.clearAllMocks();});
afterEach(cleanup);
function setup() {
  const dockRef:{current:BottomDockHandle|null} = {current:null};
  const writable = new Set(['a','b']);
  const grid:DraftGrid = {
    open:{current:null},failed:vi.fn(),highlight:vi.fn(),writable:id => writable.has(id),dispatch:vi.fn(),
    panes:[{id:'a',command:'A'},{id:'b',command:'B'},{id:'c',command:'C'}],
  };
  const props = {grid,dockRef,scope:'window',desktopUnified:true,record:vi.fn(),onText:vi.fn(),onKey:vi.fn()};
  const view = render(<DesktopDraft pane="a" {...props}/>);
  const editor = () => view.container.querySelector<HTMLTextAreaElement>('textarea.input-text')!;
  const open = (pane:string) => act(() => grid.open.current?.(pane));
  const focus = (pane:string) => view.rerender(<DesktopDraft pane={pane} {...props}/>);
  const type = (value:string) => fireEvent.change(editor(),{target:{value}});
  const send = () => act(async () => { fireEvent.keyDown(editor(),{key:'Enter'}); });
  const visible = () => !view.container.querySelector<HTMLElement>('.pane-draft')!.hidden;
  return {open,focus,type,editor,send,visible,view,writable,dockRef,grid};
}
describe('desktop terminal editor',() => {
  it('keeps the original target across focus changes and hides only on confirmed success',async () => {
    const {open,focus,type,editor,send,visible,grid}=setup();
    expect(visible()).toBe(false);
    open('a');type('A');focus('b');
    expect(editor().value).toBe('A');
    vi.mocked(sendText).mockRejectedValueOnce(new Error('offline'));
    await send();
    expect(grid.failed).toHaveBeenCalledWith('a',expect.any(Error));
    expect(visible()).toBe(true);
    expect(editor().value).toBe('A');
    await send();
    expect(sendText).toHaveBeenLastCalledWith('a','A',true);
    expect(visible()).toBe(false);
  });
  it('locks target selection and opening another draft until transmission settles',async () => {
    const {open,type,editor,view,visible}=setup();
    open('a');type('once');
    let done!:()=>void;
    vi.mocked(sendText).mockImplementationOnce(()=>new Promise(resolve=>{done=()=>resolve({ok:true});}));
    fireEvent.keyDown(editor(),{key:'Enter'});
    expect(view.container.querySelector<HTMLButtonElement>('.pane-draft-head button')!.disabled).toBe(true);
    open('b');
    fireEvent.keyDown(editor(),{key:'Escape'});
    expect(visible()).toBe(true);
    expect(editor().value).toBe('once');
    await act(async()=>done());
    expect(visible()).toBe(false);
    open('a');
    expect(editor().value).toBe('');
    expect(sendText).toHaveBeenCalledOnce();
  });
  it('retargets explicitly without overwriting the destination draft and disables nonterminals',async () => {
    const {open,type,editor,send,view}=setup();
    open('b'); type('destination');
    open('a'); type('source');
    fireEvent.click(view.container.querySelector('.pane-draft-head button')!);
    const buttons=view.container.querySelectorAll<HTMLButtonElement>('.pane-target-map button');
    expect(buttons[2]?.disabled).toBe(true);
    fireEvent.click(buttons[1]!);
    await send();
    expect(sendText).toHaveBeenCalledWith('b','source',true);
    open('b');
    expect(editor().value).toBe('destination');
    open('a');
    expect(editor().value).toBe('');
  });
  it('never silently redirects a closed target and opens on an idea insert',async () => {
    const {focus,editor,send,visible,writable,dockRef}=setup();
    act(() => { expect(dockRef.current?.insert?.('idea')).toBe(true); });
    expect(visible()).toBe(true);
    expect(editor().value).toBe('idea');
    writable.delete('a');
    focus('b');
    await send();
    expect(sendText).not.toHaveBeenCalled();
    expect(editor().value).toBe('idea');
  });
});
