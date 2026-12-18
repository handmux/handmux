import {afterEach,expect,it,vi} from 'vitest';
import {archiveProject,getProject,listProjects,renameProject,updateProject} from '../src/projectTask/api.js';
const project={id:'p /',name:'Project',rootPath:'/repo',description:'Description',version:1,repositoryRoot:null,defaultAgent:null,executionMode:'project-root',archivedAt:null,createdAt:'now',updatedAt:'now'};
afterEach(()=>vi.unstubAllGlobals());
it('encodes settings PATCH, preserves optional-field boundaries and retains rename signature',async()=>{
 const fetch=vi.fn(async()=>({status:200,ok:true,json:async()=>project}));vi.stubGlobal('fetch',fetch);
 expect(await updateProject('p /',{description:'Line1\nLine2'},1)).toEqual(project);
 expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F',expect.objectContaining({method:'PATCH',body:'{"description":"Line1\\nLine2","expectedVersion":1}'}));
 await renameProject('p /','Name',2);expect(fetch).toHaveBeenLastCalledWith('/api/projects/p%20%2F',expect.objectContaining({method:'PATCH',body:'{"name":"Name","expectedVersion":2}'}));
 expect(await getProject('p /')).toEqual(project);
 fetch.mockResolvedValueOnce({status:200,ok:true,json:async()=>[project]} as any);expect(await listProjects()).toEqual([project]);
});
it('requires the description field and propagates a conflict without replay',async()=>{
 const {description:_,...invalid}=project;const fetch=vi.fn().mockResolvedValueOnce({status:200,ok:true,json:async()=>invalid}).mockResolvedValueOnce({status:409,ok:false,json:async()=>({code:'VERSION_CONFLICT',error:'Changed'})});vi.stubGlobal('fetch',fetch);
 await expect(getProject('p')).rejects.toThrow('Invalid Project response');await expect(updateProject('p',{description:'Draft'},1)).rejects.toMatchObject({status:409,code:'VERSION_CONFLICT'});expect(fetch).toHaveBeenCalledTimes(2);
});
it('requests session shutdown only for confirmed project deletion', async () => {
  const fetch = vi.fn(async () => ({ status: 200, ok: true, json: async () => project }));
  vi.stubGlobal('fetch', fetch);
  await archiveProject('p', 1);
  expect(fetch).toHaveBeenLastCalledWith('/api/projects/p/archive', expect.objectContaining({ body: '{"expectedVersion":1}' }));
  await archiveProject('p', 1, { closeSessions: true });
  expect(fetch).toHaveBeenLastCalledWith('/api/projects/p/archive', expect.objectContaining({ body: '{"expectedVersion":1,"closeSessions":true}' }));
});
