import {cleanup, fireEvent, render, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import TerminalOverlays, {type TerminalOverlaysProps} from '../../components/TerminalOverlays.js';
import {PaneToolHosts} from './PaneToolHosts.js';
import {usePaneTools} from './PaneTools.js';

afterEach(cleanup);

const connection = {mode:'live', quality:'good', stableQuality:'good', rttMs:32, recoveryAt:null} as const;
const props: TerminalOverlaysProps = {
  desktop:true, ready:true, connected:true, configuredTransport:'live', connectionInfo:connection,
  transportFallback:null, transportOpen:false, transportNow:0, onTransportToggle:vi.fn(),
  inputFailure:null, dbgVisible:false, dbg:'', scrollInfo:'', selInfo:'', onResume:vi.fn(),
  altScreen:false, clipHint:null, onDismissClipHint:vi.fn(), onPageScroll:vi.fn(), onFitScreen:vi.fn(),
  locateOn:false, onToggleLocate:vi.fn(), selUI:null, onCopy:vi.fn(), selActionsRef:{current:null}, termRef:{current:null},
};

const actions = {
  splitPaneAction:vi.fn(), closeManagedPane:vi.fn(), splitWindowAction:vi.fn(),
  openPaneManagement:vi.fn(), refreshPaneMap:vi.fn(), manageSplit:vi.fn(),
};

function Cell({id='A', manage=true, solo=false, ...status}:Partial<TerminalOverlaysProps> & {id?:string;manage?:boolean;solo?:boolean}) {
  const tools = usePaneTools({id,label:id,canChange:true,chat:false,change:vi.fn(),
    actions:manage ? actions : undefined,maximize:solo ? undefined : vi.fn()});
  return <section onMouseDown={tools.onMouseDown} onContextMenu={tools.onContextMenu}>
    <PaneToolHosts.Provider value={tools.hosts}><TerminalOverlays {...props} {...status}/></PaneToolHosts.Provider>
    {tools.toolbar}
  </section>;
}

describe('desktop pane toolbar', () => {
  it('uses one pane-local connection control and replaces stale latency with status', () => {
    const view = render(<Cell/>);
    const bar = within(view.getByRole('group',{name:'A'}));
    expect(view.container.querySelector('.terminal-connection')).toBeNull();
    fireEvent.click(bar.getByText('32 ms'));
    expect(props.onTransportToggle).toHaveBeenCalledOnce();
    view.rerender(<Cell transportOpen/>);
    expect(view.getByRole('dialog',{name:'终端传输状态'})).toBeTruthy();
    view.rerender(<Cell connectionInfo={{...connection,mode:'snapshot'}}/>);
    expect(bar.getByText('快照')).toBeTruthy();
    view.rerender(<Cell connected={false}/>);
    expect(bar.getByText('重连中')).toBeTruthy();
    expect(view.queryByText('32 ms')).toBeNull();
    view.rerender(<Cell scrollInfo="History"/>);
    expect(bar.getByText('History')).toBeTruthy();
    view.rerender(<Cell scrollInfo="History" selInfo="Selection"/>);
    expect(bar.getByText('Selection')).toBeTruthy();
    expect(view.queryByText('History')).toBeNull();
  });
  it('keeps both split actions available on a single terminal', () => {
    const view = render(<Cell solo/>);
    fireEvent.click(view.getByRole('button',{name:'管理分屏'}));
    const menu = view.getByRole('dialog',{name:'分屏管理，A'});
    expect(menu.matches('.management-sheet.action-sheet')).toBe(true);
    expect([...menu.querySelectorAll('.sheet-action')].map(button=>button.textContent)).toEqual(['左右分屏','上下分屏']);
  });
  it('uses the same management dialog on right click and requires confirmation to close', () => {
    const view = render(<Cell/>);
    const section = view.container.querySelector('section')!;
    expect(fireEvent.mouseDown(section, {button:2})).toBe(false);
    expect(fireEvent.mouseDown(section, {button:0})).toBe(true);
    expect(fireEvent.mouseDown(view.getByRole('button',{name:'管理分屏'}), {button:2})).toBe(true);
    fireEvent.contextMenu(view.container.querySelector('section')!);
    const menu = within(view.getByRole('dialog',{name:'分屏管理，A'}));
    expect(menu.getByRole('button',{name:'最大化窗格'})).toBeTruthy();
    fireEvent.click(menu.getByRole('button',{name:'关闭此分屏'}));
    expect(actions.closeManagedPane).not.toHaveBeenCalled();
    const confirm = within(view.getByRole('alertdialog'));
    // Right-clicking a portal still bubbles through the pane in the React tree.
    fireEvent.contextMenu(view.getByRole('alertdialog'));
    expect(view.queryByRole('dialog', {name:'分屏管理，A'})).toBeNull();
    expect(view.getByRole('alertdialog')).toBeTruthy();
    fireEvent.click(confirm.getByRole('button',{name:'取消'}));
    expect(view.queryByRole('alertdialog')).toBeNull();
    expect(view.getByRole('dialog', {name:'分屏管理，A'})).toBeTruthy();
    expect(actions.closeManagedPane).not.toHaveBeenCalled();
  });
  it('splits only the clicked pane without opening the map, and respects permissions', () => {
    const view = render(<><Cell manage={false}/><Cell id="B"/></>);
    const a = within(view.getByRole('group',{name:'A'}));
    const b = within(view.getByRole('group',{name:'B'}));
    expect(a.queryByRole('button',{name:'左右分屏'})).toBeNull();
    expect(a.queryByRole('button',{name:'管理分屏'})).toBeNull();
    const more = b.getByRole('button',{name:'管理分屏'});
    for (const name of ['左右分屏','上下分屏']) {
      expect(view.queryByRole('button',{name})).toBeNull();
      fireEvent.click(more);
      fireEvent.click(within(view.getByRole('dialog',{name:'分屏管理，B'})).getByRole('button',{name}));
    }
    expect(actions.splitPaneAction.mock.calls).toEqual([['B','h',false],['B','v',false]]);
    expect(view.queryByRole('dialog')).toBeNull();
  });
});
