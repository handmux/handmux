import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claimedBrowserRequest } from './publicProxy.js';
import { isBrowserBootstrapPath } from './bootstrap.js';
import { BROWSER_DEVICE_COOKIE, browserCookie, stripMainCookies, stripForgedCookies } from './credentials.js';
import { BROWSER_INTERNAL_HEADER } from './protocol.js';
import { createBrowserCoordinator } from './coordinator.js';
import type { ChildProcess, ForkOptions } from 'node:child_process';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RequestHandler, Response } from 'express';
import type { BrowserProxyRequest, BrowserProxyResponse } from './coordinator.js';

const WORKER_FILE = fileURLToPath(new URL('./worker.js', import.meta.url));

type WorkerChild = Pick<ChildProcess, 'on' | 'once' | 'kill'>;
type ForkWorker = (modulePath: string, args: readonly string[], options: ForkOptions) => WorkerChild;
type TimerHandle = ReturnType<typeof setTimeout> | number;
type SetTimer = (callback: () => void, delay: number) => TimerHandle;
type ClearTimer = (timer: TimerHandle) => void;
interface BrowserWorkerHealth {
  status: 'disabled' | 'starting' | 'ready' | 'degraded';
  detail: string | null;
}

function forwardedHeaders(
  headers: IncomingHttpHeaders,
  internalToken: string,
  appToken: string | undefined,
  api: boolean,
): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = { ...stripMainCookies(headers), [BROWSER_INTERNAL_HEADER]: internalToken };
  if (api || out.authorization === `Bearer ${appToken}`) delete out.authorization;
  delete out['proxy-authorization'];
  return out;
}

function previewHostnameFor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const value = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return new URL(value).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

function isGeneratedPreviewHostname(hostname: string | null, previewHostname: string | null): boolean {
  if (!hostname || !previewHostname) return false;
  const suffix = `.${previewHostname}`;
  if (!hostname.endsWith(suffix)) return false;
  const label = hostname.slice(0, -suffix.length);
  // browserLabelForOrigin() emits exactly this opaque, lower-case label. Keep
  // arbitrary subdomains on the main-host path so they cannot bypass the guard.
  return /^b-[0-9a-z]{13}$/i.test(label);
}

export function createBrowserWorkerClient({
  appToken,
  previewDomain = null,
  handmuxOrigin = 'http://127.0.0.1',
  forkWorker = fork,
  request = http.request,
  connect = net.connect,
  randomToken = () => randomBytes(32).toString('base64url'),
  parentEnv = process.env,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  readyTimeoutMs = 10_000,
  stableAfterMs = 30_000,
  requestTimeoutMs = 15_000,
  stopTimeoutMs = 3_000,
  deviceAuthorization,
}: {
  appToken?: string;
  previewDomain?: string | null;
  handmuxOrigin?: string;
  forkWorker?: ForkWorker;
  request?: typeof http.request;
  connect?: typeof net.connect;
  randomToken?: () => string;
  parentEnv?: NodeJS.ProcessEnv;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
  readyTimeoutMs?: number;
  stableAfterMs?: number;
  requestTimeoutMs?: number;
  stopTimeoutMs?: number;
  deviceAuthorization?: {
    getDeviceId(req: IncomingMessage): string | null;
    isActive(deviceId: string): boolean;
    isMainRequest?(req: IncomingMessage): boolean;
  };
} = {}) {
  const internalToken = randomToken();
  let child: WorkerChild | null = null;
  let port: number | null = null;
  let generation = 0;
  let stopping = false;
  let restartDelay = 250;
  let restartTimer: TimerHandle | null = null;
  let readyTimer: TimerHandle | null = null;
  let stableTimer: TimerHandle | null = null;
  const activeSockets = new Set<Duplex>();
  // These are bearer capabilities, not user-supplied IDs. They die with this process/worker.
  const browserDevices = new Map<string, string>();
  const deviceBrowsers = new Map<string, string>();
  const deviceConnections = new Map<string, Set<() => void>>();
  const appHostnames = new Set([new URL(handmuxOrigin).hostname]);
  const previewHostname = previewHostnameFor(previewDomain);
  const hostname = (req: IncomingMessage): string | null => {
    try { return new URL(`http://${req.headers.host}`).hostname; } catch { return null; }
  };
  const ownerFor = (capability: string | null): string | null => {
    const owner = capability ? browserDevices.get(capability) : undefined;
    return owner && deviceAuthorization?.isActive(owner) ? owner : null;
  };
  const track = (owner: string | null, stop: () => void): (() => void) => {
    if (!owner) return () => {};
    let connections = deviceConnections.get(owner);
    if (!connections) deviceConnections.set(owner, connections = new Set());
    connections.add(stop);
    return () => { connections!.delete(stop); if (!connections!.size) deviceConnections.delete(owner); };
  };
  const revokeDevice = (deviceId: string): void => {
    const capabilities: string[] = [];
    for (const [key, capability] of deviceBrowsers) {
      if (key === deviceId || key.startsWith(`${deviceId}:`)) { capabilities.push(capability); deviceBrowsers.delete(key); browserDevices.delete(capability); }
    }
    for (const stop of deviceConnections.get(deviceId) || []) stop();
    deviceConnections.delete(deviceId);
    if (capabilities.length && port) {
      // The worker blocks pending async creations as well as disposing existing leases.
      const revoke = request({ hostname: '127.0.0.1', port, method: 'POST',
        path: `/_browser-worker/revoke/${encodeURIComponent(deviceId)}`,
        headers: { [BROWSER_INTERNAL_HEADER]: internalToken } }, (incoming) => incoming.resume());
      revoke.once('error', () => {});
      revoke.setTimeout?.(requestTimeoutMs, () => revoke.destroy());
      revoke.end();
    }
  };
  const workerEnv: NodeJS.ProcessEnv = {};
  for (const name of [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'TZ', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  ]) {
    if (parentEnv[name] != null) workerEnv[name] = parentEnv[name];
  }

  const clearReadyTimer = (): void => {
    if (readyTimer != null) clearTimer(readyTimer);
    readyTimer = null;
  };
  const clearStableTimer = (): void => {
    if (stableTimer != null) clearTimer(stableTimer);
    stableTimer = null;
  };
  const scheduleRestart = (): void => {
    if (stopping || restartTimer != null) return;
    const delay = restartDelay;
    restartDelay = Math.min(restartDelay * 2, 5_000);
    restartTimer = setTimer(() => {
      restartTimer = null;
      if (!stopping) start();
    }, delay);
  };
  const start = (): void => {
    let spawned: WorkerChild;
    try {
      spawned = forkWorker(WORKER_FILE, [], {
        env: {
          ...workerEnv,
          HANDMUX_BROWSER_INTERNAL_TOKEN: internalToken,
          HANDMUX_BROWSER_CONTROL_ORIGIN: handmuxOrigin,
          ...(previewDomain ? { HANDMUX_PREVIEW_DOMAIN: previewDomain } : {}),
        },
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
    } catch {
      child = null;
      port = null;
      scheduleRestart();
      return;
    }
    child = spawned;
    port = null;
    readyTimer = setTimer(() => {
      if (child === spawned && port == null) spawned.kill('SIGTERM');
    }, readyTimeoutMs);
    spawned.on('message', (message: unknown) => {
      const record = message && typeof message === 'object' && !Array.isArray(message)
        ? message as Record<string, unknown> : null;
      if (child !== spawned || record?.type !== 'handmux-browser-ready'
        || typeof record.port !== 'number' || !Number.isInteger(record.port)) return;
      port = record.port;
      generation += 1;
      clearReadyTimer();
      clearStableTimer();
      stableTimer = setTimer(() => {
        stableTimer = null;
        if (child === spawned && port != null) restartDelay = 250;
      }, stableAfterMs);
    });
    const finalize = (): void => {
      if (child !== spawned) return;
      child = null;
      port = null;
      generation += 1;
      clearReadyTimer();
      clearStableTimer();
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      browserDevices.clear();
      deviceBrowsers.clear();
      scheduleRestart();
    };
    spawned.once('error', () => {
      if (child !== spawned) return;
      try { spawned.kill('SIGTERM'); } catch { /* already gone */ }
      finalize();
    });
    spawned.once('exit', finalize);
    spawned.once('close', finalize);
  };

  const unavailable = (res: Response, status: number) => res.status(status).json({ error: 'browser unavailable' });
  const isMainRequest = (req: IncomingMessage): boolean => {
    const requestHostname = hostname(req);
    // The auth-origin resolver also accepts generated preview origins. Those
    // requests belong to the isolated browser worker and must not be treated
    // as requests to the handmux app itself.
    if (isGeneratedPreviewHostname(requestHostname, previewHostname)) return false;
    return Boolean(deviceAuthorization && (
      appHostnames.has(requestHostname || '') || deviceAuthorization.isMainRequest?.(req)
    ));
  };
  const proxyHttp = (api: boolean): RequestHandler => (req, res, next) => {
    if (!api && !claimedBrowserRequest(req)) return next();
    const targetPort = port;
    if (!targetPort) return unavailable(res, api ? 503 : 502);
    // Hammerhead's /task.js endpoint identifies the active session from the
    // proxied document's Referer. The parent Handmux response policy is
    // `no-referrer`, which otherwise strips that session URL and leaves the
    // embedded page blank after the first HTML response.
    if (!api) res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (isMainRequest(req)) {
      return res.status(403).json({ error: 'browser preview must use a different hostname from handmux' });
    }
    const bootstrap = isBrowserBootstrapPath((req.originalUrl || req.url).split('?')[0]);
    let owner = ownerFor(browserCookie(req.headers.cookie));
    if (deviceAuthorization && !api && !bootstrap && !owner) return res.status(403).json({ error: 'browser device authorization expired' });
    const upstream = request({
      hostname: '127.0.0.1',
      port: targetPort,
      method: req.method,
      path: req.originalUrl || req.url,
      headers: forwardedHeaders(req.headers, internalToken, appToken, api),
    }, (incoming) => {
      if (deviceAuthorization) {
        if (bootstrap && incoming.statusCode && incoming.statusCode >= 300 && incoming.statusCode < 400) {
          owner = ownerFor(browserCookie((incoming.headers['set-cookie'] || []).map((value) => value.split(';')[0]).join(';')));
        }
        if (!owner || !deviceAuthorization.isActive(owner)) {
          incoming.destroy();
          if (!res.headersSent) res.status(403).json({ error: 'browser device authorization expired' });
          return;
        }
      }
      const untrackResponse = track(owner, () => { incoming.destroy(); res.destroy(); });
      res.once('close', untrackResponse);
      res.writeHead(incoming.statusCode || 502, stripForgedCookies(incoming.headers));
      incoming.pipe(res);
      incoming.once('aborted', () => res.destroy());
      res.once('close', () => { if (!res.writableEnded) incoming.destroy(); });
    });
    if (api) upstream.setTimeout?.(requestTimeoutMs, () => upstream.destroy(new Error('browser worker request timeout')));
    const abort = (): void => { upstream.destroy(); };
    const untrack = track(owner, () => { upstream.destroy(); res.destroy(); });
    res.once('close', untrack);
    req.once('aborted', abort);
    res.once('close', () => { if (!res.writableEnded) abort(); });
    upstream.once('error', () => {
      if (!res.headersSent) unavailable(res, api ? 503 : 502);
      else res.destroy();
    });
    req.pipe(upstream);
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    if (!claimedBrowserRequest(req)) return false;
    const targetPort = port;
    if (!targetPort) { socket.destroy(); return true; }
    if (isMainRequest(req)) { socket.destroy(); return true; }
    const owner = ownerFor(browserCookie(req.headers.cookie));
    if (deviceAuthorization && !owner) { socket.destroy(); return true; }
    const upstream = connect({ host: '127.0.0.1', port: targetPort });
    activeSockets.add(socket);
    activeSockets.add(upstream);
    const untrack = track(owner, () => { socket.destroy(); upstream.destroy(); });
    const cleanup = (): void => {
      activeSockets.delete(socket);
      activeSockets.delete(upstream);
      untrack();
    };
    upstream.once('connect', () => {
      if (owner && !deviceAuthorization?.isActive(owner)) { socket.destroy(); upstream.destroy(); return; }
      const headers = forwardedHeaders(req.headers, internalToken, appToken, false);
      const lines = [`${req.method || 'GET'} ${req.url} HTTP/${req.httpVersion || '1.1'}`];
      for (const [name, value] of Object.entries(headers)) {
        if (Array.isArray(value)) for (const item of value) lines.push(`${name}: ${item}`);
        else if (value != null) lines.push(`${name}: ${value}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.once('error', () => socket.destroy());
    socket.once('error', () => upstream.destroy());
    upstream.once('close', cleanup);
    socket.once('close', cleanup);
    return true;
  };

  const proxyRequest = ({ req, method, path, body }: BrowserProxyRequest) => new Promise<BrowserProxyResponse | null>((resolve) => {
    const targetPort = port;
    if (!targetPort) return resolve(null);
    const owner = deviceAuthorization ? ownerFor(String(req.headers['x-handmux-browser-device'] || '')) : null;
    if (deviceAuthorization && !owner) return resolve({ status: 401, body: Buffer.from('{"error":"device authorization expired"}') });
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = forwardedHeaders(req.headers, internalToken, appToken, true);
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    } else {
      delete headers['content-length'];
      delete headers['content-type'];
    }
    const upstream = request({ hostname: '127.0.0.1', port: targetPort, method, path, headers }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.once('aborted', () => resolve(null));
      incoming.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      incoming.on('end', () => {
        if (owner && !deviceAuthorization?.isActive(owner)) {
          revokeDevice(owner);
          return resolve({ status: 401, body: Buffer.from('{"error":"device authorization expired"}') });
        }
        resolve({ status: incoming.statusCode || 502, headers: stripForgedCookies(incoming.headers), body: Buffer.concat(chunks) });
      });
    });
    upstream.setTimeout?.(requestTimeoutMs, () => upstream.destroy(new Error('browser worker request timeout')));
    upstream.once('error', () => resolve(null));
    const untrack = track(owner, () => { upstream.destroy(); resolve({ status: 401, body: Buffer.from('{"error":"device authorization expired"}') }); });
    upstream.once('close', untrack);
    req.once('aborted', () => upstream.destroy());
    upstream.end(payload || undefined);
  });

  const coordinator = createBrowserCoordinator({
    proxyRequest,
    getStatus: () => ({ ready: port != null, generation }),
  });
  const apiHandler: typeof coordinator = Object.assign(((req, res, next) => {
    delete req.headers['x-handmux-browser-profile-device'];
    if (deviceAuthorization) {
      const principal: unknown = res.locals.deviceAuth;
      const deviceId = principal && typeof principal === 'object' && 'deviceId' in principal && typeof principal.deviceId === 'string'
        ? principal.deviceId : deviceAuthorization.getDeviceId(req);
      if (!deviceId || !deviceAuthorization.isActive(deviceId)) return res.status(401).json({ error: 'device authorization expired' });
      const appHostname = hostname(req);
      if (appHostname) appHostnames.add(appHostname);
      let browserPartition = '';
      if (deviceId.startsWith('token_')) {
        const installationId = req.get('x-handmux-browser-device');
        if (!installationId || !/^[A-Za-z0-9_-]{32,128}$/.test(installationId)) {
          return res.status(400).json({ error: 'browser device id required' });
        }
        browserPartition = installationId;
      }
      const sessionCookies = (req.headers.cookie || '').split(';').map(cookie => cookie.trim())
        .filter(cookie => cookie && !cookie.startsWith(`${BROWSER_DEVICE_COOKIE}=`)).join('; ');
      const sessionKey = `${deviceId}:${browserPartition}:${sessionCookies}`;
      let capability = deviceBrowsers.get(sessionKey);
      if (!capability) {
        capability = randomBytes(32).toString('base64url');
        deviceBrowsers.set(sessionKey, capability);
        browserDevices.set(capability, deviceId);
      }
      req.headers['x-handmux-browser-device'] = capability;
      req.headers['x-handmux-browser-profile-device'] = deviceId;
    }
    return coordinator(req, res, next);
  }) as RequestHandler, { close: () => coordinator.close() });

  if (previewDomain) start();
  let closePromise: Promise<void> | null = null;
  return {
    apiHandler,
    publicHandler: proxyHttp(false),
    onUpgrade,
    revokeDevice,
    health(): BrowserWorkerHealth {
      if (!previewDomain) return { status: 'disabled', detail: null };
      if (stopping) return { status: 'degraded', detail: 'browser-stopping' };
      return port != null
        ? { status: 'ready', detail: null }
        : { status: 'starting', detail: 'browser-worker-starting' };
    },
    close(): Promise<void> {
      if (!closePromise) {
        stopping = true;
        apiHandler.close();
        if (restartTimer != null) clearTimer(restartTimer);
        restartTimer = null;
        clearReadyTimer();
        clearStableTimer();
        for (const socket of activeSockets) socket.destroy();
        activeSockets.clear();
        const current = child;
        if (!current) closePromise = Promise.resolve();
        else closePromise = new Promise<void>((resolve) => {
          let finished = false;
          let forceTimer: TimerHandle | null = setTimer(() => {
            forceTimer = null;
            current.kill('SIGKILL');
          }, stopTimeoutMs);
          const finish = (): void => {
            if (finished) return;
            finished = true;
            if (forceTimer != null) clearTimer(forceTimer);
            resolve();
          };
          current.once('error', finish);
          current.once('exit', finish);
          current.once('close', finish);
          try { current.kill('SIGTERM'); } catch { finish(); }
        });
      }
      return closePromise;
    },
  };
}
