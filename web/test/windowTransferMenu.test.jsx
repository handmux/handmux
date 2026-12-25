import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ManagementSheets } from '../src/features/terminal/ManagementSheets.js';
import { getSessionTopology } from '../src/api.js';
import { acceptsWindow } from '../src/features/terminal/windowTransfer.js';
import { t } from '../src/i18n/index.js';

vi.mock('../src/api.js', () => ({getSessionTopology:vi.fn()}));
afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  // The overlay history owner unwinds its entries via asynchronous navigation.
  await waitFor(() => expect(history.state?.overlayId).toBeUndefined());
});

const session = {name:'work',id:'$1',epoch:'12:34'};
const target = {name:'test',id:'$2',epoch:'12:34'};
const other = {name:'private',id:'$3',epoch:'12:34',projectOwned:true};
const win = {id:'@1',name:'code',panes:2};
const dest = {id:'@3',name:'other',panes:1};
const button = name => screen.getByRole('button',{name:t(name)});

function menu({desktop=false,last=false,sessions=[session,target,other]}={}) {
  getSessionTopology.mockResolvedValue([{session:target,windows:[dest]}]);
  const managed = {...win, managementOwner:Symbol(), manageSession:session, transferSessions:sessions,
    manageSessionWindows:last?[win]:[win,{id:'@2',name:'shell',panes:1}]};
  const transferDrawerWindow = vi.fn();
  render(<ManagementSheets current={null} management={{manageWindow:managed,setManageWindow:vi.fn()}}
    windows={{desktop,bound:sessions.map(row=>row.name),transferDrawerWindow}}
    panes={{}} resize={{windowSizeControls:()=>null}} setRenameTarget={vi.fn()}/>);
  return transferDrawerWindow;
}

describe('window transfer menu',()=>{
  it('uses a single mobile sheet, preserves the action order and appends on selection',async()=>{
    const move = menu();
    const dialog = screen.getByRole('dialog');
    expect(button('app.windowDown').parentElement.nextElementSibling).toBe(button('app.transferTo'));
    expect(getSessionTopology).not.toHaveBeenCalled();
    fireEvent.click(button('app.transferTo'));
    await screen.findByText('test');
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(getSessionTopology).toHaveBeenCalledWith([target.id]);
    expect(screen.getByText('test').parentElement.querySelector('small').textContent).toBe('1');
    fireEvent.click(button('common.back'));
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(button('app.transferTo'));
    fireEvent.click(await screen.findByText('test'));
    expect(move).toHaveBeenCalledWith(session,target,expect.objectContaining(win),undefined,false);
  });
  it('keeps the parent menu on desktop and confirms only the last window',async()=>{
    const move = menu({desktop:true,last:true});
    const trigger = button('app.transferTo');
    expect(trigger.querySelector('svg')).toBeNull();
    fireEvent.keyDown(trigger,{key:'ArrowRight'});
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const destination = await screen.findByText('test');
    expect(trigger.isConnected).toBe(true);
    expect(destination.closest('.window-transfer-submenu')).not.toBeNull();
    fireEvent.click(destination);
    expect(screen.getByRole('alertdialog').textContent).toContain('work');
    fireEvent.keyDown(window,{key:'Escape'});
    await waitFor(()=>expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(destination);
    fireEvent.click(button('app.transferMove'));
    expect(move).toHaveBeenCalledWith(session,target,expect.objectContaining(win),undefined,true);
  });
  it('hides the option with no compatible destination',()=>{
    menu({sessions:[session,other,{...target,epoch:'different'}]});
    expect(screen.queryByText(t('app.transferTo'))).toBeNull();
  });
  it('accepts only manageable sessions on the same Rex instance',()=>{
    const source = {name:'rex:session:a',id:'rex:s:one:a',backend:'rex'};
    const destination = {name:'rex:session:b',id:'rex:s:one:b',backend:'rex'};
    expect(acceptsWindow(source,session)).toBe(false);
    expect(acceptsWindow(source,{...destination,id:'rex:s:two:b'})).toBe(false);
    expect(acceptsWindow(source,{...destination,capabilities:{manage:false}})).toBe(false);
    expect(acceptsWindow(source,destination)).toBe(true);
  });
});
