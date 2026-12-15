import {act,cleanup,renderHook} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>({listProjectTerminals:vi.fn(),getProjectTerminal:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>api);
import {useProjectAgents} from '../src/projectTask/useProjectAgents.js';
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


it('discards stale metadata after a complete list confirms absence or exit but keeps hidden projects', async () => {
 const hook = renderHook(({ ids }) => useProjectTerminals(ids, true), {initialProps: {ids: ['p']}});
 await act(async () => {});
 act(() => hook.result.current.recordMetadata({...terminal, version: 2, name: 'saved'}));
 hook.rerender({ids: []});
 expect(hook.result.current.states.p?.snapshots[0]?.terminal.name).toBe('saved');
 api.listProjectTerminals.mockRejectedValueOnce(Error('offline'));
 await act(async () => hook.result.current.refresh('p'));
 await act(async () => hook.result.current.refresh('p'));
 expect(hook.result.current.states.p?.snapshots[0]?.terminal.name).toBe('saved');
 api.listProjectTerminals.mockResolvedValueOnce([]);
 await act(async () => hook.result.current.refresh('p'));
 await act(async () => hook.result.current.refresh('p'));
 expect(hook.result.current.states.p?.snapshots).toEqual([snapshot]);
 act(() => hook.result.current.recordMetadata({...terminal, version: 3, name: 'old'}));
 api.listProjectTerminals.mockResolvedValueOnce([{terminal, runtime: {status: 'exited', operationId: 'op'}}]);
 await act(async () => hook.result.current.refresh('p'));
 expect(hook.result.current.states.p?.snapshots).toEqual([]);
 await act(async () => hook.result.current.refresh('p'));
 expect(hook.result.current.states.p?.snapshots).toEqual([snapshot]);
});

it('forgets an archived project across list instances and ignores delayed saves and responses', async () => {
 const drawer = renderHook(() => useProjectAgents([], false));
 const app = renderHook(() => useProjectAgents([], false));
 const terminals = renderHook(() => useProjectTerminals(['p'], true));
 await act(async () => {});
 const role = {...terminal, agentId: 'pi', responsibilities: 'task'};
 act(() => drawer.result.current.record(role));
 expect(app.result.current.states.p?.roles).toEqual([role]);
 let finish!: (value: unknown) => void;
 api.listProjectTerminals.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
 let pending!: Promise<void>;
 act(() => { pending = terminals.result.current.refresh('p'); });
 act(() => drawer.result.current.removeProject('p'));
 act(() => {
   drawer.result.current.record(role);
   terminals.result.current.record(snapshot as any);
   terminals.result.current.recordMetadata(terminal);
 });
 await act(async () => { finish([snapshot]); await pending; await terminals.result.current.refresh('p'); });
 expect(app.result.current.states.p).toBeUndefined();
 expect(terminals.result.current.states.p).toBeUndefined();
 expect(api.listProjectTerminals).toHaveBeenCalledTimes(2);
});
