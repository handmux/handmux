// Terminal pane I/O routes: read the screen (/history), type text/keys, resize/reflow, and forward
// wheel scroll to full-screen apps. This is the hot path the phone polls. Mounted under /api.
import express from 'express';
import { gzipSync } from 'node:zlib';
import { isPaneId, isTmuxDraftTarget, isWindowId, TmuxDraftTargetChanged } from '../tmux/commands.js';
import { isAllowedKey } from '../keyNames.js';
import { replyTerminalError, tmuxPaneBackend } from '../terminalBackends.js';
import type { TerminalBackends } from '../terminalBackends.js';
import { isPaneGridRestore, isSplitRatio } from '../terminalBackendProtocol.js';
import type { PaneGridResize, PaneSplitResize, PaneSplitRestore, TerminalPoint } from '../terminalBackendProtocol.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import type { NextFunction, Request, Response, Router } from 'express';

type CommandsModule = typeof import('../tmux/commands.js');
type TerminalCommands = Pick<CommandsModule,
  | 'paneInfo' | 'capturePane' | 'exitCopyModeIfActive' | 'sendText' | 'sendEnter'
  | 'sendHexInput' | 'getWindowLayout' | 'applyWindowLayout' | 'restoreWindowSize'
  | 'resizePane' | 'resizeWindow' | 'sendKey' | 'sendWheel'
> & { capturePaneRow?: CommandsModule['capturePaneRow'] };
interface TerminalRouteOptions { commands: TerminalCommands; terminalBackends?: TerminalBackends }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const requestBody = (req: Request): Record<string, unknown> => isRecord(req.body) ? req.body : {};
const isTerminalPoint = (value: unknown): value is TerminalPoint => isRecord(value)
  && typeof value.col === 'number' && Number.isSafeInteger(value.col) && value.col >= 1
  && typeof value.row === 'number' && Number.isSafeInteger(value.row) && value.row >= 1;
const mouseResult = (sent: boolean) => sent ? { ok: true } : { ok: false, reason: 'no-mouse' };

const isSplitId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

function splitResize(value: unknown): PaneSplitResize | null {
  if (!isRecord(value)) return null;
  if ('restore' in value) {
    const { restore } = value;
    if (!Array.isArray(restore) || !restore.length) return null;
    const changes: PaneSplitRestore[] = [];
    const seen = new Set<string>();
    for (const item of restore) {
      if (!isRecord(item)) return null;
      const { id, ratio, expectedRatio } = item;
      if (!isSplitId(id) || !isSplitRatio(ratio) || !isSplitRatio(expectedRatio) || seen.has(id)) return null;
      seen.add(id);
      changes.push({ id, ratio, expectedRatio });
    }
    return { restore: changes };
  }
  const { axis, id, delta } = value;
  return (axis === 'width' || axis === 'height') && isSplitId(id) && typeof delta === 'number'
    && Number.isSafeInteger(delta) && delta !== 0 && Math.abs(delta) < 100 ? { axis, id, delta } : null;
}

function gridResize(value: unknown): PaneGridResize | null {
  if (!isRecord(value)) return null;
  if ('restore' in value) return isPaneGridRestore(value.restore) ? { restore: value.restore } : null;
  const { axis, id, delta } = value;
  return (axis === 'width' || axis === 'height') && isSplitId(id) && typeof delta === 'number'
    && Number.isSafeInteger(delta) && delta !== 0 && Math.abs(delta) <= 10 ? { axis, id, delta } : null;
}

export { isAllowedKey } from '../keyNames.js';

// Keys the mobile keyboard may send via /keys. A controlled vocabulary of named tmux keys, PLUS
// live-modifier combinations (Ctrl/Alt + a single letter or digit) so the keyboard's Ctrl modifier
// can compose any readline/tmux binding (C-r, C-w, C-a, the tmux prefix, …) without enumerating each
// one here. tmux send-keys key names are themselves a closed set, so this stays a strict allowlist
// (never a passthrough): a key either names an approved token or matches the modifier shape, or it's
// rejected. The old fixed C-c/C-d/C-z/C-l/C-r/C-o/C-e all still match `C-[a-z0-9]`.
// Keep a short fallback gap for applications that do not negotiate bracketed paste. Supporting TUIs get
// an explicit paste boundary from commands.sendText; the delay is no longer the correctness mechanism.
const RAW_INPUT_MAX_BYTES = 16 * 1024;
const validHexInput = (hex: unknown): hex is string => typeof hex === 'string'
  && hex.length >= 2
  && hex.length <= RAW_INPUT_MAX_BYTES * 2
  && hex.length % 2 === 0
  && /^[0-9a-f]+$/i.test(hex);
const isMissingPane = (error: unknown): boolean =>
  /(?:can't find|cannot find|no such|unknown|not found).*\bpane\b|\bpane\b.*(?:can't find|cannot find|no such|unknown|not found)/i
    .test(error instanceof Error ? error.message : String(error));

export function terminalRoutes({ commands, terminalBackends }: TerminalRouteOptions): Router {
  const r = express.Router();
  const paneBackend = (value: unknown) => terminalBackends ? terminalBackends.pane(value)
    : isPaneId(value) ? tmuxPaneBackend(commands, value) : null;
  const fail = (res: Response, next: NextFunction, error: unknown) => {
    if (!replyTerminalError(res, error)) next(error);
  };

  r.get('/history', async (req: Request, res: Response, next: NextFunction) => {
    const lines = Math.min(Math.max(Number(req.query.lines) || 1000, 1), 5000);
    try {
      const target = paneBackend(req.query.pane);
      if (!target) return res.status(400).json({ error: 'bad pane id' });
      const frame = await target.history(lines);
      if (req.query.since === frame.hash) return res.status(204).end();
      const json = JSON.stringify(frame);
      res.set('Content-Type', 'application/json');
      res.set('Vary', 'Accept-Encoding'); // both 200 branches vary on encoding (correct for any caching proxy)
      // Capture text is mostly SGR codes + spaces — gzip crushes it ~10x. (204s are empty, never gzipped.)
      if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        res.set('Content-Encoding', 'gzip');
        // gzipSync is fine here — captures are KBs; the event-loop stall is sub-ms.
        return res.end(gzipSync(json));
      } else {
        return res.end(json);
      }
    } catch (error) { return fail(res, next, error); }
  });

  r.post('/send', async (req: Request, res: Response, next: NextFunction) => {
    const { pane, text, enter, expected } = requestBody(req);
    try {
      const target = paneBackend(pane);
      if (!target) return res.status(400).json({ error: 'bad pane id' });
      if (expected !== undefined && (!isPaneId(pane) || !isTmuxDraftTarget(expected))) {
        return res.status(400).json({ error: 'bad draft target' });
      }
      await target.send(typeof text === 'string' ? text : '', !!enter, res, expected);
      return res.json({ ok: true });
    } catch (error) {
      if (error instanceof TmuxDraftTargetChanged) return res.status(409).json({
        code: 'TMUX_TOPOLOGY_CHANGED', error: 'Terminal changed. Refresh the page and select the terminal again.',
      });
      return fail(res, next, error);
    }
  });

  r.post('/input', async (req: Request, res: Response, next: NextFunction) => {
    const body = requestBody(req);
    const { pane, hex, click } = body;
    try {
      const target = paneBackend(pane);
      if (!target) return res.status(400).json({ error: 'bad pane id' });
      if ('click' in body) {
        if ('hex' in body || !isTerminalPoint(click)) return res.status(400).json({ error: 'bad click' });
        return res.json(mouseResult(await target.click(click, res)));
      }
      if (!validHexInput(hex)) return res.status(400).json({ error: 'bad input bytes' });
      await target.raw(hex, res);
      return res.json({ ok: true });
    } catch (error) {
      if (replyTerminalError(res, error)) return;
      if (isMissingPane(error)) return res.status(404).json({ error: 'pane not found' });
      return next(error);
    }
  });

  // Resize the tmux window so it reflows to the phone (auto:false), or hand sizing back to
  // attached clients (auto:true). NOTE: this mutates the shared window — the PC's view of it
  // changes too.
  r.get('/layout', async (req: Request, res: Response, next: NextFunction) => {
    if (!isWindowId(req.query.window)) return res.status(400).json({ error: 'bad window id' });
    try { return res.json({ layout: await commands.getWindowLayout(req.query.window) }); }
    catch (e) { return next(e); }
  });

  // Restore only the pane arrangement. Window sizing remains untouched; handing the whole window
  // back to an attached client is the separate `auto` resize operation below.
  r.post('/layout', async (req: Request, res: Response, next: NextFunction) => {
    const { window, layout } = requestBody(req);
    if (!isWindowId(window)) return res.status(400).json({ error: 'bad window id' });
    if (typeof layout !== 'string' || !layout) return res.status(400).json({ error: 'bad window layout' });
    try {
      await commands.applyWindowLayout(window, layout);
      return res.json({ ok: true });
    } catch (e) { return next(e); }
  });

  r.post('/resize', async (req: Request, res: Response, next: NextFunction) => {
    const { window, pane, cols, rows, auto, layout, split, grid } = requestBody(req);
    const c = cols != null ? Math.min(Math.max(Number(cols) || 0, 20), 500) : null;
    try {
      if (grid !== undefined) {
        const resize = gridResize(grid);
        if (split !== undefined || !terminalBackends || typeof pane !== 'string' || !resize) {
          return res.status(400).json({ error: 'bad terminal grid size' });
        }
        return res.json(await terminalBackends.resizeRexGrid(pane, resize, res));
      }
      if (split !== undefined) {
        const resize = splitResize(split);
        if (!terminalBackends || typeof pane !== 'string' || !resize) return res.status(400).json({ error: 'bad split size' });
        return res.json(await terminalBackends.resizeRexSplit(pane, resize, res));
      }
      if (auto) {
        if (!isWindowId(window)) return res.status(400).json({ error: 'bad window id' });
        // restore the split arrangement (resizePane) then hand window sizing back (resizeWindow)
        if (typeof layout === 'string' && layout) await commands.applyWindowLayout(window, layout);
        assertRequestAuthority();
        await commands.restoreWindowSize(window);
      } else if (isPaneId(pane)) {
        const hasCols = cols != null;
        const hasRows = rows != null;
        if (!hasCols && !hasRows) return res.status(400).json({ error: 'bad pane size' });
        const r = hasRows ? Math.min(Math.max(Number(rows) || 0, 5), 500) : null;
        await commands.resizePane(pane, hasCols ? c : null, r); // resize only the requested pane axis
      } else if (isWindowId(window)) {
        const rw = rows != null ? Math.min(Math.max(Number(rows) || 0, 5), 500) : null;
        if (c == null && rw == null) return res.status(400).json({ error: 'bad window size' });
        await commands.resizeWindow(window, c, rw); // tmux redistributes the total window size through its layout
      } else {
        return res.status(400).json({ error: 'bad resize target' });
      }
      return res.json({ ok: true });
    } catch (error) { return fail(res, next, error); }
  });

  r.post('/keys', async (req: Request, res: Response, next: NextFunction) => {
    const { pane, keys } = requestBody(req);
    try {
      const target = paneBackend(pane);
      if (!target) return res.status(400).json({ error: 'bad pane id' });
      if (!Array.isArray(keys) || !keys.every(isAllowedKey)) return res.status(400).json({ error: 'disallowed key' });
      await target.keys(keys, res);
      return res.json({ ok: true });
    } catch (error) { return fail(res, next, error); }
  });

  r.post('/scroll', async (req: Request, res: Response, next: NextFunction) => {
    const { pane, dir, lines, point } = requestBody(req);
    try {
      const target = paneBackend(pane);
      if (!target) return res.status(400).json({ error: 'bad pane id' });
      if (dir !== 'up' && dir !== 'down') return res.status(400).json({ error: 'bad dir' });
      if (point !== undefined && !isTerminalPoint(point)) return res.status(400).json({ error: 'bad point' });
      return res.json(mouseResult(await target.scroll(dir, Number(lines), res, point)));
    } catch (error) { return fail(res, next, error); }
  });

  return r;
}
