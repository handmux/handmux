import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { tmpHome } from './tmphome.js';
import request from 'supertest';
import express from 'express';
import * as tmuxCommands from '../src/tmux/commands.js';
import * as agentScan from '../src/agents/scanUtils.js';
import * as agentProcess from '../src/agent-runtime/tmuxRuntime.js';
import { expressAuth } from '../src/auth.js';
import { createTerminalBackends } from '../src/terminalBackends.js';
import { createApiRouter } from '../src/httpApi.js';
import { writeCache } from '../src/cli/updateCheck.js';
import { installPiExtension, piExtensionFile } from '../src/cli/piExtension.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function appWith(commands, workspace) {
  const app = express();
  app.use('/api', createApiRouter({ token: 'good', commands, workspace }));
  return app;
}
const auth = (r) => r.set('Authorization', 'Bearer good');

const windowSession = { id: '$0', name: 'main', epoch: '1:100' };
const baseCommands = {
  listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }]),
  listWindows: vi.fn(async () => [{ id: '@1', name: 'w', active: true, panes: 2 }]),
  listPanes: vi.fn(async () => [{ id: '%1', active: true, width: 80, height: 24, command: 'zsh', cwd: '/home/u/proj' }]),
  capturePane: vi.fn(async () => 'history-text'),
  paneInfo: vi.fn(async () => ({ width: 80, height: 24, cursorX: 0, cursorY: 23, cursorVisible: false, altScreen: false, mouseAware: false, mouseSgr: false })),
  exitCopyModeIfActive: vi.fn(async () => {}),
  sendText: vi.fn(async () => {}),
  sendHexInput: vi.fn(async () => {}),
  sendEnter: vi.fn(async () => {}),
  sendKey: vi.fn(async () => {}),
  sendWheel: vi.fn(async () => {}),
  resizeWindow: vi.fn(async () => {}),
  resizePane: vi.fn(async () => {}),
  getWindowLayout: vi.fn(async () => 'c89a,200x50,0,0{100x50,0,0,1,99x50,101,0,2}'),
  applyWindowLayout: vi.fn(async () => {}),
  restoreWindowSize: vi.fn(async () => {}),
  newSession: vi.fn(async () => ({ id: '$7' })),
  paneCurrentPath: vi.fn(async () => '/home/u/proj'),
  newWindow: vi.fn(async () => ({ id: '@9' })),
  renameSession: vi.fn(async () => {}),
  renameWindow: vi.fn(async () => {}),
  sessionWindowCount: vi.fn(async () => 2),
  killWindow: vi.fn(async () => {}),
  swapWindows: vi.fn(async () => {}),
  splitPane: vi.fn(async () => '%91'),
  windowPaneCount: vi.fn(async () => 2),
  killPane: vi.fn(async () => {}),
};

describe('REST API', () => {
  it('scopes the optional shell hint to a tmux session or the global defaults', async () => {
    const defaultShellName = vi.fn().mockResolvedValueOnce('zsh').mockRejectedValueOnce(new Error('no server'));
    const api = request(appWith({ ...baseCommands, defaultShellName }));
    await api.get('/api/default-shell').expect(401);
    await auth(api.get('/api/default-shell?session=bad')).expect(400);
    expect(defaultShellName).not.toHaveBeenCalled();
    await auth(api.get('/api/default-shell?session=%242')).expect(200, { shell: 'zsh' });
    expect(defaultShellName).toHaveBeenCalledWith('$2');
    await auth(api.get('/api/default-shell')).expect(200, { shell: null });
    expect(defaultShellName).toHaveBeenLastCalledWith(undefined);
  });

  it('shares ordinary and legacy layout reads while explicit reads query the live target', async () => {
    const live = { ...baseCommands, listWindows: vi.fn(async () => []), listPanes: vi.fn(async () => []) };
    const terminalBackends = createTerminalBackends(live, undefined, async () => baseCommands);
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: live, terminalBackends }));
    for (const suffix of ['', '&poll=1']) {
      const panes = await auth(request(app).get('/api/panes?window=@1' + suffix)).expect(200);
      expect(panes.body[0].id).toBe('%1');
      const windows = await auth(request(app).get('/api/windows?session=$0' + suffix)).expect(200);
      expect(windows.body[0].id).toBe('@1');
      await auth(request(app).get('/api/windows?session=$0&session=$1' + suffix)).expect(200);
    }
    expect(live.listWindows).not.toHaveBeenCalled();
    expect(live.listPanes).not.toHaveBeenCalled();
    await auth(request(app).get('/api/panes?window=@1&fresh=1')).expect(200, []);
    await auth(request(app).get('/api/windows?session=$0&fresh=1')).expect(200, []);
    expect(live.listPanes).toHaveBeenCalledWith('@1');
    expect(live.listWindows).toHaveBeenCalledWith('$0');
  });

  it('reads one tmux layout generation for the selected window and navigation, without probing Rex', async () => {
    const readSocket = vi.fn();
    const view = {
      ...baseCommands,
      epoch: '1:100',
      listWindows: async () => [{ id: '@1', name: 'a', panes: 1 }, { id: '@2', name: 'b', panes: 1 }],
      listPanes: async () => [{ id: '%1', command: 'node', tty: 'private' }],
      listAllPanes: vi.fn(async () => [{ windowId: '@2', id: '%2', command: 'zsh', tty: 'private' }]),
    };
    const readLayout = vi.fn(async () => view);
    const terminalBackends = createTerminalBackends(baseCommands, readSocket, readLayout);
    const agentRuntime = { identifyPanes: vi.fn(() => ({ '%1': 'pi' })) };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, terminalBackends, agentRuntime }));
    const url = '/api/panes?window=@1&session=$0&include=windows';
    await request(app).get(url).expect(401);
    const { body } = await auth(request(app).get(url)).expect(200);
    expect(body).toEqual({
      epoch: view.epoch,
      panes: [{ id: '%1', command: 'node', agent: 'pi' }],
      windows: [{ id: '@1', name: 'a', panes: 1 }, { id: '@2', name: 'b', panes: 1, paneList: [{ id: '%2', command: 'zsh' }] }],
    });
    expect(readLayout.mock.calls).toEqual([[false]]);
    expect(readSocket).not.toHaveBeenCalled();
    expect(agentRuntime.identifyPanes).toHaveBeenCalledWith([expect.objectContaining({ paneId: '%1', tty: 'private' })]);
    view.listSessions = async () => [{ id: '$0', name: 'role', projectOwned: true }];
    const project = await auth(request(app).get(url + '&fresh=1&identity=0')).expect(200);
    expect(project.body.epoch).toBe(view.epoch);
    expect(project.body.windows).toEqual(await view.listWindows());
    expect(project.body.panes).toEqual([{ id: '%1', command: 'node', agentIdentityPending: true }]);
    expect(view.listAllPanes).toHaveBeenCalledOnce();
    expect(readLayout).toHaveBeenLastCalledWith(true);
    await auth(request(app).get('/api/panes?window=@1&include=windows')).expect(400);
    await auth(request(app).get('/api/panes?window=@9&session=$0&include=windows')).expect(404);
    expect(agentRuntime.identifyPanes).toHaveBeenCalledOnce();
  });

  it('notifies workspace capture after successful mutations, with immediate empty confirmation for window deletion', async () => {
    const workspace = { requestReconcile: vi.fn(), confirmEmpty: vi.fn(async () => {}) };
    const app = appWith({
      ...baseCommands,
      listSessions: vi.fn(async () => [windowSession]),
      newSession: vi.fn(async () => ({ id: '$7' })),
      newWindow: vi.fn(async () => ({ id: '@9' })),
      renameSession: vi.fn(async () => {}),
      renameWindow: vi.fn(async () => {}),
      swapWindows: vi.fn(async () => 'swapped'),
      splitPane: vi.fn(async () => '%91'),
      killPane: vi.fn(async () => {}),
      killWindow: vi.fn(async () => 'deleted'),
    }, workspace);

    await auth(request(app).post('/api/sessions')).send({ name: 'new' }).expect(201);
    await auth(request(app).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession }).expect(201);
    await auth(request(app).patch('/api/sessions')).send({ id: '$0', name: 'renamed' }).expect(200);
    await auth(request(app).patch('/api/windows')).send({ id: '@1', name: 'renamed' }).expect(200);
    await auth(request(app).post('/api/windows/swap')).send({ a: '@1', b: '@2', expected: windowSession }).expect(200);
    await auth(request(app).post('/api/panes/split')).send({ pane: '%1', dir: 'h' }).expect(201);
    await auth(request(app).delete('/api/panes?pane=%2')).expect(204);
    await auth(request(app).delete('/api/windows?window=@2&scope=window')).send({expected: windowSession}).expect(204);

    expect(workspace.requestReconcile).toHaveBeenCalledTimes(7);
    expect(workspace.confirmEmpty).toHaveBeenCalledOnce();
  });

  it('keeps successful API responses when optional workspace notifications fail', async () => {
    const workspace = {
      requestReconcile: vi.fn(() => { throw new Error('capture unavailable'); }),
      confirmEmpty: vi.fn(async () => { throw new Error('capture unavailable'); }),
    };
    const app = appWith({
      ...baseCommands,
      listSessions: vi.fn(async () => [windowSession]),
      newSession: vi.fn(async () => ({ id: '$7' })),
      killWindow: vi.fn(async () => 'deleted'),
    }, workspace);

    await auth(request(app).post('/api/sessions')).send({ name: 'new' }).expect(201);
    await auth(request(app).delete('/api/windows?window=@2&scope=window')).send({expected: windowSession}).expect(204);
  });

  it('requires auth', async () => {
    await request(appWith(baseCommands)).get('/api/sessions').expect(401);
  });

  it('GET /sessions', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/sessions')).expect(200);
    expect(res.body).toEqual([{ id: '$0', name: 'main' }]);
  });

  it('GET /sessions/topology scopes window and pane reads to requested sessions', async () => {
    const listWindows = vi.fn(async (session) => [{
      id: session === '$0' ? '@1' : '@2', name: session, active: true, panes: 1,
    }]);
    const listAllPanes = vi.fn(async (session) => [{
      windowId: session === '$0' ? '@1' : '@2', id: session === '$0' ? '%1' : '%2',
      index: 0, active: true, command: 'zsh', cwd: '/tmp', tty: '/dev/pts/1',
    }]);
    const cmds = {
      ...baseCommands,
      listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }, { id: '$1', name: 'other' }]),
      listWindows,
      listAllPanes,
    };
    const res = await auth(request(appWith(cmds)).get('/api/sessions/topology?session=%241')).expect(200);
    expect(res.body.map((row) => row.session)).toEqual([
      { id: '$0', name: 'main' }, { id: '$1', name: 'other' },
    ]);
    expect(res.body[0].windows).toEqual([]);
    expect(res.body[1].windows[0].paneList).toEqual([
      expect.objectContaining({ id: '%2', index: 0 }),
    ]);
    expect(listWindows).toHaveBeenCalledTimes(1);
    expect(listWindows).toHaveBeenCalledWith('$1');
    expect(listAllPanes).toHaveBeenCalledTimes(1);
    expect(listAllPanes).toHaveBeenCalledWith('$1');
  });

  it('refreshes session identity only when requested before opening a restored session', async () => {
    const readLayout = vi.fn(async fresh => ({
      ...baseCommands,
      listSessions: async () => [{ id: '$0', name: 'main', logicalId: fresh ? 'replacement' : 'original' }],
      listAllPanes: async () => [],
    }));
    const app = express();
    const terminalBackends = createTerminalBackends(baseCommands, undefined, readLayout);
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, terminalBackends }));
    for (const [suffix, id] of [['', 'original'], ['&fresh=1', 'replacement']]) {
      const res = await auth(request(app).get('/api/sessions/topology?session=%240' + suffix)).expect(200);
      expect(res.body[0].session.logicalId).toBe(id);
    }
    expect(readLayout).toHaveBeenCalledTimes(2);
  });

  it('GET /sessions/topology can refresh only the session roster', async () => {
    const listWindows = vi.fn(async () => [{ id: '@1', name: 'main', active: true, panes: 1 }]);
    const listAllPanes = vi.fn(async () => []);
    const cmds = {
      ...baseCommands,
      listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }]),
      listWindows,
      listAllPanes,
    };
    const res = await auth(request(appWith(cmds)).get('/api/sessions/topology?sessionsOnly=1')).expect(200);
    expect(res.body).toEqual([{ session: { id: '$0', name: 'main' }, windows: [] }]);
    expect(listWindows).not.toHaveBeenCalled();
    expect(listAllPanes).not.toHaveBeenCalled();
  });

  it('returns precise 404s when remembered tmux topology ids no longer exist', async () => {
    const missingSession = {
      ...baseCommands,
      listWindows: vi.fn(async () => { throw new Error("can't find session: $71\n"); }),
    };
    await auth(request(appWith(missingSession)).get('/api/windows?session=$71'))
      .expect(404, { error: 'session not found' });

    const missingWindow = {
      ...baseCommands,
      listPanes: vi.fn(async () => { throw new Error("can't find window: @71\n"); }),
    };
    await auth(request(appWith(missingWindow)).get('/api/panes?window=@71'))
      .expect(404, { error: 'window not found' });
  });

  it('POST /sessions creates a session with a valid new name', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }]), newSession: vi.fn(async () => ({ id: '$7' })) };
    const res = await auth(request(appWith(cmds)).post('/api/sessions')).send({ name: 'new-sess' }).expect(201);
    expect(res.body).toEqual({ id: '$7', name: 'new-sess' });
    expect(cmds.newSession).toHaveBeenCalledWith('new-sess', undefined, undefined);
  });

  it('POST /sessions returns 409 for an existing name and does not create', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }]), newSession: vi.fn(async () => ({ id: '$7' })) };
    await auth(request(appWith(cmds)).post('/api/sessions')).send({ name: 'main' }).expect(409);
    expect(cmds.newSession).not.toHaveBeenCalled();
  });

  it('POST /sessions returns 400 for an invalid name and does not create', async () => {
    const cmds = { ...baseCommands, newSession: vi.fn(async () => ({ id: '$7' })) };
    await auth(request(appWith(cmds)).post('/api/sessions')).send({ name: 'bad name' }).expect(400);
    await auth(request(appWith(cmds)).post('/api/sessions')).send({ name: '会话' }).expect(400);
    expect(cmds.newSession).not.toHaveBeenCalled();
  });

  it('POST /sessions requires auth', async () => {
    await request(appWith(baseCommands)).post('/api/sessions').send({ name: 'x' }).expect(401);
  });

  it('rejects legacy, recycled and project window targets instead of dispatching into a different terminal', async () => {
    const newWindow = vi.fn();
    const listSessions = vi.fn(async () => [windowSession]);
    const app = appWith({ ...baseCommands, newWindow, listSessions });
    const create = expected => auth(request(app).post('/api/windows')).send({
      session: '$0', pane: '%1', expected, cmd: 'echo hi',
    }).expect(409, /TMUX_TOPOLOGY_CHANGED/);
    await create(undefined);
    await create({ ...windowSession, epoch: undefined });
    await create({ ...windowSession, epoch: '2:100' });
    await create({ ...windowSession, name: 'previous' });
    listSessions.mockResolvedValueOnce([{ ...windowSession, projectOwned: true }]);
    await create(windowSession);
    expect(newWindow).not.toHaveBeenCalled();
  });

  it('reports a created session or window even when its startup command is unconfirmed', async () => {
    const app = appWith({ ...baseCommands, listSessions: async () => [windowSession],
      newWindow: async () => ({ id: '@9', startupUnconfirmed: true }),
      newSession: async () => ({ id: '$7', startupUnconfirmed: true }),
    });
    await auth(request(app).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession, cmd: 'echo hi' })
      .expect(201, { id: '@9', startupUnconfirmed: true });
    await auth(request(app).post('/api/sessions')).send({ name: 'test', cmd: 'echo hi' })
      .expect(201, { id: '$7', name: 'test', startupUnconfirmed: true });
  });

  it('POST /windows resolves the pane cwd then creates an auto-named window (no name)', async () => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], paneCurrentPath: vi.fn(async () => '/home/u/proj'), newWindow: vi.fn(async () => ({ id: '@9' })) };
    const res = await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession }).expect(201);
    expect(res.body).toEqual({ id: '@9' });
    expect(cmds.paneCurrentPath).toHaveBeenCalledWith('%1', windowSession);
    expect(cmds.newWindow).toHaveBeenCalledWith(windowSession, '/home/u/proj', undefined, undefined); // blank name → auto-name
  });

  it('POST /windows passes a valid name through to newWindow', async () => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], paneCurrentPath: vi.fn(async () => '/home/u/proj'), newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession, name: 'build-1' }).expect(201);
    expect(cmds.newWindow).toHaveBeenCalledWith(windowSession, '/home/u/proj', 'build-1', undefined);
  });

  it('POST /windows rejects an invalid window name and does not create', async () => {
    const cmds = { ...baseCommands, newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession, name: 'bad name' }).expect(400);
    expect(cmds.newWindow).not.toHaveBeenCalled();
  });

  it('POST /windows forwards a startup command (auto-run in the new window)', async () => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], paneCurrentPath: vi.fn(async () => '/home/u/proj'), newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession, cmd: 'claude -c' }).expect(201);
    expect(cmds.newWindow).toHaveBeenCalledWith(windowSession, '/home/u/proj', undefined, 'claude -c');
  });

  it('POST /windows rejects a startup command with control chars (e.g. a newline) and does not create', async () => {
    const cmds = { ...baseCommands, newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '%1', expected: windowSession, cmd: 'claude\nrm -rf /' }).expect(400);
    expect(cmds.newWindow).not.toHaveBeenCalled();
  });

  it('POST /sessions forwards a startup command', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => []), newSession: vi.fn(async () => ({ id: '$7' })) };
    await auth(request(appWith(cmds)).post('/api/sessions')).send({ name: 'proj', cmd: 'claude' }).expect(201);
    expect(cmds.newSession).toHaveBeenCalledWith('proj', undefined, 'claude');
  });

  it('POST /windows rejects a bad session id and does not create', async () => {
    const cmds = { ...baseCommands, newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: 'main', pane: '%1' }).expect(400);
    expect(cmds.newWindow).not.toHaveBeenCalled();
  });

  it('POST /windows rejects a bad pane id and does not create', async () => {
    const cmds = { ...baseCommands, newWindow: vi.fn(async () => ({ id: '@9' })) };
    await auth(request(appWith(cmds)).post('/api/windows')).send({ session: '$0', pane: '1' }).expect(400);
    expect(cmds.newWindow).not.toHaveBeenCalled();
  });

  it('POST /windows requires auth', async () => {
    await request(appWith(baseCommands)).post('/api/windows').send({ session: '$0', pane: '%1', expected: windowSession }).expect(401);
  });

  it('GET /windows validates session id and returns per-window pane counts', async () => {
    await auth(request(appWith(baseCommands)).get('/api/windows?session=main')).expect(400);
    const res = await auth(request(appWith(baseCommands)).get('/api/windows?session=$0')).expect(200);
    expect(res.body).toEqual([{ id: '@1', name: 'w', active: true, panes: 2 }]);
  });

  it('GET /history returns ansi + size + a content hash', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(res.body).toMatchObject({
      ansi: 'history-text', width: 80, height: 24, historyLines: 0,
    });
    expect(res.body.hash).toEqual(expect.any(String));
    expect(baseCommands.capturePane).toHaveBeenCalledWith('%1', 100);
  });

  it('GET /history restores a blank row from its real tmux cell background', async () => {
    const capturePaneRow = vi.fn(async () => '        \n');
    const cmds = {
      ...baseCommands,
      capturePane: vi.fn(async () => '\x1b[48;5;237m❯ hi   \n        \n\x1b[49mreply\n'),
      capturePaneRow,
      paneInfo: vi.fn(async () => ({
        width: 8, height: 3, cursorX: 0, cursorY: 2, cursorVisible: false,
        altScreen: false, mouseAware: false, mouseSgr: false,
      })),
    };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);

    expect(capturePaneRow).toHaveBeenCalledWith('%1', 1);
    expect(res.body.ansi.split('\n')[1]).toBe('\x1b[49m        ');
  });

  it('GET /history returns 204 when ?since matches the current hash', async () => {
    const app = appWith(baseCommands);
    const first = await auth(request(app).get('/api/history?pane=%1&lines=100')).expect(200);
    const res = await auth(request(app).get(`/api/history?pane=%1&lines=100&since=${first.body.hash}`)).expect(204);
    expect(res.body).toEqual({}); // empty body
  });

  it('GET /history sends a fresh body when ?since does not match', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/history?pane=%1&lines=100&since=stale')).expect(200);
    expect(res.body).toMatchObject({ ansi: 'history-text' });
  });

  it('GET /history reports the cursor as {row,col,vis}, row counted from the bottom of the capture', async () => {
    // 5-row capture, cursor on row 2 (0-based, of a 5-high pane) col 3, visible → 5-1-2 = 2 rows
    // up from the bottom (no trailing blanks trimmed here).
    const cmds = {
      ...baseCommands,
      capturePane: vi.fn(async () => 'r0\nr1\nr2\nr3\nr4\n'),
      paneInfo: vi.fn(async () => ({ width: 80, height: 5, cursorX: 3, cursorY: 2, cursorVisible: true })),
    };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(res.body.cur).toEqual({ row: 2, col: 3, vis: true });
  });

  it('GET /history accounts for capped trailing blank rows when placing the cursor', async () => {
    // A fresh-shell shape: prompt at top, a wall of blank rows below. capTrailingBlankRows keeps only
    // MAX_TRAILING_BLANK of them, so the cursor's distance-from-bottom shrinks by however many were dropped.
    const cmds = {
      ...baseCommands,
      capturePane: vi.fn(async () => `prompt${'\n'.repeat(10)}`), // 'prompt' row + 9 blank rows = 10 rows
      paneInfo: vi.fn(async () => ({ width: 80, height: 10, cursorX: 8, cursorY: 0, cursorVisible: true })),
    };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);
    // raw: 10 rows, cursor 10-1-0 = 9 up. Trim drops 9-1 = 8 trailing blanks → 9-8 = 1 up.
    expect(res.body.cur).toEqual({ row: 1, col: 8, vis: true });
  });

  it('GET /history captures an ALT-screen pane as the exact visible screen — no scrollback, no blank-trim', async () => {
    // An alt-screen (full-screen app) pane has NO scrollback: asking tmux for history (-S -lines) bleeds
    // the MAIN screen's scrollback in above the app, and capping its trailing blank rows mangles the
    // fixed-height screen. So alt panes must be captured as exactly their `height` rows: capturePane with
    // lines=0 (visible only) and NO capTrailingBlankRows.
    const cmds = {
      ...baseCommands,
      // content at the top, real blank rows below — a short full-screen app filling a 6-row pane
      capturePane: vi.fn(async () => 'a0\na1\n\n\n\n\n'),
      paneInfo: vi.fn(async () => ({ width: 80, height: 6, cursorX: 0, cursorY: 1, cursorVisible: true, altScreen: true, mouseAware: false, mouseSgr: false })),
    };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(cmds.capturePane).toHaveBeenCalledWith('%1', 0); // visible screen only, not the requested 100
    expect(res.body.ansi).toBe('a0\na1\n\n\n\n\n');          // trailing blanks kept — the fixed screen is intact
    expect(res.body.alt).toBe(true);
    // cursor on row 1 of 6 → 6-1-1 = 4 up from the bottom; no trim, so no extra adjustment
    expect(res.body.cur).toEqual({ row: 4, col: 0, vis: true });
  });

  it('GET /history: a bare cursor move (same text) is a FRESH frame, not a 204', async () => {
    // left/right moves the cursor but not the text — folding the cursor into the hash means the move
    // still yields a new frame, so the client can re-place the cursor (otherwise it'd never track).
    const at = (x) => ({
      ...baseCommands,
      capturePane: vi.fn(async () => 'same-text\n'),
      paneInfo: vi.fn(async () => ({ width: 80, height: 1, cursorX: x, cursorY: 0, cursorVisible: true })),
    });
    const a = await auth(request(appWith(at(2))).get('/api/history?pane=%1&lines=100')).expect(200);
    const b = await auth(request(appWith(at(5))).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(a.body.hash).not.toEqual(b.body.hash);            // cursor moved → different hash
    // and the old hash no longer matches → no 204, a fresh body comes back
    await auth(request(appWith(at(5))).get(`/api/history?pane=%1&lines=100&since=${a.body.hash}`)).expect(200);
  });

  it('GET /history gzip-compresses the body when the client accepts gzip', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/history?pane=%1&lines=100'))
      .set('Accept-Encoding', 'gzip').expect(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.body).toMatchObject({ ansi: 'history-text', width: 80, height: 24 }); // supertest gunzips transparently
  });

  it('GET /history caps the empty grid below the cursor (a fresh shell stays visible, not pushed off-screen)', async () => {
    // capture-pane of a fresh shell: a prompt at the top, then a wall of blank rows down to the pane bottom.
    const cmds = { ...baseCommands, capturePane: vi.fn(async () => 'admin@host %\n\n\n\n\n\n') };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(res.body.ansi).toBe('admin@host %\n\n'); // 5 trailing blanks → capped to MAX_TRAILING_BLANK (1)
  });

  it('POST /send sends text then Enter', async () => {
    await auth(request(appWith(baseCommands)).post('/api/send'))
      .send({ pane: '%1', text: 'ls', enter: true }).expect(200);
    expect(baseCommands.sendText).toHaveBeenCalledWith('%1', 'ls');
    expect(baseCommands.sendEnter).toHaveBeenCalledWith('%1');
  });

  it('POST /send with an empty box sends a bare Enter (the merged 发送 submit)', async () => {
    const cmds = { ...baseCommands, sendText: vi.fn(async () => {}), sendEnter: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).post('/api/send'))
      .send({ pane: '%1', enter: true }).expect(200);
    expect(cmds.sendText).toHaveBeenCalledWith('%1', '');
    expect(cmds.sendEnter).toHaveBeenCalledWith('%1');
  });

  it.each([
    ['/api/input', { hex: '61' }, ['exit-copy', 'hex']],
    ['/api/input', { click: { col: 3, row: 4 } }, ['mouse-state', 'hex']],
    ['/api/scroll', { dir: 'down', lines: 3, point: { col: 3, row: 4 } }, ['mouse-state', 'wheel']],
  ])('serializes %s %j behind a text submission for the same pane', async (endpoint, payload, eventsAfterText) => {
    const events = [];
    let releaseText;
    let markTextStarted;
    const textStarted = new Promise((resolve) => { markTextStarted = resolve; });
    const textGate = new Promise((resolve) => { releaseText = resolve; });
    const cmds = {
      ...baseCommands,
      exitCopyModeIfActive: vi.fn(async () => { events.push('exit-copy'); }),
      sendText: vi.fn(async () => {
        events.push('text');
        markTextStarted();
        await textGate;
      }),
      sendEnter: vi.fn(async () => { events.push('enter'); }),
      sendHexInput: vi.fn(async () => { events.push('hex'); }),
      paneInfo: vi.fn(async () => {
        events.push('mouse-state');
        return { width: 80, height: 24, altScreen: true, mouseAware: true, mouseSgr: true };
      }),
      sendWheel: vi.fn(async () => { events.push('wheel'); }),
    };
    const app = appWith(cmds);
    const sendRequest = auth(request(app).post('/api/send'))
      .send({ pane: '%1', text: 'hello', enter: true });
    const sendPromise = Promise.resolve(sendRequest);
    await textStarted;

    const inputRequest = auth(request(app).post(endpoint))
      .send({ pane: '%1', ...payload });
    const inputPromise = Promise.resolve(inputRequest);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(['exit-copy', 'text']);

    releaseText();
    await Promise.all([sendPromise, inputPromise]);
    expect(events).toEqual(['exit-copy', 'text', 'enter', ...eventsAfterText]);
  });

  it('POST /input exits copy mode and sends validated hex bytes', async () => {
    await auth(request(appWith(baseCommands)).post('/api/input'))
      .send({ pane: '%1', hex: '61e4bda0e5a5bd0d' }).expect(200);
    expect(baseCommands.exitCopyModeIfActive).toHaveBeenCalledWith('%1');
    expect(baseCommands.sendHexInput).toHaveBeenCalledWith('%1', '61e4bda0e5a5bd0d');
  });

  it('POST /input reports a click in the addressed mouse-reporting cell', async () => {
    const cmds = {
      ...baseCommands,
      paneInfo: vi.fn(async () => ({ width: 80, height: 24, altScreen: true, mouseAware: true, mouseSgr: true })),
      sendHexInput: vi.fn(async () => {}),
    };
    const api = request(appWith(cmds));
    const click = { col: 15, row: 9 };
    await api.post('/api/input').send({ pane: '%1', click }).expect(401);
    await auth(api.post('/api/input')).send({ pane: '%1', click }).expect(200, { ok: true });
    await auth(api.post('/api/input')).send({ pane: '%1', click, hex: '61' }).expect(400);
    for (const invalid of [null, [], { col: '15', row: 9 }, { col: 0, row: 9 }, { col: 1.5, row: 9 }]) {
      await auth(api.post('/api/input')).send({ pane: '%1', click: invalid }).expect(400);
    }
    await auth(api.post('/api/input')).send({ pane: '%1', click: { col: 81, row: 9 } }).expect(200, { ok: false, reason: 'no-mouse' });
    cmds.paneInfo.mockResolvedValueOnce({ width: 80, height: 24, altScreen: false, mouseAware: true, mouseSgr: true });
    await auth(api.post('/api/input')).send({ pane: '%1', click }).expect(200, { ok: false, reason: 'no-mouse' });
    expect(cmds.sendHexInput.mock.calls).toEqual([['%1', Buffer.from('\x1b[<0;15;9M\x1b[<0;15;9m').toString('hex')]]);
  });

  it('POST /input returns an actionable 404 token when the target pane disappeared', async () => {
    const cmds = {
      ...baseCommands,
      exitCopyModeIfActive: vi.fn(async () => {
        throw new Error("can't find pane: %1");
      }),
    };
    await auth(request(appWith(cmds)).post('/api/input'))
      .send({ pane: '%1', hex: '61' })
      .expect(404, { error: 'pane not found' });
  });

  it.each([
    [{ pane: 'main', hex: '61' }, 'bad pane id'],
    [{ pane: '%1', hex: '' }, 'bad input bytes'],
    [{ pane: '%1', hex: '6' }, 'bad input bytes'],
    [{ pane: '%1', hex: 'zz' }, 'bad input bytes'],
    [{ pane: '%1', hex: '61'.repeat(16385) }, 'bad input bytes'],
  ])('POST /input rejects invalid data %#', async (body, error) => {
    const res = await auth(request(appWith(baseCommands)).post('/api/input')).send(body).expect(400);
    expect(res.body.error).toBe(error);
  });

  it('POST /resize validates window id and clamps size', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ window: 'main', cols: 50, rows: 20 }).expect(400);
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ window: '@1', cols: 5, rows: 99 }).expect(200);
    expect(baseCommands.resizeWindow).toHaveBeenCalledWith('@1', 20, 99); // cols clamped to >=20
  });

  it('POST /resize resizes a window height without forcing its width', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ window: '@1', rows: 30 }).expect(200);
    expect(baseCommands.resizeWindow).toHaveBeenCalledWith('@1', null, 30);
  });

  it('POST /resize with a pane resizes only that pane', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ pane: '%1', cols: 60 }).expect(200);
    expect(baseCommands.resizePane).toHaveBeenCalledWith('%1', 60, null);
  });

  it('POST /resize with rows resizes only a pane height and clamps it to the tmux minimum', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ pane: '%1', rows: 2 }).expect(200);
    expect(baseCommands.resizePane).toHaveBeenCalledWith('%1', null, 5);
  });

  it('POST /resize rejects a pane request with no dimensions', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ pane: '%1' }).expect(400);
  });

  it('GET /layout returns the window layout', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/layout?window=@1')).expect(200);
    expect(res.body.layout).toContain('200x50');
  });

  it('POST /layout restores the pane arrangement without changing window sizing', async () => {
    const commands = {
      ...baseCommands,
      applyWindowLayout: vi.fn(async () => {}),
      restoreWindowSize: vi.fn(async () => {}),
    };
    await auth(request(appWith(commands)).post('/api/layout'))
      .send({ window: '@1', layout: 'c89a,200x50,0,0{...}' }).expect(200);
    expect(commands.applyWindowLayout).toHaveBeenCalledWith('@1', 'c89a,200x50,0,0{...}');
    expect(commands.restoreWindowSize).not.toHaveBeenCalled();
  });

  it.each([
    [{ window: 'main', layout: 'valid' }, 'bad window id'],
    [{ window: '@1', layout: '' }, 'bad window layout'],
  ])('POST /layout rejects invalid input %#', async (body, error) => {
    const res = await auth(request(appWith(baseCommands)).post('/api/layout')).send(body).expect(400);
    expect(res.body.error).toBe(error);
  });

  it('POST /resize with auto restores layout then client sizing', async () => {
    await auth(request(appWith(baseCommands)).post('/api/resize'))
      .send({ window: '@1', auto: true, layout: 'c89a,200x50,0,0{...}' }).expect(200);
    expect(baseCommands.applyWindowLayout).toHaveBeenCalledWith('@1', 'c89a,200x50,0,0{...}');
    expect(baseCommands.restoreWindowSize).toHaveBeenCalledWith('@1');
  });

  it('POST /keys rejects keys outside allowlist', async () => {
    await auth(request(appWith(baseCommands)).post('/api/keys'))
      .send({ pane: '%1', keys: ['rm-rf'] }).expect(400);
    await auth(request(appWith(baseCommands)).post('/api/keys'))
      .send({ pane: '%1', keys: ['Up', 'Enter'] }).expect(200);
    expect(baseCommands.sendKey).toHaveBeenCalledWith('%1', 'Up');
  });

  it('POST /keys accepts BTab (Shift+Tab) and C-r (Ctrl+R)', async () => {
    await auth(request(appWith(baseCommands)).post('/api/keys'))
      .send({ pane: '%1', keys: ['BTab', 'C-r'] }).expect(200);
    expect(baseCommands.sendKey).toHaveBeenCalledWith('%1', 'BTab');
    expect(baseCommands.sendKey).toHaveBeenCalledWith('%1', 'C-r');
  });

  it('POST /keys accepts C-o (Ctrl+O) and C-e (Ctrl+E)', async () => {
    await auth(request(appWith(baseCommands)).post('/api/keys'))
      .send({ pane: '%1', keys: ['C-o', 'C-e'] }).expect(200);
    expect(baseCommands.sendKey).toHaveBeenCalledWith('%1', 'C-o');
    expect(baseCommands.sendKey).toHaveBeenCalledWith('%1', 'C-e');
  });

  it('GET /history exposes alt + mouseAware so the client can pick wheel-scroll vs hint', async () => {
    const cmds = { ...baseCommands, paneInfo: vi.fn(async () => ({ width: 80, height: 24, cursorX: 0, cursorY: 23, cursorVisible: false, altScreen: true, mouseAware: true, mouseSgr: true })) };
    const res = await auth(request(appWith(cmds)).get('/api/history?pane=%1&lines=100')).expect(200);
    expect(res.body).toMatchObject({ alt: true, mouseAware: true });
  });

  it('POST /scroll injects wheel events at the pane centre when the app is mouse-reporting', async () => {
    const cmds = { ...baseCommands, paneInfo: vi.fn(async () => ({ width: 80, height: 24, altScreen: true, mouseAware: true, mouseSgr: true })), sendWheel: vi.fn(async () => {}) };
    const res = await auth(request(appWith(cmds)).post('/api/scroll')).send({ pane: '%1', dir: 'down', lines: 3 }).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(cmds.sendWheel).toHaveBeenCalledWith('%1', 'down', 3, { sgr: true, col: 40, row: 12 });
  });

  it.each([true, false])('POST /scroll uses a valid supplied point with SGR=%s', async (mouseSgr) => {
    const cmds = { ...baseCommands, paneInfo: vi.fn(async () => ({ width: 120, height: 24, altScreen: true, mouseAware: true, mouseSgr })), sendWheel: vi.fn(async () => {}) };
    const api = request(appWith(cmds));
    const input = { pane: '%1', dir: 'up', lines: 3 };
    await auth(api.post('/api/scroll')).send({ ...input, point: { col: 100, row: 23 } }).expect(200, { ok: true });
    await auth(api.post('/api/scroll')).send({ ...input, point: { col: 100, row: 25 } }).expect(200, { ok: false, reason: 'no-mouse' });
    await auth(api.post('/api/scroll')).send({ ...input, point: { col: 2, row: Number.MAX_SAFE_INTEGER + 1 } }).expect(400);
    expect(cmds.sendWheel.mock.calls).toEqual([['%1', 'up', 3, { sgr: mouseSgr, col: 100, row: 23 }]]);
  });

  it('POST /scroll REFUSES to inject when the pane is not mouse-reporting (bytes would leak as text)', async () => {
    const cmds = { ...baseCommands, paneInfo: vi.fn(async () => ({ width: 80, height: 24, altScreen: true, mouseAware: false, mouseSgr: false })), sendWheel: vi.fn(async () => {}) };
    const res = await auth(request(appWith(cmds)).post('/api/scroll')).send({ pane: '%1', dir: 'up', lines: 2 }).expect(200);
    expect(res.body).toEqual({ ok: false, reason: 'no-mouse' });
    expect(cmds.sendWheel).not.toHaveBeenCalled();
  });

  it('POST /scroll rejects a bad direction / pane id', async () => {
    await auth(request(appWith(baseCommands)).post('/api/scroll')).send({ pane: '%1', dir: 'sideways' }).expect(400);
    await auth(request(appWith(baseCommands)).post('/api/scroll')).send({ pane: 'nope', dir: 'up' }).expect(400);
  });

  it('checks the original session against fresh identity and ownership for both legacy and pinned actions', async () => {
    const original = { id: '$0', name: 'main', logicalId: 'logical', epoch: '1:100' };
    const commands = { ...baseCommands, killSession: vi.fn(), renameSession: vi.fn() };
    let live = original;
    const terminalBackends = createTerminalBackends(commands, undefined, async fresh => ({
      ...commands, listSessions: async () => [fresh ? live : original],
    }));
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands, terminalBackends }));
    for (const change of [{ name: 'other' }, { id: '$1' }, { epoch: '2:100' }, { logicalId: 'replacement' }, { projectOwned: true }]) {
      live = { ...original, ...change };
      for (const expected of [undefined, original]) {
        await auth(request(app).delete('/api/sessions?session=%240')).send({ expected }).expect(412);
        await auth(request(app).patch('/api/sessions')).send({ id: '$0', name: 'next', expected }).expect(412);
      }
    }
    live = original;
    await auth(request(app).delete('/api/sessions?session=%240')).send({ expected: { ...original, name: 'stale' } }).expect(412);
    expect(commands.killSession).not.toHaveBeenCalled();
    expect(commands.renameSession).not.toHaveBeenCalled();
    await auth(request(app).delete('/api/sessions?session=%240')).send({ expected: original }).expect(204);
    expect(commands.killSession).toHaveBeenCalledWith('$0', original);
  });

  it('PATCH /sessions renames when the new name is valid and free', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }, { id: '$1', name: 'other' }]), renameSession: vi.fn(async () => {}) };
    const res = await auth(request(appWith(cmds)).patch('/api/sessions')).send({ id: '$0', name: 'prod' }).expect(200);
    expect(res.body).toEqual({ id: '$0', name: 'prod' });
    expect(cmds.renameSession).toHaveBeenCalledWith('$0', 'prod', { id: '$0', name: 'main' });
  });

  it('PATCH /sessions allows renaming to the SAME name (the collision check excludes itself)', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }]), renameSession: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).patch('/api/sessions')).send({ id: '$0', name: 'main' }).expect(200);
    expect(cmds.renameSession).toHaveBeenCalledWith('$0', 'main', { id: '$0', name: 'main' });
  });

  it('PATCH /sessions returns 409 when another session already has the name', async () => {
    const cmds = { ...baseCommands, listSessions: vi.fn(async () => [{ id: '$0', name: 'main' }, { id: '$1', name: 'other' }]), renameSession: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).patch('/api/sessions')).send({ id: '$0', name: 'other' }).expect(409);
    expect(cmds.renameSession).not.toHaveBeenCalled();
  });

  it('PATCH /sessions rejects a bad id or bad name', async () => {
    const cmds = { ...baseCommands, renameSession: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).patch('/api/sessions')).send({ id: 'main', name: 'ok' }).expect(400);
    await auth(request(appWith(cmds)).patch('/api/sessions')).send({ id: '$0', name: 'bad name' }).expect(400);
    expect(cmds.renameSession).not.toHaveBeenCalled();
  });

  it('PATCH /windows renames a window with a valid name', async () => {
    const cmds = { ...baseCommands, renameWindow: vi.fn(async () => {}) };
    const res = await auth(request(appWith(cmds)).patch('/api/windows')).send({ id: '@1', name: 'build' }).expect(200);
    expect(res.body).toEqual({ id: '@1', name: 'build' });
    expect(cmds.renameWindow).toHaveBeenCalledWith('@1', 'build');
  });

  it('PATCH /windows rejects a bad id or bad name', async () => {
    const cmds = { ...baseCommands, renameWindow: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).patch('/api/windows')).send({ id: 'w', name: 'ok' }).expect(400);
    await auth(request(appWith(cmds)).patch('/api/windows')).send({ id: '@1', name: '会话' }).expect(400);
    expect(cmds.renameWindow).not.toHaveBeenCalled();
  });

  it.each(['window', 'session'])('DELETE /windows passes the confirmed %s scope and verified session to tmux', async scope => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], killWindow: vi.fn(async () => 'deleted') };
    await auth(request(appWith(cmds)).delete('/api/windows?window=@2').query({scope})).send({expected: windowSession}).expect(204);
    expect(cmds.killWindow).toHaveBeenCalledWith('@2', windowSession, scope);
  });

  it('DELETE /windows rejects stale, legacy, project-owned and linked tmux targets', async () => {
    const workspace = { confirmEmpty: vi.fn() };
    const killWindow = vi.fn().mockResolvedValueOnce('stale').mockResolvedValueOnce('linked');
    let live = windowSession;
    const api = request(appWith({ ...baseCommands, listSessions: async () => [live], killWindow }, workspace));
    const remove = (expected, scope = 'window') =>
      auth(api.delete('/api/windows?window=@2').query({scope})).send({expected}).expect(409);
    await auth(api.delete('/api/windows?window=@2')).expect(409);
    await remove({id:'$0',name:'main'});
    await remove(windowSession, 'bad');
    for (const change of [{name:'new'}, {epoch:'1:101'}, {projectOwned:true}]) {
      live = { ...windowSession, ...change };
      await remove(windowSession);
    }
    expect(killWindow).not.toHaveBeenCalled();
    live = windowSession;
    expect((await remove(windowSession)).body.code).toBe('TMUX_TOPOLOGY_CHANGED');
    expect((await remove(windowSession)).body.code).toBe('TMUX_WINDOW_LINKED');
    expect(workspace.confirmEmpty).not.toHaveBeenCalled();
  });

  it('DELETE /windows rejects a bad window id', async () => {
    const cmds = { ...baseCommands, killWindow: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).delete('/api/windows?window=2')).expect(400);
    expect(cmds.killWindow).not.toHaveBeenCalled();
  });

  it('POST /windows/transfer checks both independent session generations and preserves the requested scope', async () => {
    const source = windowSession;
    const target = { id: '$2', name: 'other', epoch: source.epoch, logicalId: 'a' };
    const transferWindow = vi.fn().mockResolvedValueOnce('moved').mockResolvedValueOnce('stale').mockResolvedValueOnce('linked');
    const workspace = { requestReconcile: vi.fn() };
    const commands = { ...baseCommands, transferWindow, listSessions: vi.fn(async () => [source, target]) };
    const api = request(appWith(commands, workspace));
    const input = { source, target, window: '@1', before: '@3', last: true };
    const post = changes => auth(api.post('/api/windows/transfer')).send({ ...input, ...changes });
    await api.post('/api/windows/transfer').send(input).expect(401);
    await post({ last: undefined }).expect(400);
    await post({ target: source }).expect(400);
    await post({ before: 'bad' }).expect(400);
    await post({ source: { ...source, epoch: undefined } }).expect(409);
    await post({ target: { ...target, logicalId: 'b' } }).expect(409);
    await post({ target: { ...target, name: 'old' } }).expect(409);
    commands.listSessions.mockResolvedValueOnce([source, { ...target, projectOwned: true }]);
    await post({}).expect(409);
    expect(transferWindow).not.toHaveBeenCalled();
    await post({}).expect(200, { id: '@1' });
    expect(transferWindow).toHaveBeenCalledWith('@1', source, target, '@3', true);
    await post({}).expect(409);
    expect((await post({}).expect(409)).body.code).toBe('TMUX_WINDOW_LINKED');
    expect(workspace.requestReconcile).toHaveBeenCalledOnce();
  });

  it('POST /windows/swap verifies the live owner and reconciles only a confirmed swap', async () => {
    const workspace = { requestReconcile: vi.fn() };
    const swapWindows = vi.fn().mockResolvedValueOnce('swapped').mockResolvedValueOnce('stale')
      .mockRejectedValueOnce(new Error("can't find session: main"));
    const live = { ...windowSession, logicalId: 'live' };
    const listSessions = vi.fn(async () => [live]);
    const api = request(appWith({ ...baseCommands, listSessions, swapWindows }, workspace));
    const post = expected => auth(api.post('/api/windows/swap')).send({ a: '@1', b: '@2', expected });
    for (const expected of [undefined, { id: '$0', name: 'main' }, { ...live, epoch: '1:101' },
      { ...live, name: 'old' }, { ...live, logicalId: 'old' }, { ...live, backend: 'rex' }]) {
      expect((await post(expected).expect(409)).body.code).toBe('TMUX_TOPOLOGY_CHANGED');
    }
    listSessions.mockResolvedValueOnce([{ ...live, projectOwned: true }]);
    await post(live).expect(409);
    expect(swapWindows).not.toHaveBeenCalled();
    await post(windowSession).expect(200, { ok: true });
    expect(swapWindows).toHaveBeenCalledWith('@1', '@2', live);
    await post(live).expect(409);
    await post(live).expect(409);
    expect(workspace.requestReconcile).toHaveBeenCalledOnce();
  });

  it('POST /windows/swap rejects a bad window id and does not swap', async () => {
    const cmds = { ...baseCommands, swapWindows: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).post('/api/windows/swap')).send({ a: '@1', b: 'w' }).expect(400);
    await auth(request(appWith(cmds)).post('/api/windows/swap')).send({ a: '1', b: '@2' }).expect(400);
    expect(cmds.swapWindows).not.toHaveBeenCalled();
  });

  it('POST /windows/swap rejects swapping a window with itself', async () => {
    const cmds = { ...baseCommands, swapWindows: vi.fn(async () => {}) };
    await auth(request(appWith(cmds)).post('/api/windows/swap')).send({ a: '@1', b: '@1' }).expect(400);
    expect(cmds.swapWindows).not.toHaveBeenCalled();
  });

  it('POST /windows/swap requires auth', async () => {
    await request(appWith(baseCommands)).post('/api/windows/swap').send({ a: '@1', b: '@2' }).expect(401);
  });

  it('PATCH /sessions, PATCH /windows and DELETE /windows require auth', async () => {
    await request(appWith(baseCommands)).patch('/api/sessions').send({ id: '$0', name: 'x' }).expect(401);
    await request(appWith(baseCommands)).patch('/api/windows').send({ id: '@1', name: 'x' }).expect(401);
    await request(appWith(baseCommands)).delete('/api/windows?window=@2').expect(401);
  });

  it('GET /panes passes through cwd', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/panes?window=@1')).expect(200);
    expect(res.body[0].cwd).toBe('/home/u/proj');
    expect(res.body[0]).not.toHaveProperty('agent');
    expect(res.body[0]).not.toHaveProperty('tty');
  });

  it('GET /panes includes agent identity in the initial pane response', async () => {
    const commands = {
      ...baseCommands,
      listPanes: vi.fn(async () => [{
        id: '%1', active: true, width: 80, height: 24,
        command: 'codex', cwd: '/home/u/proj', tty: '/dev/ttys001',
      }]),
    };
    const res = await auth(request(appWith(commands)).get('/api/panes?window=@1')).expect(200);
    expect(res.body[0]).toMatchObject({ id: '%1', command: 'codex', agent: 'codex' });
    expect(res.body[0]).not.toHaveProperty('tty');
  });

  it('GET /pane-cwd returns the pane cwd', async () => {
    const res = await auth(request(appWith(baseCommands)).get('/api/pane-cwd?pane=%1')).expect(200);
    expect(res.body).toEqual({ cwd: '/home/u/proj' });
  });

  it('GET /pane-cwd rejects a bad pane id', async () => {
    await auth(request(appWith(baseCommands)).get('/api/pane-cwd?pane=1')).expect(400);
  });

  describe('pane split / close routes', () => {
    it('POST /panes/split splits with the pane cwd and returns the new id', async () => {
      const cmds = { ...baseCommands, paneCurrentPath: vi.fn(async () => '/home/u/proj'), splitPane: vi.fn(async () => '%91') };
      const res = await auth(request(appWith(cmds)).post('/api/panes/split')).send({ pane: '%1', dir: 'h' }).expect(201);
      expect(res.body).toEqual({ id: '%91' });
      expect(cmds.splitPane).toHaveBeenCalledWith('%1', 'h', '/home/u/proj');
    });

    it('POST /panes/split rejects a bad pane id', async () => {
      const cmds = { ...baseCommands };
      await auth(request(appWith(cmds)).post('/api/panes/split')).send({ pane: 'nope', dir: 'h' }).expect(400);
      expect(cmds.splitPane).not.toHaveBeenCalled();
    });

    it('POST /panes/split rejects a bad direction', async () => {
      const cmds = { ...baseCommands };
      await auth(request(appWith(cmds)).post('/api/panes/split')).send({ pane: '%1', dir: 'diag' }).expect(400);
      expect(cmds.splitPane).not.toHaveBeenCalled();
    });

    it('DELETE /panes kills a non-last pane', async () => {
      const cmds = { ...baseCommands, windowPaneCount: vi.fn(async () => 2), killPane: vi.fn(async () => {}) };
      await auth(request(appWith(cmds)).delete('/api/panes?pane=%2')).expect(204);
      expect(cmds.killPane).toHaveBeenCalledWith('%2');
    });

    it('DELETE /panes refuses the last pane (409) and does not kill', async () => {
      const cmds = { ...baseCommands, windowPaneCount: vi.fn(async () => 1), killPane: vi.fn(async () => {}) };
      await auth(request(appWith(cmds)).delete('/api/panes?pane=%2')).expect(409);
      expect(cmds.killPane).not.toHaveBeenCalled();
    });

    it('DELETE /panes rejects a bad pane id', async () => {
      await auth(request(appWith(baseCommands)).delete('/api/panes?pane=nope')).expect(400);
    });
  });
});

function appWithDocs(commands, docs) {
  const app = express();
  app.use('/api', createApiRouter({ token: 'good', commands, docs }));
  return app;
}

describe('POST /sessions with cwd', () => {
  it('validates and passes a picked cwd to newSession', async () => {
    const cmds = { ...baseCommands, newSession: vi.fn(async () => ({ id: '$7' })) };
    const docs = { resolveCwd: vi.fn(async () => ({ real: '/home/u/proj' })) };
    await auth(request(appWithDocs(cmds, docs)).post('/api/sessions').send({ name: 'web', cwd: '/home/u/proj' })).expect(201);
    expect(docs.resolveCwd).toHaveBeenCalledWith('/home/u/proj');
    expect(cmds.newSession).toHaveBeenCalledWith('web', '/home/u/proj', undefined);
  });
  it('rejects an invalid cwd without creating', async () => {
    const cmds = { ...baseCommands, newSession: vi.fn(async () => ({ id: '$7' })) };
    const docs = { resolveCwd: vi.fn(async () => ({ error: 'outside home', status: 400 })) };
    await auth(request(appWithDocs(cmds, docs)).post('/api/sessions').send({ name: 'web', cwd: '/etc' })).expect(400);
    expect(cmds.newSession).not.toHaveBeenCalled();
  });
  it('creates with no cwd (old behavior) when none given', async () => {
    const cmds = { ...baseCommands, newSession: vi.fn(async () => ({ id: '$7' })) };
    await auth(request(appWith(cmds)).post('/api/sessions').send({ name: 'web' })).expect(201);
    expect(cmds.newSession).toHaveBeenCalledWith('web', undefined, undefined);
  });
});

describe('POST /windows with cwd', () => {
  it('validates and passes a picked cwd to newWindow', async () => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], newWindow: vi.fn(async () => ({ id: '@9' })), paneCurrentPath: vi.fn(async () => '/home/u/proj') };
    const docs = { resolveCwd: vi.fn(async () => ({ real: '/home/u/sub' })) };
    await auth(request(appWithDocs(cmds, docs)).post('/api/windows').send({ session: '$0', pane: '%1', expected: windowSession, name: 'build-1', cwd: '/home/u/sub' })).expect(201);
    expect(cmds.newWindow).toHaveBeenCalledWith(windowSession, '/home/u/sub', 'build-1', undefined);
    expect(cmds.paneCurrentPath).toHaveBeenCalledWith('%1', windowSession);
  });
  it('falls back to pane cwd when none given', async () => {
    const cmds = { ...baseCommands, listSessions: async () => [windowSession], newWindow: vi.fn(async () => ({ id: '@9' })), paneCurrentPath: vi.fn(async () => '/home/u/proj') };
    await auth(request(appWith(cmds)).post('/api/windows').send({ session: '$0', pane: '%1', expected: windowSession })).expect(201);
    expect(cmds.newWindow).toHaveBeenCalledWith(windowSession, '/home/u/proj', undefined, undefined);
  });
  it('rejects an invalid cwd without creating', async () => {
    const cmds = { ...baseCommands, newWindow: vi.fn(async () => ({ id: '@9' })) };
    const docs = { resolveCwd: vi.fn(async () => ({ error: 'not a directory', status: 400 })) };
    await auth(request(appWithDocs(cmds, docs)).post('/api/windows').send({ session: '$0', pane: '%1', expected: windowSession, cwd: '/home/u/x' })).expect(400);
    expect(cmds.newWindow).not.toHaveBeenCalled();
  });
});

describe('docs routes', () => {
  function appWithDocs(docs) {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, docs }));
    return app;
  }

  it('GET /file returns the doc + mtimeMs on success (no mtime param → knownMtime null)', async () => {
    const docs = { readDoc: vi.fn(async () => ({ name: 'a.md', type: 'markdown', content: '# x', mtimeMs: 42 })), listDir: vi.fn() };
    const res = await auth(request(appWithDocs(docs)).get('/api/file?path=/home/u/a.md')).expect(200);
    expect(res.body).toEqual({ name: 'a.md', type: 'markdown', content: '# x', mtimeMs: 42 });
    expect(docs.readDoc).toHaveBeenCalledWith('/home/u/a.md', null);
  });

  it('GET /file?mtime= passes the known mtime and returns notModified without content', async () => {
    const docs = { readDoc: vi.fn(async () => ({ name: 'a.md', type: 'markdown', mtimeMs: 99, notModified: true })), listDir: vi.fn() };
    const res = await auth(request(appWithDocs(docs)).get('/api/file?path=/home/u/a.md&mtime=99')).expect(200);
    expect(res.body).toEqual({ name: 'a.md', type: 'markdown', mtimeMs: 99, notModified: true });
    expect(res.body.content).toBeUndefined();
    expect(docs.readDoc).toHaveBeenCalledWith('/home/u/a.md', 99);
  });

  it('GET /file maps the error status from the docs layer', async () => {
    const docs = { readDoc: vi.fn(async () => ({ error: 'not found', status: 404 })), listDir: vi.fn() };
    await auth(request(appWithDocs(docs)).get('/api/file?path=/home/u/nope.md')).expect(404);
  });

  it('GET /dir returns a listing and defaults path to empty string', async () => {
    const docs = { readDoc: vi.fn(), listDir: vi.fn(async () => ({ path: '/home/u', home: '/home/u', parent: null, entries: [] })) };
    const res = await auth(request(appWithDocs(docs)).get('/api/dir')).expect(200);
    expect(res.body.parent).toBeNull();
    expect(docs.listDir).toHaveBeenCalledWith('');
  });

  it('GET /dir maps the error status', async () => {
    const docs = { readDoc: vi.fn(), listDir: vi.fn(async () => ({ error: 'outside home', status: 400 })) };
    await auth(request(appWithDocs(docs)).get('/api/dir?path=/etc')).expect(400);
  });

  it('docs routes require auth', async () => {
    const docs = { readDoc: vi.fn(), listDir: vi.fn() };
    await request(appWithDocs(docs)).get('/api/file?path=/x.md').expect(401);
    await request(appWithDocs(docs)).get('/api/dir').expect(401);
  });
});

describe('POST /dir (mkdir)', () => {
  it('creates a directory and returns its path', async () => {
    const docs = { makeDir: vi.fn(async () => ({ real: '/home/u/proj/new' })) };
    const res = await auth(request(appWithDocs(baseCommands, docs)).post('/api/dir').send({ dir: '/home/u/proj', name: 'new' })).expect(201);
    expect(docs.makeDir).toHaveBeenCalledWith('/home/u/proj', 'new');
    expect(res.body).toMatchObject({ path: '/home/u/proj/new' });
  });
  it('propagates a validation error status', async () => {
    const docs = { makeDir: vi.fn(async () => ({ error: 'exists', status: 409 })) };
    await auth(request(appWithDocs(baseCommands, docs)).post('/api/dir').send({ dir: '/home/u', name: 'dup' })).expect(409);
  });
  it('400 when dir or name missing', async () => {
    const docs = { makeDir: vi.fn() };
    await auth(request(appWithDocs(baseCommands, docs)).post('/api/dir').send({ dir: '/home/u' })).expect(400);
    expect(docs.makeDir).not.toHaveBeenCalled();
  });
});

describe('claude events + push bound', () => {
  function appWithEvents(events, agentRuntime, commands = baseCommands) {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands, events, agentRuntime }));
    return app;
  }

  it('GET /states returns the pane state map (read from the hook state file by events.getStates)', async () => {
    const events = { getStates: async () => ({ '%1': { session: 'proj', kind: 'idle' } }) };
    const res = await auth(request(appWithEvents(events)).get('/api/states')).expect(200);
    expect(res.body).toEqual({ '%1': { session: 'proj', kind: 'idle' } });
  });

  it('scopes Rex inbox by stable binding alongside a same-named tmux session', async () => {
    const session = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const window = '975efde3-0fa4-45df-bea1-364dc6d4b0e0';
    const block = '86db1c30-93fe-4b31-8fdd-4c562ffd2212';
    const binding = `rex:session:${session}`;
    const windowId = `rex:w:instance:${session}:${window}`;
    const paneId = `rex:p:instance:${session}:${window}:${block}`;
    const rex = { paneId, sessionName: binding, sessionLabel: 'work', windowId, windowName: 'Rex shell', currentCommand: 'codex' };
    const tmux = { paneId: '%8', sessionName: 'work', windowId: '@8', windowName: 'tmux shell', currentCommand: 'codex' };
    const runtime = {
      livePanes: async () => [rex, tmux],
      activeRuns: () => [
        { agentId: 'codex', paneId, runId: 'rex-run' },
        { agentId: 'codex', paneId: '%8', runId: 'tmux-run' },
      ],
      inbox: { read: () => ({ revision: 1, records: [], terminalNotifications: [] }) },
    };
    const app = appWithEvents({}, runtime);
    const rexResponse = await auth(request(app).get('/api/states').query({ sessions: binding })).expect(200);
    expect(rexResponse.body).toEqual({
      [paneId]: { session: binding, sessionLabel: 'work', window: windowId, windowName: 'Rex shell', agent: 'codex', kind: null, msg: '' },
    });
    const tmuxResponse = await auth(request(app).get('/api/states').query({ sessions: 'work' })).expect(200);
    expect(Object.keys(tmuxResponse.body)).toEqual(['%8']);
  });

  it('GET /panes uses Runtime identity instead of the legacy Claude event resolver', async () => {
    const identifyPanes = vi.fn(async () => ({ '%1': 'pi' }));
    const legacyIdentify = vi.fn(async () => ({ '%1': 'claude' }));
    const agentRuntime = {
      identifyPanes,
      capabilities: () => [], health: () => [], activeRuns: () => [],
      inbox: { read: () => ({}) }, conversation: null, interaction: null,
      resources: {}, runs: {},
    };
    const commands = {
      ...baseCommands,
      listPanes: vi.fn(async () => [{
        id: '%1', active: true, width: 80, height: 24,
        command: 'pi', cwd: '/home/u/proj', tty: '/dev/ttys001',
      }]),
    };
    const events = { getStates: async () => ({}), identifyPaneAgents: legacyIdentify };
    const res = await auth(request(appWithEvents(events, agentRuntime, commands))
      .get('/api/panes?window=@1')).expect(200);
    expect(res.body[0]).toMatchObject({ id: '%1', agent: 'pi' });
    expect(identifyPanes).toHaveBeenCalledWith([expect.objectContaining({
      paneId: '%1', currentCommand: 'pi', tty: '/dev/ttys001',
    })]);
    expect(legacyIdentify).not.toHaveBeenCalled();
  });

  it('GET /panes distinguishes confirmed Agent exit from a temporarily unknown identity', async () => {
    const commands = {
      ...baseCommands,
      listPanes: vi.fn(async () => [{
        id: '%1', active: true, width: 80, height: 24,
        command: 'node', cwd: '/home/u/proj', tty: '/dev/ttys001',
      }]),
    };
    const baseRuntime = {
      capabilities: () => [], health: () => [], activeRuns: () => [],
      inbox: { read: () => ({}) }, conversation: null, interaction: null,
      resources: {}, runs: {},
    };
    const unknown = await auth(request(appWithEvents({}, {
      ...baseRuntime, identifyPanes: async () => ({}),
    }, commands)).get('/api/panes?window=@1')).expect(200);
    expect(unknown.body[0]).not.toHaveProperty('agent');

    const exited = await auth(request(appWithEvents({}, {
      ...baseRuntime, identifyPanes: async () => ({ '%1': null }),
    }, commands)).get('/api/panes?window=@1')).expect(200);
    expect(exited.body[0]).toHaveProperty('agent', null);
  });

  it('GET /states awaits an async getStates', async () => {
    const events = { getStates: async () => ({ '%1': { session: 's', window: '@1', kind: 'working' } }) };
    const res = await auth(request(appWithEvents(events)).get('/api/states')).expect(200);
    expect(res.body['%1'].kind).toBe('working');
  });

  it('GET /states passes ?sessions= as a session filter; omitted → null (all)', async () => {
    const getStates = vi.fn(async () => ({}));
    const events = { getStates };
    const app = appWithEvents(events);
    await auth(request(app).get('/api/states?sessions=alpha,beta')).expect(200);
    expect(getStates).toHaveBeenLastCalledWith(['alpha', 'beta']);
    await auth(request(app).get('/api/states?sessions=')).expect(200);  // present-but-empty → []
    expect(getStates).toHaveBeenLastCalledWith([]);
    await auth(request(app).get('/api/states')).expect(200);            // omitted → null
    expect(getStates).toHaveBeenLastCalledWith(null);
  });

  it.each(['', 'ordinary'])('GET /states preserves both trusted project memberships with multiple subscriptions and sessions=%s',async sessions=>{
    const projectAgent={projectId:'p1',roleId:'same-id',projectName:'Same project',roleName:'Same member'};
    const projectTerminal={projectId:'p2',terminalId:'same-id',projectName:'Same project',terminalName:'Same member'};
    const locations=[
      {id:'%911',session:'private-agent',window:'@911',windowName:'Same member',cmd:'node',tty:'/dev/p911'},
      {id:'%922',session:'private-terminal',window:'@922',windowName:'Same member',cmd:'node',tty:'/dev/p922'},
      {id:'%901',session:'ordinary',window:'@901',windowName:'Same member',cmd:'node',tty:'/dev/p901'},
      {id:'%999',session:'unsubscribed-project',window:'@999',windowName:'Same member',cmd:'node',tty:'/dev/p999'},
    ];
    const runs=locations.map(pane=>({agentId:'new-provider',paneId:pane.id,runId:'run-'+pane.id}));
    const events={getStates:vi.fn(async()=>({}))};
    const agentRuntime={activeRuns:()=>runs,inbox:{read:()=>({serviceEpoch:'epoch',revision:1,availability:{},terminalNotifications:[],records:runs.map(run=>({run,source:{sourceId:'native',cursor:'1'},state:'working',message:'Working',acceptedAt:1,receivedAt:1}))})}};
    const roster=vi.fn(async ids=>ids.includes('p1')?[{paneId:'%911',sessionName:'private-agent',projectAgent}]:[]);
    const terminalRoster=vi.fn(async ids=>ids.includes('p2')?[{paneId:'%922',sessionName:'private-terminal',projectTerminal}]:[]);
    const app=express();app.use('/api',createApiRouter({token:'good',commands:{...baseCommands,listLivePanes:async()=>locations},events,agentRuntime,
      projectAgentLaunch:{roster},projectTerminals:{roster:terminalRoster}}));
    const response=await auth(request(app).get(`/api/states?sessions=${sessions}&projects=p1,p2`)).expect(200);
    expect(response.body['%911']).toMatchObject({kind:'working',projectAgent});
    expect(response.body['%922']).toMatchObject({kind:'working',projectTerminal});
    expect(response.body['%911']).not.toHaveProperty('projectTerminal');expect(response.body['%922']).not.toHaveProperty('projectAgent');
    expect(Object.hasOwn(response.body,'%901')).toBe(!!sessions);expect(response.body['%999']).toBeUndefined();
    expect(roster).toHaveBeenCalledWith(['p1','p2']);expect(terminalRoster).toHaveBeenCalledWith(['p1','p2']);expect(events.getStates).not.toHaveBeenCalled();
  });

  it('GET /states projects a ready Core Inbox snapshot instead of provider state', async () => {
    const getStates = vi.fn(async () => ({ legacy: { kind: 'done' } }));
    const ref = { agentId: 'claude', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    const agentRuntime = {
      activeRuns: vi.fn(() => [ref]),
      inbox: { read: vi.fn(() => ({
        serviceEpoch: 'epoch', revision: 1, availability: { claude: { availability: 'ready' } },
        records: [{
          run: ref, source: { sourceId: 'claude.hooks', cursor: '1' },
          state: 'done', message: 'Finished', eventId: 'done-1',
          acceptedAt: 2_000, receivedAt: 2_000,
        }],
        terminalNotifications: [],
      })) },
    };
    const commands = {
      ...baseCommands,
      listLivePanes: vi.fn(async () => [{
        id: '%1', cmd: 'claude', tty: '/dev/ttys001',
        session: 'alpha', window: '@1', windowName: 'Agent',
      }]),
    };
    const response = await auth(request(appWithEvents({ getStates }, agentRuntime, commands))
      .get('/api/states?sessions=alpha')).expect(200);
    expect(commands.listLivePanes).toHaveBeenCalledWith('roster');
    expect(response.body).toEqual({
      '%1': {
        session: 'alpha', window: '@1', windowName: 'Agent',
        kind: 'done', msg: 'Finished', ts: 2_000, agent: 'claude', terminalUnread: false,
      },
    });
    expect(getStates).not.toHaveBeenCalled();
  });

  it('GET /states falls back only while Core has no baseline and keeps Core truth when tmux is down', async () => {
    const getStates = vi.fn(async () => ({ '%1': { session: 'alpha', kind: 'working' } }));
    const coldRuntime = {
      activeRuns: vi.fn(() => []),
      inbox: { read: vi.fn(() => ({
        serviceEpoch: 'epoch', revision: 0,
        availability: { claude: { availability: 'ready' } },
        records: [], terminalNotifications: [],
      })) },
    };
    await auth(request(appWithEvents({ getStates }, coldRuntime)).get('/api/states')).expect(200, {
      '%1': { session: 'alpha', kind: 'working' },
    });
    const readyRuntime = {
      activeRuns: vi.fn(() => [{
        agentId: 'claude', paneId: '%1', runId: 'run-1', sessionId: 'session-1',
      }]),
      inbox: { read: vi.fn(() => ({
        serviceEpoch: 'epoch', revision: 1,
        availability: { claude: { availability: 'ready' } },
        records: [{
          run: { agentId: 'claude', paneId: '%1', runId: 'run-1', sessionId: 'session-1' },
          source: { sourceId: 'claude.hooks', cursor: '1' }, state: 'working',
          message: 'Core working', receivedAt: 2_000,
        }],
        terminalNotifications: [],
      })) },
    };
    const commands = {
      ...baseCommands,
      listLivePanes: vi.fn(async () => { throw new Error('tmux down'); }),
    };
    await auth(request(appWithEvents({ getStates }, readyRuntime, commands)).get('/api/states')).expect(200, {
      '%1': { kind: 'working', msg: 'Core working', agent: 'claude' },
    });
    expect(getStates).toHaveBeenCalledOnce();
  });
});

describe('previews API', () => {
  const fakePreviews = (over = {}) => ({
    register: vi.fn(async () => ({ name: 'foo', kind: 'static', accessToken: 'preview-only', expiresAt: 42 })),
    list: vi.fn(() => [{ name: 'foo', kind: 'static', dir: '/home/u/site', expiresAt: 42 }]),
    remove: vi.fn(),
    ...over,
  });
  const appPv = (previews) => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, previews }));
    return app;
  };

  it('POST {name,dir} returns a static path url', async () => {
    const pv = fakePreviews();
    const res = await auth(request(appPv(pv)).post('/api/previews')).send({ name: 'foo', dir: '/home/u/site' }).expect(200);
    expect(res.body).toEqual({ name: 'foo', kind: 'static', url: '/preview/foo/preview-only/', expiresAt: 42 });
    expect(pv.register).toHaveBeenCalledWith({ name: 'foo', dir: '/home/u/site' });
  });
  it('POST rejects port previews', async () => {
    const pv = fakePreviews();
    await auth(request(appPv(pv)).post('/api/previews')).send({ name: 'app', port: 3000 }).expect(400);
    expect(pv.register).not.toHaveBeenCalled();
  });
  it('POST maps a registry error to its status', async () => {
    const pv = fakePreviews({ register: vi.fn(async () => ({ error: 'outside home', status: 400 })) });
    await auth(request(appPv(pv)).post('/api/previews')).send({ name: 'foo', dir: '/etc' }).expect(400);
  });
  it('POST 400s when neither dir nor port is given', async () => {
    await auth(request(appPv(fakePreviews())).post('/api/previews')).send({ name: 'foo' }).expect(400);
  });
  it('GET lists static previews only', async () => {
    const res = await auth(request(appPv(fakePreviews())).get('/api/previews')).expect(200);
    expect(res.body).toEqual({ previews: [{ name: 'foo', kind: 'static', dir: '/home/u/site', expiresAt: 42 }] });
  });
  it('DELETE /previews/:name removes', async () => {
    const pv = fakePreviews();
    await auth(request(appPv(pv)).delete('/api/previews/foo')).expect(204);
    expect(pv.remove).toHaveBeenCalledWith('foo');
  });
  it('503 when previews not configured', async () => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands }));
    await auth(request(app).get('/api/previews')).expect(503);
  });
  it('DELETE /previews/:name 400s a malformed name', async () => {
    const pv = fakePreviews();
    await auth(request(appPv(pv)).delete('/api/previews/..%2Ffoo')).expect(400);
    expect(pv.remove).not.toHaveBeenCalled();
  });
});

describe('browser API composition', () => {
  it('does not expose the legacy server-owned browser tab API', async () => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands }));

    await request(app).post('/api/browser-tabs').expect(401);
    await auth(request(app).post('/api/browser-tabs'))
      .send({ url: 'https://target.example/' })
      .expect(404);
  });

  it('mounts browser proxy composition separately behind normal Handmux auth', async () => {
    const browserProxy = vi.fn((_req, res) => res.json({ ready: false, generation: 0 }));
    const app = express();
    app.use('/api/browser-proxy', expressAuth('good'), browserProxy);
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands }));

    await request(app).get('/api/browser-proxy/status').expect(401);
    await auth(request(app).get('/api/browser-proxy/status'))
      .expect(200, { ready: false, generation: 0 });
    expect(browserProxy).toHaveBeenCalledOnce();
  });
});

describe('git viewer routes', () => {
  const appWithGit = (git) => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, git }));
    return app;
  };

  it('GET /git/worktree returns the worktree for a cwd', async () => {
    const worktree = { path: '/h/proj' };
    const git = { worktree: vi.fn(async () => ({ worktree })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/worktree?dir=/h/proj/src')).expect(200);
    expect(res.body).toEqual({ worktree });
    expect(git.worktree).toHaveBeenCalledWith('/h/proj/src');
  });

  it('GET /git/worktree returns null outside a Git worktree', async () => {
    const git = { worktree: vi.fn(async () => ({ worktree: null })) };
    await auth(request(appWithGit(git)).get('/api/git/worktree?dir=/h')).expect(200, { worktree: null });
  });

  it('GET /git/repos returns the detected repos', async () => {
    const git = { detectRepos: vi.fn(async () => ({ repos: [{ name: 'proj', path: '/h/proj', branch: 'main', dirty: false }] })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/repos?dir=/h')).expect(200);
    expect(res.body.repos[0].name).toBe('proj');
    expect(git.detectRepos).toHaveBeenCalledWith('/h');
  });

  it('GET /git/repos maps the error status from the git layer', async () => {
    const git = { detectRepos: vi.fn(async () => ({ error: 'outside home', status: 400 })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/repos?dir=/etc')).expect(400);
    expect(res.body.error).toBe('outside home');
  });

  it('GET /git/status returns the changes', async () => {
    const git = { status: vi.fn(async () => ({ changes: [{ path: 'a.js', code: 'M' }] })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/status?repo=/h/proj')).expect(200);
    expect(res.body.changes[0].path).toBe('a.js');
    expect(git.status).toHaveBeenCalledWith('/h/proj');
  });

  it('GET /git/log passes the limit through and returns commits', async () => {
    const git = { log: vi.fn(async () => ({ commits: [{ hash: 'abc', subject: 'init' }] })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/log?repo=/h/proj&limit=10')).expect(200);
    expect(res.body.commits[0].hash).toBe('abc');
    expect(git.log).toHaveBeenCalledWith('/h/proj', '10', undefined);
  });

  it('GET /git/log forwards the ref (read-only branch view)', async () => {
    const git = { log: vi.fn(async () => ({ commits: [] })) };
    await auth(request(appWithGit(git)).get('/api/git/log?repo=/h/proj&ref=feature')).expect(200);
    expect(git.log).toHaveBeenCalledWith('/h/proj', undefined, 'feature');
  });

  it('GET /git/branches returns the branches', async () => {
    const git = { branches: vi.fn(async () => ({ branches: ['main', 'dev'] })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/branches?repo=/h/proj')).expect(200);
    expect(res.body.branches).toEqual(['main', 'dev']);
  });

  it('GET /git/diff forwards path/commit/staged options', async () => {
    const git = { diff: vi.fn(async () => ({ diff: '@@ -1 +1 @@', truncated: false })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/diff?repo=/h/proj&path=a.js&commit=abc&staged=1')).expect(200);
    expect(res.body).toEqual({ diff: '@@ -1 +1 @@', truncated: false });
    expect(git.diff).toHaveBeenCalledWith('/h/proj', { path: 'a.js', commit: 'abc', staged: true });
  });

  it('GET /git/diff defaults commit→undefined and staged→false', async () => {
    const git = { diff: vi.fn(async () => ({ diff: '', truncated: false })) };
    await auth(request(appWithGit(git)).get('/api/git/diff?repo=/h/proj&path=a.js')).expect(200);
    expect(git.diff).toHaveBeenCalledWith('/h/proj', { path: 'a.js', commit: undefined, staged: false });
  });

  it('GET /git/commit returns the commit message + files', async () => {
    const git = { commit: vi.fn(async () => ({ message: 'init', files: ['a.js'] })) };
    const res = await auth(request(appWithGit(git)).get('/api/git/commit?repo=/h/proj&hash=abc')).expect(200);
    expect(res.body).toEqual({ message: 'init', files: ['a.js'] });
    expect(git.commit).toHaveBeenCalledWith('/h/proj', 'abc');
  });

  it('git routes require auth', async () => {
    const git = { detectRepos: vi.fn() };
    await request(appWithGit(git)).get('/api/git/repos?dir=/h').expect(401);
  });
});

describe('GET /api/asr/sign', () => {
  it('503 when XFYUN env is not configured', async () => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: {} }));
    await request(app).get('/api/asr/sign').set('Authorization', 'Bearer good').expect(503);
  });

  it('returns a signed wss url + appId when configured', async () => {
    // The secret is a long distinctive sentinel, NOT a 2-char value: the leak-check below scans the whole
    // response for it, and a short string (e.g. 'S1') collides by chance with the base64 signature ~3% of
    // the time (random base64 contains "S1"), which made this test flaky. A long sentinel can't collide.
    const asrEnv = { XFYUN_APPID: 'A1', XFYUN_APIKEY: 'K1', XFYUN_APISECRET: 'topsecret-DO-NOT-LEAK' };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    const res = await request(app).get('/api/asr/sign').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.appId).toBe('A1');
    const u = new URL(res.body.url);
    expect(u.protocol).toBe('wss:');
    expect(u.pathname).toBe('/v2/iat');
    expect(u.searchParams.get('authorization')).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('topsecret-DO-NOT-LEAK'); // apiSecret never crosses the wire
  });
});

describe('GET /api/asr/session', () => {
  it('returns a provider-tagged Tencent real-time v2 URL without the SecretKey', async () => {
    const asrEnv = {
      HANDMUX_ASR_PROVIDER: 'tencent',
      TENCENT_ASR_APPID: '123456',
      TENCENT_ASR_SECRET_ID: 'AKID-private-id',
      TENCENT_ASR_SECRET_KEY: 'private-key-DO-NOT-LEAK',
      TENCENT_ASR_ENGINE_MODEL_TYPE: '16k_zh',
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    const res = await request(app).get('/api/asr/session').set('Authorization', 'Bearer good').expect(200);
    expect(res.body).toMatchObject({ provider: 'tencent', protocol: 'tencent-asr-v2' });
    const url = new URL(res.body.url);
    expect(url.pathname).toBe('/asr/v2/123456');
    expect(url.searchParams.get('filter_modal')).toBe('1');
    expect(url.searchParams.get('secretid')).toBe('AKID-private-id');
    expect(url.searchParams.get('signature')).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('private-key-DO-NOT-LEAK');
    const strict = await request(app).get('/api/asr/session?fillerFilter=high')
      .set('Authorization', 'Bearer good').expect(200);
    expect(new URL(strict.body.url).searchParams.get('filter_modal')).toBe('2');
    await request(app).get('/api/asr/session?fillerFilter=invalid')
      .set('Authorization', 'Bearer good').expect(400);
    await request(app).get('/api/asr/sign').set('Authorization', 'Bearer good').expect(503);
  });

  it('refuses a streaming session when Tencent sentence mode is selected', async () => {
    const asrEnv = {
      HANDMUX_ASR_PROVIDER: 'tencent', HANDMUX_ASR_MODE: 'sentence',
      TENCENT_ASR_APPID: '123456', TENCENT_ASR_SECRET_ID: 'id', TENCENT_ASR_SECRET_KEY: 'key',
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    await request(app).get('/api/asr/session').set('Authorization', 'Bearer good').expect(503);
  });
});

describe('POST /api/asr/sentence', () => {
  const sentenceEnv = {
    HANDMUX_ASR_PROVIDER: 'tencent', HANDMUX_ASR_MODE: 'sentence',
    TENCENT_ASR_APPID: '123456', TENCENT_ASR_SECRET_ID: 'AKID-private',
    TENCENT_ASR_SECRET_KEY: 'private-key-DO-NOT-LEAK',
  };

  it('accepts PCM bytes and returns only the recognized text', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      new Response(JSON.stringify({
        Response: { Result: '整句话', RequestId: 'tencent-request-1' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    ));
    try {
      const app = express();
      app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: sentenceEnv }));
      const res = await request(app).post('/api/asr/sentence')
        .set('Authorization', 'Bearer good')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([0, 1, 2, 3]))
        .expect(200);
      expect(res.body).toEqual({ text: '整句话' });
      const [, init] = fetchSpy.mock.calls[0];
      expect(JSON.parse(init.body)).toMatchObject({
        Data: 'AAECAw==', DataLen: 4, VoiceFormat: 'pcm', FilterModal: 1,
      });
      await request(app).post('/api/asr/sentence?fillerFilter=high')
        .set('Authorization', 'Bearer good')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([0, 1, 2, 3]))
        .expect(200);
      expect(JSON.parse(fetchSpy.mock.calls[1][1].body).FilterModal).toBe(2);
      await request(app).post('/api/asr/sentence?fillerFilter=invalid')
        .set('Authorization', 'Bearer good')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([0, 1, 2, 3]))
        .expect(400);
      expect(JSON.stringify(res.body)).not.toContain('private-key-DO-NOT-LEAK');
    } finally { fetchSpy.mockRestore(); }
  });

  it('rejects inactive mode, wrong content type, empty audio, and oversized audio', async () => {
    const streamingApp = express();
    streamingApp.use('/api', createApiRouter({
      token: 'good', commands: baseCommands,
      asrEnv: { ...sentenceEnv, HANDMUX_ASR_MODE: 'streaming' },
    }));
    await request(streamingApp).post('/api/asr/sentence')
      .set('Authorization', 'Bearer good').set('Content-Type', 'application/octet-stream')
      .send(Buffer.from([1])).expect(503);

    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: sentenceEnv }));
    await request(app).post('/api/asr/sentence')
      .set('Authorization', 'Bearer good').send({ audio: 'bad' }).expect(415);
    await request(app).post('/api/asr/sentence')
      .set('Authorization', 'Bearer good').set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(0)).expect(400);
    await request(app).post('/api/asr/sentence')
      .set('Authorization', 'Bearer good').set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(2 * 1024 * 1024 + 1)).expect(413);
  });

  it('maps Tencent Cloud errors without exposing its long-lived key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ Response: {
      Error: { Code: 'InvalidParameterValue', Message: 'invalid PCM data' }, RequestId: 'cloud-req-2',
    } }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
    try {
      const app = express();
      app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: sentenceEnv }));
      const res = await request(app).post('/api/asr/sentence')
        .set('Authorization', 'Bearer good').set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1])).expect(502);
      expect(res.body).toMatchObject({
        error: 'invalid PCM data', code: 'InvalidParameterValue', providerRequestId: 'cloud-req-2',
      });
      expect(JSON.stringify(res.body)).not.toContain('private-key-DO-NOT-LEAK');
    } finally { fetchSpy.mockRestore(); }
  });

  it.each(['', '  \n\t'])('rejects Tencent empty speech result (%j) and logs only safe diagnostics', async (result) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ Response: {
      Result: result, RequestId: 'cloud-empty-1',
    } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const log = { error: vi.fn() };
    try {
      const app = express();
      app.use('/api', createApiRouter({
        token: 'good', commands: baseCommands, asrEnv: sentenceEnv,
        apiErrors: { idFactory: () => 'handmux-request-1', log },
      }));
      const res = await request(app).post('/api/asr/sentence')
        .set('Authorization', 'Bearer good').set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(32_000)).expect(502);
      expect(res.body).toEqual({
        error: 'Tencent Cloud ASR did not recognize any speech',
        code: 'speech_not_recognized',
        requestId: 'handmux-request-1',
        providerRequestId: 'cloud-empty-1',
      });
      expect(log.error).toHaveBeenCalledOnce();
      const fields = log.error.mock.calls[0]?.[1];
      expect(fields).toMatchObject({
        requestId: 'handmux-request-1', providerRequestId: 'cloud-empty-1',
        method: 'POST', path: '/api/asr/sentence', provider: 'tencent', mode: 'sentence',
        audioByteLength: 32_000, audioDurationMs: 1_000,
      });
      const serialized = JSON.stringify({ response: res.body, log: log.error.mock.calls });
      expect(serialized).not.toContain('private-key-DO-NOT-LEAK');
      expect(serialized).not.toContain('AKID-private');
      expect(fields).not.toHaveProperty('audio');
      expect(fields).not.toHaveProperty('text');
    } finally { fetchSpy.mockRestore(); }
  });
});

describe('GET /api/config (capabilities)', () => {
  it('reports browser proxy availability from preview-domain configuration', async () => {
    const withoutProxy = express();
    withoutProxy.use('/api', createApiRouter({ token: 'good', commands: baseCommands }));
    const unavailable = await request(withoutProxy).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(unavailable.body.browserProxy).toBe(false);
    expect(unavailable.body.managedCodex).toBe(true);

    const withProxy = express();
    withProxy.use('/api', createApiRouter({
      token: 'good', commands: baseCommands, previewDomain: 'preview.example.com',
    }));
    const available = await request(withProxy).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(available.body.browserProxy).toBe(true);
  });
  it('reports asr:false when XFYUN env is not configured', async () => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: {} }));
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.asr).toBe(false);
  });
  it('reports asr:true when configured', async () => {
    const asrEnv = { XFYUN_APPID: 'A1', XFYUN_APIKEY: 'K1', XFYUN_APISECRET: 'S1' };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.asr).toBe(true);
    expect(res.body.asrProvider).toBe('xfyun');
    expect(res.body.asrMode).toBe('streaming');
    expect(res.body.asrFillerFilter).toBe(false);
  });
  it('reports the explicitly selected Tencent provider', async () => {
    const asrEnv = {
      HANDMUX_ASR_PROVIDER: 'tencent', TENCENT_ASR_APPID: '1',
      TENCENT_ASR_SECRET_ID: 'id', TENCENT_ASR_SECRET_KEY: 'key',
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body).toMatchObject({
      asr: true, asrProvider: 'tencent', asrMode: 'streaming', asrFillerFilter: true,
    });
  });

  it('reports Tencent sentence mode to the browser', async () => {
    const asrEnv = {
      HANDMUX_ASR_PROVIDER: 'tencent', HANDMUX_ASR_MODE: 'sentence', TENCENT_ASR_APPID: '1',
      TENCENT_ASR_SECRET_ID: 'id', TENCENT_ASR_SECRET_KEY: 'key',
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv }));
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body).toMatchObject({ asr: true, asrProvider: 'tencent', asrMode: 'sentence' });
  });
  it('returns the server-owned mandatory shortcuts', async () => {
    const shortcuts = {
      command: [{ type: 'text', text: 'pwd', enter: true }],
      chat: [{ type: 'key', key: 'Escape', label: 'Esc' }],
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, asrEnv: {}, shortcuts }));
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.shortcuts).toEqual(shortcuts);
  });
  it('updates the in-memory shortcuts without restarting the server', async () => {
    const initial = { command: [], chat: [{ type: 'text', text: 'old', enter: true }] };
    const updated = {
      command: [{ type: 'key', key: 'Escape', label: 'Esc' }],
      chat: [{ type: 'text', text: 'new', enter: false }],
    };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, shortcuts: initial }));

    await request(app).put('/api/config/shortcuts').set('Authorization', 'Bearer good')
      .send({ shortcuts: updated }).expect(200, { ok: true });
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.shortcuts).toEqual(updated);
  });
  it('rejects invalid live shortcuts without replacing the last good value', async () => {
    const initial = { command: [], chat: [{ type: 'text', text: 'old', enter: true }] };
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, shortcuts: initial }));

    await request(app).put('/api/config/shortcuts').set('Authorization', 'Bearer good')
      .send({ shortcuts: { command: 'bad', chat: [] } }).expect(400);
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.shortcuts).toEqual(initial);
  });

  it('requires auth to replace live shortcuts', async () => {
    await request(appWith(baseCommands)).put('/api/config/shortcuts')
      .send({ shortcuts: { command: [], chat: [] } }).expect(401);
  });
});

describe('claude hooks API', () => {
  // A fresh temp $HOME WITH a .claude dir (but no hooks) — installHooks refuses to create ~/.claude,
  // so the dir must already exist for status to move from 'no-claude' → 'absent' → 'installed'.
  function homeWithClaude() {
    const home = tmpHome('twapi-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    return home;
  }
  // Build the app the same inline way the /config capability tests do, forwarding home + stateFile.
  function makeApp({ home, stateFile }) {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, home, stateFile }));
    return app;
  }

  it('GET /api/config includes claudeHooks status (absent on a fresh .claude)', async () => {
    const home = homeWithClaude();
    const app = makeApp({ home, stateFile: path.join(home, '.handmux/claude-state.json') });
    const res = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(res.body.claudeHooks).toBe('absent');
  });

  it('POST /api/hooks/install installs and flips status to installed', async () => {
    const home = homeWithClaude();
    const app = makeApp({ home, stateFile: path.join(home, '.handmux/claude-state.json') });
    const res = await request(app).post('/api/hooks/install').set('Authorization', 'Bearer good').expect(200);
    expect(res.body).toMatchObject({ ok: true, status: 'installed' });
    const s = JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'));
    expect(s.hooks.Stop[0].hooks[0].command).toContain('handmux-notify.sh');
  });

  it('POST /api/hooks/install requires auth', async () => {
    const app = makeApp({ home: homeWithClaude() });
    await request(app).post('/api/hooks/install').expect(401);
  });

  it('never treats Codex as a Hook target or writes to ~/.codex', async () => {
    const home = tmpHome('twapi-codex-only-');
    const codexDir = path.join(home, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const configFile = path.join(codexDir, 'config.toml');
    fs.writeFileSync(configFile, 'model = "gpt-5"\n');
    const app = makeApp({ home, stateFile: path.join(home, '.handmux/claude-state.json') });

    const config = await request(app).get('/api/config').set('Authorization', 'Bearer good').expect(200);
    expect(config.body.claudeHooks).toBe('no-claude');
    await request(app).post('/api/hooks/install').set('Authorization', 'Bearer good')
      .expect(200, { ok: false, status: 'no-claude' });
    expect(fs.readFileSync(configFile, 'utf8')).toBe('model = "gpt-5"\n');
    expect(fs.existsSync(path.join(codexDir, 'hooks'))).toBe(false);
  });
});

describe('Agent integration API', () => {
  function integrationFixture(
    available = new Set(['claude', 'pi', 'codebuddy']), initializeClaude = true, initializeCodeBuddy = false,
  ) {
    const home = tmpHome('hm-agent-web-');
    if (initializeClaude) fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    // CodeBuddy's installer treats its own config directory as "this product is present", exactly as Claude
    // does — it never creates it for a user who has not run that CLI.
    if (initializeCodeBuddy) fs.mkdirSync(path.join(home, '.codebuddy'), { recursive: true });
    const piEntryFile = path.join(home, 'bundled-pi-entry.js');
    fs.writeFileSync(piEntryFile, 'export default function handmuxPi() {}\n');
    const context = {
      home,
      piEntryFile,
      hooksSrcDir: path.resolve('hooks'),
      claudeStateFile: path.join(home, '.handmux', 'claude-state.json'),
      executableAvailable: (command) => available.has(command),
    };
    const app = express();
    app.use('/api', createApiRouter({
      token: 'good', commands: baseCommands, home,
      stateFile: context.claudeStateFile, agentIntegrationContext: context,
    }));
    return { app, context, home, piEntryFile };
  }

  it('lists every Web-manageable Agent and enables all of them through the shared integration service', async () => {
    const { app, home } = integrationFixture(new Set(['claude', 'pi', 'codebuddy']), true, true);
    const initial = await auth(request(app).get('/api/agent-integrations')).expect(200);
    expect(initial.body.integrations).toEqual([
      { name: 'claude', label: 'Claude Code', managed: true, status: 'not-enabled' },
      { name: 'pi', label: 'Pi', managed: true, status: 'not-enabled' },
      { name: 'codebuddy', label: 'CodeBuddy', managed: true, status: 'not-enabled' },
      // Codex is listed to be SEEN, not enabled: it has nothing to install (Handmux drives it through its
      // own App Server), so its row is whatever PATH says and carries no action.
      { name: 'codex', label: 'Codex CLI', managed: false, status: 'not-installed' },
    ]);

    await auth(request(app).post('/api/agent-integrations/claude/enable')).expect(200, {
      name: 'claude', status: 'ready', changed: true,
    });
    await auth(request(app).post('/api/agent-integrations/pi/enable')).expect(200, {
      name: 'pi', status: 'ready', changed: true,
    });
    await auth(request(app).post('/api/agent-integrations/codebuddy/enable')).expect(200, {
      name: 'codebuddy', status: 'ready', changed: true,
    });
    expect(fs.existsSync(path.join(home, '.claude', 'settings.json'))).toBe(true);
    expect(fs.readFileSync(piExtensionFile(home), 'utf8')).toContain('handmux-managed-pi-extension');
    // Each Agent keeps its own settings file and its own marker: enabling CodeBuddy must not touch Claude's.
    const codebuddySettings = fs.readFileSync(path.join(home, '.codebuddy', 'settings.json'), 'utf8');
    expect(codebuddySettings).toContain('handmux-codebuddy-notify.sh');
    expect(fs.existsSync(path.join(home, '.codebuddy', 'hooks', 'handmux-codebuddy-notify.sh'))).toBe(true);
  });

  it('shows Codex read-only: PATH decides its row, and it stays unmanageable', async () => {
    const { app, home } = integrationFixture(new Set(['claude', 'pi', 'codebuddy', 'codex']), true, true);
    const listed = await auth(request(app).get('/api/agent-integrations')).expect(200);
    expect(listed.body.integrations).toContainEqual({ name: 'codex', label: 'Codex CLI', managed: false, status: 'ready' });

    // Listed to be SEEN, not managed: no installer runs, no ~/.codex is created or touched.
    await auth(request(app).post('/api/agent-integrations/codex/enable')).expect(404);
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
  });

  it('repairs a stale Pi wrapper without exposing the installer mechanism', async () => {
    const { app, context, home, piEntryFile } = integrationFixture();
    const oldEntry = path.join(home, 'old-pi-entry.js');
    fs.writeFileSync(oldEntry, 'export default function oldPi() {}\n');
    installPiExtension(home, { entryFile: oldEntry });

    const before = await auth(request(app).get('/api/agent-integrations')).expect(200);
    expect(before.body.integrations).toContainEqual({ name: 'pi', label: 'Pi', managed: true, status: 'needs-repair' });
    await auth(request(app).post('/api/agent-integrations/pi/enable')).expect(200, {
      name: 'pi', status: 'ready', changed: true,
    });
    expect(fs.readFileSync(piExtensionFile(home), 'utf8')).toContain(piEntryFile);
    expect(context.executableAvailable('pi')).toBe(true);
  });

  it('shares the first-run check with every Hook installer', async () => {
    const { app, home } = integrationFixture();
    const status = await auth(request(app).get('/api/agent-integrations')).expect(200);
    expect(status.body.integrations).toContainEqual({
      name:'codebuddy', label:'CodeBuddy', managed:true, status:'not-enabled', reason:'initialize-first',
    });
    expect(fs.existsSync(path.join(home, '.codebuddy'))).toBe(false);
  });

  it('requires Claude Code first-run initialization before offering Web enable', async () => {
    const { app, home } = integrationFixture(new Set(['claude', 'pi']), false);
    const status = await auth(request(app).get('/api/agent-integrations')).expect(200);
    expect(status.body.integrations).toContainEqual({
      name: 'claude', label: 'Claude Code', managed: true, status: 'not-enabled', reason: 'initialize-first',
    });
    await auth(request(app).post('/api/agent-integrations/claude/enable')).expect(200, {
      name: 'claude', status: 'not-enabled', changed: false,
    });
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
  });

  it('reports not-installed and preserves a foreign Pi conflict', async () => {
    const missing = integrationFixture(new Set());
    const unavailable = await auth(request(missing.app).get('/api/agent-integrations')).expect(200);
    expect(unavailable.body.integrations).toEqual([
      { name: 'claude', label: 'Claude Code', managed: true, status: 'not-installed' },
      { name: 'pi', label: 'Pi', managed: true, status: 'not-installed' },
      { name: 'codebuddy', label: 'CodeBuddy', managed: true, status: 'not-installed' },
      { name: 'codex', label: 'Codex CLI', managed: false, status: 'not-installed' },
    ]);

    const conflict = integrationFixture();
    fs.mkdirSync(path.dirname(piExtensionFile(conflict.home)), { recursive: true });
    fs.writeFileSync(piExtensionFile(conflict.home), '// user-owned Pi configuration\n');
    const status = await auth(request(conflict.app).get('/api/agent-integrations')).expect(200);
    expect(status.body.integrations).toContainEqual({ name: 'pi', label: 'Pi', managed: true, status: 'conflict' });
    await auth(request(conflict.app).post('/api/agent-integrations/pi/enable')).expect(200, {
      name: 'pi', status: 'conflict', changed: false,
    });
    expect(fs.readFileSync(piExtensionFile(conflict.home), 'utf8'))
      .toBe('// user-owned Pi configuration\n');
  });

  it('requires auth and rejects Codex management from the Web surface', async () => {
    const { app } = integrationFixture();
    await request(app).get('/api/agent-integrations').expect(401);
    await auth(request(app).post('/api/agent-integrations/codex/enable')).expect(404);
  });
});

describe('orphans routes', () => {
  const app = appWith(baseCommands);
  let run, tmux, context;
  beforeEach(() => {
    tmux = vi.spyOn(tmuxCommands, 'runTmux').mockResolvedValue('/dev/ttys011|4201');
    // Keep the scan and takeover logic real while supplying a fixed host process list.
    run = vi.spyOn(agentScan, 'defaultRun').mockImplementation(async (command) => (
      command === 'ps' ? '4717 4200 S+ 01:00 ttys010 claude' : ''
    ));
  });

  afterEach(() => { run.mockRestore(); tmux.mockRestore(); context?.mockRestore(); });

  it('GET /api/orphans returns an array', async () => {
    const res = await auth(request(app).get('/api/orphans')).expect(200);
    expect(res.body).toEqual([expect.objectContaining({ pid: 4717 })]);
  });

  it('hides failed membership, retries it, shares healthy drawer reads and fails closed before takeover', async () => {
    const rows = vi.fn().mockRejectedValueOnce(new Error('Permission denied'))
      .mockRejectedValueOnce(new Error('no server running on /tmp/tmux-501/default'))
      .mockResolvedValue([]);
    const additionalManagedPanes = vi.fn().mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Rex unavailable')).mockResolvedValue([]);
    const commands = { ...baseCommands, paneSnapshot: { rows }, newSession: vi.fn() };
    const host = express();
    host.use('/api', createApiRouter({ token: 'good', commands, additionalManagedPanes }));
    const read = () => auth(request(host).get('/api/orphans')).expect(200);
    expect((await read()).body).toEqual([]);
    expect((await read()).body).toEqual([]);
    const displays = await Promise.all([read(), read(), read()]);
    for (const response of displays) expect(response.body).toMatchObject([{ pid: 4717 }]);
    expect(rows).toHaveBeenCalledTimes(3);
    expect(tmux).not.toHaveBeenCalled();
    const takeover = () => auth(request(host).post('/api/orphans/takeover'))
      .send({ pid: 4717, sessionId: '4442e3d0-8d46-4cce-9822-b86558f69922' });
    tmux.mockRejectedValueOnce(new Error('error connecting to /tmp/tmux-501/default (Permission denied)'));
    await takeover().expect(503);
    additionalManagedPanes.mockRejectedValueOnce(new Error('Rex unavailable'));
    await takeover().expect(503);
    expect(additionalManagedPanes.mock.calls.map(([mode]) => mode)).toEqual(['roster', 'roster', 'roster', 'fresh', 'fresh']);
    expect(tmux).toHaveBeenCalledTimes(2);
    expect(commands.newSession).not.toHaveBeenCalled();
  });

  it.each([null, {}, { mode: 'typo' }, { mode: 'new', session: '$1' }, { mode: 'window', session: 'rex:s:test' }])(
    'rejects an invalid explicit target without falling back to creation (%j)', async target => {
      const launchAgentPane = vi.fn();
      await auth(request(appWith({ ...baseCommands, launchAgentPane })).post('/api/orphans/takeover'))
        .send({ pid: 4717, sessionId: '4442e3d0-8d46-4cce-9822-b86558f69922', target })
        .expect(400, { error: 'bad takeover target', code: 'ORPHAN_TARGET_INVALID' });
      expect(launchAgentPane).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });

  it('does not start a second writer while a handoff for this conversation is in flight', async () => {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    let started;
    const firstScan = new Promise(resolve => { started = resolve; });
    tmux.mockImplementationOnce(async () => { started(); await blocked; return ''; });
    const send = () => auth(request(app).post('/api/orphans/takeover')).send({
      pid: 4717, sessionId: '4442e3d0-8d46-4cce-9822-b86558f69922',
    });
    const first = send().then(response => response);
    await firstScan;
    try {
      expect((await send().expect(409)).body.code).toBe('ORPHAN_TRANSFERRING');
      const other = await auth(request(app).post('/api/orphans/takeover')).send({
        pid: 4717, manual: true, kill: true, sessionId: 'ffffffff-0000-0000-0000-000000000000',
      }).expect(409);
      expect(other.body.code).toBe('ORPHAN_TRANSFERRING');
    }
    finally { release(); }
    expect((await first).status).toBe(409);
    expect((await send().expect(409)).body.code).not.toBe('ORPHAN_TRANSFERRING');
  });

  it('offers manual history only for an unassociated interactive source and rechecks selection on submission', async () => {
    const home = tmpHome('hm-orphan-manual-');
    const cwd = '/tmp/work';
    const pid = 4717;
    const sessionId = '4442e3d0-8d46-4cce-9822-b86558f69922';
    const foreground = { pid, startedAt: 12, commandLine: 'claude', executable: '/bin/claude', tty: 'ttys010' };
    run.mockImplementation(async cmd => cmd === 'ps' ? '4717 4200 S+ 01:00 ttys010 claude' : 'n' + cwd);
    context = vi.spyOn(agentProcess, 'createLocalAgentProcessContext').mockReturnValue({
      inspectProcess: async () => foreground, inspectForegroundGroupFresh: async () => [foreground],
    });
    const host = express();
    const release = vi.fn();
    const terminal = vi.fn(async () => ({ command: 'verified', release }));
    const launchAgentPane = vi.fn(async (name, cwd, agent, command, run, dispatch) => {
      dispatch();
      return { name, session: '$1', window: '@1', pane: '%1', epoch: '1:1' };
    });
    const commands = { ...baseCommands, launchAgentPane, readAgentLaunchPane: async () => null };
    host.use('/api', createApiRouter({ token: 'good', home, commands, agentHistory: { supports: () => true, terminal } }));
    const preview = () => auth(request(host).get('/api/orphans?pid=4717')).expect(200);
    const selection = { pid, cwd, processStart: 12, agent: 'claude', manual: true };
    expect((await preview()).body).toMatchObject([{ ...selection, sessionId: null, state: 'unknown' }]);
    const send = kill => auth(request(host).post('/api/orphans/takeover')).send({ ...selection, sessionId, kill, name: 'chosen' });
    await send(undefined).expect(400);
    await send(false).expect(400);
    expect(terminal).not.toHaveBeenCalled();
    await send(true).expect(409); // target vanished
    expect(terminal).toHaveBeenCalledWith({ agentId: 'claude', sessionId }, cwd, 'tmux', expect.any(AbortSignal));
    expect(launchAgentPane).toHaveBeenCalledWith('chosen', cwd, 'claude', 'verified', undefined, expect.any(Function));
    const registry = path.join(home, '.claude', 'sessions');
    fs.mkdirSync(registry, { recursive: true });
    fs.writeFileSync(path.join(registry, pid + '.json'), 'broken');
    expect((await preview()).body).toEqual([]);
    await send(true).expect(409);
    expect(launchAgentPane).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledOnce();
  });

  it('honours a typed name and only opens an existing target after fresh identity and ownership checks', async () => {
    const home = tmpHome('hm-orphan-');
    const cwd = '/tmp/test';
    const sessionId = '4442e3d0-8d46-4cce-9822-b86558f69922';
    const dir = path.join(home, '.claude', 'projects', agentScan.encodeProjectDir(cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, sessionId + '.jsonl'), JSON.stringify({ type: 'attachment', cwd }) + '\n');
    run.mockImplementation(async cmd => cmd === 'ps' ? '4717 4200 S+ 01:00 ttys010 claude' : 'n' + cwd);
    const registry = path.join(home, '.claude', 'sessions');
    fs.mkdirSync(registry);
    for (const pid of [4717, 4718]) fs.writeFileSync(path.join(registry, pid + '.json'), JSON.stringify({
      pid, cwd, sessionId, procStart: '12', kind: 'interactive',
    }));
    context = vi.spyOn(agentProcess, 'createLocalAgentProcessContext').mockReturnValue({
      inspectProcess: async pid => ({ pid, startedAt: 12 }),
      inspectForegroundFresh: async () => ({ pid: 4718, startedAt: 12, tty: 'ttys011' }),
    });
    const expected = { id: '$1', name: 'work', epoch: '1:1', logicalId: 'record' };
    const launchAgentPane = vi.fn(async target => ({
      session: '$1', name: target.name ?? target, window: '@1', pane: '%1', epoch: '1:1',
    }));
    const commands = { ...baseCommands, launchAgentPane, readAgentLaunchPane: async () => ({ command: 'claude', tty: 'ttys011' }) };
    const host = express();
    const listSessions = vi.fn();
    const readLayout = vi.fn(async () => ({ listSessions }));
    const terminalBackends = createTerminalBackends(commands, undefined, readLayout);
    host.use('/api', createApiRouter({ token: 'good', home, commands, terminalBackends }));
    const other = 'ffffffff-0000-0000-0000-000000000000';
    fs.utimesSync(path.join(dir, sessionId + '.jsonl'), 1, 1);
    fs.writeFileSync(path.join(dir, other + '.jsonl'), JSON.stringify({ type: 'attachment', cwd }) + '\n');
    const preview = () => auth(request(host).get('/api/orphans?pid=4717')).expect(200);
    expect((await preview()).body).toMatchObject([{ sessionId, state: 'idle', processStart: 12 }]);
    tmux.mockResolvedValueOnce('/dev/ttys010|4200');
    expect((await preview()).body).toEqual([]);
    await auth(request(host).post('/api/orphans/takeover'))
      .send({ pid: 4717, sessionId, processStart: 11 }).expect(409);
    expect(launchAgentPane).not.toHaveBeenCalled();
    const send = (target, name) => auth(request(host).post('/api/orphans/takeover'))
      .send({ pid: 4717, sessionId, kill: false, target, name });
    const target = { mode: 'window', session: '$1', expected };
    await send({ mode: 'window', session: '$1' }).expect(409);
    await send({ ...target, expected: { id: '$1', name: 'work' } }).expect(409);
    for (const variant of [[], [{ ...expected, projectOwned: true }], [{ ...expected, epoch: '2:2' }],
      [{ ...expected, name: 'other' }], [{ ...expected, logicalId: 'other' }]]) {
      listSessions.mockResolvedValueOnce(variant);
      const response = await send(target).expect(409);
      expect(response.body.code).toBe('ORPHAN_TARGET_INVALID');
    }
    expect(launchAgentPane).not.toHaveBeenCalled();
    listSessions.mockResolvedValueOnce([expected]);
    await send(target).expect(200);
    expect(readLayout.mock.calls.every(([fresh]) => fresh)).toBe(true);
    expect(launchAgentPane.mock.calls[0][0]).toEqual(expected);
    await send({ mode: 'new' }, 'chosen-name').expect(200);
    expect(launchAgentPane.mock.calls[1][0]).toBe('chosen-name');
    expect((await send({ mode: 'new' }, 'bad name').expect(400)).body.code).toBe('ORPHAN_NAME_INVALID');
    launchAgentPane.mockRejectedValueOnce(new Error('duplicate session: raced\n'));
    expect((await send({ mode: 'new' }, 'raced').expect(409)).body.code).toBe('ORPHAN_NAME_TAKEN');
    expect(launchAgentPane).toHaveBeenCalledTimes(3);
  });

  it('GET /api/orphans requires auth', async () => {
    await request(app).get('/api/orphans').expect(401);
    expect(run).not.toHaveBeenCalled();
  });

  it('POST /api/orphans/takeover rejects a non-UUID sessionId (injection guard)', async () => {
    await auth(request(app).post('/api/orphans/takeover'))
      .send({ pid: 4717, sessionId: 'x; rm -rf ~' }).expect(400);
    expect(run).not.toHaveBeenCalled();
  });

  it('POST /api/orphans/takeover 409s for a pid that is not a live orphan', async () => {
    await auth(request(app).post('/api/orphans/takeover'))
      .send({ pid: 2147483000, sessionId: '4442e3d0-8d46-4cce-9822-b86558f69922' }).expect(409, { error: 'gone' });
  });
});

describe('GET /version (update hint)', () => {
  const appWithHome = (home) => {
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', commands: baseCommands, home }));
    return app;
  };
  // Fresh cache (checkedAt: now) so the route never spawns a real `npm view` during the test.
  it('flags an available update when the cached npm latest is ahead of the installed version', async () => {
    const home = tmpHome('ver-');
    writeCache(home, { checkedAt: Date.now(), latest: '999.0.0' });
    const res = await auth(request(appWithHome(home)).get('/api/version')).expect(200);
    expect(res.body).toMatchObject({ latest: '999.0.0', updateAvailable: true });
    expect(typeof res.body.current).toBe('string');
  });
  it('reports no update when the cached latest is not newer', async () => {
    const home = tmpHome('ver-');
    writeCache(home, { checkedAt: Date.now(), latest: '0.0.1' });
    const res = await auth(request(appWithHome(home)).get('/api/version')).expect(200);
    expect(res.body.updateAvailable).toBe(false);
    expect(res.body.whatsNew).toEqual([]);
  });
  it('returns whatsNew trimmed to versions strictly newer than the installed one', async () => {
    const home = tmpHome('ver-');
    const wn = [
      { version: '999.0.0', date: '2099-01-01', zh: '新', en: 'New' },
      { version: '0.0.1', date: '2020-01-01', zh: '旧', en: 'Old' }, // older than installed → dropped
    ];
    writeCache(home, { checkedAt: Date.now(), latest: '999.0.0', whatsNew: wn });
    const res = await auth(request(appWithHome(home)).get('/api/version')).expect(200);
    expect(res.body.whatsNew).toEqual([wn[0]]);
  });
});
