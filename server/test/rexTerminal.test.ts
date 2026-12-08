import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import express from 'express';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { createApiRouter } from '../src/httpApi.js';
import * as tmux from '../src/tmux/commands.js';

const session = 'session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
const window = 'window:975efde3-0fa4-45df-bea1-364dc6d4b0e0';
const block = 'block:86db1c30-93fe-4b31-8fdd-4c562ffd2212';
const instance = '8067a73d-cbef-4c94-9a9b-3dddd03103cc';
const host = 'f891593f-35e0-40ec-ad62-b43108849a66';
const tmuxWrites = vi.fn(async () => {});
const tmuxSession = { id: '$1', name: 'shared' };
const tmuxWindow = { id: '@1', name: 'tmux window', width: 80, height: 24, panes: 1, active: true, activePaneId: '%1' };
const tmuxPane = { id: '%1', index: 0, active: true, width: 80, height: 24, command: 'sh', cwd: '/tmp', left: 0, top: 0 };
const binding = `rex:${session}`;
const auth = { Authorization: 'Bearer good' };

function app(socket?: string, inspect?: RequestHandler) {
  const api = express();
  if (inspect) api.use(express.json(), inspect);
  api.use('/api', createApiRouter({ token: 'good', ...(socket ? { rexSocket: socket } : {}), commands: {
    ...tmux, listSessions: async () => [tmuxSession], listWindows: async () => [tmuxWindow],
    listAllPanes: async () => [{ ...tmuxPane, tty: '/dev/pts/1', windowId: tmuxWindow.id }],
    exitCopyModeIfActive: async () => {}, sendKey: tmuxWrites,
  } }));
  return request(api);
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function startRex({ inspect, writeGate, modes, attachError }: {
  inspect?: RequestHandler; writeGate?: Promise<void>; modes?: () => Promise<void>; attachError?: boolean;
} = {}) {
  const directory = mkdtempSync('/tmp/hm-rex-');
  const path = join(directory, 'rex server.sock');
  const server = createServer();
  const sockets = new WebSocketServer({ server, path: '/api/control' });
  const writes: Array<{ session_id: string; block_id: string; args: { data: string } }> = [];
  let epoch = instance;
  let activeBlock = block;
  let activeWindow = window;
  sockets.on('connection', (socket) => {
    let attached = false;
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'hello') {
        expect(message.api_revision).toBe(31);
        expect(socket.protocol).toBe('rex.control.v1');
        socket.send(JSON.stringify({ type: 'welcome', api_revision: 31 }));
        return;
      }
      const { method, id, payload } = message;
      const reply = (value: unknown) => socket.send(JSON.stringify({ type: 'response', id, payload: value }));
      switch (method) {
        case 'server.status': return reply({ instance_id: epoch, host_id: host });
        case 'session.list': return reply({ sessions: [{ session_id: session, label: 'shared' }] });
        case 'session.view':
        case 'session.attach': {
          expect(payload).toEqual({ session_id: session });
          if (attachError && method === 'session.attach') {
            socket.send(JSON.stringify({ type: 'response', id, error: { code: 'internal' } }));
            return;
          }
          attached = true;
          const view = { session_id: session, windows: [{ window_id: activeWindow, label: 'shell', layers: [{ blocks: [
            { block_id: activeBlock, label: 'Rex shell', creator_name: 'com.superlogical.terminal', host_id: host },
            { block_id: 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fbd', label: 'Files', creator_name: 'com.superlogical.fs', host_id: host },
            { block_id: 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe', label: 'Remote', creator_name: 'com.superlogical.terminal', host_id: 'another-host' },
          ] }] }] };
          return reply(method === 'session.view' ? view : { client_id: 'client:fixture', view });
        }
        case 'com.superlogical.terminal.size':
          expect(attached).toBe(true);
          return reply({ columns: 80, rows: 24 });
        case 'com.superlogical.terminal.modes':
          expect(attached).toBe(true);
          void (modes?.() ?? Promise.resolve()).then(() => reply({ screen: 'alternate', modes: [{ name: 'cursor_visible', number: 25, set: false }, { name: 'bracketed_paste', number: 2004, set: true }, { name: 'mouse', number: 1000, set: true }, { name: 'sgr_mouse', number: 1006, set: true }] }));
          return;
        case 'com.superlogical.terminal.process': return reply({ foreground: { cwd: '/rex/fixture' } });
        case 'com.superlogical.terminal.format':
          expect(attached).toBe(true);
          expect(payload.block_id).toBe(block);
          return reply({ content: '\r\n\x1b[2C\x1b[42mALT_HM\x1b[0m\r\n\x1b[4;7H' });
        case 'com.superlogical.terminal.write':
          expect(attached).toBe(true);
          writes.push(payload);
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
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  });
  return { api: app(path, inspect), writes, movePane: () => { activeWindow = 'window:ab39f690-43db-4cbe-a0a4-f8a7472b6fba'; }, replacePane: () => { activeBlock = 'block:ab39f690-43db-4cbe-a0a4-f8a7472b6fba'; }, restart: () => { epoch = 'different-server-instance'; } };
}

async function discover(api: ReturnType<typeof app>) {
  const { body: sessions } = await api.get('/api/sessions').set(auth).expect(200);
  expect(sessions).toContainEqual(tmuxSession);
  const rex = sessions.find((row: { backend?: string }) => row.backend === 'rex');
  expect(rex).toMatchObject({ name: 'shared', binding, capabilities: { snapshot: true, live: false, input: true, cwd: true, manage: false } });
  const { body: windows } = await api.get('/api/windows').query({ session: rex.id }).set(auth).expect(200);
  expect(windows).toHaveLength(1);
  expect(windows[0]).toMatchObject({ name: 'shell', panes: 1 });
  const { body: panes } = await api.get('/api/panes').query({ window: windows[0].id }).set(auth).expect(200);
  expect(panes).toHaveLength(1);
  return { rex, pane: panes[0].id };
}

describe('shared terminal routes', () => {
  it('keeps tmux available without Rex or when Rex cannot be reached', async () => {
    await app().get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    const configured = app('/tmp/configured-rex.sock');
    await configured.get('/api/sessions').expect(401);
    await configured.get('/api/sessions').set(auth).expect(200, [tmuxSession]);
    await configured.post('/api/keys').set(auth).send({ pane: '%19', keys: ['Enter'] }).expect(200);
    expect(tmuxWrites).toHaveBeenCalledWith('%19', 'Enter');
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
