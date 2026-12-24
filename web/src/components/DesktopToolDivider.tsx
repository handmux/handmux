import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { overlayStackActive } from '../overlays/overlayStack';

const preference = 'tw_desktop_tool_width';
const min = 320;
const maxToolWidth = 1024;
const minWorkspaceWidth = 380;
const clamp = (value: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));

function initialWidth() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (value >= min && value <= maxToolWidth) return value;
  } catch { /* Private browsing. */ }
  return 440;
}

export function DesktopToolDivider({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const [preferred, setPreferred] = useState(initialWidth);
  const [max, setMax] = useState(maxToolWidth);
  const [preview, setPreview] = useState<number>();
  const drag = useRef<{ x: number; width: number }>();
  const width = clamp(preview ?? preferred, max);
  const label = t(expanded ? 'tools.restore' : 'tools.expand');

  // The toolbar spans the entire working area, including the tools. Share its
  // bounds with the portal without moving any editors or iframes between hosts.
  useLayoutEffect(() => {
    const bar = document.querySelector('.app > .topbar');
    if (!bar) return;
    const style = document.documentElement.style;
    const measure = () => {
      const rect = bar.getBoundingClientRect();
      const available = rect.width || window.innerWidth;
      setMax(clamp(available - minWorkspaceWidth, maxToolWidth));
      style.setProperty('--tool-top', rect.bottom + 'px');
      style.setProperty('--tool-area', available + 'px');
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(bar);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      style.removeProperty('--tool-top');
      style.removeProperty('--tool-area');
    };
  }, []);
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    style.setProperty('--tool-width', width + 'px');
    style.setProperty('--tool-visible', expanded ? 'var(--tool-area)' : 'var(--tool-width)');
    return () => {
      style.removeProperty('--tool-width');
      style.removeProperty('--tool-visible');
    };
  }, [width, expanded]);

  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || overlayStackActive()) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [expanded, toggle]);

  const save = (value: number) => {
    const next = clamp(value, max);
    setPreferred(next);
    try { localStorage.setItem(preference, String(next)); } catch { /* Keep in memory. */ }
  };
  return <div className="desktop-tool-divider">
    {!expanded && <div role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={t('tools.resize')} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {x: event.clientX, width};
      }}
      onPointerMove={event => {
        if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
          setPreview(drag.current.width + drag.current.x - event.clientX);
      }}
      onPointerUp={event => {
        if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId) && event.clientX !== drag.current.x)
          save(drag.current.width + drag.current.x - event.clientX);
      }}
      onLostPointerCapture={() => { drag.current = undefined; setPreview(undefined); }}
      onKeyDown={event => {
        const next = {ArrowLeft: width + 16, ArrowRight: width - 16, Home: min, End: max}[event.key];
        if (typeof next !== 'number') return;
        event.preventDefault();
        save(next);
      }} />}
    <button type="button" aria-expanded={expanded} aria-label={label} title={label} onClick={toggle}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d={expanded ? 'M6 3l5 5-5 5' : 'M10 3L5 8l5 5'} stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      </svg>
    </button>
  </div>;
}
