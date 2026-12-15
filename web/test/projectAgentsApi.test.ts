import {getSessions,getSessionTopology} from '../src/api.js';
import {afterEach,expect,it,vi} from 'vitest';
import {getProjectResourceStatus,deleteProjectAgent,createProjectAgent,getProjectAgent,listProjectAgents,updateProjectAgent,getProjectAgentRuntime,startProjectAgent,restartProjectAgent,listProjectAgentCandidates,adoptProjectAgent} from '../src/projectTask/api.js';
const role={id:'role /1',projectId:'project /1',name:'Dev',agentId:'pi',responsibilities:'Build',version:1,createdAt:'now',updatedAt:'now'};
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
it('uses nested encoded project routes and preserves the versioned configuration payload',async()=>{
 const fetch=vi.fn(async(url:string,options:RequestInit)=>({status:200,ok:true,json:async()=>options?.method ? role : url.endsWith('/agents') ? [role] : role}));vi.stubGlobal('fetch',fetch);
 await expect(createProjectAgent('project /1',{name:'Dev',agentId:'pi',responsibilities:'Build'})).resolves.toEqual(role);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/project%20%2F1/agents',expect.objectContaining({method:'POST',body:'{"name":"Dev","agentId":"pi","responsibilities":"Build"}'}));
 await expect(listProjectAgents('project /1')).resolves.toEqual([role]);
 await expect(getProjectAgent('project /1','role /1')).resolves.toEqual(role);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/project%20%2F1/agents/role%20%2F1',expect.anything());
 await expect(updateProjectAgent('project /1','role /1',{name:'Review',agentId:'pi',responsibilities:'',expectedVersion:1})).resolves.toEqual(role);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/project%20%2F1/agents/role%20%2F1',expect.objectContaining({method:'PATCH',body:'{"name":"Review","agentId":"pi","responsibilities":"","expectedVersion":1}'}));
});
it('rejects malformed lists and propagates conflicts without retrying the write',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>[{}]}).mockResolvedValueOnce({status:409,ok:false,json:async()=>({error:'Changed elsewhere',code:'VERSION_CONFLICT'})});vi.stubGlobal('fetch',fetch);
 await expect(listProjectAgents('p1')).rejects.toThrow('Invalid Project Agent response');
 await expect(updateProjectAgent('p1','r1',{name:'Draft',agentId:'pi',responsibilities:'',expectedVersion:1})).rejects.toMatchObject({status:409,code:'VERSION_CONFLICT'});
 expect(fetch).toHaveBeenCalledTimes(2);
});

it('uses real runtime routes, rejects malformed targets and never retries a lost start automatically',async()=>{
 const state={status:'stopped',agentId:'pi',roleVersion:1,canStart:false,continuity:'new'};
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>state}).mockResolvedValueOnce({status:200,ok:true,json:async()=>({...state,target:{paneId:'%1'}})}).mockRejectedValueOnce(new Error('Lost response'));vi.stubGlobal('fetch',fetch);
 await expect(getProjectAgentRuntime('p /','r /')).resolves.toEqual(state);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/agents/r%20%2F/runtime',expect.anything());
 await expect(getProjectAgentRuntime('p','r')).rejects.toThrow('Invalid Agent runtime target');
 await expect(startProjectAgent('p','r',{expectedVersion:1,requestId:'one'})).rejects.toThrow();
 expect(fetch).toHaveBeenCalledTimes(3);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p/agents/r/start',expect.objectContaining({method:'POST',body:'{"expectedVersion":1,"requestId":"one"}'}));
});

it('retains ownership markers in session and internal topology transport',async()=>{
 const session={id:'$1',name:'private',projectOwned:true};const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>[session]}).mockResolvedValueOnce({status:200,ok:true,json:async()=>[{session,windows:[]}]});vi.stubGlobal('fetch',fetch);
 expect(await getSessions()).toEqual([session]);expect(await getSessionTopology()).toEqual([{session,windows:[]}]);
});

it('lists exact running panes and adopts one with the caller-owned retry identity',async()=>{
 const candidate={paneId:'%12',runId:'run-12',sourceToken:'source-token',agentId:'new-provider',sessionName:'work',windowName:'review',windowIndex:2,paneIndex:1};
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>[candidate]})
  .mockResolvedValueOnce({status:200,ok:true,json:async()=>role});vi.stubGlobal('fetch',fetch);
 await expect(listProjectAgentCandidates('project /1')).resolves.toEqual([candidate]);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/project%20%2F1/agent-candidates',expect.anything());
 await expect(adoptProjectAgent('project /1',{paneId:candidate.paneId,runId:candidate.runId,sourceToken:candidate.sourceToken,requestId:'retry-one'})).resolves.toEqual(role);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/project%20%2F1/adopt-agent',expect.objectContaining({method:'POST',body:'{"paneId":"%12","runId":"run-12","sourceToken":"source-token","requestId":"retry-one"}'}));
});
it.each([
 {},{paneId:'12',runId:'r',sourceToken:'source',agentId:'a',sessionName:'s',windowName:'w',windowIndex:0,paneIndex:0},
 {paneId:'%12',runId:'r',sourceToken:'source',agentId:'a',sessionName:'s',windowName:'w',windowIndex:0,paneIndex:-1},
 {paneId:'%12',runId:'r',sourceToken:'source',agentId:'a',sessionName:'s',windowName:'w',windowIndex:1.5,paneIndex:0},
 {paneId:'%12',runId:'r',agentId:'a',sessionName:'s',windowName:'w',windowIndex:0,paneIndex:0},
])('rejects malformed adoption candidates %#',async candidate=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({status:200,ok:true,json:async()=>[candidate]})));
 await expect(listProjectAgentCandidates('p1')).rejects.toThrow('Invalid Project Agent candidate');
});
it('never retries an uncertain adoption automatically',async()=>{
 const fetch=vi.fn().mockRejectedValueOnce(new Error('Lost response'));vi.stubGlobal('fetch',fetch);
 await expect(adoptProjectAgent('p1',{paneId:'%1',runId:'run',sourceToken:'source',requestId:'same-request'})).rejects.toThrow();
 expect(fetch).toHaveBeenCalledOnce();
});

it('requests configuration-only removal only when explicitly selected',async()=>{
 const fetch=vi.fn().mockResolvedValue({status:200,ok:true,json:async()=>({deleted:true})});
 vi.stubGlobal('fetch',fetch);
 await deleteProjectAgent('p','r',3);
 await deleteProjectAgent('p','r',3,{configOnly:true});
 expect(fetch.mock.calls.map(([,options])=>JSON.parse(options.body))).toEqual([
  {expectedVersion:3},{expectedVersion:3,configOnly:true},
 ]);
});

it('submits one project restart against the selected role, operation and live run',async()=>{
 const fetch=vi.fn().mockRejectedValueOnce(new Error('lost response'));vi.stubGlobal('fetch',fetch);
 const input={expectedVersion:3,expectedOperationId:'op',expectedRunId:'active',requestId:'restart-id'};
 await expect(restartProjectAgent('p /','r /',input)).rejects.toThrow();
 expect(fetch).toHaveBeenCalledOnce();
 expect(fetch).toHaveBeenCalledWith('/api/projects/p%20%2F/agents/r%20%2F/restart',expect.objectContaining({method:'POST',body:JSON.stringify(input)}));
});

it('keeps an unchanged verified Agent across key reordering and confirms every identity or status change directly',async()=>{
 const state={status:'running' as const,agentId:'pi',roleVersion:1,canStart:false,continuity:'existing' as const,
  operationId:'launch',run:{agentId:'pi',paneId:'%1',sessionId:'s',runId:'r'},
  target:{sessionId:'$1',sessionName:'s',windowId:'@1',paneId:'%1'}};
 let observed:unknown={...state,run:Object.fromEntries(Object.entries(state.run).reverse())};
 const fetch=vi.fn(async(url:string)=>({ok:true,status:200,json:async()=>url.endsWith('?fresh=1')?state:observed}));
 vi.stubGlobal('fetch',fetch);
 expect(await getProjectAgentRuntime('p','r',{verified:state})).toBe(state);
 expect(fetch).toHaveBeenCalledTimes(1);
 for(const change of [{run:{...state.run,runId:'new'}},{target:{...state.target,paneId:'%2'}},
  {operationId:'other'},{status:'stopped'},{status:'unavailable'},{canStop:true}]) {
  fetch.mockClear();
  observed={...state,...change};
  expect(await getProjectAgentRuntime('p','r',{verified:state})).toEqual(state);
  expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/projects/p/agents/r/runtime','/api/projects/p/agents/r/runtime?fresh=1']);
 }
});

it('shares ordinary project status reads and separates an explicit refresh',async()=>{
 const fetch=vi.fn(async(url:string)=>({ok:true,status:200,json:async()=>({agents:{},terminals:{}})}));
 vi.stubGlobal('fetch',fetch);
 await getProjectResourceStatus('p');
 await getProjectResourceStatus('p','fresh');
 expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/projects/p/resource-status','/api/projects/p/resource-status?fresh=1']);
});

it('does not use a shared candidate as proof after an unverified read',async()=>{
 const state={status:'starting',agentId:'pi',roleVersion:1,canStart:false,continuity:'existing',target:{sessionId:'$1',sessionName:'s',windowId:'@1',paneId:'%1'}};
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>state}).mockRejectedValueOnce(Error('unavailable'));
 vi.stubGlobal('fetch',fetch);
 await expect(getProjectAgentRuntime('p','r',{verified:null})).rejects.toThrow();
 expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/projects/p/agents/r/runtime','/api/projects/p/agents/r/runtime?fresh=1']);
});

it.each(['unavailable','starting','stopped'])('does not force repeated confirmation for %s without a target',async status=>{
 const state={status,agentId:'pi',roleVersion:1,canStart:status==='stopped',continuity:'new'};
 const fetch=vi.fn(async(url:string)=>({ok:true,status:200,json:async()=>state}));
 vi.stubGlobal('fetch',fetch);
 await getProjectAgentRuntime('p','r',{verified:null});
 await getProjectAgentRuntime('p','r',{verified:null});
 expect(fetch.mock.calls.map(([url])=>url)).toEqual(Array(2).fill('/api/projects/p/agents/r/runtime'));
});

it('keeps fresh role metadata together with verified runtime and rejects wrong selections',async()=>{
 const project={id:role.projectId,name:'Renamed',description:'',rootPath:'/project',createdAt:'now',updatedAt:'now',version:2};
 const state={status:'running' as const,agentId:'pi',roleVersion:1,canStart:false,continuity:'existing' as const,
  target:{sessionId:'$1',sessionName:'s',windowId:'@1',paneId:'%1'}};
 const selection={project,role,runtime:state};
 const fetch=vi.fn().mockResolvedValueOnce(Response.json(selection))
  .mockResolvedValueOnce(Response.json({...selection,runtime:{...state,target:{...state.target,paneId:'%2'}}}))
  .mockResolvedValueOnce(Response.json({...selection,role:{...role,name:'New',version:2}}))
  .mockResolvedValueOnce(Response.json({...selection,project:{...project,id:'other'},runtime:{...state,status:'stopped'}}))
  .mockResolvedValueOnce(Response.json(state));
 vi.stubGlobal('fetch',fetch);
 const read=()=>getProjectAgentRuntime(project.id,role.id,{verified:state},'selection');
 expect(await read()).toEqual(selection);
 expect(fetch).toHaveBeenCalledTimes(1);
 expect(await read()).toEqual({...selection,role:{...role,name:'New',version:2}});
 const url='/api/projects/project%20%2F1/agents/role%20%2F1/runtime?include=selection';
 expect(fetch.mock.calls.map(([path])=>path)).toEqual([url,url,url+'&fresh=1']);
 await expect(read()).rejects.toThrow('Invalid Agent selection');
 expect(await read()).toBe(state);
});
