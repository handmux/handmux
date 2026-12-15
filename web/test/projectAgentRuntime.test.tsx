import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getLastProjectAgentSelection,useProjectAgentRuntime} from '../src/projectTask/useProjectAgentRuntime.js';
import * as api from '../src/projectTask/api.js';
vi.mock('../src/projectTask/api.js',()=>({getProject:vi.fn(),getProjectAgent:vi.fn(),getProjectAgentRuntime:vi.fn(),startProjectAgent:vi.fn(),restartProjectAgent:vi.fn()}));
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
 // Both real Drawer handlers enter the same synchronous restoration wrapper, not drawer-only state.
 const ast=ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const callbacks=new Map<string,ts.ArrowFunction>();const drawerSwitches:string[]=[];
 const visit=(node:ts.Node):void=>{
  if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer&&ts.isCallExpression(node.initializer)
   &&node.initializer.expression.getText(ast)==='useCallback'&&node.initializer.arguments[0]&&ts.isArrowFunction(node.initializer.arguments[0]))
   callbacks.set(node.name.text,node.initializer.arguments[0]);
  if(ts.isJsxAttribute(node)&&['onSwitchProject','onSwitchSession'].includes(node.name.getText(ast))
   &&ts.isJsxSelfClosingElement(node.parent.parent)&&node.parent.parent.tagName.getText(ast)==='Drawer'
   &&node.initializer&&ts.isJsxExpression(node.initializer)&&node.initializer.expression&&ts.isArrowFunction(node.initializer.expression))
   drawerSwitches.push(node.initializer.expression.body.getText(ast));
  ts.forEachChild(node,visit);
 };visit(ast);
 expect(drawerSwitches).toEqual(["switchPerspective('project')","switchPerspective('session')"]);
 const switchBody=callbacks.get('switchPerspective')?.body;
 expect(switchBody&&ts.isBlock(switchBody)).toBe(true);
 if(!switchBody||!ts.isBlock(switchBody))throw new Error('missing perspective switch body');
 expect(callbacks.get('switchPerspective')?.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.AsyncKeyword)??false).toBe(false);
 expect(switchBody.statements.slice(0,2).map(statement=>statement.getText(ast).replace(/\s/g,'')))
  .toEqual(['if(perspectiveRef.current===view)return;','voidrestorePerspective(view);']);
 const restoreBody=callbacks.get('restorePerspective')?.body;
 expect(restoreBody&&ts.isBlock(restoreBody)).toBe(true);
 if(!restoreBody||!ts.isBlock(restoreBody))throw new Error('missing perspective restore body');
 let activation:ts.CallExpression|undefined;let firstAwait=Infinity;
 const inspectRestore=(node:ts.Node):void=>{
  if(ts.isCallExpression(node)&&node.expression.getText(ast)==='beginNavigation')activation=node;
  if(ts.isAwaitExpression(node))firstAwait=Math.min(firstAwait,node.pos);
  ts.forEachChild(node,inspectRestore);
 };inspectRestore(restoreBody);
 expect(activation?.getText(ast).replace(/\s/g,'')).toBe('beginNavigation(view,true)');
 expect(activation?.pos).toBeLessThan(firstAwait);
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

it('updates saved project metadata without resetting a selected role and rejects a stale metadata read',async()=>{
 const original={...project,version:1};vi.mocked(api.getProject).mockResolvedValue(original as any);
 const hook=renderHook(()=>useProjectAgentRuntime());act(()=>hook.result.current.select(original as any,role as any));await waitFor(()=>expect(hook.result.current.runtime).not.toBeNull());
 const runtime=hook.result.current.runtime;const pending=deferred();vi.mocked(api.getProject).mockReturnValueOnce(pending.promise);let read!:Promise<void>;act(()=>{read=hook.result.current.refresh()});
 const saved={...original,name:'Saved project',version:2};act(()=>hook.result.current.recordProject(saved as any));expect(hook.result.current.project?.name).toBe('Saved project');expect(hook.result.current.runtime).toBe(runtime);
 await act(async()=>{pending.resolve(original);await read});expect(hook.result.current.project?.name).toBe('Saved project');expect(api.startProjectAgent).not.toHaveBeenCalled();
 act(()=>hook.result.current.recordProject({...saved,id:'elsewhere'} as any));expect(hook.result.current.project?.id).toBe('p');
});

it('serializes restart and drops a late response after leaving the role',async()=>{
 const pending=deferred();
 const state={...stopped,status:'running',canStart:false,canStop:true,operationId:'op',run:{agentId:'codex',runId:'run',paneId:'%1',sessionId:'session'}};
 vi.mocked(api.getProjectAgentRuntime).mockResolvedValue(state as any);
 vi.mocked(api.restartProjectAgent).mockReturnValueOnce(pending.promise);
 const {result}=renderHook(()=>useProjectAgentRuntime());
 act(()=>result.current.select(project as any,role as any));await waitFor(()=>expect(result.current.runtime?.canStop).toBe(true));
 const restart=()=>result.current.launch(result.current.role!,state as any,'restart');
 act(()=>{void restart();void restart()});
 expect(api.restartProjectAgent).toHaveBeenCalledTimes(1);
 act(()=>result.current.clear());
 await act(async()=>pending.resolve({...state,operationId:'next'}));
 expect(result.current.runtime).toBeNull();expect(result.current.starting).toBe(false);
});

it('requests explicit freshness only on deliberate reads, pauses while hidden and wakes with a direct verification', async () => {
 vi.useFakeTimers();
 const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
 try {
  const {result}=renderHook(()=>useProjectAgentRuntime());
  await act(async()=>result.current.select(project as any,role as any));
  expect(api.getProjectAgentRuntime).toHaveBeenLastCalledWith('p','r','fresh','selection');
  await act(async()=>vi.advanceTimersByTimeAsync(2000));
  expect(api.getProjectAgentRuntime).toHaveBeenLastCalledWith('p','r',{verified:stopped},'selection');
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async()=>vi.advanceTimersByTimeAsync(6000));
  expect(api.getProjectAgentRuntime).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false);
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))});
  expect(api.getProjectAgentRuntime).toHaveBeenCalledTimes(3);
  expect(api.getProjectAgentRuntime).toHaveBeenLastCalledWith('p','r','fresh','selection');
  await act(async()=>result.current.refresh());
  expect(api.getProjectAgentRuntime).toHaveBeenLastCalledWith('p','r','fresh','selection');
 }finally{hidden.mockRestore();vi.useRealTimers()}
});

it.each([false,true])('does not supersede a slow explicit runtime refresh, failed first read=%s',async failed=>{
 vi.useFakeTimers();
 try{
  if(failed)vi.mocked(api.getProjectAgentRuntime).mockRejectedValueOnce(Error('offline'));
  const {result}=renderHook(()=>useProjectAgentRuntime());
  await act(async()=>result.current.select(project as any,role as any));
  expect(result.current.verified).toBe(!failed);
  const pending=deferred();
  vi.mocked(api.getProjectAgentRuntime).mockReturnValueOnce(pending.promise);
  let read!:Promise<void>;
  act(()=>{read=result.current.refresh()});
  await act(async()=>vi.advanceTimersByTimeAsync(4000));
  expect(api.getProjectAgentRuntime).toHaveBeenCalledTimes(2);
  await act(async()=>{pending.resolve({...stopped,status:'running'});await read});
  expect(result.current.runtime?.status).toBe('running');
 }finally{vi.useRealTimers()}
});

it('shares timed reads while the Agent is unavailable and only forces an explicit retry',async()=>{
 vi.useFakeTimers();
 try{
  const unavailable={...stopped,status:'unavailable' as const,canStart:false,error:'launch-unknown' as const};
  vi.mocked(api.getProjectAgentRuntime).mockResolvedValue(unavailable as any);
  const {result}=renderHook(()=>useProjectAgentRuntime());
  await act(async()=>result.current.select(project as any,role as any));
  expect(result.current.error).toBeTruthy();
  await act(async()=>vi.advanceTimersByTimeAsync(6000));
  expect(vi.mocked(api.getProjectAgentRuntime).mock.calls.map(([, ,read])=>read))
   .toEqual(['fresh',...Array(3).fill({verified:unavailable})]);
  await act(async()=>result.current.refresh());
  expect(api.getProjectAgentRuntime).toHaveBeenLastCalledWith('p','r','fresh','selection');
 }finally{vi.useRealTimers()}
});

it('refreshes labels from the same read without rolling back a newer selected role',async()=>{
 const next={...role,version:2,name:'Renamed'};
 vi.mocked(api.getProjectAgentRuntime).mockResolvedValueOnce({project,role:next,runtime:stopped} as any)
  .mockResolvedValueOnce({project,role,runtime:stopped} as any);
 const {result}=renderHook(()=>useProjectAgentRuntime());
 await act(async()=>result.current.select(project as any,role as any));
 expect(result.current.role).toEqual(next);
 await act(async()=>result.current.refresh());
 expect(result.current.role).toEqual(next);
 expect(api.getProjectAgent).not.toHaveBeenCalled();
 expect(api.getProject).not.toHaveBeenCalled();
});
