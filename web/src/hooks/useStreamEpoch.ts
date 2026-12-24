import { useCallback, useEffect, useRef, useState } from 'react';

// A focused pane may hold both live streams. Siblings release each HTTP connection
// after a checkpoint so even HTTP/1.1 leaves room for sends and foreground reads.
export type ObservationMode = 'live' | 'snapshot' | 'paused';
export const BACKGROUND_REFRESH_MS = 6000;

// A mobile restore can emit several wake events or only focus. A recent heartbeat
// is enough to keep a focused tab's healthy stream, even after a long blur.
export function useStreamEpoch(enabled: boolean) {
  const [epoch, setEpoch] = useState(0);
  const lastActivity = useRef(-Infinity);
  const noteActivity = useCallback(() => { lastActivity.current = Date.now(); }, []);
  useEffect(() => {
    if (!enabled) return;
    let lastWake = -Infinity;
    const wake = (event: Event) => {
      if (document.hidden) return;
      const now = Date.now();
      if (event.type === 'focus' && now - lastActivity.current < 30_000) return;
      if (now - lastWake < 100) return;
      lastWake = now;
      setEpoch(value => value + 1);
    };
    const visibility = (event: Event) => {
      if (!document.hidden) return wake(event);
      lastActivity.current = lastWake = -Infinity;
      setEpoch(value => value + 1);
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
    };
  }, [enabled]);
  return { epoch, noteActivity };
}
