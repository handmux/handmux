import {act,cleanup,renderHook} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ApiError} from '../src/apiErrors.js';
const api=vi.hoisted(()=>({getProject:vi.fn(),getProjectTerminal:vi.fn()}));
vi.mock('../src/projectTask/api.js',()=>api);
import {useProjectTerminalRuntime} from '../src/projectTask/useProjectTerminalRuntime.js';
import {recordProjectTerminal} from '../src/projectTask/useProjectTerminals.js';
const project:any={id:'p',name:'Project'};
const first:any={terminal:{id:'t',projectId:'p',name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'op',target:{sessionId:'$1',sessionName:'hm-t-op',windowId:'@1',paneId:'%1'}}};
beforeEach(()=>{localStorage.clear();api.getProject.mockReset().mockResolvedValue(project);api.getProjectTerminal.mockReset().mockResolvedValue(first)});afterEach(cleanup);
it('discards an older read after a newer refresh has confirmed dead',async()=>{
 let resolve!:(value:any)=>void;api.getProjectTerminal.mockReturnValueOnce(new Promise(r=>{resolve=r}));const hook=renderHook(()=>useProjectTerminalRuntime());act(()=>hook.result.current.select(project,first));
 api.getProjectTerminal.mockResolvedValue({...first,runtime:{...first.runtime,status:'dead'}});await act(async()=>{await hook.result.current.refresh()});expect(hook.result.current.snapshot?.runtime.status).toBe('dead');
 await act(async()=>{resolve(first)});expect(hook.result.current.snapshot?.runtime.status).toBe('dead');
});
it('retains newer metadata when an older create completion is published',async()=>{
 const newer={...first,terminal:{...first.terminal,name:'renamed',version:2}};api.getProjectTerminal.mockResolvedValue(newer);const hook=renderHook(()=>useProjectTerminalRuntime());act(()=>hook.result.current.select(project,newer));await act(async()=>{});
 act(()=>recordProjectTerminal(first));expect(hook.result.current.snapshot?.terminal.name).toBe('renamed');
});
it('releases the active terminal when its project is authoritatively archived',async()=>{
 api.getProjectTerminal.mockRejectedValue(new ApiError('Project is archived',404,null,'PROJECT_NOT_FOUND'));const hook=renderHook(()=>useProjectTerminalRuntime());act(()=>hook.result.current.select(project,first));await act(async()=>{});expect(hook.result.current.selection).toBeNull();
});

it.each(['dead', 'unavailable'])('never accepts broadcast running authority after a fresh %s read', async status => {
 const denied = {...first, runtime: {operationId: 'op', status, ...(status === 'dead' ? {target: first.runtime.target} : {error: 'identity-mismatch'})}};
 api.getProjectTerminal.mockResolvedValue(denied);
 const hook = renderHook(() => useProjectTerminalRuntime());
 act(() => hook.result.current.select(project, first));
 await act(async () => {});
 act(() => recordProjectTerminal({...first, terminal: {...first.terminal, version: status === 'dead' ? 1 : 2, name: 'renamed'}}));
 expect(hook.result.current.snapshot?.runtime).toEqual(denied.runtime);
 expect(hook.result.current.snapshot?.terminal.name).toBe('renamed');
 expect(hook.result.current.verified).toBe(true);
});
it('keeps a failed read revoked when metadata is broadcast', async () => {
 api.getProjectTerminal.mockRejectedValue(Error('offline'));
 const hook = renderHook(() => useProjectTerminalRuntime());
 act(() => hook.result.current.select(project, first));
 await act(async () => {});
 act(() => recordProjectTerminal({...first, terminal: {...first.terminal, version: 2}}));
 expect(hook.result.current.verified).toBe(false);
 expect(hook.result.current.error).toBe('offline');
});

it('updates saved project metadata without changing terminal authority or accepting a stale project read',async()=>{
 const original={...project,version:1};api.getProject.mockResolvedValue(original);const hook=renderHook(()=>useProjectTerminalRuntime());act(()=>hook.result.current.select(original,first));await act(async()=>{});
 const snapshot=hook.result.current.snapshot,verified=hook.result.current.verified;let resolve!:(value:any)=>void;api.getProject.mockReturnValueOnce(new Promise(r=>{resolve=r}));let read!:Promise<void>;act(()=>{read=hook.result.current.refresh()});
 act(()=>hook.result.current.recordProject({...original,name:'Saved',version:2}));expect(hook.result.current.snapshot).toBe(snapshot);expect(hook.result.current.verified).toBe(verified);
 await act(async()=>{resolve(original);await read});expect(hook.result.current.project?.name).toBe('Saved');
});

it('requests explicit freshness only on deliberate reads, pauses while hidden and wakes with a direct verification', async () => {
 vi.useFakeTimers();
 const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
 try {
  const {result}=renderHook(()=>useProjectTerminalRuntime());
  await act(async()=>result.current.select(project,first));
  expect(api.getProjectTerminal).toHaveBeenLastCalledWith('p','t','fresh','selection');
  await act(async()=>vi.advanceTimersByTimeAsync(2000));
  expect(api.getProjectTerminal).toHaveBeenLastCalledWith('p','t',{verified:first},'selection');
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async()=>vi.advanceTimersByTimeAsync(6000));
  expect(api.getProjectTerminal).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false);
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))});
  expect(api.getProjectTerminal).toHaveBeenCalledTimes(3);
  expect(api.getProjectTerminal).toHaveBeenLastCalledWith('p','t','fresh','selection');
  await act(async()=>result.current.refresh());
  expect(api.getProjectTerminal).toHaveBeenLastCalledWith('p','t','fresh','selection');
 }finally{hidden.mockRestore();vi.useRealTimers()}
});

it('keeps a slow manual retry after a failed terminal read across timer ticks',async()=>{
 vi.useFakeTimers();
 try{
  api.getProjectTerminal.mockRejectedValueOnce(Error('offline'));
  const {result}=renderHook(()=>useProjectTerminalRuntime());
  await act(async()=>result.current.select(project,first));
  expect(result.current.verified).toBe(false);
  let resolve!:(value:typeof first)=>void;
  api.getProjectTerminal.mockReturnValueOnce(new Promise(r=>{resolve=r}));
  let read!:Promise<void>;
  act(()=>{read=result.current.refresh()});
  await act(async()=>vi.advanceTimersByTimeAsync(4000));
  expect(api.getProjectTerminal).toHaveBeenCalledTimes(2);
  await act(async()=>{resolve(first);await read});
  expect(result.current.verified).toBe(true);
  expect(result.current.error).toBeNull();
 }finally{vi.useRealTimers()}
});

it('consumes project and terminal metadata in one read and uses a legacy fallback only when absent',async()=>{
 const renamed={...project,name:'Renamed',version:2};
 api.getProjectTerminal.mockResolvedValueOnce({...first,project:renamed});
 api.getProject.mockResolvedValue({...project,version:1});
 const {result}=renderHook(()=>useProjectTerminalRuntime());
 await act(async()=>result.current.select(project,first));
 expect(result.current.project).toEqual(renamed);
 expect(result.current.snapshot).toEqual(first);
 expect(api.getProject).not.toHaveBeenCalled();
 await act(async()=>result.current.refresh());
 expect(result.current.project).toEqual(renamed);
 expect(api.getProject).toHaveBeenCalledTimes(1);
});
