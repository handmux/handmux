import {afterEach,expect,it,vi} from 'vitest';
import {createProjectAgent,getProjectAgent,listProjectAgents,updateProjectAgent} from '../src/projectTask/api.js';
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
