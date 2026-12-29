import React from 'react';
import { TerminalToneContext } from '../src/terminalTheme.js';
import type { ChatTone } from '../src/storage.js';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Terminal as XTerm } from '@xterm/xterm';
import type { TerminalStreamOptions } from '../src/terminalStreamClient.js';
import { readFileSync } from 'node:fs';
import rexFrames from './fixtures/rex-live-frames.json';

const harness = vi.hoisted(() => ({
  callbacks: null as TerminalStreamOptions | null,
  term: null as XTerm | null,
  height: 480,
  getHistory: vi.fn(() => new Promise(() => {})),
}));

vi.mock('../src/api.js', () => ({
  getHistory: harness.getHistory,
  scrollPane: vi.fn(),
  sendKeys: vi.fn(),
  UnauthorizedError: class extends Error {},
}));
vi.mock('../src/terminalStreamClient.js', () => ({
  openTerminalStream: (callbacks: TerminalStreamOptions) => {
    harness.callbacks = callbacks;
    return { pause() {}, suspend() {}, resync() {}, close() {} };
  },
}));
vi.mock('../src/bundledFonts.js', () => ({ ensureBundledFonts: () => new Promise(() => {}) }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock('../src/terminalXterm.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/terminalXterm.js')>();
  return {
    ...original,
    openXterm: (options: Parameters<typeof original.openXterm>[0]) => {
      const opened = original.openXterm(options);
      harness.term = opened.term;
      return opened;
    },
  };
});

let Terminal: typeof import('../src/components/Terminal.js').default;

beforeAll(async () => {
  const styles = document.createElement('style');
  styles.textContent = readFileSync('src/styles.css', 'utf8');
  document.head.appendChild(styles);
  // Only layout is synthetic. The parser, serializer, alternate buffer, and DOM decoration renderer
  // are the installed production dependencies; replacing those would hide this regression.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.matchMedia = vi.fn(() => ({
    matches: false, media: '', onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  }));
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('xterm-char-measure-element') ? 320 : 800;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('xterm-char-measure-element') ? 20 : harness.height;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains('xterm-screen') ? harness.term!.rows * 20 : harness.height;
    return { x: 0, y: 0, top: 0, bottom: height, left: 0, right: 800, width: 800, height, toJSON() {} };
  });
  ({ default: Terminal } = await import('../src/components/Terminal.js'));
});
beforeEach(() => localStorage.removeItem('tw_terminal_pager'));
afterEach(() => {
  cleanup();
  localStorage.removeItem('tw_terminal_pager');
  localStorage.removeItem('tw_font');
  vi.unstubAllGlobals();
  harness.callbacks = null;
  harness.term = null;
  harness.height = 480;
  harness.getHistory.mockReset().mockImplementation(() => new Promise(() => {}));
});

const feed = async (data: string) => {
  await act(async () => { await harness.callbacks!.onData!(new TextEncoder().encode(data)); });
};
const start = async () => {
  await act(async () => {
    await harness.callbacks!.onSeed!({
      type: 'seed', historyLines: 0, mouseSgr: false,
      ansi: 'top\nsecond\nthird\nfourth\n', width: 80, height: 24,
      alt: true, mouseAware: false,
    });
    await harness.callbacks!.onReady!({ type: 'ready', cur: { row: 22, col: 2, vis: true } });
  });
};

describe('terminal colour preferences', () => {
  it.each([false, true])('updates a mounted xterm without replacing ANSI cells, input or transport (stream=%s)', async stream => {
    const pane = (tone: ChatTone) => <TerminalToneContext.Provider value={tone}>
      <Terminal pane="%theme" desktop stream={stream} snapshotIntervalMs={60000} />
    </TerminalToneContext.Provider>;
    const line = '\x1b[31mred\x1b[0m';
    if (!stream) harness.getHistory.mockResolvedValueOnce({
      ansi: line + '\n', width:80, height:24, alt:true, cur:{row:0,col:3,vis:true},
    });
    const view = render(pane('dusk'));
    if (stream) {
      await start();
      await feed('\x1b[1;1H' + line);
    }
    const term = harness.term!;
    await waitFor(() => expect(term.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(1));
    expect(term.options.theme?.background).toBe('#151109');
    const input = view.container.querySelector('.xterm-helper-textarea');
    expect(input).toBeTruthy();
    const viewport = view.container.querySelector<HTMLElement>('.xterm-viewport')!;
    const wrap = view.container.querySelector<HTMLElement>('.terminal-wrap')!;
    const connection = harness.callbacks;
    const reads = harness.getHistory.mock.calls.length;
    act(() => term.select(0, 0, 3));
    for (const [tone, background] of [['light','#f4efe1'],['pure','#ffffff'],['ink','#0e0f0b'],['classic','#1a1b1e']] as const) {
      view.rerender(pane(tone));
      expect(harness.term).toBe(term);
      expect(term.options.theme?.background).toBe(background);
      expect(viewport.style.backgroundColor).toBe(wrap.style.backgroundColor);
      expect(term.options.minimumContrastRatio).toBe(tone === 'light' || tone === 'pure' ? 4.5 : 1);
      expect(term.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(1);
      expect(term.getSelection()).toBe('red');
      expect(view.container.querySelector('.xterm-helper-textarea')).toBe(input);
      expect(harness.callbacks).toBe(connection);
      expect(harness.getHistory).toHaveBeenCalledTimes(reads);
    }
  });
});

describe('live full-screen Locate with the real xterm renderer', () => {
  it('preserves Rex full-screen rows and the scrolled position across live paints in a short viewport', async () => {
    harness.height = 240;
    localStorage.setItem('tw_font', '14');
    const wasm = Uint8Array.from(atob(readFileSync('src/vendor/ghostty/ghostty-vt.wasm', 'base64')), (byte) => byte.charCodeAt(0));
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(wasm)));
    const frame = Uint8Array.from(atob(rexFrames.alternate), (byte) => byte.charCodeAt(0));
    const nonce = /\x1b_rex1;([0-9]+);/.exec(new TextDecoder().decode(frame))![1]!;
    const view = render(<Terminal pane="rex:p:fixture" stream />);
    await act(async () => { await harness.callbacks!.onRexSeed!(nonce, frame, () => true); });
    await feed('\x1b[24;1Hlast pane row\x1b[3;7H\x1b[?25h');

    await waitFor(() => {
      const terminal = harness.term!;
      expect(terminal.rows).toBe(12);
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toContain('ALT_BOUNDARY_中文');
      expect(terminal.buffer.active.getLine(2)?.getCell(3)?.getBgColor()).toBe(2);
      expect(terminal.buffer.active.getLine(23)?.translateToString(true)).toBe('last pane row');
      expect(terminal.buffer.active.viewportY).toBe(0);
    });
    fireEvent.click(await view.findByRole('button', { name: '展开终端工具' }));
    fireEvent.click(view.getByRole('button', { name: '定位光标行' }));
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')?.style.top).toBe('40px'));

    const terminal = harness.term!;
    const write = terminal.write.bind(terminal);
    const writeSpy = vi.spyOn(terminal, 'write').mockImplementation((data, callback) => {
      if (typeof data === 'string' && data.includes('new last row')) {
        writeSpy.mockRestore();
        terminal.scrollToLine(6);
      }
      write(data, callback);
    });
    await feed('\x1b[24;1H\x1b[2Knew last row\x1b[3;7H');
    await waitFor(() => {
      expect(harness.term!.buffer.active.getLine(23)?.translateToString(true)).toBe('new last row');
      expect(harness.term!.buffer.active.viewportY).toBe(6);
    });
    expect(view.container.querySelector('.locate-deco')).toBeNull();
  }, 15_000);

  it('keeps the tmux alternate grid scrollable when its serializer omits empty rows', async () => {
    harness.height = 240;
    localStorage.setItem('tw_font', '14');
    render(<Terminal pane="%sparse" stream />);
    await start();
    await waitFor(() => {
      const terminal = harness.term!;
      expect(terminal.rows).toBe(12);
      expect(terminal.buffer.active.baseY).toBe(12);
      expect(terminal.buffer.active.viewportY).toBe(0);
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('top');
      expect(terminal.buffer.active.getLine(23)?.translateToString(true)).toBe('');
    });

    act(() => harness.term!.scrollToBottom());
    await feed(`\x1b[12;1H\x1b[42m${'a'.repeat(80)}\x1b[0mwrapped\x1b[14;1H\x1b[42m\x1b[2Kgreen\x1b[15;1H\x1b[0mplain\x1b[24;1Hstatus`);
    await waitFor(() => {
      const buffer = harness.term!.buffer.active;
      expect(buffer.getLine(23)?.translateToString(true)).toBe('status');
      expect(buffer.viewportY).toBe(12);
      expect(buffer.getLine(12)?.getCell(20)?.getBgColor()).toBe(-1);
      expect(buffer.getLine(13)?.getCell(20)?.getBgColor()).toBe(2);
      expect(buffer.getLine(14)?.getCell(20)?.getBgColor()).toBe(-1);
    });
  }, 15_000);

  it('shows the selected cursor row in alternate buffer and follows live cursor movement', async () => {
    const view = render(<Terminal pane="%locate" stream />);
    await start();
    fireEvent.click(await view.findByRole('button', { name: '展开终端工具' }));
    let button = view.getByRole('button', { name: '定位光标行' });
    await waitFor(() => expect(harness.term!.buffer.active.type).toBe('alternate'));
    expect(view.container.querySelector('.locate-deco')).toBeNull();
    fireEvent.click(button);

    await waitFor(() => {
      const band = view.container.querySelector<HTMLElement>('.locate-deco');
      expect(band).not.toBeNull();
      expect(band!.style.display).not.toBe('none');
      expect(band!.style.top).toBe('20px');
      expect(band!.style.height).toBe('20px');
      expect(getComputedStyle(band!).pointerEvents).toBe('none');
      expect(band!.getAttribute('aria-hidden')).toBe('true');
    });

    await feed('\x1b[4;3H');
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')!.style.top).toBe('60px'));
    const band = view.container.querySelector('.locate-deco');
    fireEvent.click(view.getByRole('button', { name: '收起终端工具' }));
    expect(view.queryByRole('button', { name: '定位光标行' })).toBeNull();
    expect(view.container.querySelector('.locate-deco')).toBe(band);
    await feed('\x1b[2;3H');
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')!.style.top).toBe('20px'));
    fireEvent.click(view.getByRole('button', { name: '展开终端工具' }));
    button = view.getByRole('button', { name: '定位光标行' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await feed('\x1b[4;3H');
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')!.style.top).toBe('60px'));
    // The visual aid must not change terminal contents, cursor ownership, or native selection.
    expect(harness.term!.buffer.active.cursorY).toBe(3);
    act(() => harness.term!.select(0, 3, 6));
    expect(harness.term!.getSelection()).toBe('fourth');
    fireEvent.click(button);
    expect(view.container.querySelector('.locate-deco')).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector('.locate-deco')).not.toBeNull());
    act(() => harness.term!.clearSelection());
    await feed('\x1b[?1049l');
    await waitFor(() => expect(view.container.querySelector('.locate-deco')).toBeNull());
    expect(harness.term!.buffer.active.type).toBe('normal');
  }, 15_000);

  it('keeps snapshot highlighting on its absolute buffer row while scrolling and hides it off-screen', async () => {
    harness.getHistory.mockResolvedValueOnce({
      ansi: Array.from({ length: 48 }, (_, row) => `row-${row}`).join('\n') + '\n',
      width: 80, height: 48, alt: true, cur: { row: 37, col: 2, vis: true },
    });
    const view = render(<Terminal pane="%snapshot" />);
    fireEvent.click(await view.findByRole('button', { name: '展开终端工具' }));
    const button = view.getByRole('button', { name: '定位光标行' });
    await waitFor(() => expect(harness.term!.buffer.active.length).toBe(48));
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')?.style.top).toBe('200px'));
    expect(harness.term!.buffer.active.type).toBe('normal');

    act(() => harness.term!.scrollToLine(5));
    expect(view.container.querySelector<HTMLElement>('.locate-deco')?.style.top).toBe('100px');
    act(() => harness.term!.scrollToLine(12));
    expect(view.container.querySelector('.locate-deco')).toBeNull();
    act(() => harness.term!.scrollToLine(5));
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')?.style.top).toBe('100px'));
  });

  it('repaints at the current cell height after a resize and removes the layer on pane change and unmount', async () => {
    const view = render(<Terminal pane="%one" stream />);
    await start();
    fireEvent.click(await view.findByRole('button', { name: '展开终端工具' }));
    const button = view.getByRole('button', { name: '定位光标行' });
    await waitFor(() => expect(harness.term!.buffer.active.type).toBe('alternate'));
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector<HTMLElement>('.locate-deco')?.style.top).toBe('20px'));

    // xterm publishes its current CSS grid dimensions on the screen. A refresh must reread those,
    // not preserve the previous 20px height (as occurs when font/viewport geometry changes).
    const screen = view.container.querySelector<HTMLElement>('.xterm-screen')!;
    screen.style.height = '576px';
    act(() => harness.term!.refresh(0, harness.term!.rows - 1));
    await waitFor(() => {
      const band = view.container.querySelector<HTMLElement>('.locate-deco')!;
      expect(band.style.height).toBe('24px');
      expect(band.style.top).toBe('24px');
    });

    const previousBand = view.container.querySelector('.locate-deco')!;
    view.rerender(<Terminal pane="%two" stream />);
    expect(previousBand.isConnected).toBe(false);
    expect(view.container.querySelector('.locate-deco')).toBeNull();
    await start();
    await waitFor(() => expect(view.container.querySelector('.locate-deco')).not.toBeNull());
    const nextBand = view.container.querySelector('.locate-deco')!;
    view.unmount();
    expect(nextBand.isConnected).toBe(false);
  });
});
