// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/headless';
import { createRexTerminalStreamMirror, loadRexTerminalDecoder } from '../src/rexTerminalStreamMirror.js';
import fixtures from './fixtures/rex-live-frames.json';

const fromBase64 = (frame: string) => Uint8Array.from(atob(frame), (char) => char.charCodeAt(0));
const moduleBytes = fromBase64(readFileSync('src/vendor/ghostty/ghostty-vt.wasm', 'base64'));
const wasm = WebAssembly.compile(moduleBytes);
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const nonceOf = (frame: Uint8Array): string => {
  const header = /\x1b_rex1;([0-9]+);/.exec(new TextDecoder().decode(frame));
  if (!header?.[1]) throw new Error('expected Rex resize control in sample');
  return header[1];
};

describe('Rex terminal stream mirror', () => {
  it('times out a stalled decoder download and allows the next load to succeed', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    try {
      let timeout: unknown;
      void loadRexTerminalDecoder().catch((error: unknown) => { timeout = error; });
      await vi.runOnlyPendingTimersAsync();
      expect(timeout).toEqual(expect.objectContaining({ message: expect.stringMatching(/timed out/i) }));
      vi.useRealTimers();
      fetch.mockResolvedValueOnce(new Response(moduleBytes));
      await expect(loadRexTerminalDecoder()).resolves.toBeInstanceOf(WebAssembly.Module);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('restores alternate state and color from a native frame and applies the following bytes', async () => {
    const frame = fromBase64(fixtures.alternate);
    const mirror = await createRexTerminalStreamMirror(await wasm, nonceOf(frame), frame);
    const terminal = new Terminal({allowProposedApi:true, rows:24, cols:80});
    try {
      const initial = mirror.snapshot();
      expect(initial).toMatchObject({ alt:true, paneCols:80, paneRows:24, cur:{ row:20, col:6, vis:false } });
      await new Promise<void>((resolve) => terminal.write(initial.ansi, resolve));
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toContain('ALT_BOUNDARY_中文');
      expect(terminal.buffer.active.getLine(2)?.getCell(3)?.getBgColor()).toBe(2);
      await mirror.data(fromBase64(fixtures.next));
      expect(mirror.snapshot().ansi).toContain('NEXT_LIVE_PAYLOAD');
      expect(mirror.revision).toBeGreaterThan(initial.revision);
      await mirror.data(bytes('\x1b[?1000h'));
      expect(mirror.snapshot().mouseAware).toBe(false);
      await mirror.data(bytes('\x1b[?1006h'));
      expect(mirror.snapshot().mouseAware).toBe(true);
    } finally {
      terminal.dispose();
      mirror.dispose();
    }
  });

  it('applies complete resize controls split across chunks and keeps adjacent PTY output', async () => {
    const frame = fromBase64(fixtures.normal);
    const nonce = nonceOf(frame);
    const mirror = await createRexTerminalStreamMirror(await wasm, nonce, frame);
    try {
      const resize = '\x1b_rex1;' + nonce + ';{"type":"resize","cols":54,"rows":19,"cell_width_px":8,"cell_height_px":16}\x1b\\';
      await mirror.data(bytes(resize.slice(0, 4)));
      await mirror.data(bytes(resize.slice(4, -1)));
      expect(mirror.snapshot()).toMatchObject({ paneCols:80, paneRows:24, alt:false });
      await mirror.data(bytes(resize.slice(-1) + 'new output'));
      expect(mirror.snapshot()).toMatchObject({ paneCols:54, paneRows:19, alt:false });
      expect(mirror.snapshot().ansi).toContain('new output');
      expect(mirror.snapshot().ansi).not.toContain('rex1;');
      await mirror.data(bytes(resize.replace(nonce, '0') + 'after control'));
      expect(mirror.snapshot()).toMatchObject({ paneCols:54, paneRows:19 });
      expect(mirror.snapshot().ansi).toContain('after control');
    } finally {
      mirror.dispose();
    }
  });

  it('replays the native snapshot and incremental parts of one numbered stream without overlap', async () => {
    const [, seed, ...data] = fixtures.continuous;
    if (!seed) throw new Error('fixture has no seed');
    const frame = fromBase64(seed);
    const mirror = await createRexTerminalStreamMirror(await wasm, nonceOf(frame), frame);
    try {
      const sequence = (text: string) => [...text.matchAll(/SEQ_(\d{4})/g)].map((match) => Number(match[1]));
      const initial = sequence(mirror.snapshot().ansi);
      expect(initial).toEqual(Array.from({ length:12 }, (_, index) => index+1));
      for (const payload of data) await mirror.data(fromBase64(payload));
      const visible = sequence(mirror.snapshot().ansi);
      expect(visible.at(-1)).toBe(60);
      expect(visible).toEqual(Array.from({ length:visible.length }, (_, index) => 61-visible.length+index));
    } finally {
      mirror.dispose();
    }
  });
});
