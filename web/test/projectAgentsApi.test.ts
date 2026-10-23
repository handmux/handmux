import {getSessions,getSessionTopology} from '../src/api.js';
import {afterEach,expect,it,vi} from 'vitest';
import {createProjectAgent,getProjectAgent,listProjectAgents,updateProjectAgent,getProjectAgentRuntime,startProjectAgent} from '../src/projectTask/api.js';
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
