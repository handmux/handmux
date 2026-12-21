import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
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
 const [drawer,setDrawer]=useState(true),[stage,setStage]=useState<'idle'|'pick'|'edit'|'done'>('idle');
 useBackButton(drawer,()=>setDrawer(false));
 useBackButton(kind==='terminal'&&stage==='edit',()=>setStage('done'));
 return <><div data-testid="main">Existing page</div>{drawer&&<div data-testid="drawer">{stage==='idle'
   ? <button onClick={()=>setStage('pick')}>Open picker</button>
   : stage!=='pick'&&(kind==='agent'?role.name:terminal.name)}</div>}
  {stage==='pick'&&(kind==='agent'?<AdoptProjectItemSheet project={project} onClose={()=>setStage('done')} onAdopted={()=>setStage('edit')}/>
   :<AdoptProjectItemSheet project={project} kind="terminal" onClose={()=>setStage('done')} onAdopted={()=>setStage('edit')}/>)}
  {stage==='edit'&&(kind==='agent'?<ProjectAgentSheet project={project} role={role} confirmAdoption responsibilitiesLabel="描述" onClose={()=>setStage('done')} onSaved={()=>{}}/>
   :<RenameModal open title="终端配置" currentName={terminal.name} currentDescription="" onClose={()=>setStage('done')} onSubmit={()=>{}}/>)}
 </>;
}
it.each(['agent','terminal'] as const)('hands real Back history from the %s picker to its editor, retaining the original page and adopted item',async kind=>{
 render(<Harness kind={kind}/>);
 const main=screen.getByTestId('main');
 const drawerId=history.state.overlayId;
 fireEvent.click(screen.getByRole('button',{name:'Open picker'}));
 const session=await screen.findByRole('region',{name:'desktop'});
 const row=within(session).getByRole('button',{name:/分屏 0/});
 const pickerId=history.state.overlayId;
 expect(pickerId).not.toBe(drawerId);
 fireEvent.click(row);
 expect(screen.getByRole('alertdialog')).toBeTruthy();
 history.back();
 await waitFor(()=>expect(screen.queryByRole('alertdialog')).toBeNull());
 expect(history.state.overlayId).toBe(pickerId);
 expect(screen.getByTestId('drawer').textContent).toBe('');
 expect(within(session).getByRole('button',{name:/分屏 0/})).toBe(row);

 fireEvent.click(row);
 const confirmationId=history.state.overlayId;
 fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button',{name:'移入项目'}));
 await screen.findByRole('textbox',{name:kind==='agent'?'名称':'新名称'});
 // Closing both the confirmation and picker unwinds their history entries before the editor pushes its own.
 await waitFor(()=>{
  expect(history.state?.overlayId).toBeDefined();
  expect([drawerId,pickerId,confirmationId]).not.toContain(history.state.overlayId);
 });
 history.back();
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
 expect(history.state.overlayId).toBe(drawerId);
 expect(screen.getByTestId('drawer').textContent).toBe(kind==='agent'?role.name:terminal.name);
 expect(screen.getByTestId('main')).toBe(main);
 history.back();
 await waitFor(()=>expect(screen.queryByTestId('drawer')).toBeNull());
 expect(screen.getByTestId('main')).toBe(main);
});
