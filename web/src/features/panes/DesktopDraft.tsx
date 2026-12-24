import {useImperativeHandle, useMemo, useRef, useState, type MutableRefObject} from 'react';
import {flushSync} from 'react-dom';
import BottomDock, {type BottomDockHandle, type BottomDockProps} from '../../components/BottomDock.js';
import {XIcon} from '../../components/icons.js';
import {terminalPaneLabel} from '../../terminalSessions.js';
import {t} from '../../i18n';
import {desktopGeometry} from './desktopGeometry.js';
import type { HostPane } from '../../workspace/types.js';

export interface DraftGrid {
  panes: HostPane[];
  failed: (id:string,error:unknown) => void;
  writable: (id: string) => boolean;
  dispatch: (id:string, type:'key'|'text', value:string) => void;
  highlight: (id:string | null) => void;
  open: MutableRefObject<((pane:string) => void) | null>;
}

type Destination = {origin:string;target:string};
export function DesktopDraft({dockRef,grid,scope,record,...dock}: BottomDockProps & {
  dockRef: MutableRefObject<BottomDockHandle | null>; grid?: DraftGrid | undefined; scope:string;
  record: (text:string,submitted:boolean,pane:string) => void;
}) {
  const insertOwner = useMemo(() => ({}), [scope, dock.pane, dock.access?.allowed]);
  const inner = useRef<BottomDockHandle | null>(null);
  const [request, setRequest] = useState<Destination | null>(null);
  const [sending,setSending] = useState(false);
  const [map,setMap] = useState(false);
  const origin = request?.origin ?? dock.pane;
  const target = request?.target ?? dock.pane;
  const valid = grid ? grid.writable(target) : target === dock.pane && dock.access?.allowed !== false;
  const choices = grid?.panes.filter(item => grid.writable(item.id)) ?? [];
  const show = (id:string) => {
    if (sending) return false;
    if (grid ? !grid.writable(id) : dock.access?.allowed === false) return false;
    if (!request || origin !== id) {
      flushSync(() => {
        setMap(false);
        setRequest({origin:id,target:id});
        grid?.highlight(id);
      });
    }
    return true;
  };
  const dismiss = (restore:boolean) => {
    setRequest(null);
    setMap(false);
    grid?.highlight(null);
    if (restore) dock.onReturnToTerminal?.();
  };
  const insert = (text:string) => {
    if (!show(dock.pane) || !inner.current) return false;
    if (request && origin === dock.pane && target !== origin) {
      flushSync(() => {setRequest({origin,target:origin});grid?.highlight(origin);});
    }
    if (inner.current.insert) return inner.current.insert(text);
    inner.current.fill(text);
    return true;
  };
  const focus = (id:string) => { if (show(id)) inner.current?.focusComposer(); };
  useImperativeHandle(grid?.open ?? null, () => focus);
  useImperativeHandle(dockRef, () => ({
    fill:insert,insert,insertOwner,keepKeyboardForGesture:() => false,hideKeyboard:() => inner.current?.hideKeyboard?.(),
    composerFocused:() => !!inner.current?.composerFocused?.(), focusComposer:() => focus(dock.pane),
  }));
  const label = (id:string) => {
    const index = grid?.panes.findIndex(item => item.id === id) ?? -1;
    const pane = grid?.panes[index];
    return pane ? (index+1) + ' · ' + terminalPaneLabel(pane) : t('settings.group_terminal');
  };
  const draftKey = 'tw_terminal_draft:' + JSON.stringify([scope,origin]);
  return <div className="pane-draft" hidden={!request} onKeyDownCapture={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && map) {
      event.preventDefault();event.stopPropagation();setMap(false);
    }
  }}>
    <div className="pane-draft-head">
      {grid && <button type="button" disabled={sending || (choices.length < 2 && valid)} aria-expanded={map}
        onClick={() => setMap(!map)}>{valid ? label(target) : t('terminal.paneMissing')}{choices.length > 1 && ' ▾'}</button>}
      <button type="button" disabled={sending} aria-label={t('common.close')} onClick={() => dismiss(true)}><XIcon/></button>
      {grid && map && <div className="pane-target-map" role="group" aria-label={t('drawer.paneSwitcher')}>
        {desktopGeometry(grid.panes).cells.map(({pane,x,y,width,height}) =>
          <button key={pane.id} type="button" aria-pressed={pane.id === target} disabled={sending || !grid.writable(pane.id)}
            style={{left:x*100+'%',top:y*100+'%',width:width*100+'%',height:height*100+'%'}}
            onClick={() => { setMap(false);setRequest({origin,target:pane.id});grid.highlight(pane.id);inner.current?.focusComposer(); }}>
            {label(pane.id)}
          </button>)}
      </div>}
    </div>
    <BottomDock {...dock} key={draftKey} ref={inner} pane={target} draftKey={draftKey}
      cwd={grid ? grid.panes.find(p => p.id === target)?.cwd ?? null : dock.cwd ?? null}
      access={{key:grid ? target : dock.access?.key ?? target,allowed:valid}}
      {...(grid ? {onInputError:(error:unknown) => grid.failed(target,error)} : {})}
      onKey={grid ? key => grid.dispatch(target,'key',key) : dock.onKey}
      onText={grid ? text => grid.dispatch(target,'text',text) : dock.onText}
      onDraftSubmitting={setSending}
      onDraftSubmitted={() => dismiss(document.activeElement?.matches('.pane-draft textarea') ?? false)}
      onDraftDismiss={() => {if (!sending) dismiss(true);}} onSent={(text,submitted=true) => record(text,submitted,target)}/>
  </div>;
}
