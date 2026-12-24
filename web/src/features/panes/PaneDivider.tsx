import { useRef, useState } from 'react';
import { t } from '../../i18n';
import { resizeIntent, type Divider, type ResizeIntent } from './desktopGeometry.js';

export function PaneDivider({ split, disabled, onResize }: {
  split: Divider; disabled: boolean; onResize: (intent: ResizeIntent) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const drag = useRef<{ pointer: number; start: number; span: number; position: number } | null>(null);
  const vertical = split.axis === 'width';
  const locked = disabled || split.locked;
  const value = preview ?? split.position;
  const submit = (fraction: number) => {
    const change = resizeIntent(split, fraction);
    if (!locked && change) onResize(change);
  };
  const coordinate = (e: React.PointerEvent) => vertical ? e.clientX : e.clientY;
  const cancel = () => { drag.current = null; setPreview(null); };
  return <div className="pane-divider" role="separator" tabIndex={locked ? -1 : 0}
    aria-label={t(vertical ? 'resize.paneWidth' : 'resize.paneHeight')}
    aria-disabled={locked} title={split.locked ? t('resize.rexSizeUnknown') : undefined}
    aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(value * 100)}
    data-dragging={preview !== null || undefined}
    style={vertical ? { left:value*100+'%',top:split.start*100+'%',height:(split.end-split.start)*100+'%' }
      : {top:value*100+'%',left:split.start*100+'%',width:(split.end-split.start)*100+'%'}}
    onPointerDown={event => {
      if (locked || event.button !== 0 || drag.current) return;
      const span = event.currentTarget.parentElement?.getBoundingClientRect()[split.axis];
      if (!span) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {pointer:event.pointerId,start:coordinate(event),span,position:split.position};
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state || state.pointer !== event.pointerId) return;
      const offset = coordinate(event) - state.start;
      if (Math.abs(offset) < 3) { setPreview(null); return; }
      setPreview(Math.max(.01, Math.min(.99,state.position + offset / state.span)));
    }}
    onPointerUp={event => {
      if (drag.current?.pointer !== event.pointerId) return;
      if (preview !== null && drag.current.position === split.position) submit(preview);
      cancel();
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel} onDoubleClick={() => submit(split.center)}
    onKeyDown={event => {
      if (event.key === 'Escape') { cancel(); return; }
      const direction = event.key === (vertical ? 'ArrowRight' : 'ArrowDown') ? 1
        : event.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -1 : 0;
      if (!direction && event.key !== 'Enter') return;
      event.preventDefault();
      submit(direction ? split.position + direction / Math.abs(split.units) : split.center);
    }} />;
}
