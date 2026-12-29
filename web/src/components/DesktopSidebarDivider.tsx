import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { minToolWidth, minWorkspaceWidth } from './DesktopToolDivider';

const preference = 'tw_desktop_sidebar_width';
const min = 268;
const limit = 480;

function readWidth() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (Number.isInteger(value) && value >= min && value <= limit) return value;
  } catch { /* Private browsing. */ }
  return undefined;
}

export function DesktopSidebarDivider({ pinned }: { pinned: boolean }) {
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number }>();
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState(readWidth);
  const [preview, setPreview] = useState<number>();
  // Keep room to open the tool panel without shifting the sidebar.
  const max = Math.max(min, Math.min(limit, viewport - minToolWidth - minWorkspaceWidth));
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const width = clamp(preview ?? preferred ?? Math.min(310, viewport * .21));

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useLayoutEffect(() => {
    const style = divider.current?.closest<HTMLElement>('.desktop-layout')?.style;
    style?.setProperty('--sidebar-width', width + 'px');
    return () => { style?.removeProperty('--sidebar-width'); };
  }, [width]);

  function save(value?: number) {
    const next = value === undefined ? undefined : clamp(value);
    setPreferred(next);
    try {
      if (next === undefined) localStorage.removeItem(preference);
      else localStorage.setItem(preference, String(next));
    } catch { /* Keep in memory. */ }
  }

  return <div className="desktop-sidebar-divider" ref={divider} hidden={!pinned}>
    <div role="separator" aria-controls="session-drawer" aria-label={t('drawer.resize')}
      aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      tabIndex={0} onDoubleClick={() => save()}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
      }}
      onPointerMove={event => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        setPreview(drag.current.width + event.clientX - drag.current.x);
      }}
      onPointerUp={event => {
        if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId) && event.clientX !== drag.current.x)
          save(drag.current.width + event.clientX - drag.current.x);
      }}
      onLostPointerCapture={() => { drag.current = undefined; setPreview(undefined); }}
      onKeyDown={event => {
        const next = {ArrowLeft: width - 16, ArrowRight: width + 16, Home: min, End: max}[event.key];
        if (typeof next !== 'number') return;
        event.preventDefault();
        save(next);
      }} />
  </div>;
}
