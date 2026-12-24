import {useEffect, useLayoutEffect, useRef, useState, type ReactElement} from 'react';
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
import {terminalPaneLabel, terminalSessionCapabilities} from '../../terminalSessions.js';
import {t} from '../../i18n';
import {desktopGeometry, type Cell} from './desktopGeometry.js';
import {PaneDivider} from './PaneDivider.js';
import {useDesktopResize} from './useDesktopResize.js';
import {useDesktopScale} from './useDesktopScale.js';
import {usePaneTools} from './PaneTools.js';
import type {DraftGrid} from './DesktopDraft.js';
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

type Dispatchers = Map<string,ReturnType<typeof useTerminalInputQueue>>;
type GridCell = {
  ctx: DesktopContext; current: CurrentWorkspace; cell: Cell;
  grid: DraftGrid; dispatchers: Dispatchers; highlighted: boolean;
  maximized: string | null; setMaximized: (value:string | null) => void;
  reportLens: (pane:string,chat:boolean) => void;
};

function DesktopCell({ctx,current,cell,grid,dispatchers,highlighted,maximized,setMaximized,reportLens}: GridCell) {
  const {pane,x,y,width,height,layer} = cell;
  const selected = current.paneId === pane.id;
  const expanded = maximized === pane.id;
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
  const conversationControls = useConversationControls({...base,chatRecovery,conversationAccess});
  const conversationCommands = useConversationCommands({conversationAccess,conversationControls});
  const {chatLens,chatLensAvailable} = conversationAccess;
  const toolsHost = {...ctx.toolsHost,currentPaneCwd:pane.cwd ?? null};
  const entryRequests = {...ctx.entryRequests,completedEntryRequest:selected ? ctx.entryRequests.completedEntryRequest : 0};
  const conversation = {...base,toolsHost,entryRequests,chatRecovery,conversationAccess,conversationControls,conversationCommands};
  const terminalInputQueue = useTerminalInputQueue({...base,surface:{...surface,projectCarrierWritable:surface.projectCarrierWritable && !chatLens}});
  useLayoutEffect(() => {
    if (!selected) return;
    const {termRef,agentComposerRef} = ctx.handles;
    termRef.current = handles.termRef.current;
    agentComposerRef.current = handles.agentComposerRef.current;
    return () => {termRef.current = null;agentComposerRef.current = null;};
  });
  useLayoutEffect(() => { reportLens(pane.id,chatLens); }, [pane.id,chatLens]);
  useLayoutEffect(() => {
    if (chatLens || !surface.projectCarrierWritable) return;
    dispatchers.set(pane.id,terminalInputQueue);
    return () => {dispatchers.delete(pane.id);};
  });
  const select = () => {
    if (!selected && ctx.workspace.currentRef.current?.window.id === current.window.id) ctx.windowSelection.selectPane(pane.id);
  };
  const edit = () => {handles.termRef.current?.blurInput?.();grid.open.current?.(pane.id);};
  const tools = usePaneTools({
    id:pane.id,label:terminalPaneLabel(pane),chat:chatLens,canChange:chatLensAvailable || chatLens,
    change:setLens,edit:surface.projectCarrierWritable ? edit : undefined,
    actions:surface.terminalCapabilities.manage && !surface.placeholderPane ? ctx.terminalManagement.paneManagement : undefined,
    maximized:expanded,maximize:() => { select(); setMaximized(expanded ? null : pane.id); },
  });
  return <section className={`desktop-cell pane-surface-page ${chatLens ? 'conversation-page' : 'terminal-page'}`}
    data-active={selected || undefined} data-send-target={highlighted || undefined}
    data-pane={pane.id} hidden={!!maximized && !expanded} aria-label={terminalPaneLabel(pane)}
    onContextMenu={tools.onContextMenu} onPointerDownCapture={event => {
      if (event.button === 0 && event.currentTarget.contains(event.target as Node)) select();
    }}
    onFocusCapture={event => { if (event.currentTarget.contains(event.target)) select(); }}
    style={expanded ? {inset:0} : {left:x*100+'%',top:y*100+'%',width:width*100+'%',height:height*100+'%',zIndex:layer}}>
    {surface.placeholderPane ? <div className="pane-placeholder" role="status">
      <strong>{terminalPaneLabel(pane)}</strong><span>{t('pane.unavailable')}</span>
    </div> : chatLens ? <>
      <ConversationPane {...conversation}/>
      <ConversationDock {...conversation}/>
    </> : <TerminalPane {...base} toolsHost={toolsHost} terminalInputQueue={terminalInputQueue}
      input={{...ctx.input,terminalOverlayOpen:ctx.input.terminalOverlayOpen || !selected,
        focusDraft:edit,focusTerminal:() => handles.termRef.current?.focusInput(),
        setTerminalFocused:focused => {if (focused) select();if (selected || focused) ctx.input.setTerminalFocused(focused);}}}/>}
    {tools.toolbar}
  </section>;
}

export function DesktopGrid({ctx,current}: {ctx:DesktopContext;current:CurrentWorkspace}): ReactElement {
  const host = useDesktopScale(true,current.window.id);
  const {cells,dividers} = desktopGeometry(current.panes);
  const capabilities = terminalSessionCapabilities(current.session);
  const [maximized,setMaximized] = useState<string|null>(null);
  const [highlight,highlightTarget] = useState<string|null>(null);
  const [lens,setLens] = useState<Record<string,boolean>>({});
  const open = useRef<((pane:string)=>void)|null>(null);
  const dispatchers = useRef<Dispatchers>(new Map()).current;
  const {resize,busy} = useDesktopResize(current,ctx.management.windowGeometryRevisionRef.current,
    ctx.topologyUpdates.refreshPanes,ctx.authentication.handledAuth);
  const expanded = maximized === current.paneId ? maximized : null;
  useEffect(() => { if (maximized && !expanded) setMaximized(null); },[maximized,expanded]);
  const reportLens = (id:string,chat:boolean) => setLens(old => old[id] === chat ? old : {...old,[id]:chat});
  const grid:DraftGrid = {
    panes:current.panes,open,highlight:highlightTarget,
    writable:id => capabilities.input && lens[id] === false && current.panes.some(p => p.id === id && p.renderable !== false),
    dispatch:(id,type,value) => {
      const dispatch = dispatchers.get(id);
      if (type === 'key') dispatch?.sendKey(value);else dispatch?.sendLiveText(value);
    },
  };
  return <div ref={host} className="desktop-grid pane-surface-page">
    {cells.map(cell => <DesktopCell key={cell.pane.id} cell={cell} {...{ctx,current,grid,dispatchers,setMaximized,reportLens}}
      maximized={expanded} highlighted={highlight === cell.pane.id}/>)}
    {!expanded && capabilities.manage && dividers.map(split => <PaneDivider
      key={JSON.stringify([split.pane,split.axis,split.position,split.start,split.end])}
      split={split} disabled={busy} onResize={resize}/>)}
    <TerminalDock {...ctx} grid={grid}/>
  </div>;
}
