import { open, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';

export interface CodexRolloutCutoff {
  file: string;
  endExclusive: number;
  dev: number;
  ino: number;
  mtimeMs: number;
}

export interface CodexRolloutWindow {
  start: number;
  completeEnd: number;
  lines: string[];
  lineOffsets: number[];
}

export const MAX_WINDOW_BYTES = 16 * 1024 * 1024;

export function rolloutCutoff(file: string, snapshot: Stats): CodexRolloutCutoff {
  return {
    file, endExclusive: snapshot.size,
    dev: snapshot.dev, ino: snapshot.ino, mtimeMs: snapshot.mtimeMs,
  };
}

export function sameRollout(left: CodexRolloutCutoff, right: CodexRolloutCutoff): boolean {
  return left.file === right.file && left.dev === right.dev && left.ino === right.ino;
}

function validateCutoff(cutoff: CodexRolloutCutoff, snapshot: Stats): void {
  if (!snapshot.isFile() || snapshot.dev !== cutoff.dev || snapshot.ino !== cutoff.ino
    || snapshot.size < cutoff.endExclusive
    || (snapshot.size === cutoff.endExclusive && snapshot.mtimeMs !== cutoff.mtimeMs)) {
    throw new Error('Codex rollout changed while reading a history page');
  }
}

export async function verifyRolloutCutoff(cutoff: CodexRolloutCutoff): Promise<void> {
  validateCutoff(cutoff, await stat(cutoff.file));
}

export async function readCodexRolloutWindow(
  cutoff: CodexRolloutCutoff,
  start: number,
  aligned: boolean,
): Promise<CodexRolloutWindow> {
  if (start < 0 || start > cutoff.endExclusive || cutoff.endExclusive - start > MAX_WINDOW_BYTES) {
    throw new Error('Invalid Codex rollout window');
  }
  const file = await open(cutoff.file, 'r');
  try {
    validateCutoff(cutoff, await file.stat());
    const data = Buffer.allocUnsafe(cutoff.endExclusive - start);
    let consumed = 0;
    while (consumed < data.length) {
      const { bytesRead } = await file.read(data, consumed, data.length - consumed, start + consumed);
      if (!bytesRead) throw new Error('Codex rollout ended inside a history page');
      consumed += bytesRead;
    }
    validateCutoff(cutoff, await file.stat());

    // Ranges seek backwards by bytes. Discard the first record at an arbitrary boundary and the
    // last incomplete record. UTF-8 is decoded only once each record is completely in the range.
    const firstNewline = aligned ? -1 : data.indexOf(0x0a);
    let position = !aligned && firstNewline === -1 ? data.length : firstNewline + 1;
    const window: CodexRolloutWindow = {
      start: start + position, completeEnd: start + position, lines: [], lineOffsets: [],
    };
    for (let newline = data.indexOf(0x0a, position); newline >= 0;
      newline = data.indexOf(0x0a, position)) {
      window.lineOffsets.push(start + position);
      window.lines.push(data.subarray(position, newline).toString('utf8'));
      position = newline + 1;
    }
    window.completeEnd = start + position;
    return window;
  } finally {
    await file.close();
  }
}
