import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import express from 'express';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { createApiRouter } from '../src/httpApi.js';
import { defaultDocs } from '../src/docs.js';
import { createTerminalBackends } from '../src/terminalBackends.js';
import * as backendsModule from '../src/terminalBackends.js';
import * as backendProtocol from '../src/terminalBackendProtocol.js';
import { createRexTerminal } from '../src/rexTerminal.js';
import { resolveRexSocket } from '../src/terminalBackendConfig.js';
import { createTerminalStream } from '../src/terminalStream.js';
import { DeviceAuthService, sessionCookieName } from '../src/deviceAuth/service.js';
import { migrateProjectDatabase } from '../src/projectTask/migrations.js';
import * as tmux from '../src/tmux/commands.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const session = 'session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
const window = 'window:975efde3-0fa4-45df-bea1-364dc6d4b0e0';
const block = 'block:86db1c30-93fe-4b31-8fdd-4c562ffd2212';
const filesBlock = 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fbd';
const remoteBlock = 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
const filesWindow = 'window:975efde3-0fa4-45df-bea1-364dc6d4b0e1';
const lastWindow = 'window:975efde3-0fa4-45df-bea1-364dc6d4b0e2';
const shellCreator = 'com.superlogical.terminal';
const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const leaf = (block_id: string, geometry: [number, number, number, number]) => ({ block_id, rect: geometry });
const shell = (id: string, hostId = host): {
  block_id: string; label: string; creator_name: string; host_id: string; owner?: string | null;
} => ({ block_id: id, label: 'Rex shell', creator_name: shellCreator, host_id: hostId });
const files: ReturnType<typeof shell> = {
  block_id: filesBlock, label: 'Files', creator_name: 'com.superlogical.fs', host_id: 'f891593f-35e0-40ec-ad62-b43108849a66',
};
const horizontalSplit = 'split:0cb0234e-28b5-4db3-90c8-87209d4e8760';
const verticalSplit = 'split:0cb0234e-28b5-4db3-90c8-87209d4e8761';
const mixedWindows = (width = .6, height = .5) => [
  { window_id: window, label: 'shell', focused_block_id: block, layers: [{ blocks: [shell(block), files, shell(remoteBlock, 'another-host')],
    kind: 'tiled', layout: { rect: [0, 0, 1, 1], split: {
      split_id: horizontalSplit, direction: 'horizontal', ratio: width, before: leaf(block, [0, 0, width, 1]), after: {
        rect: [width, 0, 1 - width, 1], split: { split_id: verticalSplit, direction: 'vertical', ratio: height,
          before: leaf(filesBlock, [width, 0, 1 - width, height]), after: leaf(remoteBlock, [width, height, 1 - width, 1 - height]),
        },
      },
    } },
  }] },
  { window_id: filesWindow, label: 'Files only', focused_block_id: filesBlock,
    layers: [{ kind: 'tiled', blocks: [files], layout: leaf(filesBlock, [0, 0, 1, 1]) }] },
  { window_id: lastWindow, label: 'Third', layers: [] },
];
const createdSession = 'session:7f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
const createdWindow = 'window:775efde3-0fa4-45df-bea1-364dc6d4b0e0';
const createdBlock = 'block:76db1c30-93fe-4b31-8fdd-4c562ffd2212';
const instance = '8067a73d-cbef-4c94-9a9b-3dddd03103cc';
const host = 'f891593f-35e0-40ec-ad62-b43108849a66';
const tmuxWrites = vi.fn(async () => {});
const tmuxSession = { id: '$1', name: 'shared' };
const tmuxWindow = { id: '@1', name: 'tmux window', width: 80, height: 24, panes: 1, active: true, activePaneId: '%1' };
const tmuxPane = { id: '%1', index: 0, active: true, width: 80, height: 24, command: 'sh', cwd: '/tmp', left: 0, top: 0 };
const binding = `rex:${session}`;
const auth = { Authorization: 'Bearer good' };
const dataProtocol = 'rex.data.terminal.v1';
const ticket = Buffer.alloc(16, 0xda);
const startupTicket = Buffer.alloc(16, 0xdb);
const nonce = 0xb7635ca374529285n;
const chunk = (tag: number, payload: Buffer = Buffer.alloc(0)) => {
  const header = Buffer.alloc(10);
  header.writeUInt16LE(tag);
  header.writeUInt32LE(payload.length, 2);
  return Buffer.concat([header, payload]);
};
const seed = Buffer.concat([
  Buffer.from('GHOSTSNP\x01\x00'), chunk(1, Buffer.alloc(80, 0xa5)), chunk(6), Buffer.from('\x1b_RexSize\x1b\\'),
]);
function startupSnapshot(backgroundSet: boolean): Buffer {
  // Ghostty v1 TERMINAL record: bytes 63–70 hold the default and override background.
  const terminal = Buffer.alloc(103);
  terminal[63] = Number(backgroundSet);
  return Buffer.concat([Buffer.from('GHOSTSNP\x01\x00'), chunk(1, terminal), chunk(6)]);
}
const increment = Buffer.from([0, 255, 0x1b, 0x59]);
const childPid = 710001;
const foregroundPid = 710002;
const callerPid = 710003;
const shellPid = 710004;
const processFixture = () => ({
  child: { pid: childPid, user_id: process.getuid!(), path: '/bin/zsh', name: 'zsh' },
  foreground: { pid: foregroundPid, user_id: process.getuid!(), path: '/opt/bin/codex', name: 'codex' },
  last_exit: null,
});
const localProcessFixture = (tty = 'ttys077', tmuxTty = '', parent = childPid, login = false) => async (command: string, args: string[]) => {
  const uid = process.getuid!();
  if (command === 'tmux') return tmuxTty
    ? (args.includes('-S') ? `%1\t/dev/${tmuxTty}\n` : `/tmp/tmux-fixture\t%1\t/dev/${tmuxTty}\n`) : '';
  if (command === 'lsof') {
    if (login && args[2] === String(childPid)) return '';
    return `n${[String(childPid), String(shellPid)].includes(args[2]!) ? '/bin/zsh' : '/opt/bin/codex'}\n`;
  }
  if (args.includes('lstart=')) return 'Wed Dec  9 04:00:00 2026\n';
  if (args.includes('comm=')) return login ? '/usr/bin/login\n' : '';
  const caller = `${uid} ${callerPid} ${foregroundPid} S+ 00:01 ${tty} /usr/local/bin/node handmux`;
  const shell = `${uid} ${shellPid} ${childPid} Ss 00:04 ttys077 /bin/zsh`;
  const child = `${login ? 0 : uid} ${childPid} 1 Ss 00:05 ttys077 ${login ? '/usr/bin/login' : '/bin/zsh'}`;
  const foreground = `${uid} ${foregroundPid} ${parent} S+ 00:03 ttys077 /opt/bin/codex`;
  const records = [child, shell, foreground, caller];
  if (args[0] === '-p' && args[1]?.includes(',')) return '';
  if (args[0] === '-p' && args.includes('tty=')) return records.find(row => args[1] === row.split(' ')[1])?.split(' ')[5] ?? '';
  if (args[0] === '-p') return records.filter(row => args[1]?.split(',').includes(row.split(' ')[1]!)).join('\n');
  if (args[0] === '-t') return records.filter(row => args[1]?.split(',').includes(row.split(' ')[5]!)).join('\n');
  return '';
};

function app(socket?: Parameters<typeof createTerminalBackends>[1], inspect?: RequestHandler, resolveCwd = defaultDocs.resolveCwd) {
  const api = express();
  if (inspect) api.use(express.json(), inspect);
  const commands = {
    ...tmux, listSessions: async () => [tmuxSession], listWindows: async () => [tmuxWindow],
    listAllPanes: async () => [{ ...tmuxPane, tty: '/dev/pts/1', windowId: tmuxWindow.id }],
    exitCopyModeIfActive: async () => {}, sendKey: tmuxWrites, newSession: async () => ({ id: '$9' }),
  };
  api.use('/api', createApiRouter({ token: 'good', commands, docs: { ...defaultDocs, resolveCwd }, terminalBackends: createTerminalBackends(commands, socket) }));
  return request(api);
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function startRex({ inspect, writeGate, modes, attachError, invalidWelcome, beforeView, mouseMode = 1000, sgrMouse = true, runtimeDirectory, beforeDataConnect,
  empty = false, createGate, writeError, badCreateResult, resolveCwd, management = false, renameGate, closeSiblingDuringDelete = false, welcomeRevision = 31, stallRoster = false, malformedRoster = false, terminalProcess,
  startupSeed, startupOwner = null, terminalSize, terminalResize, listClients,
}: {
  inspect?: RequestHandler; writeGate?: Promise<void>; modes?: () => Promise<void>; attachError?: boolean; invalidWelcome?: boolean;
  beforeView?: () => Promise<void>;
  mouseMode?: number; sgrMouse?: boolean; runtimeDirectory?: string;
  beforeDataConnect?: () => void;
  empty?: boolean; createGate?: Promise<void>; writeError?: boolean; badCreateResult?: boolean;
  resolveCwd?: typeof defaultDocs.resolveCwd; management?: boolean;
  renameGate?: Promise<void>; closeSiblingDuringDelete?: boolean;
  welcomeRevision?: number; stallRoster?: boolean; malformedRoster?: boolean;
  terminalProcess?: () => unknown;
  startupSeed?: () => Buffer | undefined;
  startupOwner?: string | null;
  terminalResize?: (blockId: string, size: { columns: number; rows: number }) => void;
  terminalSize?: (blockId: string) => Record<string, unknown> | Promise<Record<string, unknown>>;
  listClients?: (filter: Record<string, unknown>) => unknown;
} = {}) {
  const directory = runtimeDirectory ?? mkdtempSync('/tmp/hm-rex-');
  const path = join(directory, runtimeDirectory ? 'server.sock' : 'rex server.sock');
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  const dataSockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const channel = req.url === '/api/control' ? sockets : req.url === '/api/data' ? dataSockets : null;
    if (!channel) { socket.destroy(); return; }
    channel.handleUpgrade(req, socket, head, ws => channel.emit('connection', ws));
  });
  const nativeData: WebSocket[] = [];
  dataSockets.on('connection', socket => {
    nativeData.push(socket);
    expect(socket.protocol).toBe(dataProtocol);
    socket.once('message', (hello, binary) => {
      expect(binary).toBe(true);
      const startup = Buffer.isBuffer(hello) && hello.subarray(1).equals(startupTicket);
      expect(hello).toEqual(Buffer.concat([Buffer.from([1]), startup ? startupTicket : ticket]));
      const welcome = Buffer.alloc(32);
      welcome[0] = invalidWelcome ? 0x82 : 0x81;
      welcome.writeBigUInt64LE(nonce, 24);
      socket.send(welcome);
      if (startup) {
        const snapshot = startupSeed?.();
        if (snapshot) socket.send(snapshot);
        return;
      }
      // Split both the container header and the chunk header across native messages.
      for (const part of [seed.subarray(0, 3), seed.subarray(3, 14), seed.subarray(14, 99), seed.subarray(99)]) socket.send(part);
      socket.send(increment);
    });
  });
  const writes: Array<{ session_id: string; block_id: string; args: { data: string } }> = [];
  const startupCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const creates: Array<Record<string, unknown>> = [];
  const operations: Array<{ method: string; payload: Record<string, unknown> }> = [];
  let managedWindows = mixedWindows();
  let sharedName: string | undefined = 'shared';
  let createdName: string | undefined;
  let epoch = instance;
  let activeBlock = block;
  let activeWindow = window;
  let movedToOtherSession = false;
  let rosterMalformed = malformedRoster;
  let revision = 0;
  let controlConnections = 0;
  const controlMethods: string[] = [];
  const announceView = () => {
    revision += 1;
    const event = { type: 'event', seq: revision, payload: { type: 'session_event', payload: {
      session_id: session, event: { type: 'session_view_changed', payload: { revision } },
    } } };
    for (const socket of sockets.clients) if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  sockets.on('connection', (socket) => {
    controlConnections++;
    let attached = false;
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'hello') {
        expect(message.api_revision).toBe(31);
        expect(socket.protocol).toBe('rex.control.v1');
        socket.send(JSON.stringify({ type: 'welcome', api_revision: welcomeRevision }));
        return;
      }
      const { method, id, payload } = message;
      controlMethods.push(method);
      const reply = (value: unknown) => socket.send(JSON.stringify({ type: 'response', id, payload: value }));
      switch (method) {
        case 'server.status': return reply({ instance_id: epoch, host_id: host });
        case 'session.list': {
          if (stallRoster) return;
          if (rosterMalformed) return reply({ sessions: 'broken' });
          const sessions = [
            ...(empty || sharedName === undefined ? [] : [{ session_id: session, label: sharedName }]),
            ...(createdName ? [{ session_id: createdSession, label: createdName }] : []),
          ];
          return reply({ sessions: sessions.length ? sessions : null });
        }
        case 'session.create':
          creates.push(payload);
          void (createGate ?? Promise.resolve()).then(() => {
            createdName = payload.label;
            if (socket.readyState === WebSocket.OPEN) reply({ session_id: createdSession, initial_windows: [
              { window_id: createdWindow, block_ids: [badCreateResult ? 'malformed' : createdBlock], revision: 1 },
            ] });
          });
          return;
        case 'data.connect':
          expect(attached).toBe(true);
          expect(payload).toMatchObject({ data_ref_id: 'terminal', subprotocol: dataProtocol });
          beforeDataConnect?.();
          if (payload.block_id === createdBlock) return reply({ ticket: startupTicket.toString('base64url') });
          expect(payload).toEqual({ session_id: session, block_id: block, data_ref_id: 'terminal', subprotocol: dataProtocol });
          return reply({ ticket: ticket.toString('base64url') });
        case 'client.list':
          if (listClients) {
            const clients = listClients(payload);
            if (clients !== undefined) return reply({ clients });
            return;
          }
          expect(payload).toEqual({ session_id: expect.stringMatching(/^session:/), kinds: ['app'] });
          return reply({ clients: startupSeed ? [{ client_id: 'client:desktop', info: { kind: 'app' } }] : null });
        case 'session.view':
        case 'session.attach': {
          const created = payload.session_id === createdSession && createdName;
          const targetSession = created ? createdSession : session;
          expect(payload).toEqual({ session_id: targetSession });
          if (attachError && method === 'session.attach') {
            socket.send(JSON.stringify({ type: 'response', id, error: { code: 'internal' } }));
            return;
          }
          if (movedToOtherSession && !created) {
            socket.send(JSON.stringify({ type: 'response', id, error: { code: 'session_not_found' } }));
            return;
          }
          attached = true;
          if (management) {
            const view = { session_id: targetSession, active_window_id: window, windows: managedWindows };
            return reply(method === 'session.view' ? view : { client_id: 'client:fixture', view });
          }
          const view = { session_id: targetSession, windows: [{ window_id: created ? createdWindow : activeWindow, label: 'shell', layers: [{ blocks: [
            { block_id: created && !movedToOtherSession ? createdBlock : activeBlock, label: 'Rex shell', creator_name: 'com.superlogical.terminal', host_id: host },
          ] }] }] };
          if (method === 'session.view' && beforeView) {
            void beforeView().then(() => { if (socket.readyState === WebSocket.OPEN) reply(view); });
            return;
          }
          return reply(method === 'session.view' ? view : { client_id: 'client:fixture', view });
        }
        case 'session.set_label':
        case 'session.destroy':
        case 'session.set_window_label':
        case 'session.new_window':
        case 'session.transfer_window':
        case 'session.move_window':
        case 'session.close_window':
        case 'session.new_split':
        case 'session.resize_pane':
        case 'block.close':
          expect(attached).toBe(true);
          operations.push({ method, payload });
          if (method === 'session.set_label') {
            void (renameGate ?? Promise.resolve()).then(() => {
              sharedName = payload.label;
              if (socket.readyState === WebSocket.OPEN) reply({ revision: 1 });
            });
            return;
          }
          if (method === 'session.destroy') { sharedName = undefined; managedWindows = []; }
          if (method === 'session.close_window') managedWindows = managedWindows.filter(row => row.window_id !== payload.window_id);
          if (method === 'session.resize_pane') {
            const layout = managedWindows[0]?.layers[0]?.layout;
            const split = layout && 'split' in layout ? layout.split : undefined;
            const nested = split?.after.split;
            if (!split || !nested) throw new Error('expected split fixture');
            const blocks = managedWindows[0]!.layers[0]!.blocks;
            const outer = payload.before_block_id === block;
            const nextWindows = outer ? mixedWindows(payload.ratio, nested.ratio) : mixedWindows(split.ratio, payload.ratio);
            const nextLayer = nextWindows[0]!.layers[0]!;
            if ('split' in nextLayer.layout && nextLayer.layout.split) nextLayer.layout.split.after.split.direction = nested.direction;
            nextLayer.blocks = blocks;
            managedWindows = nextWindows;
          }
          if (method === 'session.new_window') {
            managedWindows.push({ window_id: createdWindow, label: payload.window_label ?? 'Window 4',
              focused_block_id: createdBlock, layers: [{ kind: 'tiled', blocks: [shell(createdBlock)], layout: leaf(createdBlock, [0, 0, 1, 1]) }] });
            return reply({ window_id: createdWindow, block_ids: [createdBlock], revision: 1 });
          }
          if (method === 'block.close' && closeSiblingDuringDelete) {
            managedWindows = [{ window_id: window, label: 'shell', focused_block_id: block,
              layers: [{ kind: 'tiled', blocks: [shell(block)], layout: leaf(block, [0, 0, 1, 1]) }] }];
            return socket.send(JSON.stringify({ type: 'response', id, error: { code: 'bad_request' } }));
          }
          if (method === 'session.new_split') return reply({ anchor_id: block, block_ids: [createdBlock], revision: 2 });
          return reply({});
        case 'com.superlogical.terminal.size':
          expect(attached).toBe(true);
          if (terminalSize) {
            void Promise.resolve(terminalSize(payload.block_id)).then(size => {
              if (socket.readyState === WebSocket.OPEN) reply(size);
            });
            return;
          }
          return reply({ columns: 80, rows: 24, owner: payload.block_id === createdBlock ? startupOwner : null });
        case 'com.superlogical.terminal.resize':
          expect(attached).toBe(true);
          operations.push({ method, payload });
          terminalResize?.(payload.block_id, payload.args);
          return reply({});
        case 'com.superlogical.terminal.set_theme':
          expect(attached).toBe(true);
          startupCalls.push({ method, payload });
          return reply({});
        case 'com.superlogical.terminal.modes':
          expect(attached).toBe(true);
          void (modes?.() ?? Promise.resolve()).then(() => reply({ screen: 'alternate', modes: [{ name: 'cursor_visible', number: 25, set: false }, { name: 'bracketed_paste', number: 2004, set: true }, { name: 'mouse', number: mouseMode, set: true }, { name: 'sgr_mouse', number: 1006, set: sgrMouse }] }));
          return;
        case 'com.superlogical.terminal.process': {
          void Promise.resolve(terminalProcess?.() ?? { foreground: { cwd: '/rex/fixture' } })
            .then(process => { if (socket.readyState === WebSocket.OPEN) reply(process); });
          return;
        }
        case 'com.superlogical.terminal.format':
          expect(attached).toBe(true);
          expect(payload.block_id).toBe(block);
          return reply({ content: '\r\n\x1b[2C\x1b[42mALT_HM\x1b[0m\r\n\x1b[4;7H' });
        case 'com.superlogical.terminal.write':
          expect(attached).toBe(true);
          if (payload.block_id === createdBlock) startupCalls.push({ method, payload });
          writes.push(payload);
          if (writeError) return socket.send(JSON.stringify({ type: 'response', id, error: { code: 'internal' } }));
          if (writeGate && writes.length === 1) {
            void writeGate.then(() => reply({ bytes_written: Buffer.byteLength(payload.args.data) }));
            return;
          }
          return reply({ bytes_written: Buffer.byteLength(payload.args.data) });
        default: throw new Error(`unexpected Rex method ${method}`);
      }
    });
  });
  const listening = once(server, 'listening');
  server.listen(path);
  await listening;
  cleanups.push(async () => {
    for (const channel of [sockets, dataSockets]) {
      for (const socket of channel.clients) socket.terminate();
      channel.close();
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (!runtimeDirectory) rmSync(directory, { recursive: true, force: true });
  });
  return {
    api: app(path, inspect, resolveCwd), path, controlMethods, nativeData, operations, setWindows: (windows: ReturnType<typeof mixedWindows>) => { managedWindows = windows; }, controlClients: sockets.clients, controlConnections: () => controlConnections, writes, creates, announceView, startupCalls,
    movePane: () => { activeWindow = 'window:ab39f690-43db-4cbe-a0a4-f8a7472b6fba'; announceView(); },
    movePaneToOtherSession: () => { movedToOtherSession = true; sharedName = undefined; createdName = 'moved'; },
    replacePane: () => { activeBlock = 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fba'; announceView(); },
    breakRoster: () => { rosterMalformed = true; },
    restart: () => { epoch = 'different-server-instance'; },
  };
}

async function startBrowserStream(socket: string, deviceAuth?: Parameters<typeof createTerminalStream>[0]['deviceAuth']) {
  const server = createServer();
  const paneSession = vi.fn(async () => { throw new Error('unexpected tmux dispatch'); });
  const stream = createTerminalStream({
    token: 'good', commands: { paneSession }, terminalBackends: createTerminalBackends(tmux, socket),
    ...(deviceAuth ? { deviceAuth } : {}),
  });
  server.on('upgrade', (req, client, head) => { if (!stream.onUpgrade(req, client, head)) client.destroy(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing browser WebSocket listener');
  cleanups.unshift(async () => { stream.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return { url: `ws://127.0.0.1:${address.port}/api/terminal-stream`, paneSession };
}

async function connectBrowser(url: string, options?: WebSocket.ClientOptions) {
  const browser = new WebSocket(url, options);
  const received: Array<string | Buffer> = [];
  browser.on('message', (message, binary) => received.push(binary ? message as Buffer : message.toString()));
  await once(browser, 'open');
  return { browser, received };
}

const subscribe = (browser: WebSocket, pane: string, token = 'good') => browser.send(JSON.stringify({ type: 'subscribe', pane, token }));
const sequence = [JSON.stringify({ type: 'rex-seed', nonce: String(nonce) }), seed, increment];

async function discover(api: ReturnType<typeof app>) {
  const { body: sessions } = await api.get('/api/sessions').set(auth).expect(200);
  expect(sessions).toContainEqual(tmuxSession);
  const rex = sessions.find((row: { backend?: string }) => row.backend === 'rex');
  expect(rex).toMatchObject({ name: 'shared', binding, capabilities: { snapshot: true, live: true, input: true, cwd: true, manage: true } });
  const { body: windows } = await api.get('/api/windows').query({ session: rex.id }).set(auth).expect(200);
  expect(windows).toHaveLength(1);
  expect(windows[0]).toMatchObject({ name: 'shell', panes: 1 });
  const { body: panes } = await api.get('/api/panes').query({ window: windows[0].id }).set(auth).expect(200);
  expect(panes).toHaveLength(1);
  expect(panes[0]).not.toHaveProperty('agent');
  return { rex, pane: panes[0].id };
}

describe('shared terminal routes', () => {
  it.skipIf(process.platform !== 'darwin')('verifies the macOS Rex login child and its same-account background shell', async () => {
    const { verifyRexAgentPane } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex({ terminalProcess: () => ({ ...processFixture(),
      child: { pid: childPid, user_id: 0, name: 'login', path: '/usr/bin/login' },
    }) });
    const id = backendsModule.rexPaneId({ instance, session, window, block });
    const evidence = await verifyRexAgentPane(fixture.path, id, undefined, localProcessFixture('ttys077', '', shellPid, true));
    expect(evidence?.child).toMatchObject({ pid: childPid, tty: '/dev/ttys077', executable: '/usr/bin/login' });
    await expect(evidence?.inspectProcess(shellPid)).resolves.toMatchObject({ pid: shellPid, ppid: childPid, executable: '/bin/zsh' });
    await expect(evidence?.inspectProcess(childPid)).resolves.toBeNull();
  });
  it('accepts locally verified Rex panes alongside same-label tmux, preserving only trusted identities on disconnect', async () => {
    const { createRexAgentPaneSource, verifyRexAgentPane } = await import('../src/agent-runtime/rexPaneSource.js');
    let processState: unknown = processFixture();
    const fixture = await startRex({ management: true, terminalProcess: () => processState });
    const legacy = { paneId: '%1', sessionName: 'shared', currentCommand: 'codex', windowId: '@1', windowName: 'Tmux' };
    let socket: string | undefined = fixture.path;
    const source = createRexAgentPaneSource({ tmux: { list: async () => [legacy], subscribe: () => () => {} },
      socket: () => socket, run: localProcessFixture(), agentIds: ['codex'] });
    const target = { instance, session, window, block };
    const id = backendsModule.rexPaneId(target);
    const panes = await source.list();
    expect(panes).toEqual([legacy, expect.objectContaining({ paneId: id, sessionName: binding,
      sessionLabel: 'shared', currentCommand: 'codex', tty: '/dev/ttys077', foregroundPid, agentIds: ['codex'] })]);
    socket = undefined;
    await expect(source.list()).resolves.toEqual([legacy, { ...panes[1], availability: 'unknown' }]);
    socket = fixture.path;
    processState = { ...processFixture(), foreground: null };
    await expect(verifyRexAgentPane(socket, id, undefined, localProcessFixture())).resolves.toBeNull();
    await expect(source.list()).resolves.toEqual([legacy, { ...panes[1], availability: 'unknown' }]);
    processState = processFixture();
    await expect(verifyRexAgentPane(socket, id, undefined, localProcessFixture('ttys077', '', 1))).resolves.toBeNull();
    fixture.restart();
    const nextId = backendsModule.rexPaneId({ ...target, instance: 'different-server-instance' });
    await expect(source.list()).resolves.toEqual([legacy, expect.objectContaining({ paneId: nextId, foregroundPid })]);
  });

  it('distinguishes absent Rex from incomplete rosters, including a failed first session', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex({ management: true, terminalProcess: processFixture });
    const failed = await startRex({ attachError: true });
    let socket = fixture.path + '.missing';
    const source = createRexAgentPaneSource({ socket: () => socket, run: localProcessFixture(), pollMs: 60_000,
      tmux: { list: async () => [], subscribe: () => () => {} } });
    await expect(source.requireRexMembership('fresh')).resolves.toEqual([]);
    socket = failed.path;
    await expect(source.requireRexMembership('fresh')).rejects.toThrow('Incomplete terminal membership');
    socket = fixture.path;
    const stop = source.subscribe(vi.fn());
    try {
      expect(await source.requireRexMembership('roster')).toHaveLength(1);
      fixture.breakRoster();
      expect(await source.requireRexMembership('roster')).toHaveLength(1);
      await expect(source.requireRexMembership('fresh')).rejects.toThrow('Incomplete terminal membership');
      expect(await source.listRexPanes()).toMatchObject([{ availability: 'unknown' }]);
      socket += '.missing';
      await expect(source.requireRexMembership('fresh')).rejects.toThrow('Incomplete terminal membership');
    } finally { stop(); }
  });

  it('shares one control connection per Rex session and reuses subscribed rosters only for presentation', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const report = vi.fn(processFixture);
    const fixture = await startRex({ management: true, terminalProcess: report });
    const windows = mixedWindows();
    windows[0]!.layers[0]!.blocks.push(shell(createdBlock));
    fixture.setWindows(windows);
    const list = vi.fn(async () => []);
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(), pollMs: 60_000,
      tmux: { list, subscribe: () => () => {} } });
    const stop = source.subscribe(vi.fn());
    try {
      const first = await source.list('roster');
      expect(first).toHaveLength(2);
      await expect(source.list('roster')).resolves.toEqual(first);
      expect(report).toHaveBeenCalledTimes(2);
      expect(fixture.controlConnections()).toBe(2);
      list.mockClear();
      await expect(source.listRexPanes()).resolves.toEqual(first);
      expect(list).not.toHaveBeenCalled();
      expect(fixture.controlConnections()).toBe(4);
      fixture.restart();
      expect((await source.list())[0]!.paneId).not.toBe(first[0]!.paneId);
      expect(fixture.controlConnections()).toBe(6);
    } finally { stop(); }
    await source.list('roster');
    expect(fixture.controlConnections()).toBe(8);
  });

  it('uses the focused pane name for all inbox rows without another process read', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const process = vi.fn(processFixture);
    const fixture = await startRex({ management: true, terminalProcess: process });
    const windows = mixedWindows();
    const first = windows[0]!;
    first.label = 'Window ' + window.slice(-8);
    first.layers[0]!.blocks.push(shell(createdBlock));
    first.focused_block_id = createdBlock;
    fixture.setWindows(windows);
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(),
      tmux: { list: async () => [], subscribe: () => () => {} } });
    const focused = processFixture();
    focused.foreground.name = 'node';
    process.mockReturnValueOnce(processFixture()).mockReturnValueOnce(focused);
    expect((await source.list()).map(p => p.windowAutoName)).toEqual(['node', 'node']);
    expect(process).toHaveBeenCalledTimes(2);
    first.focused_block_id = block;
    fixture.setWindows(windows);
    expect((await source.list()).map(p => p.windowAutoName)).toEqual(['codex', 'codex']);
    first.label = '研发';
    fixture.setWindows(windows);
    expect((await source.list()).map(p => p.windowName)).toEqual(['研发', '研发']);
  });

  it('discards process evidence for a pane moved during discovery and keeps its sibling', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex({ management: true, terminalProcess: () => {
      fixture.setWindows(mixedWindows());
      return processFixture();
    } });
    const windows = mixedWindows();
    windows[0]!.layers[0]!.blocks.unshift(shell(createdBlock));
    fixture.setWindows(windows);
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(),
      tmux: { list: async () => [], subscribe: () => () => {} } });
    await expect(source.list()).resolves.toEqual([
      expect.objectContaining({ availability: 'unknown' }), expect.objectContaining({ foregroundPid }),
    ]);
  });

  it('reaches healthy siblings after four stalled panes with one Rex session connection and one process RPC per pane', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const report = vi.fn<() => unknown>(processFixture);
    let replyLate!: () => void;
    report.mockReturnValueOnce(new Promise(resolve => { replyLate = () => resolve({}); }));
    for (let i = 1; i < 4; i++) report.mockReturnValueOnce(new Promise(() => {}));
    report.mockImplementationOnce(() => {
      // Deliver the expired first reply before the fifth, healthy reply on the same socket.
      replyLate();
      return processFixture();
    });
    const fixture = await startRex({ management: true, terminalProcess: report });
    const windows = mixedWindows();
    for (let i = 1; i < 20; i++) {
      windows[0]!.layers[0]!.blocks.push(shell(createdBlock.slice(0, -2) + String(i).padStart(2, '0')));
    }
    fixture.setWindows(windows);
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(),
      tmux: { list: async () => [], subscribe: () => () => {} } });
    const panes = await source.list();
    expect(panes.map(pane => pane.foregroundPid)).toEqual([...Array(4).fill(undefined), ...Array(16).fill(foregroundPid)]);
    expect(fixture.controlConnections()).toBe(2);
    expect(fixture.controlMethods).toEqual([
      'server.status', 'session.list', 'server.status', 'session.attach',
      ...Array(20).fill('com.superlogical.terminal.process'), 'session.view',
    ]);
  });

  it('lists Rex when tmux has no sessions without treating tmux errors as proof of deletion', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex({ management: true, terminalProcess: processFixture });
    const list = vi.fn().mockRejectedValue(new Error('error connecting to /tmp/tmux/default (No such file or directory)\n'));
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(),
      tmux: { list, subscribe: () => () => {} } });
    const rex = expect.objectContaining({ currentCommand: 'codex', foregroundPid });
    await expect(source.list()).resolves.toEqual([rex]);
    await expect(source.isPaneMissing?.('%1')).resolves.toBe(false);
    const legacy = { paneId: '%1', sessionName: 'shared', currentCommand: 'codex', windowId: '@1', windowName: 'Tmux' };
    list.mockResolvedValueOnce([legacy]);
    await expect(source.list()).resolves.toEqual([legacy, rex]);
    for (const message of ['no sessions', 'no server running on /tmp/tmux/default']) {
      list.mockRejectedValueOnce(new Error(message));
      await expect(source.list()).resolves.toEqual([{ ...legacy, availability: 'unknown' }, rex]);
    }
    list.mockRejectedValueOnce(new Error('error connecting to /tmp/tmux/default (Permission denied)'));
    await expect(source.list()).rejects.toThrow('Permission denied');
  });

  it('uses only the tmux subscription when disabled and preserves scheduled Rex panes', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const stop = vi.fn();
    const source = createRexAgentPaneSource({ socket: undefined,
      tmux: { list: async () => [], subscribe: () => stop } });
    expect(source.subscribe(vi.fn())).toBe(stop);
    await expect(source.isPaneMissing?.(backendsModule.rexPaneId({ instance, session, window, block }))).resolves.toBe(false);
  });

  it('publishes the complete roster but marks only the backend that finished a poll', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex({ management: true, terminalProcess: processFixture });
    const tmux = { paneId: '%1', sessionName: 'main', windowId: '@1', windowName: 'main', currentCommand: 'codex' };
    const source = createRexAgentPaneSource({ socket: () => fixture.path, run: localProcessFixture(), pollMs: 40,
      tmux: { list: async () => [tmux], subscribe: listener => { listener([tmux]); return () => {}; } } });
    const listener = vi.fn();
    const stop = source.subscribe(listener);
    try {
      expect(listener).toHaveBeenCalledWith([tmux], 'tmux');
      await vi.waitFor(() => expect(listener.mock.calls.length).toBeGreaterThanOrEqual(3));
      for (const call of listener.mock.calls.slice(1)) {
        expect(call).toEqual([[tmux, expect.objectContaining({ foregroundPid })], 'rex']);
      }
    } finally { stop(); }
  });

  it('publishes one Rex removal when only a direct list saw the pane between empty polls', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const active = await startRex({ management: true, terminalProcess: processFixture });
    const empty = await startRex({ empty: true });
    let socket = active.path;
    const source = createRexAgentPaneSource({ socket: () => socket, run: localProcessFixture(),
      tmux: { list: async () => [], subscribe: () => () => {} } });
    const listener = vi.fn();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stop = source.subscribe(listener);
    try {
      await source.requireRexMembership('roster');
      socket = empty.path;
      vi.advanceTimersByTime(1_000);
      await source.requireRexMembership('roster');
      expect(listener).toHaveBeenLastCalledWith([], 'rex');
      listener.mockClear();

      socket = active.path;
      expect(await source.list()).toHaveLength(1);
      socket = empty.path;
      vi.advanceTimersByTime(2_000); // overlapping ticks share the same pending read
      await source.requireRexMembership('roster');
      vi.advanceTimersByTime(1_000);
      await source.requireRexMembership('roster');
      expect(listener.mock.calls).toEqual([[[], 'rex']]);
    } finally { stop(); vi.useRealTimers(); }
  });

  it('does not republish tmux snapshots while Rex is unavailable', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const socket = vi.fn(() => '/tmp/handmux-rex-missing/server.sock');
    const source = createRexAgentPaneSource({ socket, pollMs: 20,
      tmux: { list: async () => [], subscribe: listener => { listener([]); return () => {}; } } });
    const listener = vi.fn();
    const stop = source.subscribe(listener);
    try {
      await vi.waitFor(() => expect(socket.mock.calls.length).toBeGreaterThan(2));
      expect(listener).toHaveBeenCalledTimes(1);
    } finally { stop(); }
  });

  it('does not report authoritative pane deletion during a source outage', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex();
    let socket: string | undefined = fixture.path;
    const source = createRexAgentPaneSource({ socket: () => socket,
      tmux: { list: async () => { throw new Error('tmux unavailable'); }, subscribe: () => () => {} } });
    const pane = backendsModule.rexPaneId({ instance, session, window, block });
    await expect(source.list()).rejects.toThrow('tmux unavailable');
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
    socket = undefined;
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
    socket = fixture.path;
    fixture.movePane();
    fixture.breakRoster();
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
  });

  it('retains missing Rex scheduled pane addresses until the server instance changes', async () => {
    const { createRexAgentPaneSource } = await import('../src/agent-runtime/rexPaneSource.js');
    const fixture = await startRex();
    const source = createRexAgentPaneSource({ socket: () => fixture.path,
      tmux: { list: async () => [], subscribe: () => () => {} } });
    const pane = backendsModule.rexPaneId({ instance, session, window, block });
    fixture.movePane();
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
    fixture.movePaneToOtherSession();
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
    fixture.replacePane();
    await expect(source.isPaneMissing?.(pane)).resolves.toBe(false);
    const replacement = backendsModule.rexPaneId({ instance, session: createdSession, window: createdWindow,
      block: 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fba' });
    await expect(source.isPaneMissing?.(replacement)).resolves.toBe(false);
    fixture.restart();
    await expect(source.isPaneMissing?.(replacement)).resolves.toBe(true);
  });

  it('binds a CLI launch to a Rex pane only on its verified local TTY and leaves a nested tmux alone', async () => {
    const { resolveRexLaunchPane, resolveTmuxLaunchPane } = await import('../src/agent-runtime/rexPaneSource.js');
    const runtimeDirectory = mkdtempSync('/tmp/hm-rex-launch-');
    cleanups.push(async () => rmSync(runtimeDirectory, { recursive: true, force: true }));
    const fixture = await startRex({ runtimeDirectory, terminalProcess: processFixture });
    const env = { REX_RUNTIME_DIR: runtimeDirectory, REX_BLOCK: block, TMUX_PANE: '%1', TMUX: '/tmp/tmux-fixture,123,0' };
    const context = { env, home: runtimeDirectory, pid: callerPid };
    expect(await resolveRexLaunchPane(context, localProcessFixture())).toBeNull();
    expect(fixture.controlConnections()).toBe(0);
    const configDir = join(runtimeDirectory, '.handmux');
    mkdirSync(configDir, { mode: 0o700 });
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ terminalBackends: { tmux: true, rex: true } }), { mode: 0o600 });
    expect(await resolveRexLaunchPane(context, localProcessFixture('ttys077', 'ttys085'))).toEqual(
      backendsModule.rexPaneId({ instance, session, window, block }),
    );
    expect(await resolveRexLaunchPane(context, localProcessFixture('ttys085'))).toBeNull();
    const connections = fixture.controlConnections();
    const nested = localProcessFixture('ttys085', 'ttys085');
    expect(await resolveRexLaunchPane(context, nested)).toBeNull();
    expect(await resolveTmuxLaunchPane(context, nested)).toEqual('%1');
    expect(fixture.controlConnections()).toBe(connections);
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ terminalBackends: { tmux: true, rex: false } }), { mode: 0o600 });
    expect(await resolveRexLaunchPane(context, localProcessFixture())).toBeNull();
    expect(fixture.controlConnections()).toBe(connections);
  });

  it('does not bind a nested tmux pane from another server with the same pane ID', async () => {
    const { resolveTmuxLaunchPane } = await import('../src/agent-runtime/rexPaneSource.js');
    const env = { REX_BLOCK: block, TMUX_PANE: '%1', TMUX: '/tmp/alternate-server,123,0' };
    const localProcess = localProcessFixture('ttys085', 'ttys085');
    await expect(resolveTmuxLaunchPane({ env, pid: callerPid }, localProcess)).resolves.toBeNull();
  });

  it('round-trips a complete Rex pane address and rejects invalid browser input', () => {
    const target = { instance, session, window, block };
    const id = backendsModule.rexPaneId(target);
    expect(backendsModule.parseRexPaneAddress(id)).toEqual(target);
    expect(backendProtocol.isRexTerminalPaneId(id)).toBe(true);
    for (const invalid of [`${id}:extra`, id.replace(instance, 'bad@instance'), id.replace(block.slice(6), 'bad'), '%1']) {
      expect(backendsModule.parseRexPaneAddress(invalid)).toBeNull();
      expect(backendProtocol.isRexTerminalPaneId(invalid)).toBe(false);
    }
  });

  it('gates Rex process queries on the exact local window and server instance', async () => {
    const uid = process.getuid!();
    const fixture = await startRex({ management: true, terminalProcess: () => ({
      child: { pid: 171, user_id: uid, path: '/bin/zsh', name: 'zsh' },
      foreground: { pid: 172, user_id: uid, path: '/opt/bin/codex', name: 'codex' }, last_exit: null,
    }) });
    const terminal = createRexTerminal(fixture.path);
    const target = { instance, session, window, block };
    await expect(terminal.process(target)).resolves.toEqual({
      child: { pid: 171, uid, executable: '/bin/zsh' }, foreground: { pid: 172, uid, executable: '/opt/bin/codex' },
    });
    await expect(terminal.process({ ...target, window: filesWindow })).rejects.toMatchObject({ code: 'REX_PANE_MISSING' });
    await expect(terminal.process({ ...target, block: remoteBlock })).rejects.toMatchObject({ code: 'REX_PANE_MISSING' });
    fixture.restart();
    await expect(terminal.process(target)).rejects.toMatchObject({ code: 'REX_RESTARTED' });
  });

  it('runs Agent process proof inside the shared ordinary-input lock and honors cancellation', async () => {
    let releaseWrite!: () => void;
    const fixture = await startRex({ writeGate: new Promise<void>(resolve => { releaseWrite = resolve; }) });
    const backends = createTerminalBackends(tmux, fixture.path);
    const { pane } = await discover(fixture.api);
    const firstWrite = fixture.api.post('/api/keys').set(auth).send({ pane, keys: ['Enter'] }).then(response => response);
    try {
      await vi.waitFor(() => expect(fixture.writes).toHaveLength(1));
      const controller = new AbortController();
      const verify = vi.fn(async () => {});
      const secondWrite = backends.rexAgentWrite(pane, { keys: ['C-c'] }, controller.signal, () => {}, verify);
      const rejected = expect(secondWrite).rejects.toThrow('canceled');
      controller.abort(new Error('canceled'));
      releaseWrite();
      await rejected;
      expect(verify).not.toHaveBeenCalled();
      expect(fixture.writes).toHaveLength(1);
    } finally { releaseWrite(); await firstWrite; }
  });

  it('rejects a Rex Agent operation if the block moves during process verification', async () => {
    const fixture = await startRex();
    const backends = createTerminalBackends(tmux, fixture.path);
    const { pane } = await discover(fixture.api);
    const signal = new AbortController().signal;
    const operation = vi.fn(() => 'stopped');
    await expect(backends.rexAgentPaneEpoch(pane)).resolves.toBe(instance);
    await expect(backends.rexAgentWithPane(pane, signal, async () => { fixture.movePane(); }, operation))
      .rejects.toMatchObject({ code: 'REX_PANE_MISSING' });
    expect(operation).not.toHaveBeenCalled();
    await expect(backends.rexAgentPaneEpoch(pane)).resolves.toBeNull();
  });

  it('keeps a Rex Agent input sequence together and rechecks process evidence before every write', async () => {
    const fixture = await startRex();
    const backends = createTerminalBackends(tmux, fixture.path);
    const pane = backendsModule.rexPaneId({ instance, session, window, block });
    const signal = new AbortController().signal;
    let continueSequence!: () => void;
    const pause = new Promise<void>(resolve => { continueSequence = resolve; });
    const verify = vi.fn(async () => {});
    const sequence = backends.rexAgentInputSequence(pane, signal, () => {}, verify, async write => {
      await write({ keys: ['C-u'] });
      await pause;
      await write({ text: '/clear', enter: false });
      await write({ keys: ['Enter'] });
    });
    await vi.waitFor(() => expect(fixture.writes).toHaveLength(1));
    const response = Object.assign(new EventEmitter(), { destroyed: false });
    const ordinaryInput = backends.pane(pane)!.raw('78', response);
    continueSequence();
    await sequence;
    await ordinaryInput;
    expect(verify).toHaveBeenCalledTimes(3);
    expect(fixture.writes.map(write => write.args.data)).toEqual(['\x15', '\x1b[200~/clear\x1b[201~', '\r', 'x']);

    verify.mockResolvedValueOnce().mockRejectedValueOnce(new Error('Codex process changed'));
    await expect(backends.rexAgentInputSequence(pane, signal, () => {}, verify, async write => {
      await write({ keys: ['C-u'] });
      await write({ keys: ['Enter'] });
    })).rejects.toThrow('Codex process changed');
    expect(fixture.writes.map(write => write.args.data).slice(4)).toEqual(['\x15']);
  });

  it('persists Rex write intent only after the final topology check', async () => {
    const fixture = await startRex();
    const backends = createTerminalBackends(tmux, fixture.path);
    const pane = backendsModule.rexPaneId({ instance, session, window, block });
    const signal = new AbortController().signal;
    const beforeSend = vi.fn(() => { expect(fixture.writes).toHaveLength(0); });
    await expect(backends.rexAgentWrite(pane, { keys: ['Enter'] }, signal, () => {}, async () => {}, beforeSend))
      .resolves.toBe(true);
    expect(beforeSend).toHaveBeenCalledOnce();
    beforeSend.mockClear();
    await expect(backends.rexAgentWrite(pane, { keys: ['Enter'] }, signal, () => {}, async () => {
      fixture.movePane();
    }, beforeSend)).rejects.toMatchObject({ code: 'REX_PANE_MISSING' });
    expect(beforeSend).not.toHaveBeenCalled();
  });

  it('advertises enabled Rex with no sessions and creates an interactive shell through the existing route', async () => {
    const resolveCwd = vi.fn(async () => ({ real: '/canonical-project' }));
    const { api, creates, writes } = await startRex({ empty: true, resolveCwd });
    const unsupported = await app().get('/api/config').set(auth).expect(200);
    expect(unsupported.body.sessionCreateBackends).toEqual(['tmux']);
    const configured = await api.get('/api/config').set(auth).expect(200);
    expect(configured.body.sessionCreateBackends).toEqual(['tmux', 'rex']);
    await api.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    const input = { backend: 'rex', name: 'shared', cwd: 'project', cmd: 'printf test' };
    await api.post('/api/sessions').send(input).expect(401);
    const { body } = await api.post('/api/sessions').set(auth).send(input).expect(201);
    expect(body).toEqual({
      id: `rex:s:${instance}:${createdSession.slice(8)}`, name: 'shared', backend: 'rex', binding: `rex:${createdSession}`,
      capabilities: { snapshot: true, live: true, input: true, cwd: true, manage: true },
    });
    expect(resolveCwd.mock.calls).toEqual([['project']]);
    expect(creates).toEqual([{ label: 'shared', idempotency_key: expect.any(String), initial_windows: [
      { layout: { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: '/canonical-project' } } } },
    ] }]);
    expect(writes).toEqual([
      { session_id: createdSession, block_id: createdBlock, args: { data: '\x1b[200~printf test\x1b[201~' } },
      { session_id: createdSession, block_id: createdBlock, args: { data: '\r' } },
    ]);
    await api.get('/api/sessions').set(auth).expect(200, [tmuxSession, body]);
    await api.post('/api/sessions').set(auth).send(input).expect(409);
    expect(creates).toHaveLength(1);
  });

  it('prevents overlapping Handmux creates for one Rex name and defaults the shell cwd to home', async () => {
    let release!: () => void;
    const createGate = new Promise<void>(resolve => { release = resolve; });
    const { api, creates, writes } = await startRex({ empty: true, createGate });
    const input = { backend: 'rex', name: 'new-session' };
    const pending = Promise.resolve(api.post('/api/sessions').set(auth).send(input).expect(201));
    try {
      await vi.waitFor(() => expect(creates).toHaveLength(1));
      await api.post('/api/sessions').set(auth).send(input).expect(409);
    } finally { release(); await pending; }
    expect(creates).toEqual([{ label: 'new-session', idempotency_key: expect.any(String), initial_windows: [
      { layout: { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: homedir() } } } },
    ] }]);
    expect(writes).toEqual([]);
  });

  it('does not dispatch a duplicate create while a disconnected Rex request can still commit', async () => {
    let release!: () => void;
    const createGate = new Promise<void>(resolve => { release = resolve; });
    const { api, creates, writes, controlClients } = await startRex({ empty: true, createGate });
    const input = { backend: 'rex', name: 'pending', cmd: 'printf first' };
    const first = api.post('/api/sessions').set(auth).send(input);
    first.end(() => {});
    try {
      await vi.waitFor(() => expect(creates).toHaveLength(1));
      first.abort();
      await vi.waitFor(() => expect(controlClients.size).toBe(0));
      const retry = await api.post('/api/sessions').set(auth).send(input).timeout({ response: 1_000 }).expect(503);
      expect(retry.body.code).toBe('REX_CREATE_UNCONFIRMED');
      expect(creates[0]?.idempotency_key).toEqual(expect.any(String));
      expect(creates).toHaveLength(1);
    } finally { release(); }
    await api.post('/api/sessions').set(auth).send(input).expect(409);
    expect(writes).toEqual([]);
  });

  it('rejects an invalid backend, shared name or command and reports an unavailable Rex', async () => {
    const { api, creates } = await startRex({ empty: true });
    await api.post('/api/sessions').set(auth).send({ backend: 'other', name: 'new-session' }).expect(400);
    await api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'bad name' }).expect(400);
    await api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'new-session', cmd: 'echo one\necho two' }).expect(400);
    expect(creates).toEqual([]);
    const unavailable = await app('/tmp/handmux-nonexistent-rex.sock').post('/api/sessions').set(auth)
      .send({ backend: 'rex', name: 'new-session' }).expect(503);
    expect(unavailable.body.code).toBe('REX_UNAVAILABLE');
    await api.post('/api/sessions').set(auth).send({ name: 'default' }).expect(201, { id: '$9', name: 'default' });
  });

  it('does not issue input when Rex returns an invalid first block', async () => {
    const { api, writes } = await startRex({ empty: true, badCreateResult: true });
    await api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'new-session', cmd: 'printf test' }).expect(502);
    expect(writes).toEqual([]);
  });

  it('keeps a created Rex shell and signals an unconfirmed command without automatic retries', async () => {
    const { api, creates, writes } = await startRex({ empty: true, writeError: true });
    const input = { backend: 'rex', name: 'new-session', cmd: 'printf test' };
    const created = await api.post('/api/sessions').set(auth).send(input).expect(201);
    expect(created.body).toMatchObject({ backend: 'rex', name: input.name,
      binding: expect.stringMatching(/^rex:session:/), startupUnconfirmed: true });
    const { body: roster } = await api.get('/api/sessions').set(auth).expect(200);
    expect(roster).toContainEqual(expect.objectContaining({ backend: 'rex', name: 'new-session' }));
    await api.post('/api/sessions').set(auth).send(input).expect(409);
    expect(creates).toHaveLength(1);
    expect(writes).toHaveLength(1);
  });

  it('delivers the native Rex seed metadata, complete snapshot and byte-exact output through the shared WebSocket', async () => {
    const fixture = await startRex();
    const { pane } = await discover(fixture.api);
    const { url, paneSession } = await startBrowserStream(fixture.path);
    const { browser, received } = await connectBrowser(url);
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      expect(paneSession).not.toHaveBeenCalled();
      expect([...fixture.controlClients].some(socket => socket.readyState === WebSocket.OPEN)).toBe(true);
    } finally { browser.terminate(); }
  });

  it('releases both Rex sockets when paused, opens a fresh seed on resync, and closes when native data ends', async () => {
    const fixture = await startRex();
    const { pane } = await discover(fixture.api);
    const { url } = await startBrowserStream(fixture.path);
    const { browser, received } = await connectBrowser(url);
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      browser.send(JSON.stringify({ type: 'pause' }));
      await vi.waitFor(() => {
        expect(fixture.nativeData[0]?.readyState).toBe(WebSocket.CLOSED);
        expect(fixture.controlClients.size).toBe(0);
      });
      browser.send(JSON.stringify({ type: 'resync' }));
      await vi.waitFor(() => expect(received).toEqual([...sequence, ...sequence]));
      expect(fixture.nativeData).toHaveLength(2);
      const closed = once(browser, 'close');
      fixture.nativeData[1]?.close();
      expect((await closed)[0]).toBe(1011);
      await vi.waitFor(() => expect(fixture.controlClients.size).toBe(0));
    } finally { browser.terminate(); }
  });

  it('rejects an old service instance and closes a live tab after its Rex block moves to another window', async () => {
    const fixture = await startRex();
    const oldTarget = await discover(fixture.api);
    const { url } = await startBrowserStream(fixture.path);
    fixture.restart();
    const oldBrowser = await connectBrowser(url);
    const staleClosed = once(oldBrowser.browser, 'close');
    subscribe(oldBrowser.browser, oldTarget.pane);
    expect((await staleClosed)[0]).toBe(1011);
    expect(fixture.nativeData).toHaveLength(0);

    const { pane } = await discover(fixture.api);
    const { browser, received } = await connectBrowser(url);
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      fixture.announceView();
      const marker = Buffer.from('pane unchanged');
      fixture.nativeData[0]?.send(marker);
      await vi.waitFor(() => expect(received.at(-1)).toEqual(marker));
      const closed = once(browser, 'close');
      fixture.movePane();
      expect((await closed)[0]).toBe(1011);
      await vi.waitFor(() => expect(fixture.nativeData[0]?.readyState).toBe(WebSocket.CLOSED));
    } finally { browser.terminate(); }
  });

  it('never publishes a seed after an invalid Rex data welcome', async () => {
    const fixture = await startRex({ invalidWelcome: true });
    const { pane } = await discover(fixture.api);
    const { url } = await startBrowserStream(fixture.path);
    const { browser, received } = await connectBrowser(url);
    const closed = once(browser, 'close');
    subscribe(browser, pane);
    expect((await closed)[0]).toBe(1011);
    expect(received).toEqual([]);
    await vi.waitFor(() => expect(fixture.controlClients.size).toBe(0));
  });

  it('caps the number of tiny Rex frames buffered during a topology check', async () => {
    const beforeView = vi.fn(async () => {});
    const fixture = await startRex({ beforeView });
    const { pane } = await discover(fixture.api);
    const { url } = await startBrowserStream(fixture.path);
    const { browser, received } = await connectBrowser(url);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      beforeView.mockReturnValueOnce(blocked);
      fixture.announceView();
      await vi.waitFor(() => expect(beforeView).toHaveBeenCalledTimes(2));
      const native = fixture.nativeData[0]!;
      let closeCode: number | undefined;
      browser.once('close', code => { closeCode = code; });
      const oneByte = Buffer.of(0x78);
      for (let index = 0; index < 1025; index++) native.send(oneByte);
      await vi.waitFor(() => expect(closeCode).toBe(1011));
      expect(received).toEqual(sequence);
      await vi.waitFor(() => expect(fixture.controlClients.size).toBe(0));
    } finally {
      release();
      browser.terminate();
    }
  });

  it('closes the stream without relaying native increment bytes beyond the WebSocket output budget', async () => {
    const fixture = await startRex();
    const { pane } = await discover(fixture.api);
    const { url } = await startBrowserStream(fixture.path);
    const { browser, received } = await connectBrowser(url);
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      const closed = once(browser, 'close');
      fixture.nativeData[0]?.send(Buffer.alloc(1024 * 1024 + 1));
      expect((await closed)[0]).toBe(1013);
      expect(received).toEqual(sequence);
      await vi.waitFor(() => expect(fixture.controlClients.size).toBe(0));
    } finally { browser.terminate(); }
  });

  it('authenticates shared Rex upgrades and promptly releases native sockets on device revocation', async () => {
    const fixture = await startRex();
    const { pane } = await discover(fixture.api);
    const origin = 'https://mux.example';
    const db = new DatabaseSync(':memory:');
    migrateProjectDatabase(db);
    const service = new DeviceAuthService({ db, token: 'good' });
    cleanups.push(async () => { service.close(); db.close(); });
    const pair = service.createPairing(null, origin, 'Rex live test');
    const claim = service.claim(pair.pairing.code, 'cli');
    const device = service.authorize(claim.id, 'cli', { name: 'browser', expire: '1h' });
    const { url } = await startBrowserStream(fixture.path, { service, resolveOrigin: () => origin });
    const options = { origin, headers: { Cookie: `${sessionCookieName(origin)}=${pair.secret}` } };
    const crossOrigin = new WebSocket(url, { ...options, origin: 'https://other.example' });
    crossOrigin.on('error', () => {});
    const rejected = await new Promise<number | undefined>(resolve => crossOrigin.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode);
      res.resume();
      crossOrigin.terminate();
    }));
    expect(rejected).toBe(401);

    const wrongToken = await connectBrowser(url, options);
    const denied = once(wrongToken.browser, 'close');
    subscribe(wrongToken.browser, pane, 'wrong');
    expect((await denied)[0]).toBe(4001);
    expect(fixture.nativeData).toHaveLength(0);

    const { browser, received } = await connectBrowser(url, options);
    try {
      subscribe(browser, pane);
      await vi.waitFor(() => expect(received).toEqual(sequence));
      const revoked = once(browser, 'close');
      service.revoke(device.id);
      expect((await revoked)[0]).toBe(4001);
      await vi.waitFor(() => {
        expect(fixture.nativeData[0]?.readyState).toBe(WebSocket.CLOSED);
        expect(fixture.controlClients.size).toBe(0);
      });
    } finally { browser.terminate(); }
  });

  it('keeps tmux available without Rex or when Rex cannot be reached', async () => {
    await app().get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    const configured = app('/tmp/configured-rex.sock');
    await configured.get('/api/sessions').expect(401);
    expect((await configured.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
    await configured.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    await configured.post('/api/keys').set(auth).send({ pane: '%19', keys: ['Enter'] }).expect(200);
    expect(tmuxWrites).toHaveBeenCalledWith('%19', 'Enter');
  });

  it('leaves the local Rex socket alone when off and discovers a late start only when enabled', async () => {
    const directory = mkdtempSync('/tmp/hm-rex-late-');
    try {
      const context = { platform: 'darwin' as const, env: { REX_RUNTIME_DIR: directory } };
      const disabled = app(resolveRexSocket({ tmux: true, rex: false }, context));
      const defaults = app(resolveRexSocket({ tmux: true }, context));
      const enabled = app(resolveRexSocket({ tmux: true, rex: true }, context));
      await enabled.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
      expect((await enabled.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
      const fixture = await startRex({ runtimeDirectory: directory });
      await disabled.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
      expect((await disabled.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
      await enabled.get('/api/config').expect(401);
      expect(fixture.controlConnections()).toBe(0);
      await defaults.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
      expect((await defaults.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
      expect(fixture.controlConnections()).toBe(0);
      expect((await enabled.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux', 'rex']);
      await discover(enabled);
    } finally { cleanups.push(async () => { rmSync(directory, { recursive: true, force: true }); }); }
  });

  it('finds Rex after the Linux runtime directory appears after Handmux startup', async () => {
    const directory = mkdtempSync('/tmp/hm-rex-runtime-');
    const runtime = join(directory, 'runtime');
    const rexDirectory = join(runtime, 'rex');
    try {
      const api = app(() => resolveRexSocket({ tmux: true, rex: true }, {
        platform: 'linux',
        env: { XDG_RUNTIME_DIR: runtime },
        home: directory,
        statRuntimeDirectory: candidate => candidate === runtime && existsSync(runtime) ? lstatSync(runtime) : undefined,
      }));
      expect((await api.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
      mkdirSync(runtime, { mode: 0o700 });
      mkdirSync(rexDirectory, { mode: 0o700 });
      await startRex({ runtimeDirectory: rexDirectory });
      await discover(api);
      expect((await api.get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux', 'rex']);
    } finally { cleanups.push(async () => { rmSync(directory, { recursive: true, force: true }); }); }
  });

  it('keeps a stalled Rex inventory within the one-second discovery budget', async () => {
    const { api, controlClients } = await startRex({ stallRoster: true });
    const start = performance.now();
    const [, capabilities] = await Promise.all([
      api.get('/api/sessions').set(auth).expect(200, [tmuxSession]),
      api.get('/api/config').set(auth).expect(200),
    ]);
    // Allow HTTP and test-runner overhead while distinguishing the original 5-second operation limit.
    expect(performance.now() - start).toBeLessThan(1_850);
    expect(capabilities.body.sessionCreateBackends).toEqual(['tmux']);
    await vi.waitFor(() => expect(controlClients.size).toBe(0));
  }, 8_000);

  it.each([{ welcomeRevision: 99 }, { malformedRoster: true }])('does not advertise an incompatible Rex capability (%j)', async (options) => {
    const { api } = await startRex(options);
    await api.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    const { body } = await api.get('/api/config').set(auth).expect(200);
    expect(body.sessionCreateBackends).toEqual(['tmux']);
  });

  it('refuses a socket symlink and a group-writable parent before opening Rex control', async () => {
    const fixture = await startRex();
    const directory = dirname(fixture.path);
    const alias = join(directory, 'alias.sock');
    symlinkSync(fixture.path, alias);
    await app(alias).get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    expect((await app(alias).get('/api/config').set(auth).expect(200)).body.sessionCreateBackends).toEqual(['tmux']);
    chmodSync(directory, 0o770);
    try {
      await fixture.api.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    } finally { chmodSync(directory, 0o700); }
    expect(fixture.controlConnections()).toBe(0);
    await discover(fixture.api);
  });

  it('rechecks socket permissions after requesting a Rex data ticket', async () => {
    const directory = mkdtempSync('/tmp/hm-rex-ticket-');
    try {
      const fixture = await startRex({ runtimeDirectory: directory, beforeDataConnect: () => chmodSync(directory, 0o777) });
      const { pane } = await discover(fixture.api);
      const { url } = await startBrowserStream(fixture.path);
      const { browser, received } = await connectBrowser(url);
      let closeCode: number | undefined;
      browser.once('close', code => { closeCode = code; });
      subscribe(browser, pane);
      try {
        await vi.waitFor(() => expect(closeCode).toBe(1011));
        expect(fixture.nativeData).toHaveLength(0);
        expect(received).toHaveLength(0);
      } finally { browser.terminate(); }
    } finally {
      chmodSync(directory, 0o700);
      cleanups.push(async () => { rmSync(directory, { recursive: true, force: true }); });
    }
  });

  it('preserves placed unsupported panes and normalized split rectangles in mixed topology', async () => {
    const { api } = await startRex({ management: true });
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const { body } = await api.get('/api/sessions/topology').set(auth).expect(200);
    const { windows } = body.find((entry: { session: { id: string } }) => entry.session.id === sid);
    expect(windows.map((row: { panes: number }) => row.panes)).toEqual([3, 1, 0]);
    expect(windows[0].paneList).toMatchObject([
      { name: 'Rex shell', paneType: shellCreator, renderable: true, layout: rect(0, 0, .6, 1) },
      { name: 'Files', paneType: 'com.superlogical.fs', renderable: false, layout: rect(.6, 0, .4, .5) },
      { name: 'Rex shell', paneType: shellCreator, renderable: false, layout: rect(.6, .5, .4, .5) },
    ]);
    expect(windows[0].paneList[0]).not.toHaveProperty('width');
    expect(windows[1].paneList[0]).toMatchObject({ renderable: false, layout: rect(0, 0, 1, 1) });
    await api.get('/api/panes').set(auth).query({ window: windows[1].id }).expect(200, windows[1].paneList);
    const pane = windows[0].paneList[1].id;
    await api.get('/api/history').set(auth).query({ pane }).expect(404);
    await api.get('/api/pane-cwd').set(auth).query({ pane }).expect(404);
    await api.post('/api/keys').set(auth).send({ pane, keys: ['Enter'] }).expect(404);
  });

  it('reads current grid sizes only for local terminals of the requested Rex pane map', async () => {
    const terminalSize = vi.fn(() => ({ columns: 106, rows: 29 }));
    const { api } = await startRex({ management: true, terminalSize });
    const sessionId = `rex:s:${instance}:${session.slice(8)}`;
    const windowId = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    await api.get('/api/sessions/topology').set(auth).query({ session: sessionId }).expect(200);
    expect(terminalSize).not.toHaveBeenCalled();

    const getPanes = () => api.get('/api/panes').set(auth).query({ window: windowId }).expect(200);
    const { body: panes } = await getPanes();
    expect(panes[0]).toMatchObject({ width: 106, height: 29, layout: rect(0, 0, .6, 1) });
    expect(panes[1]).not.toHaveProperty('width');
    expect(panes[2]).not.toHaveProperty('width');
    expect(terminalSize.mock.calls).toEqual([[block]]);

    terminalSize.mockReturnValueOnce({ columns: 104, rows: 31 });
    expect((await getPanes()).body[0]).toMatchObject({ width: 104, height: 31 });
  });

  it('shares one Rex layout read for the selected grid, navigation and foreground labels', async () => {
    const terminalSize = vi.fn(() => ({ columns: 107, rows: 30 }));
    const terminalProcess = vi.fn(() => ({ foreground: { name: 'node' } }));
    const fixture = await startRex({ management: true, terminalSize, terminalProcess });
    const [shell, ...others] = mixedWindows();
    fixture.setWindows([{ ...shell!, label: 'Window c6d4b0e0' }, ...others]);
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const wid = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const params = { window: wid, session: sid, include: 'windows' };
    const { body } = await fixture.api.get('/api/panes').set(auth).query(params).expect(200);
    expect(body.panes[0]).toMatchObject({ width: 107, height: 30, layout: rect(0, 0, .6, 1) });
    expect(body.windows[0]).toMatchObject({ id: wid, autoName: 'node', panes: 3 });
    expect(body.windows[0]).not.toHaveProperty('paneList');
    expect(body.windows[1].paneList[0]).toMatchObject({ renderable: false });
    expect(terminalSize.mock.calls).toEqual([[block]]);
    expect(terminalProcess).toHaveBeenCalledOnce();
    expect(fixture.controlConnections()).toBe(1);
    await fixture.api.get('/api/panes').set(auth).query({ ...params, session: '$1' }).expect(400);
    const backends = createTerminalBackends(tmux, fixture.path);
    await Promise.all(Array.from({ length: 6 }, () => backends.currentLayout(sid, wid, false)));
    expect(fixture.controlConnections()).toBe(2);
    await Promise.all([backends.currentLayout(sid, wid, false), backends.currentLayout(sid, wid, true)]);
    expect(fixture.controlConnections()).toBe(4);
    fixture.restart();
    await fixture.api.get('/api/panes').set(auth).query(params).expect(409);
  });

  it('returns the Rex pane map when a native size lookup stalls', async () => {
    const terminalSize = vi.fn(() => new Promise<Record<string, unknown>>(() => {}));
    const { api, controlClients } = await startRex({ management: true, terminalSize });
    const windowId = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const { body: panes } = await api.get('/api/panes').set(auth).query({ window: windowId })
      .timeout({ response: 1_500 }).expect(200);
    expect(panes[0]).toMatchObject({ layout: rect(0, 0, .6, 1) });
    expect(panes[0]).not.toHaveProperty('width');
    expect(terminalSize.mock.calls).toEqual([[block]]);
    await vi.waitFor(() => expect(controlClients.size).toBe(0));
  });

  it('resolves a nested Rex terminal owner on another host for both layout dividers', async () => {
    const owner = 'client:c382e79b-79c8-42de-bd59-4e0111491659';
    const listClients = vi.fn(() => [{ client_id: owner, info: { name: 'Rex', label: 'Louie MacBook' } }]);
    const { api, setWindows } = await startRex({ management: true, listClients });
    const setOwner = (currentOwner: string | null) => {
      const windows = mixedWindows();
      windows[0]!.layers[0]!.blocks = [shell(block), { ...files, owner: 'client:placeholder' },
        { ...shell(remoteBlock, 'another-host'), owner: currentOwner }];
      setWindows(windows);
    };
    setOwner(owner);
    const address = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const getPanes = () => api.get('/api/panes').set(auth).query({ window: address }).expect(200);
    const { body } = await getPanes();
    expect(body.map((pane: { splitSizeOwner?: unknown }) => pane.splitSizeOwner)).toEqual([
      undefined, undefined, { dividerIds: [horizontalSplit, verticalSplit], label: 'Louie MacBook' },
    ]);
    expect(body[2].renderable).toBe(false);
    expect(JSON.stringify(body)).not.toContain(owner);
    expect(listClients.mock.calls).toEqual([[{ session_id: session }]]);

    setOwner(null);
    const { body: released } = await getPanes();
    expect(released.every((pane: { splitSizeOwner?: unknown }) => pane.splitSizeOwner === undefined)).toBe(true);
    expect(listClients).toHaveBeenCalledOnce();
  });

  it('keeps a Rex divider marked as owned when the client name lookup stalls', async () => {
    const listClients = vi.fn(() => undefined);
    const { api, setWindows } = await startRex({ management: true, listClients });
    const windows = mixedWindows();
    windows[0]!.layers[0]!.blocks = [{ ...shell(block), owner: 'client:desktop' }, files, shell(remoteBlock, 'another-host')];
    setWindows(windows);
    const address = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const { body } = await api.get('/api/panes').set(auth).query({ window: address })
      .timeout({ response: 1_500 }).expect(200);
    expect(body[0]).toMatchObject({ width: 80, height: 24, splitSizeOwner: { dividerIds: [horizontalSplit] } });
    expect(body[0].splitSizeOwner).not.toHaveProperty('label');
    expect(listClients).toHaveBeenCalledOnce();
  });

  it('shares only overlapping Rex display reads of the same scope and releases them on completion', async () => {
    const fixture = await startRex({ management: true });
    const backends = createTerminalBackends({ ...tmux, listSessions: async () => [] }, fixture.path);
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const wid = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    await Promise.all(Array.from({ length: 6 }, () => Promise.all([
      backends.sessions(), backends.windows(sid), backends.panes(wid),
    ])));
    expect(fixture.controlConnections()).toBe(3);
    await Promise.all([backends.windows(sid), backends.windows(sid, true),
      backends.panes(wid), backends.panes(wid, true)]);
    expect(fixture.controlConnections()).toBe(7);
    fixture.restart();
    await expect(backends.windows(sid)).rejects.toThrow();
    await expect(backends.windows(sid)).rejects.toThrow();
    expect(fixture.controlConnections()).toBe(9);
  });

  it('keeps explicit topology checks independent of older Rex roster and window reads', async () => {
    const fixture = await startRex({ management: true });
    const backends = createTerminalBackends({ ...tmux, listSessions: async () => [] }, fixture.path);
    const selected = new Set([`rex:s:${instance}:${session.slice(8)}`]);
    await Promise.all([backends.topology(selected), backends.topology(selected, undefined, true)]);
    expect(fixture.controlConnections()).toBe(4);
  });

  it('tracks the active local process for default Rex window names on both list routes', async () => {
    let processName = 'node';
    const terminalProcess = vi.fn(() => ({ foreground: { name: processName } }));
    const { api, setWindows, operations } = await startRex({ management: true, terminalProcess });
    const [shell, files, named] = mixedWindows();
    setWindows([
      { ...shell!, label: 'Window c6d4b0e0' },
      { ...files!, label: 'Window c6d4b0e1' },
      { ...named!, label: 'Work', focused_block_id: createdBlock, layers: [{
        kind: 'tiled', blocks: [{ block_id: createdBlock, label: 'Rex shell', creator_name: shellCreator, host_id: host }],
        layout: leaf(createdBlock, [0, 0, 1, 1]),
      }] },
    ]);
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const { body: windows } = await api.get('/api/windows').set(auth).query({ session: sid }).expect(200);
    expect(windows.map(({ name, autoName }: { name: string; autoName?: string }) => [name, autoName])).toEqual([
      ['Window c6d4b0e0', 'node'], ['Window c6d4b0e1', undefined], ['Work', undefined],
    ]);
    expect(terminalProcess).toHaveBeenCalledTimes(1);

    processName = 'zsh';
    const { body: topology } = await api.get('/api/sessions/topology').set(auth).query({ session: sid }).expect(200);
    expect(topology.find((entry: { session: { id: string } }) => entry.session.id === sid).windows[0].autoName).toBe('zsh');
    await api.get('/api/panes').set(auth).query({ window: windows[0].id }).expect(200);
    expect(terminalProcess).toHaveBeenCalledTimes(2);
    expect(operations).toEqual([]);
  });

  it('adjusts and restores the nearest Rex split in each direction from the selected side', async () => {
    const { api, operations } = await startRex({ management: true });
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${filesBlock.slice(6)}`;
    const windowId = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const getPanes = () => api.get('/api/panes').set(auth).query({ window: windowId }).expect(200);
    const resize = (split: unknown) => api.post('/api/resize').set(auth).send({ pane, split });
    const { body: initial } = await getPanes();
    expect(initial[0].splitRatios).toEqual({ width: { id: horizontalSplit, ratio: .6, beforeRatio: .6 } });
    expect(initial[1].splitRatios).toEqual({
      width: { id: horizontalSplit, ratio: .4, beforeRatio: .6 },
      height: { id: verticalSplit, ratio: .5, beforeRatio: .5 },
    });

    await resize({ axis: 'width', id: horizontalSplit, delta: 10 }).expect(200, { previousRatio: .6, ratio: .5 });
    await resize({ axis: 'height', id: verticalSplit, delta: 10 }).expect(200, { previousRatio: .5, ratio: .6 });
    expect(operations.map(({ method, payload }) => [method, payload])).toEqual([
      ['session.resize_pane', { session_id: session, direction: 'horizontal',
        before_block_id: block, after_block_id: filesBlock, ratio: .5 }],
      ['session.resize_pane', { session_id: session, direction: 'vertical',
        before_block_id: filesBlock, after_block_id: remoteBlock, ratio: .6 }],
    ]);
    const { body: resized } = await getPanes();
    expect(resized[2].layout).toMatchObject({ x: .5, y: .6, width: .5, height: .4 });

    const otherPane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;
    await api.post('/api/resize').set(auth).send({ pane: otherPane, split: { restore: [
      { id: horizontalSplit, ratio: .6, expectedRatio: .5 },
      { id: verticalSplit, ratio: .5, expectedRatio: .6 },
    ] } }).expect(200, { ok: true });
    expect((await getPanes()).body).toEqual(initial);
  });

  it('adjusts actual Rex columns across stacked peers and restores both dimensions and divider', async () => {
    const sizes = new Map([block, filesBlock, remoteBlock].map(id => [id, {columns: 80, rows: 24}]));
    const { api, operations, setWindows } = await startRex({
      management: true,
      terminalSize: id => ({ ...sizes.get(id), owner: null }),
      terminalResize: (id, size) => { sizes.set(id, size); },
    });
    const windows = mixedWindows(.5);
    windows[0]!.layers[0]!.blocks = [shell(block), shell(filesBlock), shell(remoteBlock)];
    setWindows(windows);
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;
    const resize = (grid: unknown) => api.post('/api/resize').set(auth).send({ pane, grid });
    const { body: restore } = await resize({ axis: 'width', id: horizontalSplit, delta: 10 }).expect(200);
    expect([...sizes.values()]).toEqual([{columns: 90, rows: 24}, {columns: 70, rows: 24}, {columns: 70, rows: 24}]);
    expect(restore.dividers).toEqual([{id: horizontalSplit, ratio: .5, expectedRatio: .5625}]);
    expect(operations).toContainEqual({method: 'session.resize_pane', payload: expect.objectContaining({ratio: .5625})});

    await resize({ restore }).expect(200, { ok: true });
    expect([...sizes.values()]).toEqual(Array(3).fill({columns: 80, rows: 24}));
    expect(operations).toContainEqual({method: 'session.resize_pane', payload: expect.objectContaining({ratio: .5})});
  });

  it('restores earlier Rex grid writes if the next pane gains a size owner mid-adjustment', async () => {
    const sizes = new Map([block, filesBlock, remoteBlock].map(id => [id, {columns: 80, rows: 24}]));
    let desktopConnected = false;
    const { api, operations, setWindows } = await startRex({
      management: true,
      terminalSize: id => ({ ...sizes.get(id), owner: id === filesBlock && desktopConnected ? 'client:desktop' : null }),
      terminalResize: (id, size) => {
        sizes.set(id, size);
        if (id === block && size.columns === 90) desktopConnected = true;
      },
    });
    const windows = mixedWindows(.5);
    windows[0]!.layers[0]!.blocks = [shell(block), shell(filesBlock), shell(remoteBlock)];
    setWindows(windows);
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;
    await api.post('/api/resize').set(auth).send({ pane, grid: { axis: 'width', id: horizontalSplit, delta: 10 } })
      .expect(409).expect(({ body }) => expect(body.code).toBe('REX_GRID_OWNED'));
    expect([...sizes.values()]).toEqual(Array(3).fill({columns: 80, rows: 24}));
    expect(operations).toEqual([90, 80].map(columns => ({
      method: 'com.superlogical.terminal.resize',
      payload: { session_id: session, block_id: block, args: { columns, rows: 24 } },
    })));
  });

  it('keeps integer resize steps reversible and rejects a restore after an external same-axis split edit', async () => {
    const sizes = new Map([block, filesBlock, remoteBlock].map(id => [id, {columns: 80, rows: 24}]));
    const { api, operations, setWindows } = await startRex({
      management: true,
      terminalSize: id => ({ ...sizes.get(id), owner: null }),
      terminalResize: (id, size) => { sizes.set(id, size); },
    });
    const setHorizontal = (width: number, inner: number) => {
      const windows = mixedWindows(width, inner);
      const layer = windows[0]!.layers[0]!;
      if ('split' in layer.layout && layer.layout.split) layer.layout.split.after.split.direction = 'horizontal';
      layer.blocks = [shell(block), shell(filesBlock), shell(remoteBlock)];
      setWindows(windows);
    };
    setHorizontal(.5, .5);
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;
    const resize = (grid: unknown) => api.post('/api/resize').set(auth).send({ pane, grid });
    const adjust = (delta: number) => resize({ axis: 'width', id: horizontalSplit, delta }).expect(200);
    await adjust(1);
    expect([...sizes.values()].map(size => size.columns)).toEqual([81, 79, 80]);
    await adjust(-1);
    expect([...sizes.values()].map(size => size.columns)).toEqual([80, 80, 80]);

    const { body: restore } = await adjust(10);
    const writes = operations.length;
    setHorizontal(restore.dividers[0].expectedRatio, .7);
    await resize({ restore }).expect(409).expect(({ body }) => expect(body.code).toBe('REX_TOPOLOGY_CHANGED'));
    expect(operations).toHaveLength(writes);
    expect([...sizes.values()].map(size => size.columns)).toEqual([90, 75, 75]);
  });

  it('rejects a replaced Rex divider and preserves desktop changes before restoring any split', async () => {
    const { api, operations, setWindows } = await startRex({ management: true });
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${filesBlock.slice(6)}`;
    const resize = (split: unknown) => api.post('/api/resize').set(auth).send({ pane, split });
    await resize({ axis: 'height', id: horizontalSplit, delta: 10 }).expect(409);

    setWindows(mixedWindows(.5, .55));
    await resize({ restore: [
      { id: horizontalSplit, ratio: .6, expectedRatio: .5 },
      { id: verticalSplit, ratio: .5, expectedRatio: .6 },
    ] }).expect(409);
    expect(operations).toEqual([]);
  });

  it('returns the Rex window list when a foreground process read stalls', async () => {
    const terminalProcess = vi.fn(() => new Promise(() => {}));
    const { api, setWindows, controlClients } = await startRex({ management: true, terminalProcess });
    const [shell] = mixedWindows();
    setWindows([{ ...shell!, label: 'Window c6d4b0e0' }]);
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const { body } = await api.get('/api/windows').set(auth).query({ session: sid }).timeout({ response: 1_500 }).expect(200);
    expect(body[0]).toMatchObject({ name: 'Window c6d4b0e0', panes: 3 });
    expect(body[0]).not.toHaveProperty('autoName');
    expect(terminalProcess).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(controlClients.size).toBe(0));
  });

  it('shares a Rex label reservation across an in-flight rename and session creation', async () => {
    let release!: () => void;
    const renameGate = new Promise<void>(resolve => { release = resolve; });
    const { api, operations, creates } = await startRex({ management: true, renameGate });
    const id = `rex:s:${instance}:${session.slice(8)}`;
    const pending = Promise.resolve(api.patch('/api/sessions').set(auth).send({ id, name: 'new-label' }).expect(200));
    try {
      await vi.waitFor(() => expect(operations).toHaveLength(1));
      await api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'new-label' }).expect(409);
    } finally { release(); await pending; }
    expect(creates).toHaveLength(0);
  });

  it.each([false, true])('keeps the created window address when startup write failure is %s', async (writeError) => {
    const { api, writes } = await startRex({ management: true, writeError });
    const address = `${instance}:${session.slice(8)}`;
    const pane = `rex:p:${address}:${window.slice(7)}:${block.slice(6)}`;
    await api.post('/api/windows').set(auth).send({ session: `rex:s:${address}`, pane, cmd: 'printf test' })
      .expect(201, { id: `rex:w:${address}:${createdWindow.slice(7)}`, ...(writeError ? { startupUnconfirmed: true } : {}) });
    const input = (data: string) => ({ session_id: session, block_id: createdBlock, args: { data } });
    expect(writes).toEqual(writeError
      ? [input('\x1b[200~printf test\x1b[201~')]
      : [input('\x1b[200~printf test\x1b[201~'), input('\r')]);
  });

  it.each(['session', 'window'])('waits for the new Rex %s to receive a native default background before submitting the command', async kind => {
    let backgroundSet = false;
    const startupSeed = vi.fn(() => startupSnapshot(backgroundSet));
    const { api, startupCalls } = await startRex({ management: kind === 'window', startupSeed });
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const creating = Promise.resolve(kind === 'session'
      ? api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'startup', cmd: 'printf test' }).expect(201)
      : api.post('/api/windows').set(auth).send({ session: sid, cmd: 'printf test' }).expect(201));
    try {
      await vi.waitFor(() => expect(startupSeed).toHaveBeenCalled());
      expect(startupCalls.map(call => call.method)).toEqual(['com.superlogical.terminal.write']);
    } finally {
      backgroundSet = true;
      await creating;
    }
    const scope = { session_id: kind === 'session' ? createdSession : session, block_id: createdBlock };
    expect(startupCalls).toEqual([
      { method: 'com.superlogical.terminal.write', payload: { ...scope, args: { data: '\x1b[200~printf test\x1b[201~' } } },
      { method: 'com.superlogical.terminal.set_theme', payload: {
        ...scope, args: { foreground: '#e6e6e6', background: '#1a1b1e', scheme: 'dark' },
      } },
      { method: 'com.superlogical.terminal.write', payload: { ...scope, args: { data: '\r' } } },
    ]);
  });

  it('preserves startup when the Rex window has an owner or cannot provide its startup snapshot', async () => {
    for (const startupOwner of ['client:desktop', null]) {
      const startupSeed = vi.fn(() => undefined);
      const { api, startupCalls, nativeData } = await startRex({ management: true, startupSeed, startupOwner });
      const sid = `rex:s:${instance}:${session.slice(8)}`;
      await api.post('/api/windows').set(auth).send({ session: sid, cmd: 'printf test' }).expect(201);
      expect(startupCalls.map(call => call.method)).toEqual(['com.superlogical.terminal.write', 'com.superlogical.terminal.write']);
      if (startupOwner) expect(startupSeed).not.toHaveBeenCalled();
      else expect(startupSeed).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(nativeData.every(socket => socket.readyState === WebSocket.CLOSED)).toBe(true));
    }
  });

  it('closes the startup snapshot connection and withholds Enter after a Rex window create request disconnects', async () => {
    const startupSeed = vi.fn(() => undefined);
    const { api, startupCalls, controlClients, nativeData } = await startRex({ management: true, startupSeed });
    const sid = `rex:s:${instance}:${session.slice(8)}`;
    const creating = api.post('/api/windows').set(auth).send({ session: sid, cmd: 'printf test' });
    creating.end(() => {});
    try {
      await vi.waitFor(() => expect(startupSeed).toHaveBeenCalled());
    } finally { creating.abort(); }
    await vi.waitFor(() => {
      expect(controlClients.size).toBe(0);
      expect(nativeData[0]?.readyState).toBe(WebSocket.CLOSED);
    });
    expect(startupCalls.map(call => call.method)).toEqual(['com.superlogical.terminal.write']);
  });

  it('reports last-pane protection when Rex rejects a close after a sibling was removed', async () => {
    const { api, operations } = await startRex({ management: true, closeSiblingDuringDelete: true });
    const pane = `rex:p:${instance}:${session.slice(8)}:${window.slice(7)}:${block.slice(6)}`;
    const { body } = await api.delete('/api/panes').set(auth).query({ pane }).expect(409);
    expect(body.code).toBe('REX_LAST_PANE');
    expect(operations).toEqual([{ method: 'block.close', payload: { session_id: session, block_id: block,
      keep_last: true, undoable: false } }]);
  });

  it('renames and closes the addressed Rex session, independently of a same-named tmux session', async () => {
    const { api, operations, restart } = await startRex({ management: true });
    const id = `rex:s:${instance}:${session.slice(8)}`;
    await api.patch('/api/sessions').set(auth).send({ id, name: 'renamed' }).expect(200, { id, name: 'renamed' });
    const { body } = await api.get('/api/sessions').set(auth).expect(200);
    expect(body).toContainEqual(tmuxSession);
    expect(body[1]).toMatchObject({ id, binding, name: 'renamed' });
    restart();
    await api.delete('/api/sessions').set(auth).query({ session: id }).expect(409);
    await api.delete('/api/sessions').set(auth).query({ session: id.replace(instance, 'different-server-instance') }).expect(204);
    expect(operations).toEqual([
      { method: 'session.set_label', payload: { session_id: session, label: 'renamed' } },
      { method: 'session.destroy', payload: { session_id: session, undoable: false } },
    ]);
    await api.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
  });

  it('creates a no-focus Rex window with inherited cwd, renames it, and moves adjacent windows', async () => {
    const { api, operations } = await startRex({ management: true });
    const address = `${instance}:${session.slice(8)}`;
    const first = `rex:w:${address}:${window.slice(7)}`;
    const second = `rex:w:${address}:${filesWindow.slice(7)}`;
    const third = `rex:w:${address}:${lastWindow.slice(7)}`;
    const pane = `rex:p:${address}:${window.slice(7)}:${block.slice(6)}`;
    await api.post('/api/windows').set(auth).send({ session: `rex:s:${address}`, pane, name: '' })
      .expect(201, { id: `rex:w:${address}:${createdWindow.slice(7)}` });
    await api.patch('/api/windows').set(auth).send({ id: second, name: 'Third' }).expect(200);
    await api.post('/api/windows/swap').set(auth).send({ a: second, b: first }).expect(200);
    await api.post('/api/windows/swap').set(auth).send({ a: second, b: third }).expect(200);
    await api.post('/api/windows/swap').set(auth).send({ a: first, b: third }).expect(409);
    expect(operations).toEqual([
      { method: 'session.new_window', payload: { session_id: session, focus: false, idempotency_key: expect.any(String),
        layout: { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: '/rex/fixture' } } } } },
      { method: 'session.set_window_label', payload: { session_id: session, window_id: filesWindow, label: 'Third' } },
      { method: 'session.move_window', payload: { session_id: session, window_id: filesWindow, before_window_id: window } },
      { method: 'session.move_window', payload: { session_id: session, window_id: filesWindow, before_window_id: createdWindow } },
    ]);
  });

  it('moves a Rex window across sessions without changing its UUID and guards both addresses and the last window', async () => {
    const { api, operations, setWindows } = await startRex({ management: true });
    const source = { id: `rex:s:${instance}:${session.slice(8)}`, name: binding, displayName: 'shared', backend: 'rex' };
    const { body } = await api.post('/api/sessions').set(auth).send({ backend: 'rex', name: 'other' }).expect(201);
    const target = { id: body.id, name: body.binding, displayName: body.name, backend: body.backend };
    const first = `rex:w:${instance}:${session.slice(8)}:${window.slice(7)}`;
    const before = `rex:w:${instance}:${createdSession.slice(8)}:${createdWindow.slice(7)}`;
    const input = { source, target, window: first, before, last: true };
    const post = (changes: Record<string, unknown>) =>
      api.post('/api/windows/transfer').set(auth).send({ ...input, ...changes });
    await post({ target: { id: '$2', name: 'tmux' } }).expect(400);
    await post({ target: { ...target, id: target.id.replace(instance, 'another') } }).expect(400);
    await post({ before: first }).expect(400);
    await post({}).expect(409);
    setWindows([mixedWindows()[0]!]);
    await post({ target: { ...target, name: binding } }).expect(400);
    await post({ target: { ...target, displayName: 'renamed' } }).expect(409);
    await post({ last: false }).expect(409);
    expect(operations).toEqual([]);
    await post({}).expect(200, { id: `rex:w:${instance}:${createdSession.slice(8)}:${window.slice(7)}` });
    expect(operations).toEqual([{ method: 'session.transfer_window', payload: {
      session_id: session, window_id: window, to_session_id: createdSession, before_window_id: createdWindow,
    } }]);
  });

  it('never promotes a Rex window deletion and rechecks confirmed whole-session scope', async () => {
    const { api, operations, setWindows } = await startRex({ management: true });
    const target = `rex:w:${instance}:${session.slice(8)}:${filesWindow.slice(7)}`;
    await api.delete('/api/windows').set(auth).query({ window: target, scope: 'session' }).expect(409);
    await api.delete('/api/windows').set(auth).query({ window: target }).expect(204);
    setWindows([mixedWindows()[1]!]);
    await api.delete('/api/windows').set(auth).query({ window: target }).expect(409);
    await api.delete('/api/windows').set(auth).query({ window: target, scope: 'session' }).expect(204);
    expect(operations).toEqual([
      { method: 'session.close_window', payload: { session_id: session, window_id: filesWindow, undoable: false } },
      { method: 'session.destroy', payload: { session_id: session, undoable: false } },
    ]);
  });

  it('splits in both native directions and protects the sole placed pane from pane deletion', async () => {
    const { api, operations } = await startRex({ management: true });
    const address = `rex:p:${instance}:${session.slice(8)}`;
    const pane = `${address}:${window.slice(7)}:${block.slice(6)}`;
    const sibling = `${address}:${window.slice(7)}:${filesBlock.slice(6)}`;
    const singleton = `${address}:${filesWindow.slice(7)}:${filesBlock.slice(6)}`;
    for (const dir of ['h', 'v']) {
      await api.post('/api/panes/split').set(auth).send({ pane, dir })
        .expect(201, { id: `${address}:${window.slice(7)}:${createdBlock.slice(6)}` });
    }
    await api.delete('/api/panes').set(auth).query({ pane }).expect(204);
    await api.delete('/api/panes').set(auth).query({ pane: sibling }).expect(204);
    await api.delete('/api/panes').set(auth).query({ pane: singleton }).expect(409);
    const splitPayload = { session_id: session, anchor_id: block, side: 'after', focus: false,
      layout: { block: { flavor: 'com.superlogical.terminal.shell', options: { cwd: '/rex/fixture' } } },
      idempotency_key: expect.any(String) };
    expect(operations).toEqual([
      { method: 'session.new_split', payload: { ...splitPayload, direction: 'horizontal' } },
      { method: 'session.new_split', payload: { ...splitPayload, direction: 'vertical' } },
      { method: 'block.close', payload: { session_id: session, block_id: block, keep_last: true, undoable: false } },
      { method: 'block.close', payload: { session_id: session, block_id: filesBlock, keep_last: true, undoable: false } },
    ]);
  });

  it('discovers same-named sessions and reads the Rex pane through shared routes', async () => {
    const { api } = await startRex();
    const { pane, rex } = await discover(api);
    const { body: roster } = await api.get('/api/sessions/topology').query({ session: rex.id }).set(auth).expect(200);
    expect(roster).toContainEqual({ session: tmuxSession, windows: [] });
    expect(roster.find((row: { session: { id: string } }) => row.session.id === rex.id).windows[0].paneList[0].id).toBe(pane);
    const { body } = await api.get('/api/history').query({ pane }).set(auth).expect(200);
    expect(body).toMatchObject({ width: 80, height: 24, historyLines: 0, alt: true, cur: { row: 20, col: 6, vis: false } });
    expect(body.ansi).toContain('\x1b[42mALT_HM');
    expect(body.ansi).not.toContain('\x1b[4;7H');
    await api.get('/api/history').query({ pane, since: body.hash }).set(auth).expect(204);
    await api.get('/api/pane-cwd').query({ pane }).set(auth).expect(200, { cwd: '/rex/fixture' });
    await api.get('/api/rex/sessions').set(auth).expect(404);
  });

  it('retains tmux topology when Rex advertises a session whose attachment fails', async () => {
    const { api } = await startRex({ attachError: true });
    const { body } = await api.get('/api/sessions/topology').set(auth).expect(200);
    expect(body).toContainEqual({ session: tmuxSession, windows: [{ ...tmuxWindow, paneList: [tmuxPane] }] });
    const rex = body.find((row: { session: { backend?: string } }) => row.session.backend === 'rex');
    expect(rex.windows).toEqual([]);
    await api.get('/api/windows').query({ session: rex.session.id }).set(auth).expect(502);
  });

  it('writes paste, keys, raw bytes and wheel to the addressed pane only', async () => {
    const { api, writes, restart, replacePane } = await startRex();
    const { pane, rex } = await discover(api);
    await api.post('/api/send').set(auth).send({ pane, text: '汉字\nsecond', enter: true }).expect(200);
    await api.post('/api/keys').set(auth).send({ pane, keys: ['Up', 'C-c'] }).expect(200);
    await api.post('/api/input').set(auth).send({ pane, hex: 'e6b1891b5b44' }).expect(200);
    await api.post('/api/scroll').set(auth).send({ pane, dir: 'up', lines: 2 }).expect(200);
    expect(writes.map(write => write.args.data)).toEqual(['\x1b[200~汉字\nsecond\x1b[201~\r', '\x1b[A\x03', '汉\x1b[D', '\x1b[<64;40;12M\x1b[<64;40;12M']);
    expect(writes.every(write => write.session_id === session && write.block_id === block)).toBe(true);
    await api.post('/api/input').set(auth).send({ pane, hex: 'ff' }).expect(400);
    replacePane();
    await api.post('/api/keys').set(auth).send({ pane, keys: ['C-c'] }).expect(404);
    const replacement = await discover(api);
    expect(replacement.pane).not.toBe(pane);
    restart();
    await api.post('/api/keys').set(auth).send({ pane: replacement.pane, keys: ['Enter'] }).expect(409);
    const restarted = await discover(api);
    expect(restarted.rex.binding).toBe(rex.binding);
    expect(restarted.rex.id).not.toBe(rex.id);
    expect(writes).toHaveLength(4);
  });

  it.each([[9, ''], [1000, '\x1b[<0;15;9m']])('writes mode %i clicks and positioned wheel through shared routes', async (mouseMode, release) => {
    const { api, writes } = await startRex({ mouseMode });
    const { pane } = await discover(api);
    await api.post('/api/input').set(auth).send({ pane, click: { col: 15, row: 9 } }).expect(200, { ok: true });
    await api.post('/api/scroll').set(auth).send({ pane, dir: 'down', lines: 2, point: { col: 80, row: 24 } }).expect(200, { ok: true });
    await api.post('/api/input').set(auth).send({ pane, click: { col: 15, row: 25 } }).expect(200, { ok: false, reason: 'no-mouse' });
    expect(writes.map(write => write.args.data)).toEqual([`\x1b[<0;15;9M${release}`, '\x1b[<65;80;24M'.repeat(2)]);
  });

  it('refuses structured pointer input when Rex has not negotiated SGR', async () => {
    const { api, writes } = await startRex({ sgrMouse: false });
    const { pane } = await discover(api);
    const point = { col: 1, row: 1 };
    await api.post('/api/input').set(auth).send({ pane, click: point }).expect(200, { ok: false, reason: 'no-mouse' });
    await api.post('/api/scroll').set(auth).send({ pane, dir: 'up', point }).expect(200, { ok: false, reason: 'no-mouse' });
    expect(writes).toEqual([]);
  });

  it('refuses a pane detached from its addressed window while preparing the write', async () => {
    let movePane: (() => void) | undefined;
    const fixture = await startRex({ modes: async () => { movePane?.(); } });
    const { pane } = await discover(fixture.api);
    movePane = fixture.movePane;
    await fixture.api.post('/api/keys').set(auth).send({ pane, keys: ['Up'] }).expect(404);
    expect(fixture.writes).toEqual([]);
  });

  it('drops an HTTP request that disconnects while waiting behind a pane write', async () => {
    let release!: () => void;
    const writeGate = new Promise<void>(resolve => { release = resolve; });
    let arrived!: () => void;
    const queued = new Promise<void>(resolve => { arrived = resolve; });
    let disconnected!: () => void;
    const closed = new Promise<void>(resolve => { disconnected = resolve; });
    const { api, writes } = await startRex({ writeGate, inspect: (req, res, next) => {
      if (req.body?.text === 'cancelled') {
        res.once('close', disconnected);
        arrived();
      }
      next();
    } });
    const { pane } = await discover(api);
    const first = api.post('/api/send').set(auth).send({ pane, text: 'first' }).expect(200).then(() => {});
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    const cancelled = api.post('/api/send').set(auth).send({ pane, text: 'cancelled' });
    cancelled.end(() => {});
    await queued;
    cancelled.abort();
    await closed;
    release();
    await first;
    await api.post('/api/send').set(auth).send({ pane, text: 'next' }).expect(200);
    expect(writes.map(value => value.args.data)).toEqual(['\x1b[200~first\x1b[201~', '\x1b[200~next\x1b[201~']);
  });

  it('does not dispatch when the input deadline elapsed before its timer callback ran', async () => {
    const actualNow = performance.now.bind(performance);
    let elapsed = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => actualNow() + elapsed);
    try {
      const { api, writes } = await startRex({ modes: async () => { elapsed = 8_000; } });
      const { pane } = await discover(api);
      await api.post('/api/send').set(auth).send({ pane, text: 'late' }).expect(504);
      expect(writes).toEqual([]);
    } finally { clock.mockRestore(); }
  });
});
