import {act,cleanup,renderHook} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>({listProjectTerminals:vi.fn(),getProjectTerminal:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>api);
import {useProjectTerminals} from '../src/projectTask/useProjectTerminals.js';
const terminal={id:'t',projectId:'p',name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'};
const snapshot={terminal,runtime:{status:'running',operationId:'op',target:{sessionId:'$1',sessionName:'hm-t-op',windowId:'@1',paneId:'%1'}}};
beforeEach(()=>{localStorage.clear();api.listProjectTerminals.mockReset().mockResolvedValue([snapshot]);});afterEach(cleanup);
it('retains loaded terminals through background errors and removes only confirmed exited snapshots',async()=>{
 const hook=renderHook(()=>useProjectTerminals(['p'],true));await act(async()=>{});expect(hook.result.current.states.p?.snapshots).toEqual([snapshot]);
 api.listProjectTerminals.mockRejectedValueOnce(Error('offline'));await act(async()=>{await hook.result.current.refresh('p')});expect(hook.result.current.states.p?.snapshots).toEqual([snapshot]);expect(hook.result.current.states.p?.error).toBe('offline');
 api.listProjectTerminals.mockResolvedValue([{terminal,runtime:{status:'exited',operationId:'op'}}]);await act(async()=>{await hook.result.current.refresh('p')});expect(hook.result.current.states.p?.snapshots).toEqual([]);
});
it('does not let an old list resurrect a locally closed terminal',async()=>{
 let resolve!:(value:any)=>void;api.listProjectTerminals.mockReturnValueOnce(new Promise(r=>{resolve=r}));const hook=renderHook(()=>useProjectTerminals(['p'],true));
 act(()=>hook.result.current.remove('p','t'));await act(async()=>{resolve([snapshot])});expect(hook.result.current.states.p?.snapshots).toEqual([]);
});

it('keeps saved metadata over stale in-flight and later list reads without broadcasting runtime authority', async () => {
 const hook = renderHook(() => useProjectTerminals(['p'], true));
 await act(async () => {});
 let resolve!: (value: any) => void;
 api.listProjectTerminals.mockReturnValueOnce(new Promise(r => {resolve = r}));
 let pending!: Promise<void>;
 act(() => {pending = hook.result.current.refresh('p')});
 act(() => hook.result.current.recordMetadata({...terminal, version: 2, name: 'saved'}));
 await act(async () => {resolve([snapshot]); await pending});
 expect(hook.result.current.states.p?.snapshots[0]?.terminal).toMatchObject({name: 'saved', version: 2});
 api.listProjectTerminals.mockResolvedValue([{...snapshot, runtime: {...snapshot.runtime, status: 'dead'}}]);
 await act(async () => {await hook.result.current.refresh('p')});
 expect(hook.result.current.states.p?.snapshots[0]).toMatchObject({terminal: {name: 'saved', version: 2}, runtime: {status: 'dead'}});
});
it('does not add an unknown or removed runtime from metadata alone', async () => {
 api.listProjectTerminals.mockResolvedValue([]);
 const hook = renderHook(() => useProjectTerminals(['p'], true));
 await act(async () => {});
 act(() => hook.result.current.recordMetadata(terminal));
 expect(hook.result.current.states.p?.snapshots).toEqual([]);
 act(() => hook.result.current.remove('p', terminal.id));
 act(() => hook.result.current.record(snapshot as any));
 act(() => hook.result.current.recordMetadata({...terminal, version: 2}));
 expect(hook.result.current.isRemoved(terminal.id)).toBe(true);
 expect(hook.result.current.states.p?.snapshots).toEqual([]);
});
