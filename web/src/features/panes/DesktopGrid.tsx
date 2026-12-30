import {PaneToolHosts} from './PaneToolHosts.js';
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement} from 'react';
import Dropdown from '../../components/Dropdown.js';
import {useWorkspaceRefs} from '../../app/useWorkspaceRefs.js';
import {useSurface} from '../../workspace/useSurface.js';
import type {CurrentWorkspace} from '../../workspace/types.js';
import {useConversationTarget} from '../conversation/useConversationTarget.js';
import {useRecovery} from '../conversation/useRecovery.js';
import {useConversationAccess} from '../conversation/useConversationAccess.js';
import {useConversationControls} from '../conversation/useConversationControls.js';
import {useConversationCommands} from '../conversation/useConversationCommands.js';
import {ConversationPane} from '../conversation/ConversationPane.js';
import {ConversationDock} from '../conversation/ConversationDock.js';
import {TerminalPane} from '../terminal/TerminalPane.js';
import {TerminalDock} from '../terminal/TerminalDock.js';
import {useTerminalInputQueue} from '../terminal/useTerminalInputQueue.js';
import type {useTerminalManagement} from '../terminal/useTerminalManagement.js';
import type {useManagementState} from '../terminal/useManagementState.js';
import type {useTopologyUpdates} from '../../workspace/useTopologyUpdates.js';
import type {useWindowSelection} from '../session/useWindowSelection.js';
import type {WorkspaceLens} from '../../components/LensSwitch.js';
import {terminalPaneLabel, terminalPaneTypeLabel, terminalSessionCapabilities, terminalWindowScope} from '../../terminalSessions.js';
import {t} from '../../i18n';
import {desktopGeometry, type Cell} from './desktopGeometry.js';
import {PaneDivider} from './PaneDivider.js';
import {useDesktopResize} from './useDesktopResize.js';
import {useDesktopScale} from './useDesktopScale.js';
import {usePaneTools} from './PaneTools.js';
import './desktopPanes.css';

type From<T extends (arg: never) => unknown> = Parameters<T>[0];
type Shared = From<typeof useSurface> & From<typeof useRecovery> & From<typeof useConversationAccess>
  & From<typeof useConversationControls> & From<typeof ConversationPane> & From<typeof ConversationDock>
  & From<typeof TerminalPane> & From<typeof TerminalDock> & From<typeof useTerminalInputQueue>;
export type DesktopContext = Omit<Shared, 'conversationTarget'|'conversationCommands'|'conversationControls'|'conversationAccess'> & {
  management: Pick<ReturnType<typeof useManagementState>,'windowGeometryRevisionRef'>;
  terminalManagement: Pick<ReturnType<typeof useTerminalManagement>,'paneManagement'>;
  topologyUpdates: Pick<ReturnType<typeof useTopologyUpdates>,'refreshPanes'>;
  windowSelection: Pick<ReturnType<typeof useWindowSelection>,'selectPane'>;
  surface: ReturnType<typeof useSurface>;
};

// Retain a visible draft and mounted cells when a split closes, until leaving this window.
export function useDesktopGridMode(current:CurrentWorkspace|null, enabled:boolean) {
  const last = useRef<string|null>(null);
  const scope = enabled && current && current.panes.length ? terminalWindowScope(current.session,current.window.id) : null;
  const tiled = !!scope && ((current?.panes.length ?? 0) > 1 || last.current === scope);
  useLayoutEffect(() => { last.current = tiled ? scope : null; }, [scope,tiled]);
  return tiled;
}

type GridCell = {
  ctx: DesktopContext; current: CurrentWorkspace; cell: Cell;
  hasSelection: boolean;
  realtime:boolean; activeLayer:number; maximized: string | null; setMaximized: (value:string | null) => void;
  reportLens: (pane:string,chat:boolean) => void;
};

function DesktopCell({ctx,current,cell,hasSelection,realtime,activeLayer,maximized,setMaximized,reportLens}: GridCell) {
  const {pane,x,y,width,height,layer} = cell;
  const selected = current.paneId === pane.id;
  const active = selected && hasSelection;
  const expanded = maximized === pane.id;
  const hidden = activeLayer !== layer || (!!maximized && !expanded);
  const workspace = {...ctx.workspace, current:{...current,paneId:pane.id}};
  // Each keyed cell owns its handlers, stream and controls for its entire lifetime.
  // Only selection and global shortcuts use the shared active handles.
  const handles = useWorkspaceRefs();
  const local = useSurface({...ctx,workspace});
  const setLens = (lens:WorkspaceLens) => {
    local.setLens(lens);
    if (selected) ctx.surface.setLens(lens);
    localStorage.setItem('tw_lens_' + pane.id, lens);
  };
  const surface = {...local, lens:selected ? ctx.surface.lens : local.lens,setLens};
  const conversationTarget = useConversationTarget({...ctx,surface});
  const base = {...ctx,workspace,handles,surface,conversationTarget};
  const chatRecovery = useRecovery(base);
  const activity = useRef({paneId:null,allowed:false});
  const conversationAccess = useConversationAccess({...base,chatRecovery,
    inboxState:{terminalActivityOwnerRef:activity}});
  const conversationControls = useConversationControls({...base,chatRecovery,conversationAccess,
    observation:hidden ? 'paused' : realtime ? 'live' : 'snapshot'});
  const conversationCommands = useConversationCommands({conversationAccess,conversationControls});
  const {chatLens,chatLensAvailable} = conversationAccess;
  const toolsHost = {...ctx.toolsHost,currentPaneCwd:pane.cwd ?? null};
  const entryRequests = {...ctx.entryRequests,completedEntryRequest:selected ? ctx.entryRequests.completedEntryRequest : 0};
  const conversation = {...base,toolsHost,entryRequests,chatRecovery,conversationAccess,conversationControls,conversationCommands};
  const terminalInputQueue = useTerminalInputQueue({...base,strictPane:true,surface:{...surface,projectCarrierWritable:surface.projectCarrierWritable && !chatLens}});
  useLayoutEffect(() => {
    if (!selected) return;
    const {termRef,agentComposerRef,dockRef} = ctx.handles;
    termRef.current = handles.termRef.current;
    dockRef.current = handles.dockRef.current;
    agentComposerRef.current = handles.agentComposerRef.current;
    return () => {termRef.current = null;agentComposerRef.current = null;dockRef.current = null;};
  });
  useLayoutEffect(() => { reportLens(pane.id,chatLens); }, [pane.id,chatLens]);
  const select = () => {
    if (!selected && ctx.workspace.currentRef.current?.window.id === current.window.id) ctx.windowSelection.selectPane(pane.id);
  };
  const focus = useRef<(focused:boolean)=>void>(()=>{});
  focus.current = focused => {
    if (focused) select();
    if (selected || focused) ctx.input.setTerminalFocused(focused);
  };
  const setTerminalFocused = useCallback((focused:boolean) => focus.current(focused),[]);
  const edit = () => {handles.termRef.current?.blurInput?.();handles.dockRef.current?.focusComposer();};
  const tools = usePaneTools({
    id:pane.id,label:terminalPaneLabel(pane),chat:chatLens,canChange:chatLensAvailable || chatLens,
    change:setLens,
    actions:surface.terminalCapabilities.manage && !surface.placeholderPane ? ctx.terminalManagement.paneManagement : undefined,
    maximized:expanded,maximize:current.panes.length > 1 ? () => { select(); setMaximized(expanded ? null : pane.id); } : undefined,
  });
  return <section className={`desktop-cell pane-surface-page ${chatLens ? 'conversation-page' : 'terminal-page'}`}
    data-active={active || undefined}
    data-pane={pane.id} hidden={hidden} aria-label={terminalPaneLabel(pane)}
    onMouseDown={tools.onMouseDown} onContextMenu={tools.onContextMenu} onPointerDownCapture={event => {
      if (event.button === 0 && event.currentTarget.contains(event.target as Node)) select();
    }}
    onFocusCapture={event => { if (event.currentTarget.contains(event.target)) select(); }}
    style={expanded ? {inset:0} : {left:x*100+'%',top:y*100+'%',width:width*100+'%',height:height*100+'%'}}>
    <PaneToolHosts.Provider value={tools.hosts}>
    {surface.placeholderPane ? <div className="pane-placeholder" role="status" aria-label={t('pane.unavailable')}>
      <strong>{terminalPaneLabel(pane)}</strong><span>{terminalPaneTypeLabel(pane.paneType)}</span><span>{t('pane.unavailable')}</span>
    </div> : chatLens ? <>
      <ConversationPane {...conversation}/>
      <ConversationDock {...conversation} observationPaused={hidden}/>
    </> : <>
      <TerminalPane {...base} surface={{...surface,projectCarrierReady:surface.projectCarrierReady && !hidden}} toolsHost={toolsHost} terminalInputQueue={terminalInputQueue}
      input={{...ctx.input,terminalOverlayOpen:ctx.input.terminalOverlayOpen || !active,
        focusDraft:edit,focusTerminal:() => handles.termRef.current?.focusInput(),
        setTerminalFocused}}/>
      <TerminalDock {...base} chatRecovery={chatRecovery} toolsHost={toolsHost} terminalInputQueue={terminalInputQueue}
        input={{terminalFocused:active && ctx.input.terminalFocused,focusTerminal:() => handles.termRef.current?.focusInput()}}/>
    </>}
    </PaneToolHosts.Provider>
    {tools.toolbar}
  </section>;
}

export function DesktopGrid({ctx,current}: {ctx:DesktopContext;current:CurrentWorkspace}): ReactElement {
  const {cells,dividers} = desktopGeometry(current.panes);
  const activeLayer = cells.find(cell => cell.pane.id === current.paneId)?.layer ?? 0;
  const layers = [...new Set(cells.map(cell => cell.layer))];
  const visiblePanes = cells.filter(cell => cell.layer === activeLayer).map(cell=>cell.pane);
  const capabilities = terminalSessionCapabilities(current.session);
  // The host keeps a current pane even when focus leaves the local grid.
  const [hasSelection,setHasSelection] = useState(true);
  useLayoutEffect(() => { setHasSelection(true); }, [current.paneId]);
  useEffect(() => {
    const transferFocus = (event: PointerEvent) => {
      if (event.button > 0 || !(event.target instanceof Element)) return;
      const next = event.target.closest('.desktop-cell');
      const focused = document.activeElement;
      // Dock controls suppress native focus changes to keep their editor active.
      // Never keep a different cell's xterm or composer as the keyboard owner.
      if (focused instanceof HTMLElement && focused.closest('.desktop-cell') && !next?.contains(focused)) {
        focused.blur();
      }
      if (!next) setHasSelection(false);
    };
    document.addEventListener('pointerdown', transferFocus, true);
    return () => document.removeEventListener('pointerdown', transferFocus, true);
  }, []);
  const [maximized,setMaximized] = useState<string|null>(null);
  const [lens,setLens] = useState<Record<string,boolean>>({});
  const {resize,busy} = useDesktopResize(current,ctx.management.windowGeometryRevisionRef.current,
    ctx.topologyUpdates.refreshPanes,ctx.authentication.handledAuth);
  const expanded = current.panes.length > 1 && maximized === current.paneId ? maximized : null;
  // At most two conversations may retain two SSE connections each. Leave HTTP/1.1
  // headroom for sends, snapshots and the rest of the app even with many siblings.
  const realtime = new Set([current.paneId,...visiblePanes.filter(p => p.id !== current.paneId && lens[p.id]).map(p => p.id)].slice(0,2));
  const host = useDesktopScale(true,JSON.stringify([activeLayer,expanded,current.panes.map(p => [p.id,lens[p.id],p.renderable])]));
  useEffect(() => { if (maximized && !expanded) setMaximized(null); },[maximized,expanded]);
  const reportLens = (id:string,chat:boolean) => setLens(old => old[id] === chat ? old : {...old,[id]:chat});
  const activate = (event: {target: EventTarget}) => {
    if (event.target instanceof Element && event.target.closest('.desktop-cell')) setHasSelection(true);
  };
  return <div ref={host} className="desktop-grid pane-surface-page" data-unselected={!hasSelection || undefined}
    onFocusCapture={activate} onPointerDownCapture={activate}>
    {layers.length > 1 && <div className="pane-layers"><Dropdown ariaLabel={t('drawer.paneSwitcher')}
      value={current.paneId} onChange={ctx.windowSelection.selectPane}
      options={cells.map(({pane,layer},i)=>({value:pane.id,label:(layer+1)+' · '+(i+1)+' '+terminalPaneLabel(pane)}))}/>
    </div>}
    {cells.map(cell => <DesktopCell key={cell.pane.id} cell={cell} {...{ctx,current,hasSelection,setMaximized,reportLens,activeLayer}}
      realtime={realtime.has(cell.pane.id)} maximized={expanded}/>)}
    {!expanded && capabilities.manage && dividers.filter(d => visiblePanes.some(p=>p.id===d.pane)).map(split => <PaneDivider
      key={JSON.stringify([split.pane,split.axis,split.position,split.start,split.end])}
      split={split} disabled={busy} onResize={resize}/>)}
  </div>;
}
