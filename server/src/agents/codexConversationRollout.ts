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

export interface CodexCompactionRange {
  start: number;
  end: number;
}

export type CodexCompactionSummaries = ReadonlyMap<string, ReadonlyMap<string, (CodexCompactionRange & { summary: string }) | null>>;

export const MAX_WINDOW_BYTES = 16 * 1024 * 1024;

interface CodexCompactionRecord {
  type?: unknown;
  payload?: {
    type?: unknown;
    thread_id?: unknown;
    turn_id?: unknown;
    message?: unknown;
    item?: { type?: unknown; id?: unknown };
  };
}

export function indexCodexCompactionSummaries(window: CodexRolloutWindow, sessionId: string): CodexCompactionSummaries {
  const summaries = new Map<string, Map<string, (CodexCompactionRange & { summary: string }) | null>>();
  let turnId: string | undefined;
  let turnStart: number;
  let startedItemId: string | null | undefined;
  let pending: string | null | undefined;
  for (const [index, line] of window.lines.entries()) {
    let row: CodexCompactionRecord | null;
    try {
      row = JSON.parse(line);
    } catch {
      turnId = undefined;
      startedItemId = undefined;
      pending = undefined;
      continue;
    }
    const payload = row?.payload;
    if (row?.type === 'event_msg' && payload?.type === 'task_started') {
      turnId = typeof payload.turn_id === 'string' && payload.turn_id
        && (payload.thread_id === undefined || payload.thread_id === sessionId) ? payload.turn_id : undefined;
      turnStart = window.lineOffsets[index]!;
      startedItemId = undefined;
      pending = undefined;
    } else if ((row?.type === 'turn_context' && payload?.turn_id !== turnId)
      || (row?.type === 'event_msg' && (payload?.type === 'task_complete' || payload?.type === 'turn_aborted'))) {
      turnId = undefined;
      startedItemId = undefined;
      pending = undefined;
    } else if (turnId && row?.type === 'event_msg' && payload?.type === 'item_started'
      && payload.item?.type === 'ContextCompaction') {
      startedItemId = payload.thread_id === sessionId && payload.turn_id === turnId
        && typeof payload.item.id === 'string' && payload.item.id ? payload.item.id : null;
      pending = undefined;
    } else if (turnId && row?.type === 'compacted') {
      // The rollout's retained summary has no native item ID. Use only a single explicit public
      // summary in the current turn before its exact native completion. Null marks ambiguous data.
      pending = pending === undefined && typeof payload?.message === 'string' && payload.message
        && (payload.turn_id === undefined || payload.turn_id === turnId)
        && (payload.thread_id === undefined || payload.thread_id === sessionId) ? payload.message : null;
    } else if (turnId && row?.type === 'event_msg' && payload?.type === 'item_completed') {
      const item = payload.item;
      if (payload.thread_id === sessionId && payload.turn_id === turnId && item?.type === 'ContextCompaction'
        && typeof item.id === 'string' && item.id) {
        let items = summaries.get(turnId);
        if (!items) summaries.set(turnId, items = new Map());
        const matchesStartedItem = startedItemId === undefined || startedItemId === item.id;
        items.set(item.id, pending && matchesStartedItem && !items.has(item.id) ? {
          summary: pending, start: turnStart!, end: window.lineOffsets[index + 1] ?? window.completeEnd,
        } : null);
        startedItemId = undefined;
      }
      pending = undefined;
    } else if (pending !== undefined && row?.type === 'response_item') {
      pending = null;
    }
  }
  return summaries;
}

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
