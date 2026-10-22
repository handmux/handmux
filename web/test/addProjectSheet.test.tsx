import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import AddProjectSheet from '../src/components/AddProjectSheet.js';
vi.mock('../src/components/FileBrowser.jsx',()=>({default:({onPick}:{onPick:(path:string)=>void})=><><button onClick={()=>onPick('/repo/first')}>Pick first</button><button onClick={()=>onPick('/repo/second')}>Pick second</button></>}));
afterEach(cleanup);
const name=()=>screen.getByRole('textbox',{name:'名称'});
const description=()=>screen.getByRole('textbox',{name:'描述'});
const newProject=()=>fireEvent.click(screen.getByText('新建项目'));
const choose=()=>fireEvent.click(screen.getByRole('button',{name:/目录/}));
const submit=()=>fireEvent.click(screen.getByRole('button',{name:'添加'}));
describe('Add Project form',()=>{
 it('chooses directories without saving and only defaults an unedited name',async()=>{
  const onSubmit=vi.fn();render(<AddProjectSheet open onClose={()=>{}} onSubmit={onSubmit}/>);
  newProject();expect(name()).toBeTruthy();expect(description()).toBeTruthy();choose();fireEvent.click(screen.getByText('Pick first'));
  expect((name() as HTMLInputElement).value).toBe('first');expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.change(name(),{target:{value:'My project'}});fireEvent.change(description(),{target:{value:'Project purpose'}});
  choose();fireEvent.click(screen.getByText('Pick second'));
  expect((name() as HTMLInputElement).value).toBe('My project');expect((description() as HTMLTextAreaElement).value).toBe('Project purpose');
  await act(async()=>submit());expect(onSubmit).toHaveBeenCalledWith({name:'My project',rootPath:'/repo/second',description:'Project purpose'});
 });
 it('retains all fields on failure and guards immediate repeated submit',async()=>{
  let reject!:(error:Error)=>void;const onSubmit=vi.fn(()=>new Promise<void>((_,r)=>{reject=r;}));
  render(<AddProjectSheet open onClose={()=>{}} onSubmit={onSubmit}/>);newProject();choose();fireEvent.click(screen.getByText('Pick first'));
  fireEvent.change(description(),{target:{value:'Keep this'}});const button=screen.getByRole('button',{name:'添加'});fireEvent.click(button);fireEvent.click(button);expect(onSubmit).toHaveBeenCalledTimes(1);
  await act(async()=>reject(new Error('Disk full; free space and retry')));
  expect(screen.getByRole('alert').textContent).toContain('Disk full');expect((name() as HTMLInputElement).value).toBe('first');
  expect((description() as HTMLTextAreaElement).value).toBe('Keep this');expect(screen.getByText('/repo/first')).toBeTruthy();
 });
 it('cancels only the directory picker and resets the draft when reopened',()=>{
  const onSubmit=vi.fn();const props={open:true,onClose:vi.fn(),onSubmit};const view=render(<AddProjectSheet {...props}/>);newProject();
  fireEvent.change(name(),{target:{value:'Draft'}});choose();
  const dialogs=screen.getAllByRole('dialog');fireEvent.click(dialogs[dialogs.length-1]!.querySelector('.settings-close')!);
  expect((name() as HTMLInputElement).value).toBe('Draft');expect(onSubmit).not.toHaveBeenCalled();
  view.rerender(<AddProjectSheet {...props} open={false}/>);view.rerender(<AddProjectSheet {...props}/>);
  expect(screen.getByText('新建项目')).toBeTruthy();newProject();expect((name() as HTMLInputElement).value).toBe('');expect((description() as HTMLTextAreaElement).value).toBe('');
 });
});
