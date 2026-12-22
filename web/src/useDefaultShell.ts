import { useEffect, useState } from 'react';
import { requestJson } from './apiRequest.js';

// Display only. Never turn a hint into a command or wait for it before creating.
export function useDefaultShell(enabled: boolean, session?: string): string | undefined {
  const [hint, setHint] = useState<{ session: string | undefined; name: string }>();
  useEffect(() => {
    setHint(undefined);
    if (!enabled) return;
    const controller = new AbortController();
    const query = session === undefined ? '' : '?session=' + encodeURIComponent(session);
    requestJson<{shell: string | null}>('/api/default-shell' + query, {
      signal: controller.signal, timeoutMs: 4000,
    }).then(data => {
      if (!controller.signal.aborted && 'shell' in data && typeof data.shell === 'string') {
        setHint({ session, name: data.shell });
      }
    }).catch(() => { /* Keep the generic label when the hint is unavailable. */ });
    return () => controller.abort();
  }, [enabled, session]);
  return enabled && hint?.session === session ? hint?.name : undefined;
}
