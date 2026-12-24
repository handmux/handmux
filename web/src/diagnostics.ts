// Keep only the shareable representation. Raw errors, URLs and user agents never enter the log.
const recent: string[] = [];
const keyboardLayouts: string[] = [];

// Keep only a few settled measurements. Never include text, DOM identifiers or URLs.
export function recordKeyboardLayout(editor: HTMLElement, inset: number): void {
  const app = editor.closest<HTMLElement>('.app');
  const vv = window.visualViewport;
  if (!app || !vv || document.activeElement !== editor) return;
  const px = (n: number) => Number.isFinite(n) ? Math.round(n) : '–';
  const kind = editor.classList.contains('cc-text') ? 'agent' : 'terminal';
  keyboardLayouts.unshift([
    new Date().toISOString(), kind,
    `layout=${px(window.innerHeight)} visible=${px(vv.height)} inset=${px(inset)}`,
    `pageTop=${px(vv.pageTop)} offsetTop=${px(vv.offsetTop)} scrollY=${px(window.scrollY)}`,
    `shift=${px(parseFloat(app.style.translate.split(' ')[1] ?? '0'))} appScroll=${px(app.scrollTop)}`,
    `appBottom=${px(app.getBoundingClientRect().bottom)} inputBottom=${px(editor.getBoundingClientRect().bottom)}`,
  ].join(' '));
  keyboardLayouts.length = Math.min(5, keyboardLayouts.length);
}

const errorTypes = new Set(['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError',
  'EvalError', 'AggregateError', 'AbortError', 'SecurityError', 'QuotaExceededError', 'NotAllowedError']);

function probe<T>(read: () => T, fallback: T): T {
  try { return read(); } catch { return fallback; }
}

function record(event: ErrorEvent | PromiseRejectionEvent) {
  // Promise rejection reasons may be arbitrary objects, including throwing getters.
  const rejected = event.type === 'unhandledrejection';
  const reason = probe(() => 'reason' in event ? event.reason : event.error, null) as
    { name?: unknown; message?: unknown; stack?: unknown } | null;
  const name = probe(() => reason?.name, null);
  const type = typeof name === 'string' && errorTypes.has(name) ? name : 'Error';
  const uuid = probe(() => type === 'TypeError' && reason?.message === 'crypto.randomUUID is not a function', false);
  const stack = probe(() => reason?.stack, null);
  const frames: string[] = [];
  if (typeof stack === 'string') {
    for (const line of stack.slice(0, 8192).split('\n')) {
      if (!/^\s*at |@https?:\/\//.test(line)) continue;
      const position = /\.m?js:(\d{1,8}:\d{1,8})\)?$/.exec(line);
      if (position) frames.push(position[1]!);
      if (frames.length === 4) break;
    }
  }
  const label = (rejected ? 'unhandledrejection ' : '') + type + (uuid ? ' crypto.randomUUID' : '');
  recent.unshift([new Date().toISOString(), label, ...frames].join(' · '));
  recent.length = Math.min(5, recent.length);
}

export function installDiagnostics() {
  window.addEventListener('error', record);
  window.addEventListener('unhandledrejection', record);
  return () => {
    window.removeEventListener('error', record);
    window.removeEventListener('unhandledrejection', record);
    recent.length = 0;
    keyboardLayouts.length = 0;
  };
}

// Only allow static labels and numeric versions from the UA. Embedded browsers
// may report a generic WebView, and iOS browser brands may share WebKit.
function platform(ua: string) {
  const label = (name: string, pattern: RegExp) => {
    const version = pattern.exec(ua)?.[1]?.replaceAll('_', '.');
    return version && /^\d{1,5}(?:\.\d{1,6}){0,3}$/.test(version) ? name + ' ' + version : name;
  };
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && probe(() => navigator.maxTouchPoints > 1, false));
  const os = ios ? label('iOS', /OS ([\d_]+)/)
    : /Android/.test(ua) ? label('Android', /Android ([\d.]+)/)
    : /Windows/.test(ua) ? label('Windows NT', /Windows NT ([\d.]+)/)
    : /Macintosh/.test(ua) ? label('macOS', /Mac OS X ([\d_]+)/)
    : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '—';
  const chromium = /(?:Chrome|Chromium)\//.test(ua);
  const browser = /\bVia\//i.test(ua) ? label('Via', /\bVia\/([\d.]+)/i)
    : /Edg(?:A|iOS)?\//.test(ua) ? label('Edge', /Edg(?:A|iOS)?\/([\d.]+)/)
    : /Firefox|FxiOS/.test(ua) ? label('Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/)
    : /SamsungBrowser\//.test(ua) ? label('Samsung Internet', /SamsungBrowser\/([\d.]+)/)
    : /\bwv\b/.test(ua) ? 'Android WebView'
    : /Chrome|CriOS/.test(ua) ? label('Chrome', /(?:Chrome|CriOS)\/([\d.]+)/)
    : /Safari/.test(ua) ? label('Safari', /Version\/([\d.]+)/) : '—';
  const engine = chromium && !ios ? label('Chromium', /(?:Chrome|Chromium)\/([\d.]+)/)
    : /AppleWebKit\//.test(ua) ? label('WebKit', /AppleWebKit\/([\d.]+)/)
    : /Gecko\//.test(ua) ? label('Gecko', /rv:([\d.]+)/) : '—';
  return { os, browser, engine };
}

function storageAvailable() {
  const key = 'hm-diagnostics-' + Math.random().toString(36).slice(2);
  if (localStorage.getItem(key) !== null) return false;
  localStorage.setItem(key, '1');
  try { return localStorage.getItem(key) === '1'; }
  finally { localStorage.removeItem(key); }
}

function checkUUID(): 'missing' | 'failed' | 'ok' {
  try {
    if (typeof globalThis.crypto?.randomUUID !== 'function') return 'missing';
    return crypto.randomUUID() ? 'ok' : 'failed';
  } catch { return 'failed'; }
}

export function collectDiagnostics() {
  return {
    ...probe(() => platform(navigator.userAgent), { os: '—', browser: '—', engine: '—' }),
    screen: probe(() => {
      const { width, height } = window.screen;
      return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? width + ' × ' + height : '—';
    }, '—'),
    standalone: probe(() => (navigator as Navigator & { standalone?: boolean }).standalone === true
      || window.matchMedia('(display-mode: standalone)').matches
      || window.matchMedia('(display-mode: window-controls-overlay)').matches, false),
    secure: probe(() => window.isSecureContext === true, false),
    uuid: checkUUID(),
    websocket: probe(() => typeof window.WebSocket === 'function', false),
    clipboard: probe(() => typeof navigator.clipboard?.writeText === 'function', false),
    storage: probe(storageAvailable, false),
    errors: [...recent],
    keyboardLayouts: [...keyboardLayouts],
  };
}

export type Diagnostics = ReturnType<typeof collectDiagnostics>;
