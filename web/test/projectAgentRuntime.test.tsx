import {readFileSync} from 'node:fs';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getLastProjectAgentSelection,useProjectAgentRuntime} from '../src/projectTask/useProjectAgentRuntime.js';
import * as api from '../src/projectTask/api.js';
vi.mock('../src/projectTask/api.js',()=>({getProject:vi.fn(),getProjectAgent:vi.fn(),getProjectAgentRuntime:vi.fn(),startProjectAgent:vi.fn()}));
const project={id:'p',name:'Project'};const role={id:'r',projectId:'p',name:'Builder',version:1};
const stopped={status:'stopped',canStart:true,agentId:'codex',roleVersion:1,continuity:'new'};
const deferred=()=>{let resolve!:(v:any)=>void;return {promise:new Promise<any>(r=>resolve=r),resolve}};
beforeEach(()=>{localStorage.clear();vi.clearAllMocks();vi.mocked(api.getProject).mockResolvedValue(project as any);vi.mocked(api.getProjectAgent).mockResolvedValue(role as any);vi.mocked(api.getProjectAgentRuntime).mockResolvedValue(stopped as any)});
afterEach(()=>{cleanup();history.replaceState(history.state,'','#')});
it('retains a stable bookmark and reads an activated role without starting',async()=>{
 localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:'p',roleId:'r'}));
 const {result}=renderHook(()=>useProjectAgentRuntime());expect(result.current.selection).toBeNull();
 expect(getLastProjectAgentSelection()).toEqual({projectId:'p',roleId:'r'});
 act(()=>result.current.select(project as any,role as any));await waitFor(()=>expect(result.current.runtime?.status).toBe('stopped'));
 expect(result.current.role?.name).toBe('Builder');expect(api.startProjectAgent).not.toHaveBeenCalled();
});
it('does not let delayed launch or read replace another role or a selected terminal',async()=>{
 const pending=deferred();vi.mocked(api.startProjectAgent).mockReturnValueOnce(pending.promise);
 const {result}=renderHook(()=>useProjectAgentRuntime());act(()=>result.current.select(project as any,role as any));await waitFor(()=>expect(result.current.runtime).not.toBeNull());
 act(()=>{void result.current.start();void result.current.start()});expect(api.startProjectAgent).toHaveBeenCalledTimes(1);
 act(()=>result.current.clear());await act(async()=>pending.resolve({...stopped,status:'running',target:{paneId:'%1'}}));
 expect(result.current.selection).toBeNull();expect(result.current.runtime).toBeNull();expect(getLastProjectAgentSelection()).toEqual({projectId:'p',roleId:'r'});
});
it('retains a known target on read failure and exposes retry without replaying start',async()=>{
 vi.mocked(api.getProjectAgentRuntime).mockResolvedValueOnce({...stopped,status:'starting',target:{paneId:'%1'}} as any);
 const {result}=renderHook(()=>useProjectAgentRuntime());act(()=>result.current.select(project as any,role as any));await waitFor(()=>expect(result.current.runtime?.target?.paneId).toBe('%1'));
 vi.mocked(api.getProjectAgentRuntime).mockRejectedValueOnce(new Error('Offline'));await act(async()=>result.current.refresh());
 expect(result.current.runtime?.target?.paneId).toBe('%1');expect(result.current.error).toBeTruthy();expect(api.startProjectAgent).not.toHaveBeenCalled();
});

it('composes role entry into the one shared surface and keeps drawer and main perspective together',()=>{
 const app=readFileSync('src/App.tsx','utf8');
 expect(app).toContain('onSelectProjectAgent=');expect(app).toContain('useExitConfirm(!needToken');
 expect(app.match(/<AgentConversationView\b/g)).toHaveLength(1);expect(app.match(/<AgentConversationComposer\b/g)).toHaveLength(1);
 expect(app).toContain("onSwitchProject={() => void restorePerspective('project')}");
 expect(app).not.toContain("activationRun.agentId === 'codex'");
 expect(app).toContain('privateTarget: true');
});

it('starts on non-secure HTTP without crypto.randomUUID and fences a lost response until readback',async()=>{
 const original=globalThis.crypto;vi.stubGlobal('crypto',{});
 try {
  vi.mocked(api.startProjectAgent).mockRejectedValueOnce(new Error('response lost'));
  const {result}=renderHook(()=>useProjectAgentRuntime());act(()=>result.current.select(project as any,role as any));await waitFor(()=>expect(result.current.runtime).not.toBeNull());
  await act(async()=>result.current.start());expect(api.startProjectAgent).toHaveBeenCalledWith('p','r',{expectedVersion:1,requestId:expect.stringMatching(/^role-/)});
  expect(result.current.runtime?.status).toBe('unavailable');expect(result.current.runtime?.canStart).toBe(false);await act(async()=>result.current.start());expect(api.startProjectAgent).toHaveBeenCalledTimes(1);
 }finally{vi.stubGlobal('crypto',original)}
});

it.each([false,true])('persists a resolved cold role without resetting its runtime, previous selection=%s',async(previous)=>{
 if(previous)localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:'old-project',roleId:'old-role'}));
 history.replaceState(history.state,'','#/project/p/agent/r');
 const first=renderHook(()=>useProjectAgentRuntime());act(()=>first.result.current.select(project as any,role as any));await waitFor(()=>expect(first.result.current.runtime).not.toBeNull());
 const runtime=first.result.current.runtime;const reads=vi.mocked(api.getProjectAgentRuntime).mock.calls.length;
 await act(async()=>first.result.current.select(project as any,role as any));
 expect(first.result.current.runtime).toBe(runtime);expect(api.getProjectAgentRuntime).toHaveBeenCalledTimes(reads);
 expect(JSON.parse(localStorage.getItem('handmux.project-agent-selection')!)).toEqual({projectId:'p',roleId:'r'});
 history.replaceState(history.state,'','#');first.unmount();
 const next=renderHook(()=>useProjectAgentRuntime());act(()=>next.result.current.select(project as any,role as any));await waitFor(()=>expect(next.result.current.runtime).not.toBeNull());
 expect(next.result.current.selection).toEqual({projectId:'p',roleId:'r'});expect(api.startProjectAgent).not.toHaveBeenCalled();
});

it('publishes prepared runtime and verified ownership with selection before the next read completes',async()=>{
 const next=deferred();vi.mocked(api.getProjectAgentRuntime).mockReturnValue(next.promise);
 const initial={...stopped,status:'running',canStart:false,operationId:'prepared',target:{sessionId:'$1',sessionName:'owned',windowId:'@1',paneId:'%1'},run:{agentId:'codex',paneId:'%1',runId:'prepared-run',sessionId:'native'}};
 const {result}=renderHook(()=>useProjectAgentRuntime());
 act(()=>result.current.select(project as any,role as any,initial as any));
 expect(result.current.selection).toEqual({projectId:project.id,roleId:role.id});
 expect(result.current.runtime).toBe(initial);expect(result.current.verified).toBe(true);expect(result.current.loading).toBe(false);
 expect(api.startProjectAgent).not.toHaveBeenCalled();
 await act(async()=>next.resolve(initial));expect(result.current.runtime).toBe(initial);
});
