import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import ProjectPage from '../src/projectTask/ProjectPage.js';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import type {ProjectItem} from '../src/projectTask/projectItems.js';
afterEach(cleanup);
const role={id:'a',projectId:'p',name:'代码审查',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'};
const terminal={id:'t',projectId:'p',name:'开发服务',cwd:'/repo',description:'',version:1,createdAt:'now',updatedAt:'now'};
function page(description:string,legacy=false,projectDescription='',desktop=false){
 const {description:_,...oldTerminal}=terminal;
 const items:ProjectItem[]=[{kind:'agent',id:role.id,name:role.name,role:{...role,responsibilities:description}},
  {kind:'terminal',id:terminal.id,name:terminal.name,snapshot:{terminal:legacy?oldTerminal:{...terminal,description},runtime:{status:'running',operationId:'op'}}}];
 return render(<AgentCatalogProvider loaded descriptors={[{id:role.agentId,label:'New Provider',capabilities:{conversation:false,inbox:false,interaction:false,subscriptionUsage:false}}]}>
  <ProjectPage desktop={desktop} projectId={role.projectId} description={projectDescription} repositoryRoot={null} onOpenGit={()=>{}}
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
it.each([false,true])('uses mobile overview and three description lines unless desktop=%s',desktop=>{
 let onResize: ResizeObserverCallback | undefined;
 vi.stubGlobal('ResizeObserver',class {
  constructor(callback:ResizeObserverCallback){onResize=callback;}
  observe(){}
  disconnect(){}
 });
 try {
  const text='项目在窄屏上的完整描述。'.repeat(30);
  const view=page('',false,text,desktop);
  expect(view.container.querySelectorAll('.project-overview-counts dd')).toHaveLength(desktop ? 0 : 2);
  expect(view.container.querySelectorAll('.project-resource-count')).toHaveLength(desktop ? 2 : 0);
  const description=screen.getByText(text);
  let height=24;
  Object.defineProperty(description,'scrollHeight',{configurable:true,get:()=>height});
  description.style.lineHeight='24px';
  const resize=()=>act(()=>onResize?.([],{} as ResizeObserver));

  resize();
  expect(screen.queryByRole('button',{name:'展开'})).toBeNull();
  height=desktop ? 48 : 72;
  if (!desktop) {
   resize();
   expect(screen.queryByRole('button',{name:'展开'})).toBeNull();
   height=96;
  }
  resize();
  const expand=screen.getByRole('button',{name:'展开'});
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(expand);
  expect(screen.getByRole('button',{name:'收起'}).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:'收起'}));
  expect(screen.getByRole('button',{name:'展开'}).getAttribute('aria-expanded')).toBe('false');
  height=24;
  resize();
  expect(screen.queryByRole('button',{name:'展开'})).toBeNull();
 } finally {
  cleanup();
  vi.unstubAllGlobals();
 }
});
it('filters only current project cards, restores scroll, and clears after a confirmed final resolution',()=>{
 const onChange=vi.fn();
 const state={loaded:true,loading:false,error:null};
 const items: ProjectItem[]=[
  {kind:'agent',id:role.id,name:role.name,role},
  {kind:'agent',id:'other',name:'其他',role:{...role,id:'other',name:'其他'}},
  {kind:'terminal',id:terminal.id,name:terminal.name,snapshot:{terminal,runtime:{status:'running',operationId:'op'}}},
 ];
 const show=(needs:boolean,error:boolean,reconnecting=false,loading=false,initial=false)=>(
  <AgentCatalogProvider loaded descriptors={[]}>
   <ProjectPage desktop projectId="p" description="" repositoryRoot={null} onOpenGit={()=>{}}
    initialAttentionOnly={initial} onAttentionOnlyChange={onChange} inboxReconnecting={reconnecting}
    inboxStatus={{view:'needs',agents:{a:needs?'needs':'working',foreign:'needs'},terminals:{t:error?'error':'done'}}}
    scrollTop={80} onScrollChange={()=>{}} onOpenSettings={()=>{}} items={items} agentsState={{...state,loading}}
    terminalsState={state} onSelectItem={()=>{}} onManageItem={()=>{}} onAddAgent={()=>{}} onAddTerminal={()=>{}}/>
  </AgentCatalogProvider>
 );
 const first=render(show(true,true));
 const scroll=screen.getByRole('region',{name:'项目'});
 scroll.scrollTop=128;
 fireEvent.scroll(scroll);
 fireEvent.click(screen.getByRole('button',{name:'需要你 1 · 异常 1'}));
 expect(onChange).toHaveBeenLastCalledWith(true);
 expect(screen.getByText('1/2')).toBeTruthy();
 expect(screen.getByText('1/1')).toBeTruthy();
 expect(screen.queryByText('其他')).toBeNull();
 fireEvent.click(screen.getByText('显示全部'));
 expect(scroll.scrollTop).toBe(128);
 expect(screen.getByText('其他')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'需要你 1 · 异常 1'}));
 first.unmount();
 const returned=render(show(false,true,false,false,true));
 expect(screen.getByText('0/2')).toBeTruthy();
 expect(returned.container.querySelector('.project-resource-empty')).toBeNull();
 returned.rerender(show(false,false,true));
 expect(screen.getByText('显示全部')).toBeTruthy();
 returned.rerender(show(false,false,false,true));
 expect(screen.getByText('显示全部')).toBeTruthy();
 returned.rerender(show(false,false));
 expect(onChange).toHaveBeenLastCalledWith(false);
 expect(screen.queryByText('显示全部')).toBeNull();
 expect(screen.getByText('其他')).toBeTruthy();
 expect(screen.getByRole('region',{name:'项目'}).scrollTop).toBe(80);
});
