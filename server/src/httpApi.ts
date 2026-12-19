import type { HistoryService } from './agent-runtime/agentHistory.js';
import type {ProjectTerminalRuntime} from './projectTask/terminalRuntime.js';
import type { ProjectAgentLaunchService } from './projectTask/agentLaunch.js';
// API composition root. Applies auth + JSON parsing, then mounts the per-domain route modules under
// /api. Each module (routes/*.js) owns one domain and receives only the deps it needs; the closure deps
// (commands, docs, git, previews, token, home, …) pass straight through. Behaviour is unchanged from when
// every route lived here — this file is just the wiring.
import express from 'express';
import { bearerFrom, expressAuth, tokenEquals } from './auth.js';
import * as defaultCommands from './tmux/commands.js';
import { defaultDocs, MAX_TRANSFER_BYTES } from './docs.js';
import { defaultGit } from './git.js';
import * as push from './push.js';
import * as notifications from './notifications.js';
import { createClaudeEvents } from './claudeEvents.js';
import { homedir } from 'node:os';
import { DEFAULT_UPLOAD_EXTS } from './uploadTypes.js';
import { claudeStatePath } from './cli/state.js';
import { sessionRoutes } from './routes/sessions.js';
import { terminalRoutes } from './routes/terminal.js';
import { gitRoutes } from './routes/git.js';
import { fileRoutes, mountFileEditSave } from './routes/files.js';
import { pushRoutes } from './routes/push.js';
import { systemRoutes } from './routes/system.js';
import { previewRoutes } from './routes/previews.js';
import { notificationRoutes } from './routes/notifications.js';
import { DEFAULT_SHORTCUTS } from './shortcutConfig.js';
import type { ShortcutConfig } from './shortcutConfig.js';
import { workspaceRoutes } from './routes/workspace.js';
import { browserRoutes } from './browser/routes.js';
import { apiErrorBoundary, apiNotFound, apiRequestContext } from './apiErrors.js';
import { agentRoutes } from './routes/agents.js';
import type { AgentRuntime } from './agent-runtime/runtime.js';
import type { Router, RequestHandler } from 'express';
import type { ApiErrorOptions } from './apiErrors.js';
import type {ProjectTaskExecutionService} from './projectTask/taskExecution.js';
import { projectTaskRoutes } from './projectTask/routes.js';
import type { ProjectTaskRuntime } from './projectTask/runtime.js';
import type { ApiAccountService } from './apiAccounts.js';
import type { AgentIntegrationContext } from './cli/agentIntegration.js';
import { apiAccountRoutes } from './routes/apiAccounts.js';
import { SERVER_VERSION, SERVER_VERSION_HEADER } from './version.js';
import { createTerminalBackends } from './terminalBackends.js';
import type { TerminalBackends } from './terminalBackends.js';

type NativeClaudeEvents = ReturnType<typeof createClaudeEvents>;
type RoutedClaudeEvents = NativeClaudeEvents
  & Parameters<typeof systemRoutes>[0]['claudeEvents'];
type PreviewService = Parameters<typeof previewRoutes>[0]['previews'];
type BrowserOptions = Parameters<typeof browserRoutes>[0];
type WorkspaceService = Parameters<typeof workspaceRoutes>[0]['workspace']
  & NonNullable<Parameters<typeof sessionRoutes>[0]['workspace']>;
type AgentIdentityPanes = Parameters<NonNullable<
  NonNullable<Parameters<typeof sessionRoutes>[0]['agentIdentity']>['identifyPanes']
>>[0];

export interface CreateApiRouterOptions {
  token: string;
  authentication?: RequestHandler;
  deviceAuth?: boolean;
  commands?: typeof defaultCommands;
  docs?: typeof defaultDocs;
  git?: typeof defaultGit;
  events?: NativeClaudeEvents | RoutedClaudeEvents | null;
  uploadExts?: ReadonlySet<string>;
  maxUploadBytes?: number;
  asrEnv?: NodeJS.ProcessEnv;
  previews?: PreviewService;
  shortcuts?: unknown;
  shortcutState?: { value: ShortcutConfig };
  browser?: BrowserOptions['browser'];
  browserBootstrap?: BrowserOptions['browserBootstrap'];
  previewDomain?: string | null;
  workspace?: WorkspaceService | null;
  apiErrors?: ApiErrorOptions;
  agentHistory?: HistoryService;
  agentRuntime?: AgentRuntime | null;
  additionalManagedPanes?: Parameters<typeof systemRoutes>[0]['additionalManagedPanes'];
  projectTask?: ProjectTaskRuntime | null;
  projectTaskExecution?:ProjectTaskExecutionService;
  projectAgentLaunch?: ProjectAgentLaunchService | null;
  projectTerminals?: ProjectTerminalRuntime | null;
  apiAccounts?: ApiAccountService;
  terminalBackends?: TerminalBackends;
  home?: string;
  stateFile?: string;
  agentIntegrationContext?: AgentIntegrationContext;
}

// Re-exported for tests (test/keys.test.js) and any caller that imported it by this path historically.
export { isAllowedKey } from './routes/terminal.js';

export function createApiRouter({
  token, commands = defaultCommands, docs = defaultDocs, git = defaultGit, events,
  authentication, deviceAuth = false,
  uploadExts = DEFAULT_UPLOAD_EXTS, maxUploadBytes = MAX_TRANSFER_BYTES,
  asrEnv = process.env, previews,
  shortcuts = DEFAULT_SHORTCUTS,
  shortcutState,
  browser,
  browserBootstrap,
  previewDomain,
  workspace,
  agentRuntime, agentHistory,
  additionalManagedPanes,
  projectTask,
  projectTaskExecution,
  projectAgentLaunch,
  projectTerminals,
  apiAccounts,
  terminalBackends = createTerminalBackends(commands),
  apiErrors,
  agentIntegrationContext,
  home = homedir(), stateFile = process.env.CLAUDE_STATE_FILE || claudeStatePath(homedir()),
}: CreateApiRouterOptions): Router {
  const r = express.Router();
  r.use((_req, res, next) => {
    if (SERVER_VERSION) res.setHeader(SERVER_VERSION_HEADER, SERVER_VERSION);
    next();
  });
  r.use(apiRequestContext(apiErrors));
  // Account responses, including auth failures and malformed JSON, must never be cached. Keep the
  // generic auth response stable for every existing route while giving this new API its coded envelope.
  if (apiAccounts) {
    r.use('/api-accounts', (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      if (authentication) { next(); return; }
      const provided = bearerFrom(req.get('authorization'));
      if (provided && tokenEquals(provided, token)) next();
      else res.status(401).json({
        error: 'unauthorized', code: 'unauthorized', requestId: res.locals.requestId,
      });
    });
  }
  r.use(authentication ?? expressAuth(token));
  mountFileEditSave(r, docs);
  r.use(express.json());
  const eventOptions: Parameters<typeof createClaudeEvents>[0] & {
    commands: typeof defaultCommands;
    push: typeof push;
  } = { commands, push };
  const claudeEvents: RoutedClaudeEvents = events || createClaudeEvents(eventOptions);

  const legacyAgentIdentity = {
    identifyPanes: (panes: AgentIdentityPanes) => (
      claudeEvents.identifyPaneAgents(panes.map((pane) => ({
        id: pane.paneId,
        command: pane.currentCommand,
        tty: pane.tty ?? '',
      })))
    ),
  };
  const deps = {
    token, commands, docs, git, push, notifications, claudeEvents, deviceAuth,
    agentIdentity: agentRuntime ?? legacyAgentIdentity,
    uploadExts, maxUploadBytes, asrEnv, shortcuts, home, stateFile,
    ...(agentHistory ? { agentHistory } : {}),
    ...(agentRuntime !== undefined ? { agentRuntime } : {}),
    ...(additionalManagedPanes ? { additionalManagedPanes } : {}),
    ...(projectAgentLaunch !== undefined ? { projectAgentLaunch } : {}),
    ...(projectTerminals !== undefined ? {projectTerminals} : {}),
    ...(previews !== undefined ? { previews } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(browser !== undefined ? { browser } : {}),
    ...(browserBootstrap !== undefined ? { browserBootstrap } : {}),
    ...(previewDomain !== undefined ? { previewDomain } : {}),
    ...(agentIntegrationContext !== undefined ? { agentIntegrationContext } : {}),
    ...(shortcutState ? { shortcutState } : {}),
    terminalBackends,
  };

  r.use(sessionRoutes(deps));
  r.use(terminalRoutes(deps));
  r.use(gitRoutes(deps));
  r.use(fileRoutes(deps));
  r.use(pushRoutes(deps));
  r.use(notificationRoutes(deps));
  r.use(systemRoutes(deps));
  if (apiAccounts) r.use(apiAccountRoutes({ service: apiAccounts }));
  r.use(previewRoutes(deps));
  // In the main process browser APIs are forwarded to the isolated worker before this router. Keep
  // preview-domain wiring out of this unused fallback route so capability reporting does not require
  // the worker-owned bootstrap ticket store.
  r.use('/browser-proxy', browserRoutes(browser ? deps : { ...deps, previewDomain: null }));
  if (agentRuntime) r.use(agentRoutes({ runtime: agentRuntime, agentHistory, projectTask, docs, home }));
  if (projectTask) r.use(projectTaskRoutes({
    runtime: projectTask,
    ...(projectTaskExecution ? {execution: projectTaskExecution} : {}),
    ...(projectTerminals === undefined ? {} : {terminals: projectTerminals}),
    ...(projectAgentLaunch === undefined ? {} : {agentLaunch: projectAgentLaunch}),
    ...(agentRuntime ? {readInbox: ref => agentRuntime.inbox.currentActivity(ref)} : {}),
  }));
  if (workspace) r.use(workspaceRoutes({ workspace }));
  r.use(apiNotFound(apiErrors));
  r.use(apiErrorBoundary(apiErrors));

  return r;
}
