import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import RenameModal from '../src/components/RenameModal.jsx';

let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (props) => act(async () => root.render(<RenameModal {...props} />));
const fire = (node, type) => act(async () => { node.dispatchEvent(new MouseEvent(type, { bubbles: true })); });
const settle = async () => { await act(async () => {}); await act(async () => {}); };
// React tracks the controlled value via the native setter; set then fire `input` so onChange runs.
const typeInto = (node, text) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype, 'value').set;
  setter.call(node, text);
  node.dispatchEvent(new Event('input', { bubbles: true }));
});

const base = {
  open: true, title: '重命名窗口', currentName: 'old', onClose: vi.fn(), onSubmit: vi.fn(async () => {}), inset: 0,
};

describe('RenameModal', () => {
  it('prefills the input with the current name', async () => {
    await render({ ...base });
    expect(container.querySelector('.bind-input').value).toBe('old');
  });

  it('submits the trimmed new name', async () => {
    const onSubmit = vi.fn(async () => {});
    await render({ ...base, onSubmit });
    await typeInto(container.querySelector('.bind-input'), 'build-2');
    await fire(container.querySelector('.bind-confirm'), 'click');
    await settle();
    expect(onSubmit).toHaveBeenCalledWith('build-2');
    expect(container.querySelector('.bind-error')).toBeNull();
  });

  it('rejects a blank or invalid name without calling onSubmit', async () => {
    const onSubmit = vi.fn(async () => {});
    await render({ ...base, onSubmit });
    await typeInto(container.querySelector('.bind-input'), '   ');
    await fire(container.querySelector('.bind-confirm'), 'click');
    await settle();
    await typeInto(container.querySelector('.bind-input'), 'bad name');
    await fire(container.querySelector('.bind-confirm'), 'click');
    await settle();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.querySelector('.bind-error')).not.toBeNull();
  });

  it('shows the thrown error message and re-enables the button on failure', async () => {
    const onSubmit = vi.fn(async () => { throw new Error('该名已存在'); });
    await render({ ...base, onSubmit });
    await fire(container.querySelector('.bind-confirm'), 'click'); // currentName 'old' is valid
    await settle();
    expect(container.querySelector('.bind-error').textContent).toContain('该名已存在');
    expect(container.querySelector('.bind-confirm').disabled).toBe(false);
  });

  it('supports project validation without terminal ASCII restrictions',async()=>{
    const onSubmit=vi.fn();await render({...base,onSubmit,validateName:name=>name.length>0&&name.length<=120,nameRule:'项目名最多120字'});
    await typeInto(container.querySelector('.bind-input'),'字'.repeat(121));await fire(container.querySelector('.bind-confirm'),'click');expect(onSubmit).not.toHaveBeenCalled();
    await typeInto(container.querySelector('.bind-input'),'研发 项目');await fire(container.querySelector('.bind-confirm'),'click');expect(onSubmit).toHaveBeenCalledWith('研发 项目');
  });
  it('returns null when open=false', async () => {
    await render({ ...base, open: false });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
  it('edits an optional terminal description and Chinese name in the existing form',async()=>{
    const onSubmit=vi.fn();await render({...base,currentName:'开发 服务',currentDescription:'旧描述',nameLabel:'名称',onSubmit,validateName:name=>name.length>0&&name.length<=120,nameRule:'名称不能为空',footer:<div>/real/cwd</div>});
    expect(container.querySelector('textarea').value).toBe('旧描述');expect(container.textContent).toContain('/real/cwd');
    expect(container.querySelector('[role="dialog"]').classList.contains('bind-session-sheet')).toBe(true);
    expect(container.querySelector('.bind-sheet-body textarea')).toBeTruthy();expect(container.querySelector('.settings-head').children).toHaveLength(3);
    await typeInto(container.querySelector('input'),'构建终端');await typeInto(container.querySelector('textarea'),'');
    await fire(container.querySelector('.bind-confirm'),'click');expect(onSubmit).toHaveBeenCalledWith('构建终端','');
  });

  it('clicking 取消 calls onClose', async () => {
    const onClose = vi.fn();
    await render({ ...base, onClose });
    await fire(container.querySelector('.fontbtn'), 'click');
    expect(onClose).toHaveBeenCalled();
  });

  it('Enter key in the input submits a valid name', async () => {
    const onSubmit = vi.fn(async () => {});
    await render({ ...base, onSubmit });
    await typeInto(container.querySelector('.bind-input'), 'build-9');
    await act(async () => {
      container.querySelector('.bind-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(onSubmit).toHaveBeenCalledWith('build-9');
  });
  it('does not save while Enter confirms a composed CJK name',async()=>{
    const onSubmit=vi.fn();await render({...base,currentName:'开发服务',currentDescription:'',onSubmit,validateName:name=>!!name});
    const input=container.querySelector('input');
    await act(async()=>{input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));});
    await act(async()=>{input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true}));});
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async()=>{input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
    expect(onSubmit).toHaveBeenCalledWith('开发服务','');
  });
});
