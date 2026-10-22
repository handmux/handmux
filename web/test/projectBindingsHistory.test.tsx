import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import AddProjectSheet from '../src/components/AddProjectSheet.js';
import {useBackButton} from '../src/hooks/useBackButton.js';
vi.mock('../src/components/FileBrowser.jsx',()=>({default:()=> <div>Directory choices</div>}));
afterEach(cleanup);
function Harness(){
 const [drawer,setDrawer]=useState(true);const [sheet,setSheet]=useState(false);
 useBackButton(drawer,()=>setDrawer(false));
 return <><div data-testid="main">%1</div>{drawer&&<div data-testid="drawer"><button onClick={()=>setSheet(true)}>Open sheet</button></div>}
 <AddProjectSheet open={sheet} onClose={()=>setSheet(false)} onSubmit={()=>{}}/></>;
}
async function back(){await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,40));});}
it('keeps one sheet history entry through create and nested directory Back before closing Drawer',async()=>{
 const push=vi.spyOn(history,'pushState');render(<Harness/>);const main=screen.getByTestId('main');
 fireEvent.click(screen.getByText('Open sheet'));const sheetPushes=push.mock.calls.length;
 fireEvent.click(screen.getByText('新建项目'));expect(push).toHaveBeenCalledTimes(sheetPushes);
 fireEvent.change(screen.getByRole('textbox',{name:'名称'}),{target:{value:'Draft'}});
 fireEvent.change(screen.getByRole('textbox',{name:'描述'}),{target:{value:'Keep me'}});
 fireEvent.click(screen.getByRole('button',{name:'目录'}));expect(screen.getByText('Directory choices')).toBeTruthy();
 await back();expect(screen.queryByText('Directory choices')).toBeNull();expect((screen.getByRole('textbox',{name:'名称'}) as HTMLInputElement).value).toBe('Draft');
 expect((screen.getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement).value).toBe('Keep me');
 await back();expect(screen.getByText('新建项目')).toBeTruthy();expect(screen.queryByRole('textbox',{name:'名称'})).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();
 await back();expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByTestId('drawer')).toBeTruthy();
 await back();expect(screen.queryByTestId('drawer')).toBeNull();expect(screen.getByTestId('main')).toBe(main);
});
