import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrollPane, sendKeys } from '../src/api.js';
import {
  createTerminalTouchController,
  type TerminalTouchController,
} from '../src/terminalTouchController.js';
import { claimTouchGesture } from '../src/touchGestureClaim.js';

vi.mock('../src/api.js', () => ({ scrollPane: vi.fn(), sendKeys: vi.fn() }));

const touchEvent = (type: string, y: number, touches = 1): Event => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', {
    value: touches ? [{ clientX: 100, clientY: y }] : [],
  });
  return event;
};

function setup({
  streamExact = false,
  alt = (): boolean => false,
  mouse = (): boolean => false,
} = {}) {
  const host = document.createElement('div');
  const live = document.createElement('div');
  live.className = 'terminal__live';
  const viewport = document.createElement('div');
  viewport.className = 'xterm-viewport';
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  live.append(viewport, screen);
  host.append(live);
  document.body.append(host);

  const term = {
    options: { fontSize: 14 },
    rows: 24,
    buffer: { active: { viewportY: 0, baseY: 300 } },
    getSelection: () => '',
    scrollToLine: vi.fn(),
  };
  let controller!: TerminalTouchController;
  const maybePullMore = vi.fn(() => controller.freezeHistoryGesture());
  const onInputError = vi.fn();
  const onUserScroll = vi.fn();
  const scheduleFit = vi.fn();
  controller = createTerminalTouchController({
    term,
    host,
    desktop: false,
    pane: '%1',
    fontRef: { current: null as number | null },
    selection: {
      start: vi.fn(),
      extend: vi.fn(),
      refresh: vi.fn(),
      clear: vi.fn(),
    },
    selectionActiveRef: { current: false },
    stopFlingRef: { current: null },
    getStreamExact: () => streamExact,
    getAltScreen: alt,
    getMouseAware: mouse,
    onActivity: vi.fn(),
    onInputError,
    onUserScroll,
    showScrollPosition: vi.fn(),
    maybePullMore,
    enterStreamHistory: vi.fn(),
    scheduleFit,
    wake: vi.fn(),
    onTap: vi.fn(),
    onKeepKeyboard: vi.fn(),
  });
  return { controller, host, screen, maybePullMore, term, onUserScroll, scheduleFit, onInputError };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

it('reports a rejected remote scroll without replaying it', async () => {
  const { controller, screen, term, onInputError } = setup({ alt: () => true, mouse: () => true });
  term.buffer.active.baseY = 0;
  const failure = new Error('offline');
  vi.mocked(scrollPane).mockRejectedValueOnce(failure);
  try {
    screen.dispatchEvent(touchEvent('touchstart', 100));
    screen.dispatchEvent(touchEvent('touchmove', 76));
    await Promise.resolve();
    expect(onInputError).toHaveBeenCalledWith(failure);
    expect(scrollPane).toHaveBeenCalledOnce();
  } finally {
    controller.dispose();
  }
});

it('discards queued mouse scrolling when the app exits the alternate screen', async () => {
  let fullScreen = true;
  const { controller, screen, term, maybePullMore } = setup({ alt: () => fullScreen, mouse: () => fullScreen });
  term.buffer.active.baseY = 0;
  maybePullMore.mockImplementation(() => {});
  let finish!: () => void;
  vi.mocked(scrollPane).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  try {
    screen.dispatchEvent(touchEvent('touchstart', 100));
    screen.dispatchEvent(touchEvent('touchmove', 80));
    screen.dispatchEvent(touchEvent('touchmove', 60));
    expect(scrollPane).toHaveBeenCalledOnce();
    fullScreen = false;
    finish();
    await Promise.resolve();
    expect(scrollPane).toHaveBeenCalledOnce();
    expect(sendKeys).not.toHaveBeenCalled();
  } finally {
    controller.dispose();
  }
});

describe('terminal touch history pull', () => {
  it('keeps live vertical movement when the page guard prevents native scrolling', () => {
    const { controller, host, screen, maybePullMore, onUserScroll } = setup({ streamExact: true });
    maybePullMore.mockImplementation(() => {});
    let top = 50;
    Object.defineProperty(host, 'scrollTop', {
      get: () => top, set: value => { top = Math.max(0, Math.min(200, value)); },
    });
    const blockPagePan = (event: Event) => event.preventDefault();
    document.addEventListener('touchmove', blockPagePan, true);
    try {
      screen.dispatchEvent(touchEvent('touchstart', 100));
      screen.dispatchEvent(touchEvent('touchmove', 130));
      expect(host.scrollTop).toBe(20);
      screen.dispatchEvent(touchEvent('touchmove', 70));
      expect(host.scrollTop).toBe(80);
      expect(onUserScroll).toHaveBeenCalledTimes(2);
    } finally {
      document.removeEventListener('touchmove', blockPagePan, true);
      controller.dispose();
    }
  });

  it.each([[14, 200, 28], [6, 50, 6]])('keeps terminal pinch starting at %ipx when the page guard prevents native scrolling', (initialFont, distance, fittedFont) => {
    const { controller, screen, term, scheduleFit } = setup();
    term.options.fontSize = initialFont;
    const blockPagePan = (event: Event) => event.preventDefault();
    const send = (type: string, distance: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: distance ? [
        { identifier: 0, clientX: 100, clientY: 100 },
        { identifier: 1, clientX: 100 + distance, clientY: 100 },
      ] : [] });
      screen.dispatchEvent(event);
    };
    document.addEventListener('touchmove', blockPagePan, true);
    try {
      send('touchstart', 100);
      send('touchmove', distance);
      expect(term.options.fontSize).toBe(fittedFont);
      send('touchend', 0);
      expect(scheduleFit).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener('touchmove', blockPagePan, true);
      controller.dispose();
    }
  });

  it('keeps vertical terminal scrolling when the page guard only prevents native scrolling', () => {
    const { controller, screen, maybePullMore } = setup();
    const blockPagePan = (event: Event) => event.preventDefault();
    document.addEventListener('touchmove', blockPagePan, true);
    try {
      screen.dispatchEvent(touchEvent('touchstart', 100));
      screen.dispatchEvent(touchEvent('touchmove', 130));
      expect(maybePullMore).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener('touchmove', blockPagePan, true);
      controller.dispose();
    }
  });

  it('keeps remaining fingers out of terminal pinch after a drawer-owned partial cancellation', () => {
    const { controller, host, screen, term } = setup();
    const sendTouch = (type: string, points: number[]) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: points.map((x, identifier) => (
        { identifier, clientX: x, clientY: 100 }
      )) });
      screen.dispatchEvent(event);
    };
    const claimMove = (event: Event) => claimTouchGesture(event as TouchEvent);
    window.addEventListener('touchmove', claimMove, true);
    try {
      sendTouch('touchstart', [100]);
      sendTouch('touchmove', [140]);
      window.removeEventListener('touchmove', claimMove, true);
      sendTouch('touchstart', [140, 240]);
      sendTouch('touchcancel', [140]);
      sendTouch('touchstart', [140, 240]);
      sendTouch('touchmove', [140, 340]);
      expect(term.options.fontSize).toBe(14);
      sendTouch('touchend', []);
      sendTouch('touchstart', [100]);
      sendTouch('touchmove', [60]);
      expect(host.scrollLeft).toBe(40);
    } finally {
      window.removeEventListener('touchmove', claimMove, true);
      controller.dispose();
    }
  });

  it('freezes the triggering drag until touchend so xterm cannot overwrite the restored anchor', () => {
    const { controller, screen, maybePullMore } = setup();
    const reachedXterm = vi.fn();
    screen.addEventListener('touchmove', reachedXterm);

    screen.dispatchEvent(touchEvent('touchstart', 100));
    const triggeringMove = touchEvent('touchmove', 130);
    screen.dispatchEvent(triggeringMove);
    screen.dispatchEvent(touchEvent('touchmove', 170));

    expect(maybePullMore).toHaveBeenCalledOnce();
    expect(triggeringMove.defaultPrevented).toBe(true);
    expect(reachedXterm).not.toHaveBeenCalled();

    screen.dispatchEvent(touchEvent('touchend', 170, 0));
    maybePullMore.mockImplementation(() => {});
    screen.dispatchEvent(touchEvent('touchstart', 170));
    screen.dispatchEvent(touchEvent('touchmove', 200));

    expect(reachedXterm).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it('lets a swipe towards newer rows reach xterm when starting at the top', () => {
    const { controller, screen, maybePullMore } = setup();
    const reachedXterm = vi.fn();
    screen.addEventListener('touchmove', reachedXterm);
    try {
      screen.dispatchEvent(touchEvent('touchstart', 170));
      const move = touchEvent('touchmove', 130);
      screen.dispatchEvent(move);
      expect(maybePullMore).not.toHaveBeenCalled();
      expect(move.defaultPrevented).toBe(false);
      expect(reachedXterm).toHaveBeenCalledOnce();
    } finally {
      controller.dispose();
    }
  });

  it('never blocks continuous wheel scrolling', () => {
    const { controller, screen, maybePullMore } = setup();
    const reachedXterm = vi.fn();
    screen.addEventListener('wheel', reachedXterm);

    const first = new WheelEvent('wheel', {
      deltaY: -40, bubbles: true, cancelable: true,
    });
    screen.dispatchEvent(first);
    screen.dispatchEvent(new WheelEvent('wheel', {
      deltaY: -40, bubbles: true, cancelable: true,
    }));

    expect(maybePullMore).toHaveBeenCalledTimes(2);
    expect(first.defaultPrevented).toBe(false);
    expect(reachedXterm).toHaveBeenCalledTimes(2);

    screen.dispatchEvent(new WheelEvent('wheel', {
      deltaY: 40, bubbles: true, cancelable: true,
    }));

    expect(maybePullMore).toHaveBeenCalledTimes(2);
    expect(reachedXterm).toHaveBeenCalledTimes(3);
    controller.dispose();
  });

  it('blocks only the two-frame DOM sync boundary after restoring a history anchor', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const { controller, screen } = setup();
    const reachedXterm = vi.fn();
    screen.addEventListener('wheel', reachedXterm);

    controller.settleHistoryAnchor(100);
    const dispatchWheel = () => {
      const event = new WheelEvent('wheel', {
        deltaY: -1, bubbles: true, cancelable: true,
      });
      screen.dispatchEvent(event);
      return event;
    };

    expect(dispatchWheel().defaultPrevented).toBe(true);
    expect(reachedXterm).not.toHaveBeenCalled();
    frames.shift()!(0);
    expect(dispatchWheel().defaultPrevented).toBe(true);
    expect(reachedXterm).not.toHaveBeenCalled();
    frames.shift()!(16);
    expect(dispatchWheel().defaultPrevented).toBe(false);
    expect(reachedXterm).toHaveBeenCalledOnce();
    controller.dispose();
  });
});
