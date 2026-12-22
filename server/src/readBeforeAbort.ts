// Only for reads. A reader should also propagate the signal to its I/O, but even
// a non-cooperative reader must not retain a lock or authorize a later write.
export async function readBeforeAbort<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const value = await Promise.race([cancelled, read()]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
