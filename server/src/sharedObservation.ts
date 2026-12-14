// Coalesce concurrent reads. Invalidation retires the pending generation too.
export function sharedObservation<T>(load: () => Promise<T>, maxAgeMs: number) {
  let current: { at: number; pending: boolean; result: Promise<T> } | undefined;

  function read(refresh = false) {
    const at = performance.now();
    if (current && (current.pending || (!refresh && at - current.at < maxAgeMs))) return current.result;
    const result = load();
    current = { at, pending: true, result };
    // Invalidated or failed reads must never replace a newer generation.
    result.then(() => {
      if (current?.result === result) current.pending = false;
    }, () => {
      if (current?.result === result) current = undefined;
    });
    return result;
  }

  return {
    invalidate() { current = undefined; },
    read,
  };
}
