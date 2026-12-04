import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import ProjectPage from '../src/projectTask/ProjectPage.js';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import type {ProjectItem} from '../src/projectTask/projectItems.js';
afterEach(cleanup);
const role={id:'a',projectId:'p',name:'代码审查',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'};
const terminal={id:'t',projectId:'p',name:'开发服务',cwd:'/repo',description:'',version:1,createdAt:'now',updatedAt:'now'};
function page(description:string,legacy=false,projectDescription=''){
 const {description:_,...oldTerminal}=terminal;
 const items:ProjectItem[]=[{kind:'agent',id:role.id,name:role.name,role:{...role,responsibilities:description}},
  {kind:'terminal',id:terminal.id,name:terminal.name,snapshot:{terminal:legacy?oldTerminal:{...terminal,description},runtime:{status:'running',operationId:'op'}}}];
 return render(<AgentCatalogProvider loaded descriptors={[{id:role.agentId,label:'New Provider',capabilities:{conversation:false,inbox:false,interaction:false,subscriptionUsage:false}}]}>
  <ProjectPage projectId={role.projectId} description={projectDescription} repositoryRoot={null} onOpenGit={()=>{}}
   scrollTop={0} onScrollChange={()=>{}} onOpenSettings={()=>{}} items={items}
   agentsState={{loaded:true,loading:false,error:null}} terminalsState={{loaded:true,loading:false,error:null}} onSelectItem={()=>{}} onManageItem={()=>{}} onAddAgent={()=>{}} onAddTerminal={()=>{}}/>
 </AgentCatalogProvider>);
}
it.each(['',' \n\t '])('keeps both project resources at two lines with a quiet empty description for %j',description=>{
 const view=page(description);expect(screen.getAllByText('未填写')).toHaveLength(2);
 for(const copy of view.container.querySelectorAll('.project-resource-copy')){
  expect(copy.children).toHaveLength(2);expect(copy.children[1]?.textContent).toBe('未填写');expect(copy.children[1]?.classList.contains('is-empty')).toBe(true);
 }
 expect(screen.queryByText('/repo')).toBeNull();
 expect(screen.queryByText('New Provider')).toBeNull();
 expect(screen.getByRole('img',{name:'New Provider'})).toBeTruthy();
});
it('shows real descriptions in a single summary line and treats an old missing terminal description as empty',()=>{
 const description='审查实现和回归测试。'.repeat(30);const view=page(description,true);
 const summaries=view.container.querySelectorAll('.project-resource-description');expect(summaries).toHaveLength(2);
 expect(summaries[0]?.textContent).toBe(description);expect(summaries[0]?.getAttribute('title')).toBe(description);
 expect(summaries[1]?.textContent).toBe('未填写');
});
it('offers to expand the project description only while it overflows three lines',()=>{
 let onResize: ResizeObserverCallback | undefined;
 vi.stubGlobal('ResizeObserver',class {
  constructor(callback:ResizeObserverCallback){onResize=callback;}
  observe(){}
  disconnect(){}
 });
 try {
  const text='项目在窄屏上的完整描述。'.repeat(30);
  page('',false,text);
  const description=screen.getByText(text);
  let height=72;
  Object.defineProperty(description,'scrollHeight',{configurable:true,get:()=>height});
  description.style.lineHeight='24px';
  const resize=()=>act(()=>onResize?.([],{} as ResizeObserver));

  resize();
  expect(screen.queryByRole('button',{name:'展开'})).toBeNull();
  height=96;
  resize();
  const expand=screen.getByRole('button',{name:'展开'});
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(expand);
  expect(screen.getByRole('button',{name:'收起'}).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:'收起'}));
  expect(screen.getByRole('button',{name:'展开'}).getAttribute('aria-expanded')).toBe('false');
  height=72;
  resize();
  expect(screen.queryByRole('button',{name:'展开'})).toBeNull();
 } finally {
  cleanup();
  vi.unstubAllGlobals();
 }
});
