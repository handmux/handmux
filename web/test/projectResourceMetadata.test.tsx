import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import ProjectPage from '../src/projectTask/ProjectPage.js';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import type {ProjectItem} from '../src/projectTask/projectItems.js';
afterEach(cleanup);
const role={id:'a',projectId:'p',name:'代码审查',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'};
const terminal={id:'t',projectId:'p',name:'开发服务',cwd:'/repo',description:'',version:1,createdAt:'now',updatedAt:'now'};
function page(description:string,legacy=false){
 const {description:_,...oldTerminal}=terminal;
 const items:ProjectItem[]=[{kind:'agent',id:role.id,name:role.name,role:{...role,responsibilities:description}},
  {kind:'terminal',id:terminal.id,name:terminal.name,snapshot:{terminal:legacy?oldTerminal:{...terminal,description},runtime:{status:'running',operationId:'op'}}}];
 return render(<AgentCatalogProvider loaded descriptors={[{id:role.agentId,label:'New Provider',capabilities:{conversation:false,inbox:false,interaction:false,subscriptionUsage:false}}]}>
  <ProjectPage projectId={role.projectId} tab="resources" scrollPositions={{tasks:0,resources:0,settings:0}} onTabChange={()=>{}} onScrollChange={()=>{}} items={items}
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
