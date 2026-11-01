export type TerminalInputData = string | Uint8Array | ArrayBuffer | ArrayLike<number>;

export interface TerminalInputQueueOptions {
  send(pane: string, hex: string): Promise<unknown>;
  sendKeys?(pane: string, keys: readonly string[]): Promise<unknown>;
  onDelivered?(pane: string, submitted?: boolean): void;
  onError?(error: unknown, pane: string): void;
  encoder?: Pick<TextEncoder, 'encode'>;
}

export interface TerminalInputQueue {
  enqueue(pane: string | null | undefined, data: TerminalInputData | null | undefined): void;
  enqueueKeys(pane: string | null | undefined, keys: readonly string[]): void;
  drop(pane: string): void;
  dispose(): void;
}

interface QueuedBytes {
  kind: 'input';
  pane: string;
  hex: string;
  submitted: boolean;
}

interface QueuedKeys {
  kind: 'keys';
  pane: string;
  keys: readonly string[];
}

type QueuedInput = QueuedBytes | QueuedKeys;

const toHex = (bytes: Uint8Array): string => (
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
);

const MAX_BATCH_HEX_LENGTH = 16384 * 2;

function inputBytes(data: TerminalInputData, encoder: Pick<TextEncoder, 'encode'>): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Uint8Array.from(data);
}

function callSafely<Args extends unknown[]>(callback: (...args: Args) => void, ...args: Args): void {
  try {
    callback(...args);
  } catch {
    // Notification callbacks must not alter delivery or queue state.
  }
}

export function createTerminalInputQueue({
  send,
  sendKeys,
  onDelivered = () => {},
  onError = () => {},
  encoder = new TextEncoder(),
}: TerminalInputQueueOptions): TerminalInputQueue {
  let staged: QueuedBytes[] = [];
  let batches: QueuedInput[] = [];
  let scheduled = false;
  let running = false;
  let disposed = false;
  const inputState = new Map<string, { escape: string; paste: boolean }>();
  // Interpret only explicit controls outside terminal escape sequences/bracketed paste.
  // Raw ESC may be a split sequence; actual Escape keys use the existing named-key path.
  const submittedInput = (pane: string, bytes: Uint8Array): boolean => {
    const state = inputState.get(pane) ?? {escape: '', paste: false};
    inputState.set(pane, state);
    let submitted = false;
    for (const byte of bytes) {
      if (state.escape) {
        state.escape += String.fromCharCode(byte);
        if (state.escape === '\x1b[' || state.escape === '\x1bO') continue;
        if (state.escape.startsWith('\x1b[') && byte >= 0x20 && byte < 0x40) continue;
        if (state.escape === '\x1b[200~') state.paste = true;
        if (state.escape === '\x1b[201~') state.paste = false;
        state.escape = '';
      } else if (byte === 0x1b) state.escape = '\x1b';
      else if (!state.paste && (byte === 0x0d || byte === 0x0a || byte === 0x03)) submitted = true;
    }
    return submitted;
  };

  const pump = async (): Promise<void> => {
    if (running || disposed || batches.length === 0) return;
    running = true;
    try {
      while (!disposed && batches.length) {
        const batch = batches.shift();
        if (!batch) continue;
        try {
          if (batch.kind === 'input') await send(batch.pane, batch.hex);
          else if (sendKeys) await sendKeys(batch.pane, batch.keys);
        } catch (error) {
          batches = batches.filter((item) => item.pane !== batch.pane);
          staged = staged.filter((item) => item.pane !== batch.pane);
          inputState.delete(batch.pane);
          callSafely(onError, error, batch.pane);
          continue;
        }
        const submitted = batch.kind === 'input' ? batch.submitted
          : batch.keys.some(key => ['Enter', 'C-m', 'C-j', 'C-c', 'Escape', 'C-['].includes(key));
        if (submitted) callSafely(onDelivered, batch.pane, true);
        else callSafely(onDelivered, batch.pane);
      }
    } finally {
      running = false;
    }
  };

  const flush = (): void => {
    scheduled = false;
    const items = staged;
    staged = [];
    for (const item of items) {
      let hex = item.hex;
      while (hex) {
        const last = batches.at(-1);
        if (last?.kind === 'input' && last.pane === item.pane
          && last.hex.length < MAX_BATCH_HEX_LENGTH) {
          const available = MAX_BATCH_HEX_LENGTH - last.hex.length;
          if (hex.length <= available && item.submitted) last.submitted = true;
          last.hex += hex.slice(0, available);
          hex = hex.slice(available);
        } else {
          batches.push({ kind: 'input', pane: item.pane, hex: hex.slice(0, MAX_BATCH_HEX_LENGTH), submitted: item.submitted && hex.length <= MAX_BATCH_HEX_LENGTH });
          hex = hex.slice(MAX_BATCH_HEX_LENGTH);
        }
      }
    }
    void pump();
  };

  return {
    enqueue(pane, data) {
      if (disposed || !pane || !data) return;
      const bytes = inputBytes(data, encoder);
      staged.push({ kind: 'input', pane, hex: toHex(bytes), submitted: submittedInput(pane, bytes) });
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
    },
    enqueueKeys(pane, keys) {
      if (disposed || !pane || !sendKeys || keys.length === 0) return;
      // A named key must not overtake text staged in this JavaScript turn. Flush those bytes first,
      // then append the /keys operation to the same per-client queue.
      if (scheduled) flush();
      batches.push({ kind: 'keys', pane, keys: [...keys] });
      void pump();
    },
    drop(pane) {
      inputState.delete(pane);
      staged = staged.filter((item) => item.pane !== pane);
      batches = batches.filter((item) => item.pane !== pane);
    },
    dispose() {
      disposed = true;
      inputState.clear();
      staged = [];
      batches = [];
    },
  };
}
