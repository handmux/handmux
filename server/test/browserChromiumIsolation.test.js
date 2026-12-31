import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { createPreviews } from '../src/previews.js';
import { createPreview } from '../src/previewServer.js';
import { createBrowserPreviewManager } from '../src/browser/manager.js';
import { createBrowserPublicProxy } from '../src/browser/publicProxy.js';
import { createBrowserBootstrapStore } from '../src/browser/bootstrap.js';
import { createDeviceAccess } from '../src/deviceAccess.js';

const run = promisify(execFile);
const listen = (server) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const close = (server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });

// Opt-in real browser security smoke; does not claim mobile/PWA UX coverage.
describe.skipIf(process.env.HANDMUX_CHROMIUM_ISOLATION !== '1')('real Chromium preview isolation', () => {
  it('preserves native optional chains in the proxy while isolating both frames from the main app', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'handmux-chromium-isolation-'));
    const site = join(workspace, 'site');
    await mkdir(site);
    const servers = [];
    let manager;
    let access;
    let authorizedCalls = 0;
    const apiAttempts = [];
    const targetCookies = [];
    const observedRequests = [];
    try {
      const app = express();
      app.use((req, _res, next) => { observedRequests.push(`${req.headers.host} ${req.url}`); next(); });
      const main = http.createServer(app);
      const port = await listen(main);
      servers.push(main);
      const mainOrigin = `http://main.handmux.test:${port}`;
      const proxyOrigin = `http://browser.preview.handmux.test:${port}`;
      const payload = (kind, targetOrigin) => `<!doctype html><title>${kind}</title><script>
        (async () => {
          const result = { kind: ${JSON.stringify(kind)}, scriptRan: true };
          // The static frame is the native Chrome reference for the same source
          // delivered by the real proxy to the other frame.
          const observe = (run) => {
            try { return String(run()); } catch (error) { return error.name; }
          };
          const count = text => text?.replace(/a/g, "_").length;
          const events = [];
          const getObject = obj => { events.push('receiver'); return obj; };
          const getArg = () => { events.push('arg'); return 'a'; };
          const method = () => { events.push('key'); return 'replace'; };
          const box = { entry: { Type: class { constructor(value) { this.value = value; } } } };
          const key = 'entry', missing = null;
          const obj = {
            get replace() {
              events.push('getter');
              return function (arg) { events.push(this === obj ? 'bound' : 'unbound'); return arg; };
            },
          };
          const tracked = new Proxy({ replace() { return 'ok'; } }, {
            get(target, key, receiver) {
              events.push(String(key));
              return Reflect.get(target, key, receiver);
            },
          });
          result.chains = {
            empty: observe(() => count(undefined)),
            present: observe(() => count('abc')),
            returnsUndefined: observe(() => count({ replace() {} })),
            nested: observe(() => (null)?.replace("a", "b").trim().length),
            missingMethod: observe(() => ({})?.replace?.("a", "b").length),
            grouped: observe(() => ((null)?.replace("a", "b")).length),
            groupedConstructor: observe(() => new (box?.[key]).Type('ok').value),
            groupedMember: observe(() => Object.assign({}, { x: (missing?.[key]).length }).x),
            groupedCall: observe(() => (missing?.replace(/a/g, "x")).replace(getArg(), "y")),
            skip: observe(() => getObject(null)?.[method()](getArg()).length),
            invoke: observe(() => getObject(obj)?.[method()](getArg()).length),
            tracked: observe(() => tracked?.replace().length),
            events,
          };
          if (result.kind === 'browser') {
            // Both navigation and postMessage must use the target's virtual origin.
            const origin = ${JSON.stringify(targetOrigin)};
            window?.location?.replace(origin + '/#first');
            result.replaced = window?.location.href;
            const assign = 'assign';
            location?.[assign]?.(origin + '/#second');
            result.assigned = window?.['location']?.href;
            (window?.location).replace(origin + '/#third');
            result.groupedReplaced = window.location.href;
            (window?.location)[assign](origin + '/#fourth');
            result.groupedAssigned = window.location.href;
            result.delivered = await new Promise(resolve => {
              const received = {};
              window.addEventListener('message', e => {
                if (e.data === 'optional-message') received.optional = e.origin;
                if (e.data === 'grouped-message') received.grouped = e.origin;
                if (received.optional && received.grouped) resolve(received);
              });
              window?.postMessage('optional-message', origin);
              (window?.self).postMessage('grouped-message', origin);
              setTimeout(() => resolve('not received'), 1500);
            });
          }
          try { result.parent = parent.document.getElementById('main-secret').textContent; }
          catch { result.parent = 'blocked'; }
          try { result.cookie = document.cookie; } catch { result.cookie = 'blocked'; }
          try {
            // Native fetch bypasses Hammerhead URL rewriting: exercise browser CORS/Origin itself.
            const nativeFetch = window['%hammerhead%']?.nativeMethods?.fetch || window.fetch;
            const response = await nativeFetch.call(window, ${JSON.stringify(`${mainOrigin}/api/probe`)}, {
              credentials: 'include', headers: { 'X-Handmux-Request': '1' }
            });
            result.api = response.status;
            result.body = await response.text();
          } catch { result.api = 'blocked'; }
          const nativePostMessage = window['%hammerhead%']?.nativeMethods?.postMessage;
          if (nativePostMessage) nativePostMessage.call(parent, { isolationResult: result }, '*');
          else parent.postMessage({ isolationResult: result }, '*');
        })();
      </script>`;
      await writeFile(join(site, 'index.html'), payload('static'));
      const target = http.createServer((req, res) => {
        targetCookies.push(req.headers.cookie || '');
        res.setHeader('Content-Type', 'text/html');
        res.end(payload('browser', targetOrigin));
      });
      const targetPort = await listen(target);
      const targetOrigin = `http://127.0.0.1:${targetPort}`;
      servers.push(target);
      const deviceId = 'device_abcdefghijklmnopqrstuvwxyz123456';
      const bootstrap = createBrowserBootstrapStore();
      manager = await createBrowserPreviewManager({
        handmuxOrigin: mainOrigin,
        browserBootstrap: bootstrap,
        profilePersistence: { read: async () => null, write: async () => {}, remove: async () => {}, close: async () => {} },
      });
      const publicProxy = createBrowserPublicProxy({ browser: manager, browserBootstrap: bootstrap });
      // Production ordering: Browser routes precede the main app's frame-ancestors restriction.
      app.use(publicProxy.handler);
      app.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', "base-uri 'self'; object-src 'none'; frame-ancestors 'self'");
        next();
      });
      const registry = createPreviews({ home: workspace, store: join(workspace, 'previews.json'), isDeviceActive: (id) => id === deviceId });
      const staticLease = await registry.register({ name: 'isolation', dir: site }, deviceId);
      const preview = createPreview({ previews: registry });
      app.use('/preview', preview.router);
      access = createDeviceAccess({
        resolveOrigin: (req) => req.headers.host === `main.handmux.test:${port}` ? mainOrigin : null,
        service: {
          authenticateRequest: (req) => String(req.headers.cookie || '').includes('handmux_session_http=test-session')
            ? { deviceId, sessionId: 'session', expiresAt: null } : null,
          isActive: () => true, touch: () => {}, onRevoke: () => () => {},
        },
      });
      app.use('/api/probe', (req, _res, next) => { apiAttempts.push({ origin: req.headers.origin, method: req.method }); next(); }, access.middleware);
      app.get('/api/probe', (_req, res) => { authorizedCalls++; res.json({ secret: 'protected-api-content' }); });
      const lease = await manager.putLease({ tabId: 'isolation', deviceId,
        url: `${targetOrigin}/`, origin: proxyOrigin, sourceUserAgent: '' });
      const bootstrapUrl = bootstrap.issue({ url: lease.url, origin: proxyOrigin, deviceId });
      app.get('/', (req, res) => {
        if (req.headers.host !== `main.handmux.test:${port}`) return res.status(404).end();
        res.setHeader('Set-Cookie', [
          'handmux_session_http=test-session; HttpOnly; SameSite=Strict; Path=/',
          'main_visible=main-cookie-secret; SameSite=Strict; Path=/',
        ]);
        return res.type('html').send(`<!doctype html><meta charset="utf-8"><div id="main-secret">main-dom-secret</div>
          <pre id="results">pending</pre><script>
          const results = {};
          addEventListener('message', (event) => {
            if (!event.data?.isolationResult) return;
            results[event.data.isolationResult.kind] = { ...event.data.isolationResult, messageOrigin: event.origin };
            document.getElementById('results').textContent = JSON.stringify(results);
          });</script>
          <iframe src="/preview/isolation/${staticLease.accessToken}/"></iframe>
          <iframe src="${bootstrapUrl}"></iframe>`);
      });
      const chrome = process.env.HANDMUX_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      const { stdout, stderr } = await run(chrome, [
        '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
        '--enable-logging=stderr', '--v=0',
        '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps',
        '--no-proxy-server', '--disable-features=OptimizationHints,MediaRouter',
        `--user-data-dir=${join(workspace, 'chrome')}`,
        '--host-resolver-rules=MAP *.handmux.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost',
        '--dump-dom', '--virtual-time-budget=12000', mainOrigin,
      ], { timeout: 40000, maxBuffer: 4 * 1024 * 1024 });
      const serialized = stdout.match(/<pre id="results">([^<]+)<\/pre>/)?.[1];
      expect(serialized, stdout.slice(-5000)).toBeTruthy();
      const results = JSON.parse(serialized.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
      expect(Object.keys(results).sort(), JSON.stringify({ results, observedRequests, stderr })).toEqual(['browser', 'static']);
      for (const result of Object.values(results)) {
        expect(result.scriptRan).toBe(true);
        expect(result.parent).toBe('blocked');
        expect(result.cookie).not.toContain('main-cookie-secret');
        expect(result.cookie).not.toContain('test-session');
        expect(result.body || '').not.toContain('protected-api-content');
        expect(result.api).not.toBe(200);
      }
      expect(results.static.messageOrigin).toBe('null');
      expect(results.browser.messageOrigin).toBe(proxyOrigin);
      expect(results.static.chains).toEqual({
        empty: 'undefined', present: '3', returnsUndefined: 'TypeError', nested: 'undefined',
        missingMethod: 'undefined', grouped: 'TypeError', skip: 'undefined', invoke: '1', tracked: '2',
        groupedConstructor: 'ok', groupedMember: 'TypeError', groupedCall: 'TypeError',
        events: ['receiver', 'receiver', 'key', 'getter', 'arg', 'bound', 'replace'],
      });
      expect(results.browser.chains).toEqual(results.static.chains);
      expect(results.browser.replaced).toBe(`${targetOrigin}/#first`);
      expect(results.browser.assigned).toBe(`${targetOrigin}/#second`);
      expect(results.browser.groupedReplaced).toBe(`${targetOrigin}/#third`);
      expect(results.browser.groupedAssigned).toBe(`${targetOrigin}/#fourth`);
      expect(results.browser.delivered).toEqual({ optional: targetOrigin, grouped: targetOrigin });
      expect(authorizedCalls).toBe(0);
      expect(apiAttempts.some((attempt) => attempt.origin === 'null')).toBe(true);
      expect(apiAttempts.some((attempt) => attempt.origin === proxyOrigin)).toBe(true);
      expect(targetCookies.join(';')).not.toContain('test-session');
      expect(targetCookies.join(';')).not.toContain('main-cookie-secret');
    } finally {
      access?.close();
      await manager?.close();
      await Promise.all(servers.map(close));
      await rm(workspace, { recursive: true, force: true });
    }
  }, 60000);
});
