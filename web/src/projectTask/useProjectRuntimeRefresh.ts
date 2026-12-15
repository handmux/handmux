import { useCallback, useRef } from 'react';
import type { RuntimeRead } from './api.js';
import { usePollingLoop } from '../hooks/usePollingLoop.js';

// Only a timer can reuse verified state. An explicit read (including focus)
// always takes precedence, even if an older request is still suspended.
export function useProjectRuntimeRefresh<T>(
  selection: object | null, read: (intent: RuntimeRead<T>) => Promise<void>, verified: T | null, repeat = true,
) {
  const pending = useRef<Promise<void> | null>(null);
  const refresh = useCallback(async () => {
    const request = read('fresh');
    pending.current = request;
    try { await request; }
    finally { if (pending.current === request) pending.current = null; }
  }, [read]);

  usePollingLoop({
    fetch: refresh,
    fetchInterval: async () => {
      if (!pending.current) await read({ verified });
    },
    apply: () => {},
    intervalMs: 2_000, enabled: !!selection, deps: [selection], repeat,
  });
  return refresh;
}
