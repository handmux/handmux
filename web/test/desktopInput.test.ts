import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectDevice, getDeviceMode, setDeviceMode } from '../src/desktopInput.js';
import {
  isBrowserFunctionKey,
  isDraftShortcut,
  shouldRouteTerminalPageKey,
} from '../src/terminalPageKeyboard.js';

describe('device detection', () => {
  it.each([
    ['MacIntel', 'Macintosh', 0, 'desktop'],
    ['Win32', 'Windows NT 10.0', 10, 'desktop'],
    ['Linux x86_64', 'X11', 0, 'desktop'],
    ['iPhone', 'iPhone OS 18', 5, 'mobile'],
    ['Linux armv8l', 'Linux Android 15 Mobile Safari', 5, 'mobile'],
    ['Linux armv8l', 'Linux Android 15 Safari', 5, 'tablet'],
    ['iPad', 'iPad OS 18', 5, 'tablet'],
    ['MacIntel', 'Macintosh', 5, 'tablet'],
    ['', '', 0, 'mobile'],
  ] as const)('classifies %s / %s with %i touch points as %s', (platform,userAgent,maxTouchPoints,expected) => {
    expect(detectDevice({platform,userAgent,maxTouchPoints})).toBe(expected);
  });

  it('respects a phone client hint when the UA is reduced', () => {
    expect(detectDevice({platform:'Linux', userAgent:'Android', maxTouchPoints:5, userAgentData:{mobile:true}})).toBe('mobile');
  });
});

describe('device preference', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
  it.each(['auto','desktop','mobile'] as const)('keeps the existing %s preference', mode => {
    localStorage.setItem('tw_keyboard_mode', mode);
    expect(getDeviceMode()).toBe(mode);
    setDeviceMode('tablet');
    expect(getDeviceMode()).toBe('tablet');
    setDeviceMode('auto');
    expect(getDeviceMode()).toBe('auto');
  });
  it('defaults safely when preferences are missing, invalid or inaccessible', () => {
    expect(getDeviceMode()).toBe('auto');
    localStorage.setItem('tw_keyboard_mode', 'other');
    expect(getDeviceMode()).toBe('auto');
    vi.stubGlobal('localStorage', undefined);
    expect(getDeviceMode()).toBe('auto');
    expect(() => setDeviceMode('desktop')).not.toThrow();
  });
});

describe('desktop terminal page keyboard routing', () => {
  it('routes toolbar and blank-page keys but leaves real editors and xterm input alone', () => {
    const toolbar = document.createElement('button');
    const editor = document.createElement('textarea');
    const helper = document.createElement('textarea');
    helper.className = 'xterm-helper-textarea';

    expect(shouldRouteTerminalPageKey({ target: toolbar })).toBe(true);
    expect(shouldRouteTerminalPageKey({ target: document.body })).toBe(true);
    expect(shouldRouteTerminalPageKey({ target: editor })).toBe(false);
    expect(shouldRouteTerminalPageKey({ target: helper })).toBe(false);
  });

  it('leaves tool interaction keys in the split view even without desktop navigation', () => {
    const app = document.createElement('div');
    app.className = 'app';
    app.innerHTML = '<header class="topbar"><button></button></header><div class="desktop-tool-divider"></div><div class="desktop-tool-sheet"></div>';
    expect(shouldRouteTerminalPageKey({key:'Enter', target:app.querySelector('button')})).toBe(false);
    expect(shouldRouteTerminalPageKey({key:'ArrowLeft', target:app.querySelector('.desktop-tool-divider')})).toBe(false);
    expect(shouldRouteTerminalPageKey({key:'Escape', target:app.querySelector('.desktop-tool-sheet')})).toBe(false);
  });

  it('recognizes the draft shortcut and reserves browser function keys', () => {
    expect(isDraftShortcut({ key: 'Enter', shiftKey: true })).toBe(true);
    expect(isDraftShortcut({ key: 'Enter', shiftKey: true, ctrlKey: true })).toBe(false);
    expect(isBrowserFunctionKey({ key: 'F5' })).toBe(true);
    expect(isBrowserFunctionKey({ key: 'F12' })).toBe(true);
    expect(shouldRouteTerminalPageKey({ key: 'F5', target: document.body })).toBe(false);
    expect(shouldRouteTerminalPageKey({ key: 'F12', target: document.body })).toBe(false);
  });
});

it('keeps activation keys on desktop overlays out of all terminals', () => {
  const parent = document.createElement('div');
  const button = document.createElement('button');
  parent.append(button);
  for (const name of ['upload-progress','settings-page','inline-request','conversation-page']) {
    parent.className = name;
    for (const key of ['Tab','Enter',' ']) expect(shouldRouteTerminalPageKey({key,target:button})).toBe(false);
  }
});
