import {afterEach,expect,it,vi} from 'vitest';
import {listProjectTerminals,getProjectTerminal,createProjectTerminal,renameProjectTerminal,closeProjectTerminal} from '../src/projectTask/api.js';
const terminal={id:'t /',projectId:'p /',name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'};
const snapshot={terminal,runtime:{status:'running',operationId:'op',target:{sessionId:'$1',sessionName:'hm-t-op',windowId:'@1',paneId:'%1'}}};
afterEach(()=>{vi.unstubAllGlobals()});
it('uses encoded stable terminal routes with only public metadata and versioned mutations',async()=>{
 const fetch=vi.fn(async(url:string,options:RequestInit)=>({status:200,ok:true,json:async()=>options?.method==='PATCH'?terminal:options?.method==='DELETE'?{closed:true}:url.endsWith('/terminals')&&options?.method!=='POST'?[snapshot]:snapshot}));vi.stubGlobal('fetch',fetch);
 expect(await listProjectTerminals('p /')).toEqual([snapshot]);expect(await getProjectTerminal('p /','t /')).toEqual(snapshot);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.anything());
 await createProjectTerminal('p /',{name:'debug',cwd:'/work',requestId:'one'});expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals',expect.objectContaining({method:'POST',body:'{"name":"debug","cwd":"/work","requestId":"one"}'}));
 await renameProjectTerminal('p /','t /','other',1);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.objectContaining({method:'PATCH',body:'{"name":"other","expectedVersion":1}'}));await closeProjectTerminal('p /','t /',1);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.objectContaining({method:'DELETE',body:'{"expectedVersion":1}'}));
});
it('rejects malformed terminal targets and does not replay a lost creation response',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>({...snapshot,runtime:{...snapshot.runtime,target:{paneId:'%1'}}})}).mockRejectedValueOnce(Error('response lost'));vi.stubGlobal('fetch',fetch);
 await expect(getProjectTerminal('p','t')).rejects.toThrow('Invalid Project Terminal target');await expect(createProjectTerminal('p',{requestId:'one'})).rejects.toThrow();expect(fetch).toHaveBeenCalledTimes(2);
});
