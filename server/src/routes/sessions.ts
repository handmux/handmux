import { withHistoryCommand, type HistoryService } from '../agent-runtime/agentHistory.js';
// Session / window / pane management routes shared by tmux and Rex.
import type { ReleasedProjectCarriers } from '../projectTask/agentLaunchStore.js';
import express from 'express';
import { isPaneId, isWindowId, isSessionId, isValidSessionName, isValidStartupCmd } from '../tmux/commands.js';
import type { NextFunction, Request, Response, Router } from 'express';
import type { TmuxSession } from '../tmux/commands.js';
import type { RealPathResult } from '../docs.js';
import { isTerminalPaneId, isTerminalSessionId, isTerminalWindowId, replyTerminalError } from '../terminalBackends.js';
import type { TerminalBackends } from '../terminalBackends.js';
import type { LivePane } from '../agent-runtime/adapter.js';

interface SessionCommands {
  defaultShellName(session?: string): Promise<string | null>;
  listSessions(released?: ReleasedProjectCarriers): Promise<TmuxSession[]>;
  newSession: typeof import('../tmux/commands.js').newSession;
  newWindow: typeof import('../tmux/commands.js').newWindow;
  paneCurrentPath: typeof import('../tmux/commands.js').paneCurrentPath;
  renameSession(sessionId: string, name: string, expected?: TmuxSession): Promise<unknown>;
  killSession(sessionId: string, expected?: TmuxSession): Promise<unknown>;
  renameWindow(windowId: string, name: string): Promise<unknown>;
  swapWindows: typeof import('../tmux/commands.js').swapWindows;
  transferWindow: typeof import('../tmux/commands.js').transferWindow;
  killWindow: typeof import('../tmux/commands.js').killWindow;
  splitPane(paneId: string, direction: 'h' | 'v', cwd: string): Promise<string>;
  windowPaneCount(paneId: string): Promise<number>;
  killPane(paneId: string): Promise<unknown>;
}
interface SessionDocs { resolveCwd(cwd: unknown): Promise<RealPathResult> }
interface WorkspaceNotifier {
  requestReconcile?(): unknown;
  confirmEmpty?(): unknown;
}
interface AgentIdentity {
  identifyPanes?(panes: readonly LivePane[]): Promise<unknown> | unknown;
}
interface SessionRouteOptions {
  agentHistory?: HistoryService;
  projectAgentLaunch?: {releasedCarriers: ReleasedProjectCarriers} | null;
  commands: SessionCommands;
  terminalBackends: TerminalBackends;
  docs: SessionDocs;
  workspace?: WorkspaceNotifier | null;
  agentIdentity?: AgentIdentity | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const requestBody = (req: Request): Record<string, unknown> => isRecord(req.body) ? req.body : {};
const missingTmuxTarget = (error: unknown, kind: 'session' | 'window'): boolean => (
  error instanceof Error && error.message.includes(`can't find ${kind}:`)
);

function writableSession(live: TmuxSession[], hint: TmuxSession | Record<string, unknown>) {
  if (hint.projectOwned) return null;
  return live.find(row => !row.projectOwned && row.id === hint.id && row.name === hint.name
    && (hint.epoch === undefined || hint.epoch === row.epoch)
    && (hint.logicalId == null || row.logicalId === hint.logicalId));
}

// Legacy pages submit only the id. Compare their display hint with a new
// observation too. Never let the hint alone authorize a mutation.
export async function tmuxSessionForWrite(
  terminalBackends: Pick<TerminalBackends, 'tmuxSessions'>, released: ReleasedProjectCarriers | undefined,
  id: string, expected: unknown,
) {
  const hint = expected === undefined
    ? (await terminalBackends.tmuxSessions(released)).find(row => row.id === id)
    : isRecord(expected) ? expected : null;
  if (!hint || hint.id !== id || hint.projectOwned || typeof hint.name !== 'string') return null;
  const live = await terminalBackends.tmuxSessions(released, true);
  const target = writableSession(live, hint);
  if (!target) return null;
  return { target, live };
}

export function sessionRoutes({ agentHistory, commands, terminalBackends, docs, workspace, agentIdentity, projectAgentLaunch }: SessionRouteOptions): Router {
  const r = express.Router();

  function notify(method: keyof WorkspaceNotifier): void {
    try { Promise.resolve(workspace?.[method]?.()).catch(() => {}); } catch { /* optional best effort */ }
  }

  r.get('/default-shell', async (req: Request, res: Response) => {
    const { session } = req.query;
    if (session !== undefined && !isSessionId(session)) return res.status(400).json({ error: 'bad session id' });
    // This hint is optional, including before the first tmux server starts.
    const shell = await commands.defaultShellName(session).catch(() => null);
    return res.json({ shell });
  });

  r.get('/sessions', async (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json(await terminalBackends.sessions(projectAgentLaunch?.releasedCarriers)); } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.get('/sessions/topology', async (req: Request, res: Response, next: NextFunction) => {
    // The roster is complete even when only expanded sessions need their windows and panes.
    const rawTargets = req.query.session;
    const targets = req.query.sessionsOnly === '1' ? []
      : rawTargets === undefined ? null : (Array.isArray(rawTargets) ? rawTargets : [rawTargets]);
    if (targets?.some(value => !isTerminalSessionId(value))) return res.status(400).json({ error: 'bad session id' });
    try {
      return res.json(await terminalBackends.topology(targets ? new Set(targets as string[]) : null, projectAgentLaunch?.releasedCarriers, req.query.fresh === '1'));
    } catch (error) { if (!replyTerminalError(res, error)) return next(error); }
  });

  r.post('/sessions', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { backend = 'tmux', cwd } = body;
    if (backend !== 'tmux' && backend !== 'rex') return res.status(400).json({ error: 'bad terminal backend' });
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!isValidSessionName(name)) return res.status(400).json({ error: 'bad session name' });
    const cmd = typeof body.cmd === 'string' ? body.cmd.trim() : '';
    if (cmd && !isValidStartupCmd(cmd)) return res.status(400).json({ error: 'bad startup command' });
    try {
      if (backend === 'tmux' && (await commands.listSessions()).some((s) => s.name === name)) {
        return res.status(409).json({ error: 'exists' });
      }
      let startDir: string | undefined; // undefined → newSession uses $HOME (old behavior)
      if (cwd != null) {
        const out = await docs.resolveCwd(cwd);
        if ('error' in out) return res.status(out.status).json({ error: out.error });
        startDir = out.real;
      }
      return await withHistoryCommand(agentHistory, body.history, startDir, cmd, backend === 'rex' ? 'rex' : 'tmux', async (command, ...dispatch) => {
        if (backend === 'rex') return res.status(201).json(await terminalBackends.createRexSession(name, startDir, command || undefined, res, ...dispatch));
        const created = await commands.newSession(name, startDir, command || undefined, ...dispatch);
        notify('requestReconcile');
        return res.status(201).json({ ...created, name });
      });
    } catch (e) { if (backend !== 'rex' || !replyTerminalError(res, e)) return next(e); }
  });

  r.get('/windows', async (req: Request, res: Response, next: NextFunction) => {
    const rawSessions = Array.isArray(req.query.session) ? req.query.session : [req.query.session];
    if (!rawSessions.length || rawSessions.some((id) => !isTerminalSessionId(id))) return res.status(400).json({ error: 'bad session id' });
    const ids = rawSessions as string[];
    try {
      const fresh = req.query.fresh === '1';
      if (ids.length === 1) return res.json(await terminalBackends.windows(ids[0]!, fresh));
      const rows = await Promise.all(ids.map(async (id) => ({ session: id, windows: await terminalBackends.windows(id, fresh) })));
      return res.json(rows);
    } catch (e) {
      if (replyTerminalError(res, e)) return;
      if (missingTmuxTarget(e, 'session')) return res.status(404).json({ error: 'session not found' });
      return next(e);
    }
  });

  r.post('/windows', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { session, pane, name, cwd } = body;
    if (!isTerminalSessionId(session)) return res.status(400).json({ error: 'bad session id' });
    const tmux = isSessionId(session);
    if (tmux ? !isPaneId(pane) : pane !== undefined && (isPaneId(pane) || !isTerminalPaneId(pane))) {
      return res.status(400).json({ error: 'bad pane id' });
    }
    // The window name is optional (blank → tmux auto-names); when given it shares the session name rule.
    const wname = typeof name === 'string' ? name.trim() : '';
    if (wname && !isValidSessionName(wname)) return res.status(400).json({ error: 'bad window name' });
    const cmd = typeof body.cmd === 'string' ? body.cmd.trim() : '';
    if (cmd && !isValidStartupCmd(cmd)) return res.status(400).json({ error: 'bad startup command' });
    const stale = () => res.status(409).json({ code: 'TMUX_TOPOLOGY_CHANGED',
      error: 'Terminal changed. Refresh the page and select the terminal again.' });
    const { expected } = body;
    if (tmux && (!isRecord(expected) || !expected.epoch || expected.backend !== undefined)) return stale();
    try {
      let startDir: string | undefined;
      if (cwd != null) {
        const out = await docs.resolveCwd(cwd);
        if ('error' in out) return res.status(out.status).json({ error: out.error });
        startDir = out.real;
      }
      return await withHistoryCommand(agentHistory, body.history, startDir, cmd, tmux ? {tmuxSession:session} : 'rex', async (command, ...dispatch) => {
        if (!tmux) return res.status(201).json(await terminalBackends.newRexWindow(
          session, typeof pane === 'string' ? pane : undefined, startDir, wname || undefined, command || undefined, res, ...dispatch,
        ));
        // History lookup can take seconds. Verify the original selection after it
        // completes, then guard the actual creation in the same tmux command.
        const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, session, expected);
        if (!verified) return stale();
        const inherited = await commands.paneCurrentPath(pane as string, verified.target);
        const created = await commands.newWindow(verified.target, startDir ?? inherited, wname || undefined, command || undefined, ...dispatch);
        notify('requestReconcile');
        return res.status(201).json(created);
      });
    } catch (e) {
      if (tmux && e instanceof Error && /Session target changed|can't find (session|pane):/.test(e.message)) return stale();
      if (!replyTerminalError(res, e)) return next(e);
    }
  });

  r.patch('/sessions', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { id } = body;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!isTerminalSessionId(id)) return res.status(400).json({ error: 'bad session id' });
    if (!isValidSessionName(name)) return res.status(400).json({ error: 'bad session name' });
    try {
      if (!isSessionId(id)) {
        await terminalBackends.renameRexSession(id, name, res);
        return res.json({ id, name });
      }
      // Block only a collision with a DIFFERENT session — renaming to the current name is a no-op,
      // not a conflict (the user may have opened the modal and kept the name).
      const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, id, body.expected);
      if (!verified) return res.status(412).json({ error: 'session changed' });
      if (verified.live.some((s) => s.name === name && s.id !== id)) {
        return res.status(409).json({ error: 'exists' });
      }
      await commands.renameSession(id, name, verified.target);
      notify('requestReconcile');
      return res.json({ id, name });
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.delete('/sessions', async (req: Request, res: Response, next: NextFunction) => {
    const { session } = req.query;
    if (!isTerminalSessionId(session)) return res.status(400).json({ error: 'bad session id' });
    try {
      if (isSessionId(session)) {
        const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, session, requestBody(req).expected);
        if (!verified) return res.status(412).json({ error: 'session changed' });
        await commands.killSession(session, verified.target);
        notify('confirmEmpty');
      } else await terminalBackends.closeRexSession(session, res);
      return res.status(204).end();
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.patch('/windows', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { id } = body;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!isTerminalWindowId(id)) return res.status(400).json({ error: 'bad window id' });
    // Window names share the session-name rule. tmux allows duplicate window names, so no 409 check.
    if (!isValidSessionName(name)) return res.status(400).json({ error: 'bad window name' });
    try {
      if (isWindowId(id)) {
        await commands.renameWindow(id, name);
        notify('requestReconcile');
      } else await terminalBackends.renameRexWindow(id, name, res);
      return res.json({ id, name });
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.post('/windows/transfer', async (req: Request, res: Response, next: NextFunction) => {
    const { source, target, window, before, last } = requestBody(req);
    if (!isRecord(source) || !isRecord(target) || !isTerminalSessionId(source.id) || !isTerminalSessionId(target.id)
      || typeof source.name !== 'string' || typeof target.name !== 'string' || source.id === target.id
      || typeof last !== 'boolean' || !isTerminalWindowId(window) || (before !== undefined && !isTerminalWindowId(before))
      || isWindowId(window) !== isSessionId(source.id) || isWindowId(window) !== isSessionId(target.id)
      || (before !== undefined && isWindowId(window) !== isWindowId(before))) {
      return res.status(400).json({ error: 'Invalid window transfer' });
    }
    const stale = () => res.status(409).json({ code: 'TMUX_TOPOLOGY_CHANGED',
      error: 'Window or terminal changed. Refresh the list and confirm the move again.' });
    try {
      if (!isWindowId(window)) {
        const fromLabel = source.displayName, toLabel = target.displayName;
        if ((fromLabel !== undefined && typeof fromLabel !== 'string') || (toLabel !== undefined && typeof toLabel !== 'string')) {
          return res.status(400).json({ error: 'Invalid Rex session label' });
        }
        const id = await terminalBackends.transferRexWindow(window,
          { id: source.id, binding: source.name, label: fromLabel },
          { id: target.id, binding: target.name, label: toLabel }, before, last, res);
        return res.json({ id });
      }
      if (!source.epoch || !target.epoch) return stale();
      const live = await terminalBackends.tmuxSessions(projectAgentLaunch?.releasedCarriers, true);
      const from = writableSession(live, source);
      const to = writableSession(live, target);
      if (!from || !to) return stale();
      const result = await commands.transferWindow(window, from, to, before, last);
      if (result === 'linked') return res.status(409).json({ code: 'TMUX_WINDOW_LINKED',
        error: 'This window is shared by multiple terminals. Manage it on the computer.' });
      if (result !== 'moved') return stale();
      notify('requestReconcile');
      return res.json({ id: window });
    } catch (error) {
      if (missingTmuxTarget(error, 'session') || missingTmuxTarget(error, 'window')) return stale();
      if (!replyTerminalError(res, error)) return next(error);
    }
  });

  r.post('/windows/swap', async (req: Request, res: Response, next: NextFunction) => {
    const { a, b, expected } = requestBody(req);
    if (!isTerminalWindowId(a) || !isTerminalWindowId(b)) return res.status(400).json({ error: 'bad window id' });
    if (a === b) return res.status(400).json({ error: 'same window' });
    const stale = () => res.status(409).json({ code: 'TMUX_TOPOLOGY_CHANGED',
      error: 'Window or terminal changed. Refresh the page and try moving the window again.' });
    try {
      if (isWindowId(a) && isWindowId(b)) {
        if (!isRecord(expected) || !isSessionId(expected.id) || !expected.epoch || expected.backend !== undefined) return stale();
        const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, expected.id, expected);
        if (!verified || await commands.swapWindows(a, b, verified.target) !== 'swapped') return stale();
        notify('requestReconcile');
      } else await terminalBackends.moveRexWindow(a, b, res);
      return res.json({ ok: true });
    } catch (e) {
      if (missingTmuxTarget(e, 'session') || missingTmuxTarget(e, 'window')) return stale();
      if (!replyTerminalError(res, e)) return next(e);
    }
  });

  r.delete('/windows', async (req: Request, res: Response, next: NextFunction) => {
    const { window, scope } = req.query;
    if (!isTerminalWindowId(window)) return res.status(400).json({ error: 'bad window id' });
    try {
      if (isWindowId(window)) {
        const expected = requestBody(req).expected;
        const stale = () => res.status(409).json({ code: 'TMUX_TOPOLOGY_CHANGED',
          error: 'Window or terminal changed. Refresh the page and confirm deletion again.' });
        // Legacy requests lack both the session generation and the confirmed scope.
        if ((scope !== 'session' && scope !== 'window') || !isRecord(expected)
          || !isSessionId(expected.id) || !expected.epoch || expected.backend !== undefined) return stale();
        const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, expected.id, expected);
        if (!verified) return stale();
        const result = await commands.killWindow(window, verified.target, scope);
        if (result === 'linked') return res.status(409).json({ code: 'TMUX_WINDOW_LINKED',
          error: 'This window is shared by multiple terminals. Manage it on the computer.' });
        if (result !== 'deleted') return stale();
        notify('confirmEmpty');
      } else {
        if (scope !== undefined && scope !== 'session' && scope !== 'window') {
          return res.status(400).json({ error: 'bad delete scope' });
        }
        await terminalBackends.closeRexWindow(window, scope === 'session', res);
      }
      return res.status(204).end();
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.get('/panes', async (req: Request, res: Response, next: NextFunction) => {
    if (!isTerminalWindowId(req.query.window)) return res.status(400).json({ error: 'bad window id' });
    try {
      const session = req.query.include === 'windows' ? req.query.session : undefined;
      if (req.query.include === 'windows' && !isTerminalSessionId(session)) return res.status(400).json({ error: 'bad session id' });
      const fresh = req.query.fresh === '1';
      const result = typeof session === 'string'
        ? await terminalBackends.currentLayout(session, req.query.window, fresh, projectAgentLaunch?.releasedCarriers)
        : await terminalBackends.panes(req.query.window, fresh);
      if (!result) return res.status(404).json({ error: 'window not found' });
      const send = (panes: unknown[]) => res.json('windows' in result
        ? { panes, windows: result.windows, ...('epoch' in result ? { epoch: result.epoch } : {}) } : panes);
      if (!result.identify) return send(result.panes);
      const { panes } = result;
      // Terminal navigation needs fresh topology before optional Agent identity.
      // Pending is explicit: an unqueried identity is neither a shell nor legacy data.
      if (req.query.identity === '0') {
        return send(panes.map(({ tty: _tty, ...pane }) => ({ ...pane, agentIdentityPending: true })));
      }
      let agents: Record<string, string | null> = {};
      try {
        const value = await agentIdentity?.identifyPanes?.(panes.map((pane) => ({
          paneId: pane.id,
          sessionName: '',
          windowId: req.query.window as string,
          windowName: '',
          currentCommand: pane.command,
          ...(pane.tty ? { tty: pane.tty } : {}),
        })));
        if (isRecord(value)) {
          agents = Object.fromEntries(Object.entries(value).filter(
            (entry): entry is [string, string | null] => typeof entry[1] === 'string' || entry[1] === null,
          ));
        }
      } catch { /* identity is additive */ }
      return send(panes.map(({ tty: _tty, ...pane }) => (
        Object.hasOwn(agents, pane.id) ? { ...pane, agent: agents[pane.id] } : pane
      )));
    } catch (e) {
      if (replyTerminalError(res, e)) return;
      if (missingTmuxTarget(e, 'session')) return res.status(404).json({ error: 'session not found' });
      if (missingTmuxTarget(e, 'window')) return res.status(404).json({ error: 'window not found' });
      return next(e);
    }
  });

  // A pane's current working directory — the file browser uses it to land on (and "jump to") the
  // session's dir. Absolute path; the client folds it to a home-relative path and lets the existing
  // /dir listing enforce the under-$HOME boundary (a cwd outside $HOME just fails to browse).
  r.get('/pane-cwd', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cwd = await terminalBackends.cwd(req.query.pane);
      return cwd === null ? res.status(400).json({ error: 'bad pane id' }) : res.json({ cwd });
    } catch (error) { if (!replyTerminalError(res, error)) return next(error); }
  });

  r.post('/panes/split', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { pane, dir } = body;
    if (!isTerminalPaneId(pane)) return res.status(400).json({ error: 'bad pane id' });
    if (dir !== 'h' && dir !== 'v') return res.status(400).json({ error: 'bad direction' });
    try {
      if (!isPaneId(pane)) return res.status(201).json({ id: await terminalBackends.splitRexPane(pane, dir, res) });
      const cwd = await commands.paneCurrentPath(pane); // new pane inherits the pane's dir
      const id = await commands.splitPane(pane, dir, cwd);
      notify('requestReconcile');
      return res.status(201).json({ id });
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  r.delete('/panes', async (req: Request, res: Response, next: NextFunction) => {
    const { pane } = req.query;
    if (!isTerminalPaneId(pane)) return res.status(400).json({ error: 'bad pane id' });
    try {
      if (!isPaneId(pane)) {
        await terminalBackends.closeRexPane(pane, res);
        return res.status(204).end();
      }
      // Never let the phone collapse a window/session: refuse to kill the last pane. The map UI only
      // offers close at ≥2 panes, so this is a defensive boundary, not a normal path.
      if (await commands.windowPaneCount(pane) <= 1) {
        return res.status(409).json({ error: 'last pane' });
      }
      await commands.killPane(pane);
      notify('requestReconcile');
      return res.status(204).end();
    } catch (e) { if (!replyTerminalError(res, e)) return next(e); }
  });

  return r;
}
