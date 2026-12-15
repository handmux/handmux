import {afterEach,expect,it,vi} from 'vitest';
import {listProjectTerminals,getProjectTerminal,createProjectTerminal,renameProjectTerminal,closeProjectTerminal,listProjectTerminalCandidates,adoptProjectTerminal} from '../src/projectTask/api.js';
const terminal={id:'t /',projectId:'p /',name:'debug',description:'',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'};
const snapshot={terminal,runtime:{status:'running',operationId:'op',target:{sessionId:'$1',sessionName:'hm-t-op',windowId:'@1',paneId:'%1'}}};
afterEach(()=>{vi.unstubAllGlobals()});
it('uses encoded stable terminal routes with only public metadata and versioned mutations',async()=>{
 const fetch=vi.fn(async(url:string,options:RequestInit)=>({status:200,ok:true,json:async()=>options?.method==='PATCH'?terminal:options?.method==='DELETE'?{closed:true}:url.endsWith('/terminals')&&options?.method!=='POST'?[snapshot]:snapshot}));vi.stubGlobal('fetch',fetch);
 expect(await listProjectTerminals('p /')).toEqual([snapshot]);expect(await getProjectTerminal('p /','t /')).toEqual(snapshot);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.anything());
 await createProjectTerminal('p /',{name:'debug',cwd:'/work',requestId:'one'});expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals',expect.objectContaining({method:'POST',body:'{"name":"debug","cwd":"/work","requestId":"one"}'}));
 await renameProjectTerminal('p /','t /','other',1);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.objectContaining({method:'PATCH',body:'{"name":"other","expectedVersion":1}'}));await closeProjectTerminal('p /','t /',1);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.objectContaining({method:'DELETE',body:'{"expectedVersion":1}'}));
});
it('preserves real terminal descriptions, normalizes an older missing description, and updates both fields',async()=>{
 const {description:_,...old}=terminal;
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>({...snapshot,terminal:old})})
  .mockResolvedValueOnce({status:200,ok:true,json:async()=>({...terminal,name:'构建终端',description:'运行开发服务',version:2})});vi.stubGlobal('fetch',fetch);
 expect((await getProjectTerminal('p /','t /')).terminal.description).toBe('');
 expect(await renameProjectTerminal('p /','t /','构建终端',1,'运行开发服务')).toMatchObject({name:'构建终端',description:'运行开发服务'});
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminals/t%20%2F',expect.objectContaining({method:'PATCH',body:'{"name":"构建终端","expectedVersion":1,"description":"运行开发服务"}'}));
});
it('lists plain terminal panes and adopts the exact selected source without automatic retries',async()=>{
 const candidate={paneId:'%12',sourceToken:'source',sessionName:'desktop',windowName:'开发 服务',windowIndex:2,paneIndex:1,currentCommand:'zsh'};
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>[candidate]})
  .mockResolvedValueOnce({status:200,ok:true,json:async()=>snapshot}).mockRejectedValueOnce(new Error('Lost response'));vi.stubGlobal('fetch',fetch);
 expect(await listProjectTerminalCandidates('p /')).toEqual([candidate]);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/terminal-candidates',expect.anything());
 const input={paneId:candidate.paneId,sourceToken:candidate.sourceToken,requestId:'retry-one'};
 expect(await adoptProjectTerminal('p /',input)).toEqual(snapshot);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F/adopt-terminal',expect.objectContaining({method:'POST',body:JSON.stringify(input)}));
 await expect(adoptProjectTerminal('p /',input)).rejects.toThrow();expect(fetch).toHaveBeenCalledTimes(3);
});
it('rejects malformed terminal candidates before they become selectable',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue({status:200,ok:true,json:async()=>[{paneId:'%1',sourceToken:'source',sessionName:'s',windowName:'w',windowIndex:0,paneIndex:0}]}));
 await expect(listProjectTerminalCandidates('p')).rejects.toThrow('Invalid Project Terminal candidate');
});
it('rejects malformed terminal targets and does not replay a lost creation response',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>({...snapshot,runtime:{...snapshot.runtime,target:{paneId:'%1'}}})}).mockRejectedValueOnce(Error('response lost'));vi.stubGlobal('fetch',fetch);
 await expect(getProjectTerminal('p','t')).rejects.toThrow('Invalid Project Terminal target');await expect(createProjectTerminal('p',{requestId:'one'})).rejects.toThrow();expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps verified dead terminals and requires a fresh read before restoring input',async()=>{
 const dead={terminal,runtime:{...snapshot.runtime,status:'dead' as const}};
 const fetch=vi.fn().mockResolvedValueOnce({ok:true,status:200,json:async()=>dead})
  .mockResolvedValueOnce({ok:true,status:200,json:async()=>snapshot})
  .mockRejectedValueOnce(Error('offline'));
 vi.stubGlobal('fetch',fetch);
 expect(await getProjectTerminal('p','t',{verified:dead})).toEqual(dead);
 expect(fetch).toHaveBeenCalledTimes(1);
 await expect(getProjectTerminal('p','t',{verified:dead})).rejects.toThrow();
 expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/projects/p/terminals/t','/api/projects/p/terminals/t','/api/projects/p/terminals/t?fresh=1']);
});

it('accepts a terminal rename without another tmux verification',async()=>{
 const renamed={...snapshot,terminal:{...terminal,name:'Renamed',version:2}};
 const fetch=vi.fn(async()=>({ok:true,status:200,json:async()=>renamed}));
 vi.stubGlobal('fetch',fetch);
 expect(await getProjectTerminal('p','t',{verified:{terminal,runtime:{...snapshot.runtime,status:'running'}}})).toEqual(renamed);
 expect(fetch).toHaveBeenCalledTimes(1);
});

it('confirms terminal exit before removing a tab even after a failed prior read',async()=>{
 const exited={terminal,runtime:{status:'exited',operationId:'op'}};
 const fetch=vi.fn().mockResolvedValueOnce({ok:true,status:200,json:async()=>exited})
  .mockResolvedValueOnce({ok:true,status:200,json:async()=>snapshot});
 vi.stubGlobal('fetch',fetch);
 expect(await getProjectTerminal('p','t',{verified:null})).toEqual(snapshot);
 expect(fetch.mock.calls.map(([url])=>url)).toEqual(['/api/projects/p/terminals/t','/api/projects/p/terminals/t?fresh=1']);
});

it('requests a fresh terminal list only for batch verification during recovery',async()=>{
 const fetch=vi.fn(async()=>({ok:true,status:200,json:async()=>[snapshot]}));
 vi.stubGlobal('fetch',fetch);
 await listProjectTerminals('p');
 await listProjectTerminals('p','fresh');
 expect(fetch.mock.calls.map(call=>String(call.at(0)))).toEqual(['/api/projects/p/terminals','/api/projects/p/terminals?fresh=1']);
});

it('verifies changed selections with fresh metadata and keeps plain terminal responses compatible',async()=>{
 const project={id:terminal.projectId,name:'Project',description:'',rootPath:'/project',createdAt:'now',updatedAt:'now',version:2};
 const selection={project,...snapshot};
 const fetch=vi.fn().mockResolvedValueOnce(Response.json(selection))
  .mockResolvedValueOnce(Response.json({...selection,runtime:{...snapshot.runtime,status:'exited'}}))
  .mockResolvedValueOnce(Response.json(selection))
  .mockResolvedValueOnce(Response.json({...selection,terminal:{...terminal,id:'other'},runtime:{...snapshot.runtime,status:'exited'}}))
  .mockResolvedValueOnce(Response.json(snapshot));
 vi.stubGlobal('fetch',fetch);
 const read=()=>getProjectTerminal(project.id,terminal.id,{verified:{...snapshot,runtime:{...snapshot.runtime,status:'running'}}},'selection');
 expect(await read()).toEqual(selection);
 expect(fetch).toHaveBeenCalledTimes(1);
 expect(await read()).toEqual(selection);
 const url='/api/projects/p%20%2F/terminals/t%20%2F?include=selection';
 expect(fetch.mock.calls.map(([path])=>path)).toEqual([url,url,url+'&fresh=1']);
 await expect(read()).rejects.toThrow('Invalid Terminal selection');
 expect(await read()).toEqual(snapshot);
});
