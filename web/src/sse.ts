export interface ParsedSseFrames {
  frames: string[];
  rest: string;
}

export function parseSseFrames(buffer: unknown): ParsedSseFrames {
  const frames: string[] = [];
  let rest = String(buffer || '');
  while (true) {
    const boundary = /\r?\n\r?\n/.exec(rest);
    if (!boundary) break;
    const frame = rest.slice(0, boundary.index);
    rest = rest.slice(boundary.index + boundary[0].length);
    const data = frame.split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (data) frames.push(data);
  }
  return { frames, rest };
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError');
}

export function withStreamDeadline<T>(
  operation: PromiseLike<T>,
  timeoutMs: number,
  signal: AbortSignal,
  timeoutMessage: string,
  onTimeout: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = (): void => finish(() => reject(abortError()));
    const timer = setTimeout(() => {
      finish(() => reject(new Error(timeoutMessage)));
      onTimeout();
    }, Math.max(0, timeoutMs));
    signal.addEventListener('abort', onAbort, { once: true });
    // Observe the operation even when the caller's signal was already aborted; fetch() otherwise rejects
    // after this wrapper returns and becomes an unhandled promise.
    Promise.resolve(operation).then(
      (value) => finish(() => resolve(value)),
      (cause: unknown) => finish(() => reject(cause)),
    );
    if (signal.aborted) {
      onAbort();
      return;
    }
  });
}
