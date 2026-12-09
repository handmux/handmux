import WebSocket from 'ws';
import { openRexSocket } from './rexSocket.js';

export const REX_DATA_PROTOCOL = 'rex.data.terminal.v1';
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_MAGIC = Buffer.from('GHOSTSNP');
const SNAPSHOT_HEADER_BYTES = 10;
const RECORD_HEADER_BYTES = 10;
const TERMINAL_TAG = 1;
const FINISH_TAG = 6;

/** Read the native default background presence from a framed Ghostty v1 snapshot. */
export function hasRexSnapshotDefaultBackground(snapshot: Buffer): boolean | undefined {
  // Ghostty snapshot/terminal.zig v1: the TERMINAL record has a 103-byte fixed
  // header, with the default background presence byte at offset 63. The OSC
  // override is separate and does not indicate that Rex has set its theme.
  const payload = SNAPSHOT_HEADER_BYTES + RECORD_HEADER_BYTES;
  if (snapshot.length < payload + 103 || snapshot.readUInt16LE(SNAPSHOT_HEADER_BYTES) !== TERMINAL_TAG
    || snapshot.readUInt32LE(SNAPSHOT_HEADER_BYTES + 2) < 103) return undefined;
  const present = snapshot[payload + 63];
  return present === 0 || present === 1 ? present === 1 : undefined;
}

// Ghostty snapshot v1 is a fixed header followed by length-delimited records. Rex can
// split a snapshot across WebSocket messages. Scan each record once and retain the last
// message's trailing PTY bytes for the browser's SOURCE_OFFSET-aware Ghostty decoder.
class SnapshotFrames {
  private buffer: Buffer = Buffer.alloc(0);
  private length = 0;
  private offset = 0;

  append(frame: Buffer): Buffer | null {
    const size = this.length + frame.length;
    if (size > MAX_SNAPSHOT_BYTES) throw new Error('Rex terminal snapshot exceeds the limit');
    if (size > this.buffer.length) {
      const next = Buffer.allocUnsafe(Math.min(MAX_SNAPSHOT_BYTES, Math.max(size, this.buffer.length * 2)));
      this.buffer.copy(next, 0, 0, this.length);
      this.buffer = next;
    }
    frame.copy(this.buffer, this.length);
    this.length = size;
    if (!this.offset) {
      if (this.length < SNAPSHOT_HEADER_BYTES) return null;
      if (!this.buffer.subarray(0, 8).equals(SNAPSHOT_MAGIC) || this.buffer.readUInt16LE(8) !== 1) {
        throw new Error('invalid Rex terminal snapshot header');
      }
      this.offset = SNAPSHOT_HEADER_BYTES;
    }
    while (this.offset + RECORD_HEADER_BYTES <= this.length) {
      const tag = this.buffer.readUInt16LE(this.offset);
      const bytes = this.buffer.readUInt32LE(this.offset + 2);
      const next = this.offset + RECORD_HEADER_BYTES + bytes;
      if (next > MAX_SNAPSHOT_BYTES || (tag === FINISH_TAG && bytes !== 0)) throw new Error('invalid Rex terminal snapshot record');
      if (next > this.length) break;
      if (tag === FINISH_TAG) return this.buffer.subarray(0, this.length);
      this.offset = next;
    }
    return null;
  }
}

export interface RexDataReceiver {
  seed(nonce: bigint, snapshot: Buffer): void;
  output(bytes: Buffer): void;
}

export async function readRexTerminalSeed(path: string, ticket: unknown, signal: AbortSignal): Promise<Buffer | undefined> {
  const received = new AbortController();
  let seed: Buffer | undefined;
  await receiveRexTerminalData(path, ticket, AbortSignal.any([signal, received.signal]), {
    seed: (_nonce, snapshot) => { seed = snapshot; received.abort(); },
    output: () => {},
  });
  return seed;
}

/** Keep the data connection open from its ticket handshake through the final PTY frame. */
export async function receiveRexTerminalData(path: string, ticket: unknown, signal: AbortSignal, receiver: RexDataReceiver): Promise<void> {
  signal.throwIfAborted();
  if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(ticket)) throw new Error('invalid Rex data ticket');
  const ticketBytes = Buffer.from(ticket, 'base64url');
  if (ticketBytes.length !== 16 || ticketBytes.toString('base64url') !== ticket) throw new Error('invalid Rex data ticket');
  const socket = openRexSocket(path, '/api/data', REX_DATA_PROTOCOL, MAX_SNAPSHOT_BYTES);
  await new Promise<void>((resolve, reject) => {
    let nonce: bigint | undefined;
    let snapshot: SnapshotFrames | null = new SnapshotFrames();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (socket.readyState < WebSocket.CLOSING) socket.terminate();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish();
    signal.addEventListener('abort', abort, { once: true });
    socket.once('error', () => finish(new Error('Rex data connection failed')));
    socket.once('close', () => finish(new Error('Rex data connection closed')));
    socket.once('open', () => socket.send(Buffer.concat([Buffer.from([1]), ticketBytes]), error => {
      if (error) finish(new Error('Rex data handshake failed'));
    }));
    socket.on('message', (frame, binary) => {
      if (signal.aborted || socket.readyState !== WebSocket.OPEN) return;
      try {
        if (!binary || !Buffer.isBuffer(frame)) throw new Error('invalid Rex data frame');
        if (nonce === undefined) {
          if (frame.length !== 32 || frame[0] !== 0x81) throw new Error('invalid Rex data welcome');
          nonce = frame.readBigUInt64LE(24);
        } else if (snapshot) {
          const complete = snapshot.append(frame);
          if (complete) {
            snapshot = null;
            receiver.seed(nonce, complete);
          }
        } else if (frame.length) {
          receiver.output(frame);
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error('invalid Rex terminal data'));
      }
    });
  });
}
