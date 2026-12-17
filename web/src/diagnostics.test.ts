import { afterEach, expect, it, vi } from 'vitest';
import { collectDiagnostics, installDiagnostics, recordKeyboardLayout } from './diagnostics.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('retains only numeric keyboard geometry for the last five focused samples in memory', () => {
  const stop = installDiagnostics();
  const app = document.createElement('div');
  const field = document.createElement('textarea');
  app.className = 'app';
  field.className = 'cc-text secret-class';
  field.value = 'secret text';
  app.append(field);
  document.body.append(app);
  try {
    vi.stubGlobal('visualViewport', { height: 405, offsetTop: 154, pageTop: 154 });
    const write = vi.spyOn(Storage.prototype, 'setItem');
    field.focus();
    for (let i = 1; i <= 6; i++) recordKeyboardLayout(field, i);
    field.blur();
    recordKeyboardLayout(field, 7);
    expect(write).not.toHaveBeenCalled();
    const { keyboardLayouts } = collectDiagnostics();
    expect(keyboardLayouts).toHaveLength(5);
    expect(keyboardLayouts[0]).toMatch(/agent .*visible=405 inset=6 pageTop=154/);
    expect(keyboardLayouts.join('')).not.toContain('secret');
  } finally {
    app.remove();
    stop();
  }
  expect(collectDiagnostics().keyboardLayouts).toEqual([]);
});

it('reports only known UA fields and checks APIs without reading the clipboard or retaining the UUID', () => {
  const randomUUID = vi.fn(() => 'secret-uuid');
  const writeText = vi.fn();
  vi.stubGlobal('crypto', { randomUUID });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('screen', { width: 390, height: 844 });
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; secret-model; wv) AppleWebKit/537.36 Chrome/120.0.6099.10 Mobile Safari/537.36 Via/5.2',
    clipboard: { writeText }, standalone: true,
  });
  const keys = Object.keys(localStorage);
  const report = collectDiagnostics();
  expect(report).toMatchObject({
    os: 'Android 14', browser: 'Via 5.2', engine: 'Chromium 120.0.6099.10',
    screen: '390 × 844', standalone: true, secure: true, storage: true, clipboard: true, uuid: 'ok',
  });
  expect(randomUUID).toHaveBeenCalledTimes(1);
  expect(writeText).not.toHaveBeenCalled();
  expect(Object.keys(localStorage)).toEqual(keys);
  expect(JSON.stringify(report)).not.toContain('secret');
});

it('does not confuse iOS Chrome with Chromium or expose custom UA text', () => {
  vi.stubGlobal('navigator', { userAgent: 'iPhone OS 17_1 like Mac OS X AppleWebKit/605.1.15 CriOS/120.0 Mobile/secret Safari/604.1' });
  expect(collectDiagnostics()).toMatchObject({ os: 'iOS 17.1', browser: 'Chrome 120.0', engine: 'WebKit 605.1.15' });
  vi.stubGlobal('navigator', { userAgent: 'Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0' });
  expect(collectDiagnostics()).toMatchObject({ os: 'Linux', browser: 'Firefox 130.0', engine: 'Gecko 130.0' });
});

it('distinguishes missing and broken UUID and tolerates blocked browser APIs', () => {
  vi.stubGlobal('crypto', {});
  vi.stubGlobal('isSecureContext', false);
  vi.stubGlobal('WebSocket', undefined);
  vi.stubGlobal('navigator', { get clipboard() { throw new Error('private'); } });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  expect(collectDiagnostics()).toMatchObject({ uuid: 'missing', secure: false, storage: false, clipboard: false, websocket: false });
  vi.stubGlobal('crypto', { randomUUID() { throw new Error('blocked'); } });
  expect(collectDiagnostics().uuid).toBe('failed');
});

it('records only bounded, sanitized window errors without persisting, suppressing, or double logging', () => {
  const stop = installDiagnostics();
  try {
    installDiagnostics();
    const problem = new TypeError('crypto.randomUUID is not a function');
    problem.stack = 'TypeError: secret\n    at secret (https://secret.test/private/secret.js:12:34)\nsecret@https://secret.test/other.js:56:78';
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const event = new ErrorEvent('error', { error: problem, filename: 'secret', cancelable: true });
    expect(window.dispatchEvent(event)).toBe(true);
    expect(write).not.toHaveBeenCalled();
    const { errors } = collectDiagnostics();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/TypeError.*randomUUID.*12:34.*56:78/);
    expect(errors[0]).not.toContain('secret');
    for (let i = 0; i < 6; i++) {
      const reason = i === 5 ? { name: 'secret', get stack() { throw new Error('secret'); } } : 'secret';
      window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
    }
    const entries = collectDiagnostics().errors;
    expect(entries).toHaveLength(5);
    expect(entries.join('')).not.toMatch(/secret|TypeError/);
    expect(entries[0]).toContain('unhandledrejection');
    expect(errors).toHaveLength(1);
  } finally { stop(); }
});
