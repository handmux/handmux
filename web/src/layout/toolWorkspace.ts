import { useLayoutEffect, useState, type RefObject } from 'react';

// A session tool follows focus when opened. Moving between panes of the same
// window during a review must not redirect pending reads (including uploads).
export function useOpeningPane(open: boolean, windowId: string | null | undefined, pane: string | null | undefined) {
  const [visit, setVisit] = useState({open, windowId, pane});
  if (visit.open !== open || visit.windowId !== windowId || (!visit.pane && pane && open)) {
    setVisit({open, windowId, pane});
    return pane;
  }
  return visit.pane;
}

// Only subscribe to the threshold crossing. A drag should not re-render a
// large diff on each pixel, or restart any document requests while hidden.
export function useToolWide(ref: RefObject<HTMLElement>, enabled: boolean, minimum: number) {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return;
    const measure = () => setWide(node.clientWidth >= minimum);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, enabled, minimum]);
  return wide;
}
