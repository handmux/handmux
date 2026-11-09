import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { softKeyboardUp, useKeyboardInset } from '../src/hooks/useKeyboardInset.js';

function Probe() {
  const inset = useKeyboardInset();
  return `inset:${inset}`;
}

let container;
let root;
const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  if ('visualViewport' in window) delete window.visualViewport;
  if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
  vi.restoreAllMocks();
});


function mountViewportProbe() {
  Object.defineProperty(window, 'innerHeight', {value: 768, writable: true, configurable: true});
  const listeners = new Set();
  const vv = {
    width: 390, height: 768, offsetTop: 0,
    addEventListener: vi.fn((type, callback) => {if (type === 'resize') listeners.add(callback);}),
    removeEventListener: vi.fn((type, callback) => {if (type === 'resize') listeners.delete(callback);}),
  };
  Object.defineProperty(window, 'visualViewport', {value: vv, configurable: true});
  container = document.createElement('div');document.body.append(container);root = createRoot(container);
  act(() => root.render(<Probe/>));
  return {
    vv, listeners,
    visual: height => act(() => {vv.height = height;listeners.forEach(callback => callback());}),
    layout: height => act(() => {window.innerHeight = height;window.dispatchEvent(new Event('resize'));}),
  };
}

describe('useKeyboardInset', () => {
  it('returns 0 when visualViewport is unavailable', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
    expect(container.textContent).toBe('inset:0');
  });

  it('keeps iOS keyboard presence independent from offsetTop focus scrolling', () => {
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
    Object.defineProperty(window, 'visualViewport', {
      value: { height: 400, offsetTop: 368 },
      configurable: true,
    });
    expect(softKeyboardUp()).toBe(true);
  });

  it('uses the keyboard-down baseline when both mobile viewports shrink together', () => {
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
    Object.defineProperty(window, 'visualViewport', {
      value: { height: 400, offsetTop: 0 },
      configurable: true,
    });
    expect(softKeyboardUp()).toBe(false);    // old/current-only signal
    expect(softKeyboardUp(768)).toBe(true); // stable keyboard-down baseline
  });

  it('keeps the app lift stable while iOS scrolls the focused field', () => {
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
    const listeners = { resize: new Set(), scroll: new Set() };
    const vv = {
      width: 390,
      height: 768,
      offsetTop: 0,
      addEventListener: (type, fn) => listeners[type].add(fn),
      removeEventListener: (type, fn) => listeners[type].delete(fn),
    };
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
    const emit = (type) => listeners[type].forEach((fn) => fn());
    const update = (height, offsetTop) => act(() => {
      vv.height = height;
      vv.offsetTop = offsetTop;
      emit('resize');
    });

    update(400, 0);
    expect(container.textContent).toBe('inset:368');
    act(() => { vv.offsetTop = 368; emit('scroll'); });
    expect(container.textContent).toBe('inset:368');
    update(768, 120);
    expect(container.textContent).toBe('inset:0');
    update(400, 240);
    expect(container.textContent).toBe('inset:368');
    update(768, 0);
    expect(container.textContent).toBe('inset:0');
  });

  it('uses the current layout height for lift after the browser chrome resizes', () => {
    Object.defineProperty(window, 'innerHeight', { value: 820, writable: true, configurable: true });
    const viewport = Object.assign(new EventTarget(), { width: 390, height: 820, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));

    act(() => {
      window.innerHeight = 768;
      viewport.height = 768;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(container.textContent).toBe('inset:0');

    act(() => {
      viewport.height = 400;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(container.textContent).toBe('inset:368');

    act(() => {
      window.innerHeight = 740;
      window.dispatchEvent(new Event('resize'));
    });
    expect(container.textContent).toBe('inset:340');
  });

  it('does not double-lift Android when both layout and visual viewports resize', () => {
    Object.defineProperty(window, 'innerHeight', { value: 768, writable: true, configurable: true });
    const listeners = new Set();
    const vv = {
      width: 390,
      height: 768,
      offsetTop: 0,
      addEventListener: (_type, fn) => listeners.add(fn),
      removeEventListener: (_type, fn) => listeners.delete(fn),
    };
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
    const resize = (height) => act(() => {
      window.innerHeight = height;
      vv.height = height;
      listeners.forEach((fn) => fn());
    });

    resize(400);
    expect(container.textContent).toBe('inset:0');
    resize(330); // a taller keyboard panel still resizes the layout; it must not add another app lift
    expect(container.textContent).toBe('inset:0');
  });
  it('clears an early visual-viewport inset when the layout resize arrives later', () => {
    const viewport = mountViewportProbe();
    viewport.visual(400);expect(container.textContent).toBe('inset:368');
    viewport.layout(400);expect(container.textContent).toBe('inset:0');
    // A taller keyboard changes each viewport separately again; no stale compensation may remain.
    viewport.visual(330);expect(container.textContent).toBe('inset:0');
    viewport.layout(330);expect(container.textContent).toBe('inset:0');
  });

  it('keeps layout-first resizing unlifted until both viewports agree', () => {
    const viewport = mountViewportProbe();
    viewport.layout(400);expect(container.textContent).toBe('inset:0');
    viewport.visual(400);expect(container.textContent).toBe('inset:0');
    viewport.layout(768);expect(container.textContent).toBe('inset:368');
    viewport.visual(768);expect(container.textContent).toBe('inset:0');
  });

  it('removes the same resize handler from both viewports when unmounted', () => {
    const added = vi.spyOn(window, 'addEventListener'), removed = vi.spyOn(window, 'removeEventListener');
    const viewport = mountViewportProbe();
    const handler = viewport.vv.addEventListener.mock.calls.find(([type]) => type === 'resize')[1];
    expect(added).toHaveBeenCalledWith('resize', handler);
    expect(viewport.vv.addEventListener.mock.calls.map(([type]) => type)).toEqual(['resize']);
    act(() => root.unmount());root = null;
    expect(removed).toHaveBeenCalledWith('resize', handler);
    expect(viewport.vv.removeEventListener).toHaveBeenCalledWith('resize', handler);
    expect(viewport.listeners.size).toBe(0);
    act(() => {window.innerHeight = 400;window.dispatchEvent(new Event('resize'));});
    expect(container.textContent).toBe('');
  });

});
