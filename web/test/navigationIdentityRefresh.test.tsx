import {useState} from 'react';
import {act, cleanup, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {useNavigationIdentityRefresh} from '../src/hooks/useNavigationIdentityRefresh.js';
import {getPanes} from '../src/api.js';
import type {TmuxPane, TmuxWindow} from '../src/api.js';
vi.mock('../src/api.js', () => ({getPanes:vi.fn()}));
afterEach(() => {cleanup();vi.mocked(getPanes).mockReset();});
const targets = (prefix: string, count = 2): TmuxWindow[] => Array.from({length:count},(_,i)=>i+1).map(index => ({
  id:`${prefix}${index}`,name:'shell',panes:1,paneList:[{id:`%${prefix}${index}`,command:'sh'}],
}));
function Reader({scope,enabled=true,count=2,refreshKey=0}: {scope:string;enabled?:boolean;count?:number;refreshKey?:number}) {
  const [complete,setComplete]=useState<string[]>([]);
  useNavigationIdentityRefresh({windows:targets(scope,count),scope,enabled,refreshKey,repeat:false,
    onIdentity:window=>{setComplete(ids=>[...ids,window.id]);}});
  return <span data-testid={scope}>{complete.join(',')}</span>;
}
it('limits App and Drawer background identity reads together to two requests', async () => {
  let active=0,peak=0;
  const finish=new Map<string,(panes:TmuxPane[])=>void>();
  vi.mocked(getPanes).mockImplementation(id => {
    active++;peak=Math.max(peak,active);
    return new Promise(resolve => {finish.set(id,panes=>{active--;resolve(panes);});});
  });
  await act(async () => {render(<><Reader scope="app"/><Reader scope="drawer"/></>);});
  expect(getPanes).toHaveBeenCalledTimes(2);
  await act(async () => {finish.get('app1')!([{id:'%app1',command:'sh',agent:null}]);});
  expect(active).toBe(2);
  await act(async () => {finish.get('app2')!([{id:'%app2',command:'sh',agent:null}]);});
  await act(async () => {
    finish.get('drawer1')!([{id:'%drawer1',command:'sh',agent:null}]);
    finish.get('drawer2')!([{id:'%drawer2',command:'sh',agent:null}]);
  });
  expect(peak).toBe(2);
  expect(active).toBe(0);
  expect(getPanes).toHaveBeenCalledTimes(4);
});


it('keeps one in-flight batch across unchanged refreshes and publishes each completed window immediately', async () => {
  const finish=new Map<string,(panes:TmuxPane[])=>void>();
  vi.mocked(getPanes).mockImplementation(id => new Promise(resolve => {finish.set(id,resolve);}));
  const view=render(<Reader scope="app" count={3}/>);
  await act(async()=>{});
  expect(getPanes).toHaveBeenCalledTimes(2);
  view.rerender(<Reader scope="app" count={3} refreshKey={1}/>);
  await act(async()=>{});
  expect(getPanes).toHaveBeenCalledTimes(2);
  await act(async()=>{finish.get('app1')!([{id:'%app1',command:'sh',agent:null}]);});
  expect(view.getByTestId('app').textContent).toBe('app1');
  expect(getPanes).toHaveBeenCalledTimes(3);
  view.rerender(<Reader scope="app" count={3} refreshKey={2}/>);
  await act(async()=>{});
  expect(getPanes).toHaveBeenCalledTimes(3);
  await act(async()=>{
    finish.get('app2')!([{id:'%app2',command:'sh',agent:null}]);
    finish.get('app3')!([{id:'%app3',command:'sh',agent:null}]);
  });
  expect(view.getByTestId('app').textContent.split(',')).toEqual(['app1','app2','app3']);
});

it('skips requests queued by an instance closed before a slot became available', async () => {
  const finish=new Map<string,(panes:TmuxPane[])=>void>();
  vi.mocked(getPanes).mockImplementation(id => new Promise(resolve => {finish.set(id,resolve);}));
  const view=render(<><Reader scope="app"/><Reader scope="drawer"/></>);
  await act(async()=>{});
  view.rerender(<><Reader scope="app"/><Reader scope="drawer" enabled={false}/></>);
  await act(async()=>{
    finish.get('app1')!([{id:'%app1',command:'sh',agent:null}]);
    finish.get('app2')!([{id:'%app2',command:'sh',agent:null}]);
  });
  expect(vi.mocked(getPanes).mock.calls.map(args=>args[0])).toEqual(['app1','app2']);
});

it('coalesces repeated refreshes waiting for an obsolete scope to finish', async () => {
  const finish=new Map<string,(panes:TmuxPane[])=>void>();
  vi.mocked(getPanes).mockImplementation(id => new Promise(resolve => {finish.set(id,resolve);}));
  const view=render(<Reader scope="old"/>);
  await act(async()=>{});
  view.rerender(<Reader scope="next" count={3} refreshKey={1}/>);
  view.rerender(<Reader scope="next" count={3} refreshKey={2}/>);
  await act(async()=>{
    finish.get('old1')!([{id:'%old1',command:'sh',agent:null}]);
    finish.get('old2')!([{id:'%old2',command:'sh',agent:null}]);
  });
  expect(view.getByTestId('next').textContent).toBe('');
  await act(async()=>{finish.get('next1')!([{id:'%next1',command:'sh',agent:null}]);});
  expect(vi.mocked(getPanes).mock.calls.map(args=>args[0])).toEqual(['old1','old2','next1','next2','next3']);
  await act(async()=>{
    finish.get('next2')!([{id:'%next2',command:'sh',agent:null}]);
    finish.get('next3')!([{id:'%next3',command:'sh',agent:null}]);
  });
});

it('discards suspended identity results after hide/show and accepts a fresh foreground round', async () => {
  let finishOld!: (panes:TmuxPane[])=>void;
  let finishNew!: (panes:TmuxPane[])=>void;
  vi.mocked(getPanes).mockReturnValueOnce(new Promise(resolve=>{finishOld=resolve;}))
    .mockReturnValueOnce(new Promise(resolve=>{finishNew=resolve;}));
  Object.defineProperty(document,'hidden',{value:false,configurable:true});
  const view=render(<Reader scope="app" count={1}/>);
  await act(async()=>{});
  await act(async()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document,'hidden',{value:false,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async()=>{finishOld([{id:'%app1',command:'sh',agent:'codex'}]);});
  expect(view.getByTestId('app').textContent).toBe('');
  expect(getPanes).toHaveBeenCalledTimes(2);
  await act(async()=>{finishNew([{id:'%app1',command:'sh',agent:null}]);});
  expect(view.getByTestId('app').textContent).toBe('app1');
});
