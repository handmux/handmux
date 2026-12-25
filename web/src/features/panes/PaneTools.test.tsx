import {cleanup, fireEvent, render, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import TerminalOverlays, {type TerminalOverlaysProps} from '../../components/TerminalOverlays.js';
import {PaneStatusHost} from './PaneStatusHost.js';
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

function Cell({id='A', manage=true, ...status}:Partial<TerminalOverlaysProps> & {id?:string;manage?:boolean}) {
  const tools = usePaneTools({id,label:id,canChange:true,chat:false,change:vi.fn(),
    actions:manage ? actions : undefined,maximize:vi.fn()});
  return <section onContextMenu={tools.onContextMenu}>
    <PaneStatusHost.Provider value={tools.statusHost}><TerminalOverlays {...props} {...status}/></PaneStatusHost.Provider>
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
  it('splits only the clicked pane without opening the map, and respects permissions', () => {
    const view = render(<><Cell manage={false}/><Cell id="B"/></>);
    const a = within(view.getByRole('group',{name:'A'}));
    const b = within(view.getByRole('group',{name:'B'}));
    expect(a.queryByRole('button',{name:'左右分屏'})).toBeNull();
    expect(a.queryByRole('button',{name:'管理分屏'})).toBeNull();
    fireEvent.click(b.getByRole('button',{name:'左右分屏'}));
    fireEvent.click(b.getByRole('button',{name:'上下分屏'}));
    expect(actions.splitPaneAction.mock.calls).toEqual([['B','h',false],['B','v',false]]);
    expect(view.queryByRole('dialog')).toBeNull();
  });
});
