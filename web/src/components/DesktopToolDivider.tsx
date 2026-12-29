import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { overlayStackActive } from '../overlays/overlayStack';

const preference = 'tw_desktop_tool_width';
export const minToolWidth = 320;
export const minWorkspaceWidth = 320;
const clamp = (value: number, max: number) => Math.max(minToolWidth, Math.min(max, Math.round(value)));

function initialWidth() {
  try {
    const value = Number(localStorage.getItem(preference));
    if (value >= minToolWidth && Number.isSafeInteger(value)) return value;
  } catch { /* Private browsing. */ }
  return 440;
}

export function DesktopToolDivider({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const [preferred, setPreferred] = useState(initialWidth);
  const [area, setArea] = useState(0);
  const max = Math.max(minToolWidth, area - minWorkspaceWidth);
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
      setArea(Math.floor(available));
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
    <div role="separator" title={label} aria-description={label} onDoubleClick={toggle} tabIndex={0} aria-orientation="vertical"
      aria-label={t('tools.resize')} aria-valuemin={minToolWidth} aria-valuemax={expanded ? area : max} aria-valuenow={expanded ? area : width}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {x: event.clientX, width: expanded ? area : width};
      }}
      onPointerMove={event => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const delta = drag.current.x - event.clientX;
        if (expanded) {
          if (delta > -6) return;
          toggle();
        }
        setPreview(drag.current.width + delta);
      }}
      onPointerUp={event => {
        if (!expanded && drag.current && event.currentTarget.hasPointerCapture(event.pointerId) && event.clientX !== drag.current.x)
          save(drag.current.width + drag.current.x - event.clientX);
      }}
      onLostPointerCapture={() => { drag.current = undefined; setPreview(undefined); }}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (!event.repeat) toggle();
          return;
        }
        const next = {ArrowLeft: width + 16, ArrowRight: width - 16, Home: minToolWidth, End: max}[event.key];
        if (typeof next !== 'number') return;
        event.preventDefault();
        if (expanded) toggle();
        save(next);
      }} />
  </div>;
}
