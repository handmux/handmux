import type { HistoryService } from '../agent-runtime/agentHistory.js';
import type {ProjectTerminalRuntime} from '../projectTask/terminalRuntime.js';
import type {ProjectAgentLaunchService} from '../projectTask/agentLaunch.js';
// Capabilities / agents / inbox routes: what optional integrations are configured (/config), the update
// hint (/version), one-tap hook install, the ASR signed-URL handoff, the inbox roster (/states), agent
// usage (/usage), and orphan-session scan + takeover. Mounted under /api by createApiRouter.
import express from 'express';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedObservation } from '../sharedObservation.js';
import { TMUX_DISCOVERY_MS, type TmuxPaneSnapshot } from '../tmux/paneSnapshot.js';
import { tmuxSessionForWrite } from './sessions.js';
import { asrConfig } from '../asr/config.js';
import { voiceProviderRegistry } from '../asr/providerRegistry.js';
import { hooksStatus, installHooks } from '../cli/claudeHooks.js';
import {
  listAgentIntegrations,
  managedIntegration,
  defaultAgentIntegrationContext,
  enableAgentIntegration,
} from '../cli/agentIntegration.js';
import { readBeforeAbort } from '../readBeforeAbort.js';
import { previewOrphan, scanOrphans, takeoverOrphan, defaultProjectsDir } from '../orphans.js';
import { readCache, isNewer, shouldRefresh, refreshLatestAsync } from '../cli/updateCheck.js';
import { normalizeShortcuts } from '../shortcutConfig.js';
import { projectLegacyInboxStates } from '../agent-runtime/legacyInboxProjection.js';
import { PublicApiError } from '../apiErrors.js';
import type { AgentRuntime } from '../agent-runtime/runtime.js';
import type { LivePane } from '../agent-runtime/adapter.js';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import type { ShortcutConfig } from '../shortcutConfig.js';
import type { AgentIntegrationContext } from '../cli/agentIntegration.js';
import type { FillerFilterLevel } from '../asr/providerRegistry.js';
import type { TerminalBackends } from '../terminalBackends.js';
import { RELEASE_VERSION } from '../version.js';

type TakeoverCommands = Parameters<typeof takeoverOrphan>[0]['commands'];
interface LivePaneCommands {
  paneSnapshot?: TmuxPaneSnapshot;
  listLivePanes?(mode?: 'roster'): Promise<Array<{
    id: string; cmd: string; tty: string; session: string; window: string; windowName: string;
  }>>;
}
interface ClaudeEvents {
  getStates(allowedSessions: string[] | null): Promise<unknown>;
}
interface SystemRouteOptions {
  commands: TakeoverCommands & LivePaneCommands;
  claudeEvents: ClaudeEvents;
  agentHistory?: HistoryService;
  projectAgentLaunch?: ProjectAgentLaunchService | null;
  projectTerminals?:ProjectTerminalRuntime|null;
  agentRuntime?: (Pick<AgentRuntime, 'activeRuns' | 'inbox' | 'deprecatedSubscriptionUsage'>
    & Partial<Pick<AgentRuntime, 'livePanes'>>) | null;
  additionalManagedPanes?(mode: 'roster' | 'fresh'): Promise<readonly LivePane[]>;
  asrEnv: NodeJS.ProcessEnv;
  shortcuts: unknown;
  shortcutState?: { value: ShortcutConfig };
  home: string;
  stateFile: string;
  previewDomain?: string | null;
  terminalBackends?: Pick<TerminalBackends, 'sessionCreateBackends' | 'tmuxSessions'>;
  agentIntegrationContext?: AgentIntegrationContext;
}

export const MAX_SENTENCE_PCM_BYTES = 2 * 1024 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

const here = dirname(fileURLToPath(import.meta.url));
const HOOKS_SRC = resolvePath(here, '../../hooks'); // server/hooks (bundled scripts)
const PI_ENTRY = resolvePath(here, '../../connectors/pi/index.js');
const FILLER_FILTER_LEVELS = ['low', 'medium', 'high'] as const satisfies readonly FillerFilterLevel[];

const requestFillerFilter = (value: unknown): FillerFilterLevel | null => {
  if (value === undefined) return 'medium';
  return typeof value === 'string' && FILLER_FILTER_LEVELS.includes(value as FillerFilterLevel)
    ? value as FillerFilterLevel : null;
};

export function systemRoutes({
  commands, claudeEvents, agentHistory, agentRuntime, projectAgentLaunch, projectTerminals, asrEnv, shortcuts, home, stateFile, previewDomain,
  agentIntegrationContext, shortcutState, terminalBackends, additionalManagedPanes,
}: SystemRouteOptions): Router {
  const r = express.Router();
  const activeShortcuts = shortcutState ?? { value: normalizeShortcuts(shortcuts) };
  const integrationContext = agentIntegrationContext ?? defaultAgentIntegrationContext({
    home,
    piEntryFile: PI_ENTRY,
    hooksSrcDir: HOOKS_SRC,
    claudeStateFile: stateFile,
  });
  const orphanScanOpts = (mode: 'fresh' | 'roster') => ({
    home,
    projectsDir: defaultProjectsDir(home),
    ...(additionalManagedPanes ? { listManagedPanes: () => additionalManagedPanes(mode) }
      : agentRuntime?.livePanes ? { listManagedPanes: () => agentRuntime.livePanes!(mode === 'roster' ? mode : undefined) } : {}),
  });

  // --- Capabilities probe ---------------------------------------------------------------------
  // Optional integrations are configured per-install (open-source installs ship without keys), so the
  // client asks what's actually available and hides controls that can't work — e.g. the mic when no
  // ASR engine is configured. Add more flags here as optional integrations land.
  // `claudeHooks` is intentionally Claude-only. Codex is always App Server-backed and never affects
  // this setup prompt or endpoint.
  r.get('/config', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const voice = asrConfig(asrEnv);
      const voiceAdapter = voice ? voiceProviderRegistry.get(voice.provider) : undefined;
      const sessionCreateBackends = await terminalBackends?.sessionCreateBackends() ?? ['tmux'];
      return res.set('Cache-Control', 'no-store').json({
        asr: voice !== null,
        asrProvider: voice?.provider ?? null,
        asrMode: voice?.mode ?? null,
        asrFillerFilter: voiceAdapter?.capabilities?.fillerFilter === true,
        claudeHooks: hooksStatus(home),
        managedCodex: true,
        shortcuts: activeShortcuts.value,
        browserProxy: !!previewDomain,
        sessionCreateBackends,
      });
    } catch (error) { return next(error); }
  });

  r.put('/config/shortcuts', (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!isRecord(body) || !Object.hasOwn(body, 'shortcuts')) {
      return res.status(400).json({ error: 'shortcuts required' });
    }
    try { activeShortcuts.value = normalizeShortcuts(body.shortcuts); }
    catch (error) { return res.status(400).json({ error: errorMessage(error) }); }
    return res.json({ ok: true });
  });

  // Update hint for the phone: is the globally-installed CLI behind the latest npm release? `current` is
  // this server's version; `latest` comes from the same cache the CLI maintains (~/.handmux/update-check.json).
  // We never block on the network here — if the cache is stale we kick a best-effort async refresh (throttled
  // to once an hour, like the CLI) and return the currently-known value. The upgrade itself is a computer-side
  // `handmux update`; the phone only shows the notice.
  r.get('/version', (_req: Request, res: Response) => {
    const cache = readCache(home);
    if (shouldRefresh(cache)) refreshLatestAsync(home);
    const latest = cache?.latest ?? null;
    const updateAvailable = !!(latest && RELEASE_VERSION && isNewer(latest, RELEASE_VERSION));
    // `whatsNew` is the concise per-version highlights the newer package carries (via npm). Trim to the
    // versions the user would actually GAIN by upgrading (strictly newer than what's installed here).
    const whatsNew = (updateAvailable && Array.isArray(cache?.whatsNew))
      ? cache.whatsNew.filter((e) => e && e.version && isNewer(e.version, RELEASE_VERSION))
      : [];
    return res.json({ current: RELEASE_VERSION, latest, updateAvailable, whatsNew });
  });

  // One-tap enable from the phone installs Claude Code hooks only. Codex uses App Server and must never
  // write to ~/.codex as part of this endpoint.
  r.post('/hooks/install', (_req: Request, res: Response) => {
    try {
      if (hooksStatus(home) === 'no-claude') return res.json({ ok: false, status: 'no-claude' });
      installHooks(home, { srcDir: HOOKS_SRC, stateFile });
      return res.json({ ok: true, status: hooksStatus(home) });
    } catch (e) { return res.status(500).json({ ok: false, error: String(e) }); }
  });

  r.get('/agent-integrations', (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ integrations:listAgentIntegrations(integrationContext) }); }
    catch (error) { return next(error); }
  });

  r.post('/agent-integrations/:name/enable', (req: Request, res: Response, next: NextFunction) => {
    const {name} = req.params;
    if (typeof name !== 'string' || !managedIntegration(name)) {
      return res.status(404).json({ error: 'agent integration not found' });
    }
    try { return res.json(enableAgentIntegration(name, integrationContext)); }
    catch (error) { return next(error); }
  });

  // --- Voice input: provider-neutral, short-lived session handoff -----------------------------
  r.get('/asr/session', (req: Request, res: Response) => {
    const config = asrConfig(asrEnv);
    if (!config) return res.status(503).json({ error: 'asr not configured' });
    if (config.mode !== 'streaming') {
      return res.status(503).json({ error: 'streaming asr is not selected' });
    }
    const adapter = voiceProviderRegistry.get(config.provider);
    if (!adapter?.createStreamingSession) {
      return res.status(503).json({ error: 'streaming asr is unsupported by the selected provider' });
    }
    const fillerFilter = requestFillerFilter(req.query.fillerFilter);
    if (!fillerFilter) return res.status(400).json({ error: 'invalid filler filter level' });
    return res.json(adapter.createStreamingSession(config, { fillerFilter }));
  });

  const rawSentenceAudio = express.raw({
    type: 'application/octet-stream', limit: MAX_SENTENCE_PCM_BYTES,
  });
  const parseSentenceAudio: RequestHandler = (req, res, next) => {
    if (!req.is('application/octet-stream')) {
      res.status(415).json({
        error: 'audio must use application/octet-stream',
        code: 'unsupported_audio_type', requestId: res.locals.requestId,
      });
      return;
    }
    rawSentenceAudio(req, res, (error?: unknown) => {
      const bodyError = error && typeof error === 'object'
        ? error as { status?: unknown; type?: unknown } : null;
      if (bodyError?.status === 413 || bodyError?.type === 'entity.too.large') {
        res.status(413).json({
          error: `audio exceeds ${MAX_SENTENCE_PCM_BYTES} bytes`,
          code: 'audio_too_large', requestId: res.locals.requestId,
        });
        return;
      }
      next(error);
    });
  };

  r.post('/asr/sentence', parseSentenceAudio, async (req: Request, res: Response, next: NextFunction) => {
    const config = asrConfig(asrEnv);
    const adapter = config ? voiceProviderRegistry.get(config.provider) : undefined;
    if (!config || config.mode !== 'sentence' || !adapter?.recognizeSentence) {
      return res.status(503).json({
        error: 'sentence ASR is not selected',
        code: 'sentence_asr_not_selected', requestId: res.locals.requestId,
      });
    }
    const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (audio.byteLength === 0) return res.status(400).json({
      error: 'audio is empty', code: 'audio_empty', requestId: res.locals.requestId,
    });
    const fillerFilter = requestFillerFilter(req.query.fillerFilter);
    if (!fillerFilter) return res.status(400).json({
      error: 'invalid filler filter level', code: 'invalid_filler_filter', requestId: res.locals.requestId,
    });
    try {
      const result = await adapter.recognizeSentence(config, audio, { fillerFilter });
      return res.json({ text: result.text });
    } catch (error) {
      const publicError = adapter.publicError?.(error);
      if (publicError) {
        if (publicError.logFields) {
          return next(new PublicApiError(502, publicError.code, publicError.message, undefined, {
            ...(publicError.providerRequestId
              ? { providerRequestId: publicError.providerRequestId } : {}),
            logFields: publicError.logFields,
          }));
        }
        return res.status(502).json({
          error: publicError.message,
          code: publicError.code,
          requestId: res.locals.requestId,
          ...(publicError.providerRequestId
            ? { providerRequestId: publicError.providerRequestId } : {}),
        });
      }
      return next(error);
    }
  });

  // Historical endpoint retained for already-loaded Web clients. It can only describe XFYUN's protocol.
  r.get('/asr/sign', (_req: Request, res: Response) => {
    const config = asrConfig(asrEnv);
    if (!config || config.provider !== 'xfyun') return res.status(503).json({ error: 'xfyun asr not configured' });
    const session = voiceProviderRegistry.get(config.provider)?.createStreamingSession?.(
      config, { fillerFilter: 'medium' },
    );
    return session ? res.json({ url: session.url, appId: session.appId })
      : res.status(503).json({ error: 'xfyun asr not configured' });
  });

  // ?sessions=a,b scopes the roster to the session NAMES this device subscribed to (per-device inbox
  // isolation). Omitted → null → all (back-compat); present-but-empty → [] → nothing.
  r.get('/states', async (req: Request, res: Response, next: NextFunction) => {
    const q = req.query.sessions;
    let allowed = q === undefined ? null : String(q).split(',').map((s) => s.trim()).filter(Boolean);
    try {
      const projects = typeof req.query.projects === 'string' ? req.query.projects.split(',').filter(Boolean) : [];
      const roles = projectAgentLaunch && projects.length ? await projectAgentLaunch.roster(projects) : [];
      const terminals=projectTerminals && projects.length?await projectTerminals.roster(projects):[];
      if(allowed) allowed = [...new Set([...allowed,...roles.map(role=>role.sessionName),...terminals.map(terminal=>terminal.sessionName)])];
      const annotate = (states: unknown) => {
        if(!isRecord(states)) return states;
        return Object.fromEntries(Object.entries(states).map(([pane,state])=>{
          const role=roles.find(role=>role.paneId===pane && isRecord(state) && state.session===role.sessionName);
          const terminal=terminals.find(terminal=>terminal.paneId===pane && isRecord(state) && state.session===terminal.sessionName);
          return [pane,isRecord(state)?{...state,...(role?{projectAgent:role.projectAgent}:{}),...(terminal?{projectTerminal:terminal.projectTerminal}:{})}:state];
        }));
      };
      const snapshot = agentRuntime?.inbox.read();
      const runs = agentRuntime?.activeRuns() ?? [];
      // revision is scoped to this serviceEpoch. Persisted availability from an older Server process is
      // diagnostic state, not proof that this Runtime has completed its first provider baseline.
      const coreReady = snapshot !== undefined && snapshot.revision > 0;
      if (coreReady) {
        let panes: readonly LivePane[] = [];
        try {
          if (agentRuntime?.livePanes) panes = await agentRuntime.livePanes('roster');
          else if (commands.listLivePanes) panes = (await commands.listLivePanes('roster')).map((pane) => ({
            paneId: pane.id,
            sessionName: pane.session,
            windowId: pane.window,
            windowName: pane.windowName,
            currentCommand: pane.cmd,
            ...(pane.tty ? { tty: pane.tty } : {}),
          }));
        } catch { /* Core state remains authoritative; location degrades to unknown. */ }
        return res.json(annotate(projectLegacyInboxStates({ snapshot, runs, panes, allowedSessions: allowed })));
      }
      return res.json(annotate(await claudeEvents.getStates(allowed)));
    } catch (e) { return next(e); }
  });

  // Historical provider-shaped response. It is a pure projection of the same Runtime/Core snapshot used
  // by /agents/usage and never performs another provider read.
  r.get('/usage', async (_req: Request, res: Response, next: NextFunction) => {
    if (!agentRuntime?.deprecatedSubscriptionUsage) {
      return res.status(503).json({ error: 'subscription usage unsupported', code: 'unsupported' });
    }
    try {
      return res.json(await agentRuntime.deprecatedSubscriptionUsage.snapshot());
    } catch (e) { return next(e); }
  });

  // Only drawer reads share results. Takeover and its pre-kill check bypass both snapshots.
  const orphanDisplay = sharedObservation(() => scanOrphans({
    ...orphanScanOpts('roster'),
    ...(commands.paneSnapshot ? {
      tmuxMembership: () => commands.paneSnapshot!.rows(['pane_tty', 'pane_pid']),
    } : {}),
  }), TMUX_DISCOVERY_MS);
  r.get('/orphans', async (req: Request, res: Response) => {
    if (req.query.pid !== undefined) {
      const pid = typeof req.query.pid === 'string' ? Number(req.query.pid) : NaN;
      if (!Number.isSafeInteger(pid) || pid <= 0) return res.status(400).json({ error: 'bad pid' });
      return res.json(await readBeforeAbort(AbortSignal.timeout(7500), () =>
        previewOrphan(pid, orphanScanOpts('fresh'), agentHistory)).catch(() => []));
    }
    // Empty the drawer on failure, but never cache the failed observation.
    return res.json(await orphanDisplay.read().catch(() => []));
  });

  // Two devices can submit the same handoff while the first destination is still starting.
  const transferring = new Set<string | number>();
  r.post('/orphans/takeover', async (req: Request, res: Response, next: NextFunction) => {
    const requestBody: unknown = req.body;
    const body = isRecord(requestBody) ? requestBody : {};
    const { pid, sessionId, kill } = body;
    const keys = [pid, sessionId].filter((key): key is number | string => typeof key === 'number' || typeof key === 'string');
    if (keys.some(key => transferring.has(key))) {
      return res.status(409).json({ error: 'Handoff in progress', code: 'ORPHAN_TRANSFERRING' });
    }
    keys.forEach(key => transferring.add(key));
    const abort = new AbortController();
    const cancel = () => abort.abort();
    res.once('close', cancel);
    try {
      const out = await takeoverOrphan(
        { commands, agentHistory, signal: abort.signal, scanOpts: orphanScanOpts('fresh'), async sessionForWrite(id, expected) {
          if (!terminalBackends) return null;
          const verified = await tmuxSessionForWrite(terminalBackends, projectAgentLaunch?.releasedCarriers, id, expected);
          return verified?.target ?? null;
        } },
        { pid, processStart: body.processStart, sessionId, target: body.target, name: body.name,
          manual: body.manual, agent: body.agent, cwd: body.cwd, kill },
      );
      orphanDisplay.invalidate();
      if (out.error) return res.status(out.status ?? 500).json({ error: out.error, code: out.code });
      return res.json(out);
    } catch (e) { return next(e); }
    finally {
      res.off('close', cancel);
      keys.forEach(key => transferring.delete(key));
    }
  });

  return r;
}
