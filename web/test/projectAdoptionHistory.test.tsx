import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import AdoptProjectItemSheet from '../src/components/AdoptProjectItemSheet.js';
import ProjectAgentSheet from '../src/components/ProjectAgentSheet.js';
import RenameModal from '../src/components/RenameModal.js';
import {useBackButton} from '../src/hooks/useBackButton.js';
import type {Project} from '../src/projectTask/contracts.js';
const project={id:'p',name:'Product',rootPath:'/repo'} as Project;
const role={id:'r',projectId:'p',name:'原始 Agent',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'};
const terminal={id:'t',projectId:'p',name:'原始终端',cwd:'/real/cwd',description:'',version:1,createdAt:'now',updatedAt:'now'};
const snapshot={terminal,runtime:{status:'running',operationId:'op'}};
const source={paneId:'%1',sourceToken:'source',sessionName:'desktop',windowName:'original',windowIndex:1,paneIndex:0};
vi.mock('../src/projectTask/api.js',()=>({
 listProjectAgentCandidates:vi.fn(async()=>[{...source,agentId:'new-provider',runId:'run'}]),adoptProjectAgent:vi.fn(async()=>role),
 listProjectTerminalCandidates:vi.fn(async()=>[{...source,currentCommand:'zsh'}]),adoptProjectTerminal:vi.fn(async()=>snapshot),
}));
afterEach(async()=>{cleanup();await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});});
function Harness({kind}:{kind:'agent'|'terminal'}){
 const [drawer,setDrawer]=useState(true),[stage,setStage]=useState<'pick'|'edit'|'done'>('pick');
 useBackButton(drawer,()=>setDrawer(false));
 useBackButton(kind==='terminal'&&stage==='edit',()=>setStage('done'));
 return <><div data-testid="main">Existing page</div>{drawer&&<div data-testid="drawer">{stage!=='pick'&&(kind==='agent'?role.name:terminal.name)}</div>}
  {stage==='pick'&&(kind==='agent'?<AdoptProjectItemSheet project={project} onClose={()=>setStage('done')} onAdopted={()=>setStage('edit')}/>
   :<AdoptProjectItemSheet project={project} kind="terminal" onClose={()=>setStage('done')} onAdopted={()=>setStage('edit')}/>)}
  {stage==='edit'&&(kind==='agent'?<ProjectAgentSheet project={project} role={role} confirmAdoption responsibilitiesLabel="描述" onClose={()=>setStage('done')} onSaved={()=>{}}/>
   :<RenameModal open title="终端配置" currentName={terminal.name} currentDescription="" onClose={()=>setStage('done')} onSubmit={()=>{}}/>)}
 </>;
}
it.each(['agent','terminal'] as const)('hands real Back history from the %s picker to its editor, retaining the original page and adopted item',async kind=>{
 render(<Harness kind={kind}/>);const main=screen.getByTestId('main');const session=await screen.findByRole('region',{name:'desktop'});fireEvent.click(within(session).getByRole('button',{name:/分屏 0/}));
 await screen.findByRole('textbox',{name:kind==='agent'?'名称':'新名称'});
 await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));history.back();await new Promise(resolve=>setTimeout(resolve,50));});
 expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer').textContent).toBe(kind==='agent'?role.name:terminal.name);expect(screen.getByTestId('main')).toBe(main);
 await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,50));});
 expect(screen.queryByTestId('drawer')).toBeNull();expect(screen.getByTestId('main')).toBe(main);
});
