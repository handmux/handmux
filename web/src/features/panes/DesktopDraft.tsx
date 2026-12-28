import { PaneToolButton } from './PaneToolButton.js';
import {useContext, useImperativeHandle, useMemo, useRef, useState, type MutableRefObject, type PointerEvent} from 'react';
import { terminalDraftKey } from '../../storage.js';
import {PaneToolHosts} from './PaneToolHosts.js';
import {createPortal, flushSync} from 'react-dom';
import BottomDock, {type BottomDockHandle, type BottomDockProps} from '../../components/BottomDock.js';
import {KeyboardIcon} from '../../components/icons.js';
import {t} from '../../i18n';
import './desktopDraft.css';

type Geometry = {right:number; bottom:number; width:number; height?:number};
const clamp = (value:number, min:number, max:number) => Math.max(0, Math.min(max, Math.max(min, value)));

// Anchor at the lower right so extra lines grow upward. Start each gesture
// from the visible, clamped box, even after a split or sidebar resize.
function useFloatingDraft() {
  const panel = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Geometry>({right:0,bottom:0,width:680});
  const drag = useRef<{x:number;y:number;resize:boolean;start:Required<Geometry>}>();
  const begin = (event:PointerEvent<HTMLDivElement>, resize:boolean) => {
    const node = panel.current;
    if (!node?.parentElement || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = node.parentElement.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    drag.current = {x:event.clientX,y:event.clientY,resize,start:{
      right:bounds.right-rect.right,bottom:bounds.bottom-rect.bottom,width:rect.width,height:rect.height,
    }};
  };
  const move = (event:PointerEvent<HTMLDivElement>) => {
    const host = panel.current?.parentElement;
    if (!host || !drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const {x,y,resize,start} = drag.current;
    const dx = x-event.clientX, dy = y-event.clientY;
    if (resize) {
      setBox({...start,
        width:clamp(start.width+dx,220,host.clientWidth-start.right),
        height:clamp(start.height+dy,128,host.clientHeight-start.bottom),
      });
    } else {
      setBox(previous => ({...previous,
        right:clamp(start.right+dx,0,host.clientWidth-start.width),
        bottom:clamp(start.bottom+dy,0,host.clientHeight-start.height),
      }));
    }
  };
  const gesture = (resize:boolean) => ({
    onPointerDown:(event:PointerEvent<HTMLDivElement>) => begin(event,resize),
    onPointerMove:move,
    onLostPointerCapture:() => { drag.current = undefined; },
  });
  return {panel,box,gesture};
}

export function DesktopDraft({dockRef,scope,...dock}: BottomDockProps & {
  dockRef: MutableRefObject<BottomDockHandle | null>; scope:string;
}) {
  const host = useContext(PaneToolHosts).draft;
  const insertOwner = useMemo(() => ({}), [scope,dock.pane,dock.access?.key,dock.access?.allowed]);
  const inner = useRef<BottomDockHandle | null>(null);
  const [open,setOpen] = useState(false);
  const [sending,setSending] = useState(false);
  const {panel,box,gesture} = useFloatingDraft();
  const writable = !!dock.pane && dock.access?.allowed !== false;
  const show = () => {
    if (!writable) return false;
    flushSync(() => setOpen(true));
    return true;
  };
  const dismiss = (restore:boolean) => {
    setOpen(false);
    if (restore) dock.onReturnToTerminal?.();
  };
  const insert = (text:string) => {
    if (!show() || !inner.current) return false;
    if (inner.current.insert) return inner.current.insert(text);
    inner.current.fill(text);
    return true;
  };
  const focus = () => { if (show()) inner.current?.focusComposer(); };
  useImperativeHandle(dockRef, () => ({
    fill:insert,insert,insertOwner,keepKeyboardForGesture:() => false,hideKeyboard:() => inner.current?.hideKeyboard?.(),
    composerFocused:() => !!inner.current?.composerFocused?.(), focusComposer:focus,
  }));
  const draftKey = terminalDraftKey(scope, dock.pane);
  return <>
    {host && writable && createPortal(
      <PaneToolButton type="button" className="pane-draft-trigger" hint={t(open ? 'dock.kbdHide' : 'dock.kbdShow') + (open ? ' · Esc' : ' · Shift + Enter')}
        aria-label={t(open ? 'dock.kbdHide' : 'dock.kbdShow')} aria-expanded={open} disabled={sending}
        aria-keyshortcuts={open ? 'Escape' : 'Shift+Enter'}
        onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}
        onClick={() => open ? dismiss(true) : focus()}><KeyboardIcon down={open}/></PaneToolButton>, host)}
    <div className="pane-draft-area" hidden={!open}>
      <div ref={panel} className="pane-draft" style={{
        width:box.width,height:box.height,marginRight:'min('+box.right+'px, max(0px, 100% - '+box.width+'px))',
      }}>
        <div className="pane-draft-head">
          <div className="pane-draft-grip" {...gesture(false)} />
          <div className="pane-draft-resize" {...gesture(true)} />
          <button type="button" disabled={sending} aria-label={t('dock.kbdHide')}
            onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}
            onClick={() => dismiss(true)}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>
          </button>
        </div>
        {open && !writable && <div role="status" className="pane-draft-unavailable">{t('dock.input.unavailable')}</div>}
        <BottomDock {...dock} key={draftKey} ref={inner} draftKey={draftKey}
          onDraftSubmitting={setSending}
          onDraftSubmitted={() => dismiss(!!panel.current?.contains(document.activeElement))}
          onDraftDismiss={() => {if (!sending) dismiss(true);}}/>
      </div>
      <div aria-hidden="true" style={{height:box.bottom}}/>
    </div>
  </>;
}
