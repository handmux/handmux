import React from 'react';
import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import rexFrames from './fixtures/rex-live-frames.json';

const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8');

const mocks = vi.hoisted(() => ({
  instances: [],
  getHistory: vi.fn(() => new Promise(() => {})),
  sendInput: vi.fn(),
  sendTerminalClick: vi.fn(async () => ({ ok: true })),
  scrollPane: vi.fn(async () => ({ ok: true })),
  openTerminalStream: vi.fn(),
  createStreamMirror: vi.fn(() => {
    let revision = 0;
    let seed = null;
    let cursor = null;
    return {
      async seed(frame) {
        seed = frame;
        revision += 1;
      },
      async data(bytes) {
        const data = String.fromCharCode(...bytes);
        if (data.includes('\x1b[?1049h')) seed = { ...seed, alt: true };
        if (data.includes('\x1b[?1049l')) seed = { ...seed, alt: false };
        revision += 1;
      },
      async ready(cur) {
        cursor = cur;
        revision += 1;
      },
      snapshot() {
        const historyRows = Number(seed?.historyLines) || 0;
        return seed && cursor ? {
          revision,
          ansi: seed.ansi,
          cur: cursor,
          cursorVisible: !!cursor.vis,
          alt: !!seed.alt,
          mouseAware: !!seed.mouseAware,
          boundaryLine: seed.alt ? null : historyRows,
          bufferRows: historyRows + seed.height,
          paneRows: seed.height,
          paneCols: seed.width,
        } : null;
      },
      get revision() { return revision; },
      dispose: vi.fn(),
    };
  }),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const touchEvent = (type, x, y) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: x, clientY: y };
  Object.defineProperty(event, 'touches', {
    value: type === 'touchend' ? [] : [point],
  });
  Object.defineProperty(event, 'changedTouches', { value: [point] });
  return event;
};

vi.mock('../src/api.js', () => ({
  UnauthorizedError: mocks.UnauthorizedError,
  getHistory: mocks.getHistory,
  scrollPane: mocks.scrollPane,
  sendTerminalClick: mocks.sendTerminalClick,
  sendInput: mocks.sendInput,
  sendKeys: vi.fn(),
}));

vi.mock('../src/bundledFonts.js', () => ({
  ensureBundledFonts: vi.fn(() => new Promise(() => {})),
}));

vi.mock('../src/terminalStreamClient.js', () => ({
  openTerminalStream: mocks.openTerminalStream,
}));

vi.mock('../src/terminalStreamMirror.js', () => ({
  createTerminalStreamMirror: mocks.createStreamMirror,
}));

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}));

vi.mock('@xterm/addon-serialize', () => ({
  SerializeAddon: class {
    serialize() { return ''; }
  },
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(options) {
      this.options = options;
      this.cols = 80;
      this.rows = 24;
      this.buffer = {
        active: {
          baseY: 0,
          cursorX: 0,
          cursorY: 0,
          length: 24,
          viewportY: 0,
          getLine: () => undefined,
        },
      };
      this.focus = vi.fn(() => this.helper?.dispatchEvent(new FocusEvent('focus')));
      this.blur = vi.fn(() => this.helper?.dispatchEvent(new FocusEvent('blur')));
      this.refresh = vi.fn();
      this.dispose = vi.fn();
      this.write = vi.fn((_data, callback) => callback?.());
      this.parser = { registerCsiHandler: () => ({ dispose() {} }) };
      this.input = vi.fn();
      this.resize = vi.fn((cols, rows) => { this.cols = cols; this.rows = rows; });
      this.scrollLines = vi.fn((delta) => {
        this.buffer.active.viewportY = Math.max(
          0,
          Math.min(this.buffer.active.baseY, this.buffer.active.viewportY + delta),
        );
        this.onScrollCallback?.(this.buffer.active.viewportY);
      });
      this.scrollToBottom = vi.fn();
      this.scrollToTop = vi.fn();
      this.scrollToLine = vi.fn();
      this.registerMarker = vi.fn(() => ({ dispose: vi.fn() }));
      this.registerDecoration = vi.fn(() => ({
        dispose: vi.fn(),
        onRender: vi.fn(),
      }));
      this._subscriptions = [];
      this._selection = '';
      mocks.instances.push(this);
    }

    open(host) {
      const root = document.createElement('div');
      root.className = 'xterm';
      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      const viewport = document.createElement('div');
      viewport.className = 'xterm-viewport';
      const helper = document.createElement('textarea');
      helper.className = 'xterm-helper-textarea';
      root.append(screen, viewport, helper);
      host.append(root);
      this.helper = helper;
    }

    loadAddon() {}
    onRender() { return { dispose: vi.fn() }; }
    registerLinkProvider() { return { dispose: vi.fn() }; }
    onScroll(callback) {
      this.onScrollCallback = callback;
      const sub = { dispose: vi.fn() };
      this._subscriptions.push(sub);
      return sub;
    }
    onData(callback) {
      this.onDataCallback = callback;
      const sub = { dispose: vi.fn() };
      this._subscriptions.push(sub);
      return sub;
    }
    onSelectionChange(callback) {
      this.onSelectionChangeCallback = callback;
      const sub = { dispose: vi.fn() };
      this._subscriptions.push(sub);
      return sub;
    }
    hasSelection() { return this._selection.length > 0; }
    getSelection() { return this._selection; }
    clearSelection() {
      this._selection = '';
      this.onSelectionChangeCallback?.();
    }
    setSelection(text) {
      this._selection = text;
      this.onSelectionChangeCallback?.();
    }
    attachCustomKeyEventHandler(callback) {
      this.customKeyHandler = callback;
    }
  },
}));

import RawTerminal from '../src/components/Terminal.jsx';
import Settings from '../src/components/Settings.jsx';
import { clearFont, getFont, setFont } from '../src/storage.js';
import {
  useDesktopTerminalInput,
  useTerminalInput,
} from '../src/hooks/useDesktopTerminalInput.js';

const Terminal = React.forwardRef(function QueuedTerminal(props, forwardedRef) {
  const terminalRef = React.useRef(null);
  const enqueue = useDesktopTerminalInput({
    enabled: props.desktop,
    currentPane: props.pane,
    terminalRef,
    onAuthFail: props.onAuthFail,
    send: mocks.sendInput,
  });
  const setRef = React.useCallback((value) => {
    terminalRef.current = value;
    if (typeof forwardedRef === 'function') forwardedRef(value);
    else if (forwardedRef) forwardedRef.current = value;
  }, [forwardedRef]);
  return <RawTerminal {...props} ref={setRef} onInputData={enqueue} />;
});

const revealStreamFrame = async (callbacks, ansi = 'ready') => {
  await act(async () => callbacks.onSeed({
    ansi: `${ansi}\n`,
    width: 80,
    height: 24,
    historyLines: 0,
    alt: false,
    mouseAware: false,
  }));
  await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
  await act(async () => {
    vi.advanceTimersByTime(450);
    await Promise.resolve();
  });
};

describe('desktop terminal input', () => {
  beforeEach(() => {
    mocks.instances.length = 0;
    mocks.getHistory.mockReset().mockImplementation(() => new Promise(() => {}));
    mocks.sendInput.mockReset();
    mocks.sendTerminalClick.mockClear();
    mocks.scrollPane.mockClear();
    mocks.createStreamMirror.mockClear();
    mocks.openTerminalStream.mockReset().mockReturnValue({
      pause: vi.fn(),
      suspend: vi.fn(),
      resync: vi.fn(),
      close: vi.fn(() => Promise.resolve()),
    });
    delete navigator.clipboard;
    Object.defineProperty(navigator, 'platform', {
      configurable: true,
      value: 'Win32',
    });
    localStorage.removeItem('tw_doc_highlight');
  });

  afterEach(() => {
    cleanup();
    clearFont();
    if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
    vi.useRealTimers();
    delete document.hidden;
    delete navigator.platform;
    delete window.visualViewport;
  });

  describe('fit-height uses a fresh authoritative frame', () => {
    let measurement;
    let viewportHeight;
    const settleFit = async () => {
      for (let frame = 0; frame < 8; frame += 1) {
        await act(async () => { vi.advanceTimersByTime(40); await Promise.resolve(); });
      }
    };
    const capture = (height) => ({
      ansi: Array.from({ length: height }, (_, row) => `row-${row}`).join('\n') + '\n',
      hash: `height-${height}`, width: 80, height, alt: true, mouseAware: false,
      cur: { row: 0, col: 0, vis: true }, historyLines: 0,
    });
    const seed = async (callbacks, height) => {
      await act(async () => callbacks.onSeed(capture(height)));
      await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
      await settleFit();
    };
    const clickFit = (view) => {
      const expand = view.container.querySelector('[aria-label="展开终端工具"]');
      if (expand) act(() => expand.click());
      act(() => view.container.querySelector('[aria-label="适配高度"]').click());
    };
    const backgroundRecovery = async () => {
      let callbacks;
      const resync = vi.fn();
      mocks.openTerminalStream.mockImplementation((options) => {
        callbacks = options;
        return { pause: vi.fn(), suspend: vi.fn(), resync, close: vi.fn() };
      });
      mocks.getHistory.mockResolvedValue(capture(24));
      const view = render(<Terminal pane="%fit" stream />);
      await seed(callbacks, 24);
      act(() => callbacks.onStatus('reconnecting'));
      await act(async () => { vi.advanceTimersByTime(1200); await Promise.resolve(); });
      await settleFit();
      act(() => callbacks.onProbe({ ok: true, rttMs: 100 }));
      await act(async () => {
        vi.advanceTimersByTime(30000);
        callbacks.onProbe({ ok: true, rttMs: 100 });
        await Promise.resolve();
      });
      await settleFit();
      expect(resync).toHaveBeenCalledOnce();
      return { view, callbacks, resync };
    };
    beforeEach(() => {
      vi.useFakeTimers();
      setFont(12);
      viewportHeight = 480;
      localStorage.removeItem('tw_terminal_pager');
      measurement = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
        const term = mocks.instances.at(-1);
        const height = this.classList?.contains('xterm-screen')
          ? (term?.rows || 24) * (term?.options.fontSize || 12) * 1.25 : viewportHeight;
        return { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height, width: 800, height, toJSON() {} };
      });
    });
    afterEach(() => {
      measurement.mockRestore();
      localStorage.removeItem('tw_terminal_pager');
    });

    it('keeps a touch selection until copying succeeds', async () => {
      mocks.getHistory.mockResolvedValue(capture(24));
      const view = render(<Terminal pane="%1" />, { wrapper: OverlayProvider });
      await settleFit();
      const term = mocks.instances[0];
      term.select = () => term.setSelection('selected text');
      term.getSelectionPosition = () => ({ start: { x: 0, y: 0 }, end: { x: 13, y: 0 } });
      const screen = view.container.querySelector('.xterm-screen');
      act(() => {
        screen.dispatchEvent(touchEvent('touchstart', 4, 6));
        vi.advanceTimersByTime(600);
        screen.dispatchEvent(touchEvent('touchend', 4, 6));
      });
      const copy = view.getByText('拷贝');
      await act(async () => copy.click());
      expect(term.getSelection()).toBe('selected text');
      expect(view.getByRole('alert').textContent).toContain('复制失败');
      vi.stubGlobal('isSecureContext', true);
      try {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        await act(async () => copy.click());
        expect(writeText).toHaveBeenCalledWith('selected text');
        expect(view.queryByRole('alert')).toBeNull();
        expect(term.getSelection()).toBe('');
        expect(view.queryByText('拷贝')).toBeNull();
      } finally { vi.unstubAllGlobals(); }
    });

    it('routes remote page keys through the terminal input queue', async () => {
      const onInputKeys = vi.fn();
      mocks.getHistory.mockResolvedValue(capture(24));
      const view = render(<Terminal pane="%1" onInputKeys={onInputKeys} />);
      await settleFit();
      act(() => view.getByRole('button', { name: '展开终端工具' }).click());
      act(() => view.getByRole('button', { name: '下翻页' }).click());
      expect(onInputKeys).toHaveBeenCalledWith('%1', ['PageDown']);
    });

    it('fits and anchors overlays to the visible region of a panned iPhone workspace', async () => {
      const vv = Object.assign(new EventTarget(), { width: 390, height: 400, offsetTop: 160 });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
      measurement.mockImplementation(function () {
        if (this.classList?.contains('app')) return new DOMRect(0, -208, 390, 768);
        if (this.classList?.contains('xterm-screen')) return new DOMRect(0, 0, 390, mocks.instances[0].rows * 15);
        return new DOMRect(0, -100, 390, 500);
      });
      mocks.getHistory.mockResolvedValue(capture(24));
      const view = render(<div className="app" style={{translate: '0 160px'}}>
        <Terminal pane="%fit" stream={false} inset={window.innerHeight - 400} />
      </div>);
      await settleFit();
      const wrap = view.container.querySelector('.terminal-wrap');
      expect(wrap.style.getPropertyValue('--terminal-overlay-top')).toBe('261px');
      expect(wrap.style.getPropertyValue('--vis-h')).toBe('240px');
      expect(mocks.instances[0].rows).toBe(16);
    });

    it.each([
      [true, 48, 8], [true, 16, 24], [true, 24, 16],
      [false, 48, 8], [false, 16, 24], [false, 24, 16],
    ])('fits stream=%s to current height %s only after refresh, including unchanged dimensions', async (stream, height, font) => {
      let callbacks;
      mocks.openTerminalStream.mockImplementation((options) => {
        callbacks = options;
        return { pause: vi.fn(), suspend: vi.fn(), resync: vi.fn(), close: vi.fn() };
      });
      const fresh = deferred();
      if (!stream) mocks.getHistory.mockResolvedValueOnce(capture(24)).mockReturnValueOnce(fresh.promise);
      const ref = { current: null };
      const view = render(<Terminal pane="%fit" stream={stream} ref={ref} />);
      if (stream) await seed(callbacks, 24);
      else await settleFit();
      const term = mocks.instances.at(-1);
      expect(term.options.fontSize).toBe(12);
      clickFit(view);
      await settleFit();
      expect(term.options.fontSize).toBe(12); // never consume the request against the old 24-row cache
      expect(getFont()).toBe(12);
      if (stream) {
        await act(async () => callbacks.onSeed(capture(height)));
        await settleFit();
        expect(term.options.fontSize).toBe(12); // a seed alone is not ready to fit
        await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
      } else await act(async () => fresh.resolve(capture(height)));
      await settleFit();
      expect(term.options.fontSize).toBe(font);
      expect(term.rows).toBe(height);
      expect(getFont()).toBe(font);
      expect(mocks.instances).toHaveLength(1); // no remount or pane switch required
    });

    it.each([true, false])('refreshes manual grid changes without pinning a font in stream=%s', async (stream) => {
      clearFont();
      let callbacks;
      const resync = vi.fn();
      mocks.openTerminalStream.mockImplementation(options => {
        callbacks = options;
        return { pause: vi.fn(), suspend: vi.fn(), resync, close: vi.fn() };
      });
      mocks.getHistory.mockResolvedValue(capture(24));
      const ref = { current: null };
      render(<Terminal pane="%resize" stream={stream} ref={ref} />);
      if (stream) await seed(callbacks, 24);
      else await settleFit();
      const term = mocks.instances.at(-1);
      const resize = async (axis, height, width) => {
        const frame = { ...capture(height), width };
        if (!stream) mocks.getHistory.mockResolvedValue(frame);
        act(() => ref.current.refreshGrid(axis));
        if (stream) {
          expect(resync).toHaveBeenCalledOnce();
          resync.mockClear();
          await act(async () => callbacks.onSeed(frame));
          await act(async () => callbacks.onReady({ cur: frame.cur }));
        }
        await settleFit();
      };
      await resize('height', 48, 80);
      expect(ref.current.getFontSize()).toEqual({ size: 8, auto: true });
      await resize('height', 16, 80);
      expect(ref.current.getFontSize()).toEqual({ size: 24, auto: true });
      expect(getFont()).toBeNull();
      act(() => ref.current.setFontSize(12));
      await resize('width', 16, 92);
      expect(term.cols).toBe(92);
      expect(term.options.fontSize).toBe(12);
      await resize('height', 48, 92);
      expect(term.options.fontSize).toBe(8);
      expect(getFont()).toBe(12);
    });

    it.each([true, false])('fits a 75-row Rex pane from 8px in stream=%s', async (stream) => {
      viewportHeight = 564;
      setFont(8);
      let callbacks;
      let deliverRexSeed;
      const resync = vi.fn();
      if (stream) {
        const from64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
        const wasm = from64(readFileSync('src/vendor/ghostty/ghostty-vt.wasm', 'base64'));
        vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => wasm.buffer }));
        const nativeSeed = from64(rexFrames.alternate);
        const nonce = /\x1b_rex1;([0-9]+);/.exec(new TextDecoder().decode(nativeSeed))[1];
        const resize = new TextEncoder().encode(`\x1b_rex1;${nonce};{"type":"resize","cols":130,"rows":75,"cell_width_px":9,"cell_height_px":17}\x1b\\`);
        const frame = new Uint8Array(nativeSeed.length + resize.length);
        frame.set(nativeSeed);
        frame.set(resize, nativeSeed.length);
        deliverRexSeed = () => act(async () => callbacks.onRexSeed(nonce, frame, () => true));
        mocks.openTerminalStream.mockImplementation((options) => {
          callbacks = options;
          return { pause: vi.fn(), suspend: vi.fn(), resync, close: vi.fn() };
        });
      } else {
        mocks.getHistory.mockResolvedValue(capture(75));
      }
      try {
        const view = render(<Terminal pane="rex:p:fit" stream={stream} />);
        if (stream) await deliverRexSeed();
        await settleFit();
        const term = mocks.instances.at(-1);
        expect(term.options.fontSize).toBe(8);
        expect(term.rows).toBe(56);

        clickFit(view);
        if (stream) {
          expect(resync).toHaveBeenCalledOnce();
          await deliverRexSeed();
        }
        await settleFit();
        expect(term.options.fontSize).toBe(6);
        expect(term.rows).toBe(75);
        expect(getFont()).toBe(6);
        view.unmount();
        render(<Terminal pane="rex:p:fit" readEnabled={false} />);
        expect(mocks.instances.at(-1).options.fontSize).toBe(6);
      } finally { vi.unstubAllGlobals(); }
    });

    it('ignores the older in-flight snapshot and fits the one requested after the click', async () => {
      const older = deferred();
      const fresh = deferred();
      mocks.getHistory.mockResolvedValueOnce(capture(24))
        .mockReturnValueOnce(older.promise).mockReturnValueOnce(fresh.promise);
      const ref = { current: null };
      const view = render(<Terminal pane="%fit" ref={ref} />);
      await settleFit();
      act(() => ref.current.wake());
      clickFit(view);
      await act(async () => older.resolve(capture(48)));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(12);
      await act(async () => fresh.resolve(capture(16)));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(24);
      expect(mocks.instances[0].rows).toBe(16);
    });

    it('does not let an already-awaited old live ready consume the new fit request', async () => {
      let callbacks;
      let holdReady = false;
      const oldReady = deferred();
      const createMirror = mocks.createStreamMirror.getMockImplementation();
      mocks.createStreamMirror.mockImplementationOnce(() => {
        const mirror = createMirror();
        const ready = mirror.ready;
        mirror.ready = async (cur) => {
          if (holdReady) { holdReady = false; await oldReady.promise; }
          await ready(cur);
        };
        return mirror;
      });
      mocks.openTerminalStream.mockImplementation((options) => {
        callbacks = options;
        return { pause: vi.fn(), suspend: vi.fn(), resync: vi.fn(), close: vi.fn() };
      });
      const view = render(<Terminal pane="%fit" stream />);
      await seed(callbacks, 24);
      holdReady = true;
      let stale;
      await act(async () => {
        stale = callbacks.onReady({ cur: { row: 0, col: 0, vis: true } });
        await Promise.resolve();
      });
      clickFit(view);
      await act(async () => { oldReady.resolve(); await stale; });
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(12);
      expect(getFont()).toBe(12);
      await seed(callbacks, 16);
      expect(mocks.instances[0].options.fontSize).toBe(24);
      expect(mocks.instances[0].rows).toBe(16);
    });

    it('does not carry a pending fit or an old response into another pane', async () => {
      const fresh = deferred();
      let oldCaptures = 0;
      mocks.getHistory.mockImplementation((pane) => {
        if (pane === '%new') return Promise.resolve(capture(16));
        return ++oldCaptures === 1 ? Promise.resolve(capture(24)) : fresh.promise;
      });
      const view = render(<Terminal pane="%old" />);
      await settleFit();
      clickFit(view);
      view.rerender(<Terminal pane="%new" />);
      await act(async () => fresh.resolve(capture(48)));
      await settleFit();
      expect(mocks.instances.at(-1).options.fontSize).toBe(12);
      expect(getFont()).toBe(12);
    });

    it('keeps the current font after a failed fresh snapshot instead of fitting its cached height', async () => {
      const fresh = deferred();
      fresh.promise.catch(() => {}); // the RED implementation never requests this promise
      mocks.getHistory.mockResolvedValueOnce(capture(24)).mockReturnValueOnce(fresh.promise);
      const view = render(<Terminal pane="%fit" />);
      await settleFit();
      clickFit(view);
      await act(async () => fresh.reject(new Error('offline')));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(12);
      expect(getFont()).toBe(12);
    });

    it('hands a pending snapshot fit to the fresh ready recovery frame before switching to live', async () => {
      const { view, callbacks } = await backgroundRecovery();
      const snapshot = deferred();
      mocks.getHistory.mockReturnValue(snapshot.promise);
      clickFit(view);
      await seed(callbacks, 48);
      act(() => callbacks.onStatus('live'));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(8);
      expect(mocks.instances[0].rows).toBe(48);
      expect(getFont()).toBe(8);
      await act(async () => snapshot.resolve(capture(16)));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(8);
    });

    it('resyncs rather than fitting an old already-awaited recovery ready', async () => {
      const createMirror = mocks.createStreamMirror.getMockImplementation();
      const oldReady = deferred();
      let holdReady = false;
      mocks.createStreamMirror.mockImplementationOnce(() => {
        const mirror = createMirror();
        const ready = mirror.ready;
        mirror.ready = async (cur) => {
          if (holdReady) { holdReady = false; await oldReady.promise; }
          await ready(cur);
        };
        return mirror;
      });
      const { view, callbacks, resync } = await backgroundRecovery();
      await act(async () => callbacks.onSeed(capture(48)));
      let stale;
      holdReady = true;
      await act(async () => {
        stale = callbacks.onReady({ cur: { row: 0, col: 0, vis: true } });
        await Promise.resolve();
      });
      mocks.getHistory.mockImplementation(() => new Promise(() => {}));
      clickFit(view);
      await act(async () => { oldReady.resolve(); await stale; });
      act(() => callbacks.onStatus('live'));
      await settleFit();
      expect(mocks.instances[0].options.fontSize).toBe(12);
      expect(resync).toHaveBeenCalledTimes(2);
      await seed(callbacks, 16);
      expect(mocks.instances[0].options.fontSize).toBe(24);
      expect(mocks.instances[0].rows).toBe(16);
    });

    it('does not let an old snapshot write shrink Auto font while the requested frame is pending or fails', async () => {
      const fresh = deferred();
      fresh.promise.catch(() => {});
      mocks.getHistory.mockResolvedValueOnce(capture(24))
        .mockResolvedValueOnce(capture(48)).mockReturnValueOnce(fresh.promise);
      const ref = { current: null };
      const view = render(<Terminal pane="%fit" ref={ref} />);
      await settleFit();
      act(() => ref.current.autoFont());
      await settleFit();
      const term = mocks.instances[0];
      expect(term.options.fontSize).toBe(14);
      let releaseWrite;
      term.write.mockImplementation((data, done) => {
        if (data.includes('row-47')) releaseWrite = done;
        else done?.();
      });
      await act(async () => { ref.current.wake(); await Promise.resolve(); });
      expect(releaseWrite).toBeDefined();
      clickFit(view);
      await act(async () => { releaseWrite(); await Promise.resolve(); });
      await settleFit();
      expect(term.options.fontSize).toBe(14);
      await act(async () => fresh.reject(new Error('offline')));
      await settleFit();
      expect(term.options.fontSize).toBe(14);
      expect(getFont()).toBeNull();
    });
  });

  it('mounts with the font saved from Settings while the terminal was absent, including auto reset', () => {
    localStorage.setItem('tw_lang', 'zh');
    setFont(20);
    const termRef = { current: null };
    const { container, rerender } = render(<Settings open onClose={() => {}} termRef={termRef} />);
    const openFontSettings = () => act(() => [...container.querySelectorAll('.settings-page-row')]
      .find((row) => row.querySelector('.settings-page-row-label')?.textContent === '终端字体大小').click());
    openFontSettings();
    act(() => container.querySelector('[aria-label="增大终端字体"]').click());
    expect(getFont()).toBe(21);

    rerender(<Terminal pane="%1" desktop={false} ref={termRef} />);
    expect(mocks.instances.at(-1).options.fontSize).toBe(21);
    expect(termRef.current.getFontSize()).toEqual({ size: 21, auto: false });

    rerender(<Settings open onClose={() => {}} termRef={termRef} />);
    expect(termRef.current).toBeNull();
    openFontSettings();
    act(() => [...container.querySelectorAll('.settings-font-controls button')]
      .find((button) => button.textContent === '自适应').click());
    expect(getFont()).toBeNull();

    rerender(<Terminal pane="%1" desktop={false} ref={termRef} />);
    expect(termRef.current.getFontSize()).toEqual({ size: 14, auto: true });
  });

  it('keeps mobile xterm read-only and never exposes its helper textarea', () => {
    render(<Terminal pane="%1" desktop={false} />);

    const term = mocks.instances[0];
    expect(term.options.disableStdin).toBe(true);
    expect(term.helper.readOnly).toBe(true);
    expect(term.helper.getAttribute('inputmode')).toBe('none');
  });

  it('serializes mobile ASCII, direction keys, and committed UTF-8 through raw input', async () => {
    const events = [];
    const send = vi.fn(async (_pane, hex) => { events.push(`input:${hex}`); });
    const sendKeys = vi.fn(async (_pane, keys) => { events.push(`keys:${keys.join(',')}`); });
    const terminalRef = { current: { wake: vi.fn() } };
    let input;
    function InputHarness() {
      input = useTerminalInput({ enabled: true, currentPane: '%1', terminalRef, send, sendKeys });
      return null;
    }
    render(<InputHarness />);

    act(() => {
      input.enqueueInput('%1', 'a');
      input.enqueueKeys('%1', ['Left']);
      input.enqueueInput('%1', '你');
    });

    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(events).toEqual(['input:61', 'keys:Left', 'input:e4bda0']);
    expect(terminalRef.current.wake).toHaveBeenCalledTimes(3);
  });

  it.each([true, false])('does not take focus from a draft during terminal mount (desktop=%s)', (desktop) => {
    const editor = render(<textarea />).container.querySelector('textarea');
    editor.focus();
    render(<Terminal pane="%1" desktop={desktop} />);
    expect(mocks.instances[0].focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
  });

  it('enables desktop stdin, focuses on mount, and queues onData for the captured pane', async () => {
    mocks.sendInput.mockResolvedValue({ ok: true });
    render(<Terminal pane="%1" desktop />);

    const term = mocks.instances[0];
    expect(term.options.disableStdin).toBe(false);
    expect(term.helper.readOnly).toBe(false);
    expect(term.helper.tabIndex).toBe(0);
    expect(term.helper.hasAttribute('inputmode')).toBe(false);
    expect(term.helper.hasAttribute('aria-hidden')).toBe(false);
    expect(term.helper.closest('.terminal').classList.contains('desktop-input')).toBe(true);
    expect(term.focus).toHaveBeenCalled();
    term.onDataCallback('a\u001b[A');
    await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledWith('%1', '611b5b41'));
  });

  it('allows pointer focus only for the desktop helper textarea', () => {
    expect(styles).toMatch(/\.terminal \.xterm-helper-textarea\s*\{[^}]*pointer-events:\s*none/);
    expect(styles).toMatch(/\.terminal\.desktop-input \.xterm-helper-textarea\s*\{[^}]*pointer-events:\s*auto/);
  });

  it('keeps both terminal touch axes in the JavaScript gesture path', () => {
    expect(styles).toMatch(/\.terminal\s*\{[^}]*touch-action:\s*none/);
    expect(styles).toMatch(/\.terminal \.xterm-viewport\s*\{[^}]*touch-action:\s*none/);
  });

  it('anchors the top banner and connection labels to one stable visible-top line', () => {
    expect(styles).toMatch(
      /\.term-banner\s*\{[^}]*top:\s*var\(--terminal-overlay-top,\s*1px\)[^}]*height:\s*25px/,
    );
    expect(styles).toMatch(
      /\.terminal-connection\s*\{[^}]*top:\s*calc\(var\(--terminal-overlay-top,\s*1px\)\s*\+\s*1px\)/,
    );
    expect(styles).toMatch(
      /\.terminal-connection__tag\s*\{[^}]*height:\s*23px/,
    );
  });

  it('keeps the desktop input class after the first terminal frame is revealed', async () => {
    mocks.getHistory.mockResolvedValue({
      ansi: 'ready',
      hash: 'frame-1',
      width: 80,
      height: 24,
      alt: false,
      mouseAware: false,
      cur: { row: 23, col: 0, vis: true },
    });
    const view = render(<Terminal pane="%1" desktop />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(view.container.querySelector('.terminal').classList.contains('terminal--loading')).toBe(false);
    expect(view.container.querySelector('.terminal').classList.contains('desktop-input')).toBe(true);
  });

  it('reveals the first live frame only after its final fitted grid is painted', async () => {
    vi.useFakeTimers();
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() {
        const height = this.classList?.contains('xterm-screen')
          ? (mocks.instances[0]?.rows || 24) * 10
          : 400;
        return {
          x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height,
          width: 800, height, toJSON() {},
        };
      });
    const view = render(<Terminal pane="%1" stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());

    await act(async () => callbacks.onSeed({
      ansi: 'first-live-frame\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));

    const term = mocks.instances[0];
    expect(view.container.querySelector('.terminal').classList.contains('terminal--loading')).toBe(true);
    expect(term.write.mock.calls.some(([data]) => data.includes('first-live-frame'))).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
    });

    expect(term.rows).toBe(40);
    expect(term.write.mock.calls.some(([data]) => data.includes('first-live-frame'))).toBe(true);
    expect(view.container.querySelector('.terminal').classList.contains('terminal--loading')).toBe(false);
    rect.mockRestore();
  });

  it('shows a Rex seed and native increment in the shared view before falling back to capture', async () => {
    vi.useFakeTimers();
    const from64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const wasm = from64(readFileSync('src/vendor/ghostty/ghostty-vt.wasm', 'base64'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => wasm.buffer })));
    let callbacks;
    const suspend = vi.fn(() => new Promise(() => {}));
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return { pause: vi.fn(), suspend, resync: vi.fn(), close: vi.fn(() => Promise.resolve()) };
    });
    mocks.getHistory.mockResolvedValue({
      ansi: 'Rex capture fallback',
      hash: 'rex-fallback',
      width: 80,
      height: 24,
      alt: false,
      mouseAware: false,
      cur: { row: 23, col: 0, vis: true },
    });
    try {
      const onTap = vi.fn();
      const onDocLinkTap = vi.fn();
      const view = render(<Terminal pane="rex:p:fixture" stream onTap={onTap} onDocLinkTap={onDocLinkTap} />);
      const screen = view.container.querySelector('.xterm-screen');
      screen.getBoundingClientRect = () => ({ left: -80, top: 20, width: 640, height: 384 });
      await vi.waitFor(() => expect(callbacks?.onRexSeed).toBeTypeOf('function'));
      const seed = from64(rexFrames.alternate);
      const nonce = /\x1b_rex1;([0-9]+);/.exec(new TextDecoder().decode(seed))[1];
      await act(async () => callbacks.onRexSeed(nonce, seed, () => true));
      await act(async () => {
        await callbacks.onData(from64(rexFrames.next));
        vi.advanceTimersByTime(450);
      });
      const term = mocks.instances[0];
      expect(mocks.instances).toHaveLength(1);
      expect(term.write.mock.calls.some(([data]) => data.includes('NEXT_LIVE_PAYLOAD'))).toBe(true);
      expect(mocks.getHistory).not.toHaveBeenCalled();

      const point = { col: 11, row: 3 };
      const tap = () => {
        screen.dispatchEvent(touchEvent('touchstart', 4, 56));
        return screen.dispatchEvent(touchEvent('touchend', 4, 56));
      };
      expect(tap()).toBe(true);
      expect(mocks.sendTerminalClick).not.toHaveBeenCalled();
      await act(async () => {
        await callbacks.onData(new TextEncoder().encode('\x1b[?1000h\x1b[?1006h'));
        vi.advanceTimersByTime(450);
      });
      expect(tap()).toBe(false);
      expect(mocks.sendTerminalClick.mock.calls).toEqual([['rex:p:fixture', point]]);
      expect(onTap).toHaveBeenCalledTimes(2);

      screen.dispatchEvent(touchEvent('touchstart', 4, 56));
      screen.dispatchEvent(touchEvent('touchmove', 4, 32));
      screen.dispatchEvent(touchEvent('touchend', 4, 32));
      expect(mocks.scrollPane).toHaveBeenCalledWith('rex:p:fixture', 'down', 2, point);
      expect(mocks.sendTerminalClick).toHaveBeenCalledTimes(1);

      const linkText = 'docs/README.md';
      term.buffer.active.getLine = (row) => row === 2 ? {
        isWrapped: false,
        getCell: col => ({ getChars: () => linkText[col] ?? '', getWidth: () => 1 }),
      } : undefined;
      expect(tap()).toBe(false);
      expect(onDocLinkTap).toHaveBeenCalledWith(expect.objectContaining({ path: linkText }), 4, 56);
      expect(mocks.sendTerminalClick).toHaveBeenCalledTimes(1);

      act(() => callbacks.onStatus('reconnecting'));
      await act(async () => { vi.advanceTimersByTime(1200); });
      expect(suspend).toHaveBeenCalledOnce();
      expect(mocks.getHistory).toHaveBeenCalledWith('rex:p:fixture', expect.any(Number), null, expect.any(AbortSignal));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to snapshot polling when the real-time stream cannot recover', async () => {
    vi.useFakeTimers();
    let callbacks;
    const suspend = vi.fn(() => Promise.resolve());
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return { pause: vi.fn(), suspend, resync: vi.fn(), close: vi.fn(() => Promise.resolve()) };
    });
    mocks.getHistory.mockResolvedValue({
      ansi: 'fallback',
      hash: 'frame-1',
      width: 80,
      height: 24,
      alt: false,
      mouseAware: false,
      cur: { row: 23, col: 0, vis: true },
    });
    const view = render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    expect(view.container.querySelector('.terminal-connection')).toBeNull();

    act(() => callbacks.onStatus('reconnecting'));
    await act(async () => {
      vi.advanceTimersByTime(1200);
      await Promise.resolve();
    });

    expect(suspend).toHaveBeenCalledOnce();
    expect(mocks.getHistory).toHaveBeenCalled();
    expect(view.container.querySelector('.terminal').classList.contains('terminal--stream')).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });
    act(() => view.container.querySelector('.terminal-connection__summary').click());
    expect(view.container.querySelector('.terminal-transport-popover').textContent)
      .toContain('请检查反向代理是否支持 WebSocket');
  });

  it('falls back after application RTT remains poor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-26T00:00:00Z'));
    let callbacks;
    const suspend = vi.fn(() => Promise.resolve());
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return { pause: vi.fn(), suspend, resync: vi.fn(), close: vi.fn(() => Promise.resolve()) };
    });
    mocks.getHistory.mockResolvedValue({ unchanged: true });
    const view = render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    expect(view.container.querySelector('.terminal-connection')).toBeNull();
    await revealStreamFrame(callbacks);

    act(() => callbacks.onProbe({ ok: true, rttMs: 1800 }));
    const status = view.container.querySelector('.terminal-connection');
    expect(status.querySelectorAll('.terminal-connection__tag')).toHaveLength(1);
    expect(status.querySelector('.terminal-connection__summary').classList.contains('is-live')).toBe(true);
    expect(status.querySelector('.terminal-connection__summary').tagName).toBe('BUTTON');
    expect(status.querySelector('.terminal-connection__mode').classList.contains('is-live')).toBe(true);
    expect(status.querySelector('.terminal-connection__latency').textContent).toBe('1800 ms');
    expect(status.textContent).toBe('实时·1800 ms');
    act(() => {
      vi.advanceTimersByTime(15000);
      callbacks.onProbe({ ok: true, rttMs: 1800 });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(suspend).toHaveBeenCalledOnce();
    expect(status.querySelector('.terminal-connection__summary').classList.contains('is-snapshot')).toBe(true);
    expect(status.textContent).toContain('快照');
  });

  it('returns to live pushing only after thirty seconds of healthy snapshot traffic', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-26T00:00:00Z'));
    let callbacks;
    const suspend = vi.fn(() => Promise.resolve());
    const resync = vi.fn();
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return { pause: vi.fn(), suspend, resync, close: vi.fn(() => Promise.resolve()) };
    });
    const view = render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    expect(view.container.querySelector('.terminal-connection')).toBeNull();
    await revealStreamFrame(callbacks);

    act(() => callbacks.onStatus('reconnecting'));
    await act(async () => {
      vi.advanceTimersByTime(1200);
      await Promise.resolve();
    });
    expect(view.container.querySelector('.terminal-connection').textContent).toContain('快照');
    act(() => mocks.instances[0].onScrollCallback?.());
    expect(resync).not.toHaveBeenCalled();

    act(() => callbacks.onProbe({ ok: true, rttMs: 100 }));
    act(() => view.container.querySelector('.terminal-connection__summary').click());
    const detail = view.container.querySelector('.terminal-transport-popover');
    expect(detail.textContent).toContain('设置模式实时推送');
    expect(detail.textContent).toContain('当前模式快照拉取');
    expect(detail.textContent).toContain('预计 30 秒后尝试恢复实时推送');
    expect(detail.querySelector('.terminal-transport-popover__value.is-live').textContent)
      .toBe('实时推送');
    expect(detail.querySelector('.terminal-transport-popover__value.is-snapshot').textContent)
      .toBe('快照拉取');
    expect(detail.querySelector('.terminal-transport-popover__connection').textContent)
      .toBe('良好 · 100 ms');
    expect(view.container.querySelector('.terminal-transport-scrim')).toBeNull();
    act(() => view.container.querySelector('.terminal').click());
    expect(view.container.querySelector('.terminal-transport-popover')).toBeNull();
    act(() => view.container.querySelector('.terminal-connection__summary').click());
    expect(view.container.querySelector('.terminal-transport-popover')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(29999);
      callbacks.onProbe({ ok: true, rttMs: 100 });
    });
    expect(resync).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
      callbacks.onProbe({ ok: true, rttMs: 100 });
    });
    expect(resync).toHaveBeenCalledOnce();
    expect(view.container.querySelector('.terminal-connection').textContent).toContain('快照');

    await act(async () => callbacks.onSeed({
      ansi: 'recovered\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    act(() => callbacks.onStatus('live'));

    expect(view.container.querySelector('.terminal-connection').textContent).toContain('实时');
  });

  it('coalesces iOS keyboard animation sizes and commits only the final stable fit', async () => {
    vi.useFakeTimers();
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    let visibleHeight = 160;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() {
        const height = this.classList?.contains('xterm-screen')
          ? (mocks.instances[0]?.rows || 24) * 10
          : visibleHeight;
        return {
          x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height,
          width: 800, height, toJSON() {},
        };
      });
    const view = render(<Terminal pane="%1" stream inset={300} />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await act(async () => callbacks.onSeed({
      ansi: 'prompt\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    await act(async () => {
      vi.advanceTimersByTime(50);
      await Promise.resolve();
    });
    expect(mocks.instances[0].rows).toBe(16);

    visibleHeight = 220;
    view.rerender(<Terminal pane="%1" stream inset={240} />);
    await act(async () => {
      // The viewport looks stable long enough to queue a fit, but changes again before that fit runs.
      vi.advanceTimersByTime(50);
      await Promise.resolve();
    });
    expect(mocks.instances[0].rows).toBe(16);

    visibleHeight = 300;
    view.rerender(<Terminal pane="%1" stream inset={120} />);
    await act(async () => {
      vi.advanceTimersByTime(20);
      await Promise.resolve();
    });
    expect(mocks.instances[0].rows).toBe(16);

    visibleHeight = 400;
    view.rerender(<Terminal pane="%1" stream inset={0} />);
    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
    });

    expect(mocks.instances[0].rows).toBe(40);
    rect.mockRestore();
  });

  it('refits when iOS restores visualViewport height while inset remains zero', async () => {
    vi.useFakeTimers();
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    const viewport = new EventTarget();
    const onViewport = vi.spyOn(viewport, 'addEventListener');
    Object.assign(viewport, { width: 390, height: 400, offsetTop: 368 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    let visibleHeight = 160;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() {
        const height = this.classList?.contains('xterm-screen')
          ? (mocks.instances[0]?.rows || 24) * 10
          : visibleHeight;
        return {
          x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height,
          width: 800, height, toJSON() {},
        };
    });
    render(<Terminal pane="%1" stream inset={0} />);
    expect(onViewport).toHaveBeenCalledWith('resize', expect.any(Function));
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await act(async () => callbacks.onSeed({
      ansi: 'prompt\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });
    const term = mocks.instances[0];
    expect(term.rows).toBe(16);
    term.resize.mockClear();

    visibleHeight = 400;
    viewport.height = 768;
    viewport.offsetTop = 0;
    await act(async () => {
      viewport.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(120);
      await Promise.resolve();
    });

    expect(term.resize).toHaveBeenCalled();
    expect(term.rows).toBe(40);
    rect.mockRestore();
  });

  it('pauses while hidden and replaces a live stream after ten seconds away', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-25T00:00:00Z'));
    const pause = vi.fn();
    const suspend = vi.fn();
    const resync = vi.fn();
    mocks.openTerminalStream.mockReturnValue({
      pause,
      suspend,
      resync,
      close: vi.fn(() => Promise.resolve()),
    });
    render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(mocks.openTerminalStream).toHaveBeenCalled());

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(pause).toHaveBeenCalledOnce();
    expect(suspend).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(10000));
    expect(suspend).toHaveBeenCalledOnce();

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(suspend).toHaveBeenCalledOnce();
    expect(resync).toHaveBeenCalledOnce();

  });

  it.each(['focus', 'pageshow'])(
    'replaces a possibly frozen live stream when the app returns through %s without visibilitychange',
    async (eventName) => {
      const suspend = vi.fn();
      const resync = vi.fn();
      mocks.openTerminalStream.mockReturnValue({
        pause: vi.fn(),
        suspend,
        resync,
        close: vi.fn(() => Promise.resolve()),
      });
      render(<Terminal pane="%1" desktop stream />);
      await vi.waitFor(() => expect(mocks.openTerminalStream).toHaveBeenCalled());

      act(() => window.dispatchEvent(new Event(eventName)));

      expect(suspend).toHaveBeenCalledOnce();
      expect(resync).toHaveBeenCalledOnce();
    },
  );

  it('parses stream cursor moves off-screen instead of writing raw bytes into the visible grid', async () => {
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    const term = mocks.instances[0];

    await act(async () => callbacks.onSeed({
      ansi: 'prompt\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({
      cur: { row: 0, col: 6, vis: true },
    }));
    const move = new Uint8Array([0x1b, 0x5b, 0x31, 0x30, 0x3b, 0x31, 0x30, 0x48]);
    await act(async () => callbacks.onData(move));

    expect(term.write).not.toHaveBeenCalledWith(move, expect.any(Function));
  });

  it('restores a live cursor only after content replay and viewport positioning finish', async () => {
    vi.useFakeTimers();
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await revealStreamFrame(callbacks, 'cursor-order');

    const term = mocks.instances[0];
    let contentCallback;
    term.write.mockClear();
    term.write.mockImplementationOnce((_data, callback) => { contentCallback = callback; });
    term.scrollToBottom.mockClear();
    await act(async () => callbacks.onData(new Uint8Array([0x78])));
    await act(async () => {
      vi.advanceTimersByTime(40);
      await Promise.resolve();
    });

    expect(term.write).toHaveBeenCalledTimes(1);
    const [contentWrite] = term.write.mock.calls;
    expect(contentWrite[0]).toContain('cursor-order');
    expect(contentWrite[0]).toContain('\x1b[?25l');
    expect(contentWrite[0]).not.toContain('\x1b[?25h');

    expect(contentCallback).toBeTypeOf('function');
    act(() => contentCallback());

    expect(term.write).toHaveBeenCalledTimes(2);
    const cursorWrite = term.write.mock.calls[1];
    expect(cursorWrite[0]).toBe('\x1b[24;1H\x1b[?25h');
    expect(term.write.mock.invocationCallOrder[0])
      .toBeLessThan(term.scrollToBottom.mock.invocationCallOrder[0]);
    expect(term.scrollToBottom.mock.invocationCallOrder[0])
      .toBeLessThan(term.write.mock.invocationCallOrder[1]);
  });

  it('installs path highlights before the cursor-only write can reveal a decoration-free frame', async () => {
    vi.useFakeTimers();
    localStorage.setItem('tw_doc_highlight', '1');
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" stream onDocLinkTap={vi.fn()} />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await revealStreamFrame(callbacks, 'open /tmp/report.md');

    const term = mocks.instances[0];
    const text = 'open /tmp/report.md';
    term.buffer.active.getLine = (row) => row === 0 ? {
      isWrapped: false,
      getCell: (column) => ({
        getChars: () => text[column] || '',
        getWidth: () => 1,
      }),
    } : undefined;
    let contentCallback;
    term.write.mockClear();
    term.registerDecoration.mockClear();
    term.write.mockImplementationOnce((_data, callback) => { contentCallback = callback; });

    await act(async () => callbacks.onData(new Uint8Array([0x78])));
    await act(async () => {
      vi.advanceTimersByTime(40);
      await Promise.resolve();
    });
    expect(contentCallback).toBeTypeOf('function');
    act(() => contentCallback());

    expect(term.registerDecoration).toHaveBeenCalled();
    expect(term.registerDecoration.mock.invocationCallOrder[0])
      .toBeLessThan(term.write.mock.invocationCallOrder[1]);
  });

  it('keeps a TUI-drawn cursor authoritative when input wakes the live renderer', async () => {
    vi.useFakeTimers();
    let callbacks;
    const ref = React.createRef();
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal ref={ref} pane="%1" stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await act(async () => callbacks.onSeed({
      ansi: '> a\x1b[7m \x1b[0m\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 3, vis: false } }));
    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });

    const term = mocks.instances[0];
    expect(term.write.mock.calls.some(([data]) => data.includes('\x1b[7m'))).toBe(true);
    expect(term.write.mock.calls.some(([data]) => data.includes('\x1b[?25h'))).toBe(false);
    term.write.mockClear();
    term.registerDecoration.mockClear();

    await act(async () => {
      ref.current.wake();
      await Promise.resolve();
      vi.advanceTimersByTime(40);
      await Promise.resolve();
    });

    expect(term.write).toHaveBeenCalled();
    expect(term.write.mock.calls.some(([data]) => data.includes('\x1b[?25h'))).toBe(false);
    // Positioned on the pane's cell but never shown — the mirror needs the position for the pane's own
    // relative redraws, while the TUI's inverse cell stays the only visible cursor.
    expect(term.write.mock.calls.at(-1)[0]).toMatch(/^\x1b\[\d+;\d+H\x1b\[\?25l$/);
    expect(term.registerDecoration).not.toHaveBeenCalled();
  });

  it('does not replace an alternate-screen hidden cursor with a decoration', async () => {
    vi.useFakeTimers();
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    const term = mocks.instances[0];
    Object.assign(term.buffer.active, { baseY: 5, viewportY: 0, cursorX: 3, cursorY: 2 });
    await act(async () => callbacks.onSeed({
      ansi: 'app\x1b[7m \x1b[0m\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: true,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 3, vis: false } }));
    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });

    expect(term.write.mock.calls.some(([data]) => data.includes('\x1b[?25h'))).toBe(false);
    expect(term.registerDecoration).not.toHaveBeenCalled();
  });

  it('does not restore a live cursor into the stale layout when leaving alternate screen', async () => {
    vi.useFakeTimers();
    let callbacks;
    const resync = vi.fn();
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync,
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await act(async () => callbacks.onSeed({
      ansi: 'editor\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: true,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    await act(async () => {
      vi.advanceTimersByTime(450);
      await Promise.resolve();
    });

    const term = mocks.instances[0];
    let contentCallback;
    term.write.mockClear();
    term.write.mockImplementationOnce((_data, callback) => { contentCallback = callback; });
    await act(async () => callbacks.onData(new Uint8Array([
      0x1b, 0x5b, 0x3f, 0x31, 0x30, 0x34, 0x39, 0x6c,
    ])));
    await act(async () => {
      vi.advanceTimersByTime(40);
      await Promise.resolve();
    });
    expect(contentCallback).toBeTypeOf('function');

    act(() => contentCallback());

    expect(term.write).toHaveBeenCalledTimes(1);
    expect(resync).toHaveBeenCalledOnce();
  });

  it.each(['content', 'cursor'])(
    'repaints the newest live frame after a stale %s callback releases',
    async (heldStage) => {
      vi.useFakeTimers();
      let callbacks;
      mocks.openTerminalStream.mockImplementation((options) => {
        callbacks = options;
        return {
          pause: vi.fn(),
          suspend: vi.fn(),
          resync: vi.fn(),
          close: vi.fn(() => Promise.resolve()),
        };
      });
      render(<Terminal pane="%1" stream />);
      await vi.waitFor(() => expect(callbacks).toBeDefined());
      await revealStreamFrame(callbacks, 'stale-callback');

      const term = mocks.instances[0];
      let staleCallback;
      term.write.mockClear();
      if (heldStage === 'cursor') {
        term.write.mockImplementationOnce((_data, callback) => callback?.());
      }
      term.write.mockImplementationOnce((_data, callback) => { staleCallback = callback; });
      await act(async () => callbacks.onData(new Uint8Array([0x78])));
      await act(async () => {
        vi.advanceTimersByTime(40);
        await Promise.resolve();
      });
      expect(staleCallback).toBeTypeOf('function');

      act(() => window.dispatchEvent(new Event('resize')));
      await act(async () => {
        vi.advanceTimersByTime(100);
        await Promise.resolve();
      });
      act(() => staleCallback());
      await act(async () => {
        vi.advanceTimersByTime(40);
        await Promise.resolve();
      });

      const expectedWrites = heldStage === 'content' ? 3 : 4;
      expect(term.write).toHaveBeenCalledTimes(expectedWrites);
      expect(term.write.mock.calls.at(-2)[0]).toContain('stale-callback');
      expect(term.write.mock.calls.at(-1)[0]).toBe('\x1b[24;1H\x1b[?25h');
    },
  );

  it('repaints a completed resync after the terminal is already visible', async () => {
    let callbacks;
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause: vi.fn(),
        suspend: vi.fn(),
        resync: vi.fn(),
        close: vi.fn(() => Promise.resolve()),
      };
    });
    render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await act(async () => callbacks.onSeed({
      ansi: 'initial\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    const term = mocks.instances[0];
    expect(term.write).toHaveBeenCalledWith(
      expect.stringContaining('initial\n'),
      expect.any(Function),
    );
    term.write.mockClear();

    await act(async () => callbacks.onSeed({
      ansi: 'resynced\n',
      width: 80,
      height: 24,
      historyLines: 0,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({ cur: { row: 0, col: 0, vis: true } }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(term.write).toHaveBeenCalledWith(
      expect.stringContaining('resynced\n'),
      expect.any(Function),
    );
  });

  it.each(['unchanged', 'short'])('stops asking for older rows after a %s history reply', async (reply) => {
    vi.useFakeTimers();
    const frame = (historyLines) => ({
      width: 80, height: 24, alt: false, historyLines, hash: `history-${historyLines}`,
      ansi: Array.from({ length: 24 + historyLines }, (_, i) => `line-${i}`).join('\n'),
    });
    mocks.getHistory.mockResolvedValueOnce(frame(44))
      .mockResolvedValueOnce(reply === 'unchanged' ? { unchanged: true } : frame(60));
    const view = render(<Terminal pane="%history" desktop />);
    await act(async () => {});
    const term = mocks.instances[0];
    const viewport = view.container.querySelector('.terminal__live .xterm-viewport');
    term.buffer.active.baseY = 44;
    term.buffer.active.viewportY = 0;
    const scroll = () => viewport.dispatchEvent(new Event('scroll'));
    await act(async () => scroll());
    expect(mocks.getHistory).toHaveBeenLastCalledWith('%history', 100, 'history-44', expect.any(AbortSignal));

    await act(async () => scroll());
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
  });

  it('pauses only past the 15-line live zone and resyncs when returning to it', async () => {
    vi.useFakeTimers();
    let callbacks;
    const pause = vi.fn();
    const suspend = vi.fn();
    const resync = vi.fn();
    mocks.openTerminalStream.mockImplementation((options) => {
      callbacks = options;
      return {
        pause,
        suspend,
        resync,
        close: vi.fn(() => Promise.resolve()),
      };
    });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() {
        const height = this.classList?.contains('terminal') || this.classList?.contains('xterm')
          ? 400
          : this.classList?.contains('xterm-screen')
            ? (mocks.instances[0]?.rows || 16) * 10
            : 0;
        return {
          x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height,
          width: 800, height, toJSON() {},
        };
      });
    const view = render(<Terminal pane="%1" desktop stream />);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    const term = mocks.instances[0];

    await act(async () => callbacks.onSeed({
      ansi: Array.from({ length: 116 }, (_, i) => `line-${i}`).join('\n') + '\n',
      width: 80,
      height: 16,
      historyLines: 100,
      alt: false,
      mouseAware: false,
    }));
    await act(async () => callbacks.onReady({
      cur: { row: 0, col: 0, vis: true },
    }));
    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
    });
    const viewport = view.container.querySelector('.terminal__live .xterm-viewport');
    term.buffer.active.baseY = 10;
    term.buffer.active.viewportY = 0;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(pause).not.toHaveBeenCalled();

    term.buffer.active.baseY = 100;
    term.buffer.active.viewportY = 99;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(pause).not.toHaveBeenCalled();

    term.buffer.active.viewportY = 85;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(pause).not.toHaveBeenCalled();

    term.buffer.active.viewportY = 84;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(pause).toHaveBeenCalledOnce();
    expect(resync).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(9999));
    expect(suspend).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(suspend).toHaveBeenCalledOnce();

    term.buffer.active.viewportY = 85;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(resync).toHaveBeenCalledOnce();
    rect.mockRestore();
  });

  it('hands a desktop pointer tap back to terminal input instead of preserving composer focus', () => {
    const onTap = vi.fn();
    const view = render(<Terminal pane="%1" desktop autoFocusInput={false} onTap={onTap} />);
    const composer = document.createElement('textarea');
    view.container.append(composer);
    composer.focus();

    const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    mocks.instances[0].helper.closest('.terminal').dispatchEvent(event);

    expect(onTap).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
  });

  it('uses the dock keyboard keeper for every mobile terminal gesture before its axis is known', () => {
    const onKeepKeyboard = vi.fn(() => true);
    const view = render(
      <Terminal pane="%1" desktop={false} onKeepKeyboard={onKeepKeyboard} />,
    );
    const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });

    view.container.querySelector('.terminal').dispatchEvent(event);

    expect(onKeepKeyboard).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('locks horizontal mobile drags to the outer terminal scroller', () => {
    const view = render(<Terminal pane="%1" desktop={false} />);
    const host = view.container.querySelector('.terminal');
    const screen = view.container.querySelector('.xterm-screen');
    const reachedXterm = vi.fn();
    screen.addEventListener('touchmove', reachedXterm);
    host.scrollLeft = 80;

    const move = touchEvent('touchmove', 160, 102);
    act(() => {
      screen.dispatchEvent(touchEvent('touchstart', 200, 100));
      screen.dispatchEvent(move);
    });

    expect(host.scrollLeft).toBe(120);
    expect(move.defaultPrevented).toBe(true);
    expect(reachedXterm).not.toHaveBeenCalled();
  });

  it('pans a clipped full-screen snapshot from the top without pulling history', async () => {
    mocks.getHistory.mockResolvedValueOnce({
      ansi: 'Full-screen app', hash: 'alt', width: 80, height: 40, alt: true, mouseAware: true,
    });
    let view;
    await act(async () => { view = render(<Terminal pane="rex:p:fixture" />); });
    expect(mocks.instances[0].scrollToTop).toHaveBeenCalled();
    const { active } = mocks.instances[0].buffer;
    active.viewportY = 0;
    active.baseY = 16;
    const screen = view.container.querySelector('.xterm-screen');
    const viewport = view.container.querySelector('.xterm-viewport');
    await act(async () => {
      screen.dispatchEvent(touchEvent('touchstart', 4, 56));
      screen.dispatchEvent(touchEvent('touchmove', 4, 32));
      screen.dispatchEvent(touchEvent('touchend', 4, 32));
    });
    expect(viewport.scrollTop).toBe(24);
    expect(mocks.getHistory).toHaveBeenCalledTimes(1);
    expect(mocks.scrollPane).not.toHaveBeenCalled();
  });

  it('routes a horizontal trackpad gesture past xterm to the outer terminal scroller', () => {
    const view = render(<Terminal pane="%1" desktop />);
    const host = view.container.querySelector('.terminal');
    Object.defineProperties(host, {
      clientWidth: { configurable: true, value: 320 },
      scrollWidth: { configurable: true, value: 640 },
    });
    host.scrollLeft = 12;

    // Real trackpad swipes commonly carry a little deltaY noise. xterm treats any non-zero deltaY as
    // vertical scroll and cancels the whole wheel event, so Handmux must claim horizontal-dominant input
    // before it reaches xterm's inner viewport.
    const event = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaX: 30,
      deltaY: 2,
    });
    view.container.querySelector('.xterm-screen').dispatchEvent(event);

    expect(host.scrollLeft).toBe(42);
    expect(event.defaultPrevented).toBe(true);
  });

  it('updates horizontal overflow after a sidebar changes width without a window resize', async () => {
    const callbacks = new Map();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; }
      observe(element) { callbacks.set(element, this.callback); }
      disconnect() {}
    });
    try {
      const view = render(<Terminal pane="%1" desktop />);
      const host = view.container.querySelector('.terminal');
      const screen = view.container.querySelector('.xterm-screen');
      screen.getBoundingClientRect = () => ({width:800,height:384,top:0,bottom:384});
      Object.defineProperty(host, 'clientHeight', {configurable:true,value:384});
      for (const width of [900,650,900]) {
        Object.defineProperty(host,'clientWidth',{configurable:true,value:width});
        await act(async () => {
          callbacks.get(host)();
          await new Promise(resolve => setTimeout(resolve,60));
        });
        expect(host.classList.contains('terminal--x-overflow')).toBe(width<800);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it('reserves the mobile scrollbar row only while the terminal really overflows', async () => {
    const view = render(<Terminal pane="%1" desktop={false} />);
    const host = view.container.querySelector('.terminal');
    const screen = view.container.querySelector('.xterm-screen');
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 320 });
    screen.getBoundingClientRect = vi.fn(() => ({
      width: 640,
      height: 384,
      top: 0,
      right: 640,
      bottom: 384,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => {},
    }));

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.classList.contains('terminal--x-overflow')).toBe(true);

    screen.getBoundingClientRect.mockReturnValue({
      width: 320,
      height: 384,
      top: 0,
      right: 320,
      bottom: 384,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.classList.contains('terminal--x-overflow')).toBe(false);
  });

  it('shows and reserves the mobile vertical scrollbar only with real scrollback', async () => {
    const view = render(<Terminal pane="%1" desktop={false} />);
    const term = mocks.instances[0];
    const host = view.container.querySelector('.terminal');
    const viewport = view.container.querySelector('.xterm-viewport');
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 384 });
    Object.assign(term.buffer.active, { baseY: 100, viewportY: 50, length: 124 });

    await act(async () => {
      term.onScrollCallback();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.classList.contains('terminal--y-overflow')).toBe(true);
    const thumb = view.container.querySelector('.terminal-y-scrollbar > span');
    expect(thumb.style.top).toBe('155px');
    expect(thumb.style.height).toBe('74px');

    Object.assign(term.buffer.active, { baseY: 0, viewportY: 0, length: 24 });
    await act(async () => {
      term.onScrollCallback();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.classList.contains('terminal--y-overflow')).toBe(false);
    expect(view.container.querySelector('.terminal-y-scrollbar')).toBeNull();
  });

  it('exposes focus controls and reports desktop xterm focus changes', () => {
    const ref = React.createRef();
    const onInputFocusChange = vi.fn();
    render(<Terminal ref={ref} pane="%1" desktop onInputFocusChange={onInputFocusChange} />);

    const term = mocks.instances[0];
    expect(onInputFocusChange).toHaveBeenCalledWith(true);
    const mountFocusCalls = term.focus.mock.calls.length;
    ref.current.focusInput();
    ref.current.blurInput();
    expect(term.focus).toHaveBeenCalledTimes(mountFocusCalls + 1);
    expect(term.blur).toHaveBeenCalledOnce();
    expect(onInputFocusChange.mock.calls).toEqual([[true], [true], [false]]);
  });

  it('can mount desktop input without focusing while an App overlay owns focus', () => {
    const onInputFocusChange = vi.fn();
    render(
      <Terminal
        pane="%1"
        desktop
        autoFocusInput={false}
        onInputFocusChange={onInputFocusChange}
      />,
    );

    expect(mocks.instances[0].focus).not.toHaveBeenCalled();
    expect(onInputFocusChange).not.toHaveBeenCalled();
  });

  it('uses the latest callback props without rebuilding xterm', async () => {
    const input = deferred();
    const firstAuthFail = vi.fn();
    const latestAuthFail = vi.fn();
    const firstFocusChange = vi.fn();
    const latestFocusChange = vi.fn();
    mocks.sendInput.mockReturnValue(input.promise);
    const view = render(
      <Terminal
        pane="%1"
        desktop
        onAuthFail={firstAuthFail}
        onInputFocusChange={firstFocusChange}
      />,
    );
    const term = mocks.instances[0];
    term.onDataCallback('x');
    await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledOnce());

    view.rerender(
      <Terminal
        pane="%1"
        desktop
        onAuthFail={latestAuthFail}
        onInputFocusChange={latestFocusChange}
      />,
    );
    term.helper.dispatchEvent(new FocusEvent('blur'));
    await act(async () => {
      input.reject(new mocks.UnauthorizedError());
      await input.promise.catch(() => {});
    });

    expect(mocks.instances).toHaveLength(1);
    expect(firstFocusChange.mock.calls).toEqual([[true]]);
    expect(latestFocusChange).toHaveBeenCalledWith(false);
    expect(firstAuthFail).not.toHaveBeenCalled();
    expect(latestAuthFail).toHaveBeenCalledOnce();
  });

  it('leaves browser Command shortcuts alone and forwards terminal control keys', async () => {
    mocks.sendInput.mockResolvedValue({ ok: true });
    render(<Terminal pane="%1" desktop />);

    const term = mocks.instances[0];
    for (const key of ['w', 'T', 'l', 'R']) {
      expect(term.customKeyHandler({ key, metaKey: true })).toBe(false);
    }
    expect(term.customKeyHandler({ key: 'F5' })).toBe(false);
    expect(term.customKeyHandler({ key: 'F12' })).toBe(false);

    const terminalKeys = [
      [{ key: 'c', ctrlKey: true }, '\u0003'],
      [{ key: 'r', ctrlKey: true }, '\u0012'],
      [{ key: 'Tab' }, '\t'],
      [{ key: 'Escape' }, '\u001b'],
      [{ key: 'ArrowUp' }, '\u001b[A'],
    ];
    for (const [event, data] of terminalKeys) {
      expect(term.customKeyHandler(event)).toBe(true);
      term.onDataCallback(data);
    }

    await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledWith('%1', '0312091b1b5b41'));
  });

  it('forwards a page-level key through xterm after toolbar focus', () => {
    const ref = React.createRef();
    render(<Terminal ref={ref} pane="%1" desktop />);
    const term = mocks.instances[0];
    const listener = vi.fn((event) => event.preventDefault());
    term.helper.addEventListener('keydown', listener);
    const source = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      code: 'ArrowUp',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(source, 'keyCode', { value: 38 });

    expect(ref.current.forwardPageKey(source)).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0][0].keyCode).toBe(38);
    expect(term.focus).toHaveBeenCalled();
  });

  it('keeps the desktop selection on clipboard failure', async () => {
    const view = render(<Terminal pane="%1" desktop />, { wrapper: OverlayProvider });
    const term = mocks.instances[0];
    act(() => term.setSelection('selected text'));
    act(() => term.customKeyHandler({ key: 'c', ctrlKey: true, shiftKey: true }));
    expect(view.getByRole('alert').textContent).toContain('复制失败');
    expect(term.getSelection()).toBe('selected text');
  });

  it('uses native desktop copy shortcuts without turning Ctrl+C into copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(<Terminal pane="%1" desktop />);
    const term = mocks.instances[0];
    act(() => term.setSelection('selected text'));

    expect(term.customKeyHandler({ key: 'c', metaKey: true })).toBe(false);
    const preventDefault = vi.fn();
    expect(term.customKeyHandler({
      key: 'c',
      ctrlKey: true,
      shiftKey: true,
      preventDefault,
    })).toBe(false);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('selected text'));
    expect(preventDefault).toHaveBeenCalledOnce();

    expect(term.customKeyHandler({ key: 'c', ctrlKey: true })).toBe(true);
  });

  it('lets Windows and Linux paste shortcuts reach the browser paste event', () => {
    render(<Terminal pane="%1" desktop />);
    const term = mocks.instances[0];

    expect(term.customKeyHandler({ key: 'v', ctrlKey: true })).toBe(false);
    expect(term.customKeyHandler({ key: 'V', ctrlKey: true, shiftKey: true })).toBe(false);
  });

  it('lets Cmd+V paste on Apple platforms while preserving terminal Ctrl+V', () => {
    Object.defineProperty(navigator, 'platform', {
      configurable: true,
      value: 'MacIntel',
    });
    render(<Terminal pane="%1" desktop />);
    const term = mocks.instances[0];

    expect(term.customKeyHandler({ key: 'v', metaKey: true })).toBe(false);
    expect(term.customKeyHandler({ key: 'v', ctrlKey: true })).toBe(true);
  });

  it('pauses snapshot polling for a desktop mouse selection and resumes when it clears', async () => {
    mocks.getHistory.mockResolvedValue({ unchanged: true });
    const ref = React.createRef();
    render(<Terminal ref={ref} pane="%1" desktop />);
    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    });
    const term = mocks.instances[0];

    act(() => term.setSelection('keep me'));
    act(() => ref.current.wake());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.getHistory).toHaveBeenCalledOnce();

    act(() => term.setSelection(''));
    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory.mock.calls.length).toBeGreaterThan(1));
    });
  });

  it('does not apply an in-flight snapshot after desktop selection begins', async () => {
    const frame = deferred();
    mocks.getHistory.mockReturnValue(frame.promise);
    render(<Terminal pane="%1" desktop />);
    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    });
    const term = mocks.instances[0];

    act(() => term.setSelection('keep me'));
    await act(async () => {
      frame.resolve({ unchanged: false, ansi: 'new output' });
      await frame.promise;
    });

    expect(term.write).not.toHaveBeenCalled();
  });

  it('uses plain Shift+Enter to enter draft mode without sending it to the terminal', () => {
    const onRequestDraft = vi.fn();
    render(<Terminal pane="%1" desktop onRequestDraft={onRequestDraft} />);
    const term = mocks.instances[0];
    const preventDefault = vi.fn();

    expect(term.customKeyHandler({
      key: 'Enter',
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      preventDefault,
    })).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onRequestDraft).toHaveBeenCalledOnce();

    expect(term.customKeyHandler({
      key: 'Enter',
      shiftKey: true,
      ctrlKey: true,
      altKey: false,
      metaKey: false,
    })).toBe(true);
  });

  it('wakes polling after a delivered desktop input batch', async () => {
    mocks.getHistory.mockResolvedValue({ unchanged: true });
    mocks.sendInput.mockResolvedValue({ ok: true });
    render(<Terminal pane="%1" desktop />);
    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
    });
    const term = mocks.instances[0];

    await act(async () => {
      term.onDataCallback('x');
      await Promise.resolve();
    });

    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory.mock.calls.length).toBeGreaterThan(1));
    });
  });

  it('wakes snapshot polling without revealing a tmux-hidden cursor', async () => {
    const ref = React.createRef();
    mocks.getHistory
      .mockResolvedValueOnce({
        ansi: '> a\x1b[7m \x1b[0m\n',
        hash: 'hidden-cursor',
        width: 80,
        height: 24,
        alt: false,
        mouseAware: false,
        cur: { row: 0, col: 3, vis: false },
      })
      .mockResolvedValue({ unchanged: true });
    render(<Terminal ref={ref} pane="%1" />);
    const term = mocks.instances[0];
    await act(async () => {
      await vi.waitFor(() => expect(mocks.getHistory).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(term.write.mock.calls.some(
        ([data]) => data.includes('\x1b[7m'),
      )).toBe(true));
    });
    expect(term.write.mock.calls.some(([data]) => data.includes('\x1b[?25h'))).toBe(false);
    term.write.mockClear();

    await act(async () => {
      ref.current.wake();
      await vi.waitFor(() => expect(mocks.getHistory.mock.calls.length).toBeGreaterThan(1));
    });

    expect(term.write).not.toHaveBeenCalled();
  });

  it('routes unauthorized input failures to authentication handling', async () => {
    const onAuthFail = vi.fn();
    mocks.sendInput.mockRejectedValue(new mocks.UnauthorizedError());
    render(<Terminal pane="%1" desktop onAuthFail={onAuthFail} />);

    await act(async () => {
      mocks.instances[0].onDataCallback('x');
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(onAuthFail).toHaveBeenCalledOnce());
  });

  it('reports uncertain input without claiming that the display disconnected', async () => {
    mocks.sendInput.mockRejectedValue(new Error('offline'));
    const view = render(<Terminal pane="%1" desktop />);

    await act(async () => {
      mocks.instances[0].onDataCallback('x');
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(view.container.textContent).toContain('无法确认输入结果'));
    expect(view.container.textContent).not.toContain('连接断开');
  });

  it('shows an actionable message when desktop input targets a pane that has closed', () => {
    const ref = React.createRef();
    const view = render(<Terminal ref={ref} pane="%1" desktop />);
    const term = mocks.instances[0];

    act(() => ref.current.inputFailed({ status: 404, serverError: 'pane not found' }));

    expect(view.container.textContent).toContain('分屏已关闭');
    expect(view.container.textContent).toContain('切换');
    expect(view.container.textContent).not.toContain('连接断开');
    expect(term.helper.closest('.terminal').classList.contains('desktop-input')).toBe(true);
  });

  it('asks the user to reselect a changed tmux window after a rejected draft', () => {
    const ref = React.createRef();
    const view = render(<Terminal ref={ref} pane="%1" desktop />);
    act(() => ref.current.inputFailed({ status:409, code:'TMUX_TOPOLOGY_CHANGED' }));
    expect(view.container.querySelector('.term-banner--err[role="status"]')?.textContent).toContain('重新选择窗口');
  });

  it('asks the user to check the split before retrying timed-out terminal input', () => {
    const ref = React.createRef();
    const view = render(<Terminal ref={ref} pane="%1" desktop />);

    act(() => ref.current.inputFailed({ status: 504, code: 'REX_INPUT_TIMED_OUT' }));

    expect(view.container.querySelector('.term-banner--err[role="status"]')?.textContent).toContain('先检查分屏');
    expect(view.container.textContent).not.toContain('连接断开');
  });

  it('disposes desktop input subscriptions and the queue on unmount', async () => {
    mocks.sendInput.mockResolvedValue({ ok: true });
    const view = render(<Terminal pane="%1" desktop />);
    const term = mocks.instances[0];

    view.unmount();
    term.onDataCallback('late');
    await Promise.resolve();

    expect(term._subscriptions).toHaveLength(3);
    for (const sub of term._subscriptions) expect(sub.dispose).toHaveBeenCalledOnce();
    expect(mocks.sendInput).not.toHaveBeenCalled();
  });

  it('removes helper textarea focus listeners on unmount', () => {
    const onInputFocusChange = vi.fn();
    const view = render(
      <Terminal pane="%1" desktop autoFocusInput={false} onInputFocusChange={onInputFocusChange} />,
    );
    const helper = mocks.instances[0].helper;

    helper.dispatchEvent(new FocusEvent('focus'));
    expect(onInputFocusChange).toHaveBeenCalledWith(true);
    onInputFocusChange.mockClear();

    view.unmount();
    helper.dispatchEvent(new FocusEvent('blur'));
    expect(onInputFocusChange).not.toHaveBeenCalled();
  });

  it('ignores an in-flight input error that settles after unmount', async () => {
    const input = deferred();
    const onAuthFail = vi.fn();
    mocks.sendInput.mockReturnValue(input.promise);
    const view = render(<Terminal pane="%1" desktop onAuthFail={onAuthFail} />);
    await act(async () => {
      mocks.instances[0].onDataCallback('x');
      await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledOnce());
    });

    view.unmount();
    await act(async () => {
      input.reject(new mocks.UnauthorizedError());
      await input.promise.catch(() => {});
    });

    expect(onAuthFail).not.toHaveBeenCalled();
  });

  it('does not let an old pane delivery wake the replacement pane', async () => {
    const input = deferred();
    mocks.getHistory.mockResolvedValue({ unchanged: true });
    mocks.sendInput.mockReturnValue(input.promise);
    const view = render(<Terminal pane="%1" desktop />);
    await act(async () => {
      mocks.instances[0].onDataCallback('x');
      await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledOnce());
    });

    view.rerender(<Terminal pane="%2" desktop />);
    await act(async () => {
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(2));
      await vi.waitFor(() => expect(mocks.getHistory.mock.calls.length).toBeGreaterThanOrEqual(2));
    });
    const callsAfterSwitch = mocks.getHistory.mock.calls.length;
    await act(async () => {
      input.resolve({ ok: true });
      await input.promise;
    });
    await act(async () => { await Promise.resolve(); });

    expect(mocks.getHistory).toHaveBeenCalledTimes(callsAfterSwitch);
  });

  it('does not let an old pane error affect the replacement pane', async () => {
    const input = deferred();
    const onAuthFail = vi.fn();
    mocks.sendInput.mockReturnValue(input.promise);
    const view = render(<Terminal pane="%1" desktop onAuthFail={onAuthFail} />);
    mocks.instances[0].onDataCallback('x');
    await vi.waitFor(() => expect(mocks.sendInput).toHaveBeenCalledOnce());

    view.rerender(<Terminal pane="%2" desktop onAuthFail={onAuthFail} />);
    await act(async () => {
      input.reject(new Error('offline'));
      await input.promise.catch(() => {});
    });

    expect(onAuthFail).not.toHaveBeenCalled();
    expect(view.container.textContent).not.toContain('连接断开');
  });
});
