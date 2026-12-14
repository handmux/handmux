import {createProjectTerminalRuntime} from './projectTask/terminalRuntime.js';
import {createProjectTerminalTmux} from './projectTask/terminalTmux.js';
import { createProjectAgentLaunchService } from './projectTask/agentLaunch.js';
import { createOwnedAgentTmux } from './agent-runtime/ownedTmux.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { loadToken } from './auth.js';
import { createApiRouter } from './httpApi.js';
import { loadUploadExts } from './uploadTypes.js';
import { createClaudeEvents } from './claudeEvents.js';
import { createCodebuddyEvents } from './codebuddyEvents.js';
import { logDetail } from './logDetail.js';
import { syncHooks } from './cli/claudeHooks.js';
import { syncHooks as syncCodebuddyHooks } from './cli/codebuddyHooks.js';
import { syncPiExtension } from './cli/piExtension.js';
import { removeLegacyCodexHooks } from './cli/legacyCodexHooks.js';
import {
  agentRuntimeDirectoryPath,
  claudeStatePath,
  codebuddyStatePath,
  codexOutboxPath,
} from './cli/state.js';
import * as commands from './tmux/commands.js';
import { TMUX_DISCOVERY_MS } from './tmux/paneSnapshot.js';
import { terminalLayout } from './tmux/terminalLayout.js';
import {defaultDocs} from './docs.js';
import * as push from './push.js';
import * as notifications from './notifications.js';
import { sendLocalPush } from './routes/push.js';
import { DeviceAuthService } from './deviceAuth/service.js';
import { createDeviceAuthRouter } from './deviceAuth/http.js';
import { startDeviceAuthControl } from './deviceAuth/control.js';
import { createAuthOriginResolver, createDeviceAccess } from './deviceAccess.js';
import { readState } from './cli/state.js';
import { normalizeShortcuts } from './shortcutConfig.js';
import { cacheControlFor } from './staticCache.js';
import { compressStaticAssets } from './staticCompression.js';
import { applyAppName, applyManifestName } from './appName.js';
import { homedir } from 'node:os';
import { createPreviews } from './previews.js';
import { createPreview } from './previewServer.js';
import { createWorkspaceStore } from './workspace/store.js';
import { createWorkspaceTmux } from './workspace/tmuxAdapter.js';
import { createWorkspaceProjectCarriers } from './workspace/projectCarriers.js';
import { createEnvironmentProvider } from './workspace/environment.js';
import { createWorkspaceLock } from './workspace/lock.js';
import { createGracefulShutdown, createWorkspaceBackground } from './workspace/checkpointer.js';
import { createWorkspaceRuntime } from './workspace/runtime.js';
import { createBrowserWorkerClient } from './browser/workerClient.js';
import { createTerminalStream } from './terminalStream.js';
import { createTerminalBackends, parseRexPaneAddress } from './terminalBackends.js';
import { resolveRexSocket } from './terminalBackendConfig.js';
import { createCodexAppServer } from './codexAppServer.js';
import { migrateLegacyCodexOutbox } from './agent-runtime/migrateLegacyCodexOutbox.js';
import { apiErrorBoundary, apiRequestContext } from './apiErrors.js';
import { RuntimeHealth } from './healthProtocol.js';
import { healthRoutes } from './routes/health.js';
import { createBuiltinAgentRuntime } from './agent-runtime/builtinRuntime.js';
import { interruptAgentPane, sendPaneMenuChoice, sendPaneQuestionResponse } from './paneInput.js';
import { sendClaudePanePrompt } from './agents/claudePaneInput.js';
import { sendCodeBuddyPanePrompt } from './agents/codebuddyPaneInput.js';
import { isCodeBuddyCommandLine } from './agents/codebuddy.js';
import {
  createLocalAgentProcessContext,
  TmuxAgentPaneSource,
} from './agent-runtime/tmuxRuntime.js';
import { createRexAgentPaneSource, verifyRexAgentPane } from './agent-runtime/rexPaneSource.js';
import { codexAppSocketPath } from './cli/codexManaged.js';
import type { ForegroundProcessIdentity } from './agent-runtime/adapter.js';
import type { AgentRunLease } from './agent-runtime/run.js';
import { InboxPushProjection } from './agent-runtime/inboxPushProjection.js';
import { defaultGit } from './git.js';
import {createProjectTaskExecutionService} from './projectTask/taskExecution.js';
import { createProjectTaskRuntime } from './projectTask/runtime.js';
import { clearCodexConversationThroughTui } from './agents/codexTerminalControl.js';
import { sessionsDir as codexSessionsDir } from './agents/codex.js';
import { inspectCodexOpenRootSession } from './agents/codexOpenSession.js';
import { inspectSharedCodexEmptyRoot } from './cli/codexPaneRelay.js';
import { CodexActivationReceiptStore } from './agents/codexActivationReceipt.js';
import { CodexRestartReceiptStore } from './agents/codexRestartReceipt.js';
import { selectManagedCodexForeground } from './agents/codexProcessFamily.js';
import { verifyManagedCodexProcessFamily } from './agents/codexConversationRestart.js';
import { ApiAccountService, apiAccountsPath } from './apiAccounts.js';
import { ClaudeHookBridgeConnector } from '../connectors/claude/index.js';
import { CodeBuddyHookBridgeConnector } from '../connectors/codebuddy/index.js';
import { SERVER_VERSION, SERVER_VERSION_HEADER } from './version.js';
import { defaultAgentIntegrationContext } from './cli/agentIntegration.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// There is ONE config source — ~/.handmux/config.json — and ONE way to run handmux: `handmux start`
// (the CLI; `node bin/handmux.js start` from a source checkout is the same thing). The CLI resolves
// the config and spawns this server with everything it needs in the environment, so the server reads
// only process.env here (no .env files, no NODE_ENV branching). Running this file directly is not a
// supported entry point — go through the CLI.
const cfg = loadConfig();
// Linux can provide the private runtime directory only after the user logs in.
const rexSocket = () => resolveRexSocket(cfg.terminalBackends);
const terminalBackends = createTerminalBackends(commands, rexSocket, () => terminalLayout(commands.paneSnapshot));
const token = loadToken();
const uploadExts = loadUploadExts();
const home = homedir();
// The development profile isolates Handmux's own state, but Agent transcripts and live conversation
// identities are user-wide data. Production keeps the historical HOME-based paths unchanged.
const agentHome = process.env.HANDMUX_DEV_MODE === '1' && process.env.HANDMUX_SHARED_HOME
  ? path.resolve(process.env.HANDMUX_SHARED_HOME)
  : home;

const apiAccounts = new ApiAccountService({ file: apiAccountsPath(home) });
const previewDomain = process.env.HANDMUX_PREVIEW_DOMAIN || null;
const health = new RuntimeHealth({ browserRequired: Boolean(previewDomain) });
const projectTask = await createProjectTaskRuntime({
  home,
  storeOptions: {
    resolveRepositoryRoot: async (rootPath) => {
      const result = await defaultGit.worktree(rootPath);
      return 'error' in result ? null : result.worktree?.path ?? null;
    },
  },
});
if (projectTask.status().status === 'unavailable') {
  throw new Error(`Authentication database unavailable: ${projectTask.status().error?.message ?? 'unknown error'}`);
}
const auth = new DeviceAuthService({ db: projectTask.requireDatabase(), token,
  onSuccessfulWrite: () => projectTask.successfulWrite() });
const configuredPublicUrl = process.env.HANDMUX_PUBLIC_URL || null;
const runtimeAdvertisedUrl = (): string | null => {
  const state = readState(home);
  if (!state || state.serverPid !== process.pid || state.port !== cfg.port) return configuredPublicUrl;
  // In Direct mode the supervisor's LAN/local fallback is a display URL, not
  // a configured Public URL. Keep the setting explicitly blank so the web
  // page can distinguish it from a user-managed reverse-tunnel address.
  return state.tunnel === 'none' && !configuredPublicUrl ? null : state.publicUrl ?? configuredPublicUrl;
};
const resolveAuthOrigin = createAuthOriginResolver({ port: cfg.port, host: cfg.host,
  ...(configuredPublicUrl ? { publicUrl: configuredPublicUrl } : {}),
  ...(previewDomain ? { previewDomain } : {}),
  trustedOrigins: () => auth.trustedOrigins,
  trustedOriginEnabled: () => auth.trustedOriginEnabled,
  runtimePublicUrl: runtimeAdvertisedUrl,
});
const deviceAccess = createDeviceAccess({ service: auth, resolveOrigin: resolveAuthOrigin });
const authenticate = deviceAccess.middleware;
push.setDeviceAuthorization((id) => auth.isDeviceActive(id));
const shortcutState = { value: cfg.shortcuts };
const authControl = await startDeviceAuthControl({ service: auth, home,
  handlePush: (body) => sendLocalPush({ push, notifications }, body),
  handleShortcuts: async (body: unknown) => {
    if (!body || typeof body !== 'object' || !('shortcuts' in body)) throw new Error('shortcuts required');
    shortcutState.value = normalizeShortcuts(body.shortcuts);
    return { ok: true };
  },
});

// One writer set is shared by background capture today and the restore runtime added on top of it. The
// lock is filesystem-backed because the CLI may restore while this daemon is alive in another process.
const workspaceStore = createWorkspaceStore({ home });
const workspaceTmux = createWorkspaceTmux({ run: commands.runTmux });
const workspaceProjectCarriers = createWorkspaceProjectCarriers({ home, run: commands.runTmux, requireDatabase: () => projectTask.requireDatabase() });
const workspaceLock = createWorkspaceLock({ dir: workspaceStore.paths.lockDir });
const observeEnvironment = createEnvironmentProvider({
  tmuxServerIdProvider: async () => {
    const observed = await workspaceTmux.observeEnvironment();
    if (observed.status === 'unknown') throw new Error('tmux environment unavailable');
    return observed.tmuxServerId;
  },
});
const stateFile = process.env.CLAUDE_STATE_FILE || claudeStatePath(home);
let codexApp: ReturnType<typeof createCodexAppServer> | null = null;
const agentRuntimeDirectory = agentRuntimeDirectoryPath(home);
const codexActivationReceipts = new CodexActivationReceiptStore(
  path.join(agentRuntimeDirectory, 'codex-activation-receipts.json'),
);
const codexRestartReceipts = new CodexRestartReceiptStore(
  path.join(agentRuntimeDirectory, 'codex-restart-receipts.json'),
);
const legacyCodexOutbox = codexOutboxPath(home);
let conversationStartupBlockReason: string | undefined;
try {
  migrateLegacyCodexOutbox(
    legacyCodexOutbox,
    path.join(agentRuntimeDirectory, 'conversation-state.json'),
  );
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  conversationStartupBlockReason = `Codex queue migration requires attention: ${detail}`;
  console.warn(`[handmux] Conversation dispatch disabled: ${conversationStartupBlockReason}`);
}
const workspaceBackground = createWorkspaceBackground({
  store: workspaceStore,
  tmux: workspaceTmux,
  projectCarriers: workspaceProjectCarriers,
  observeEnvironment,
  lock: workspaceLock,
  stateFile,
  getCodexApp: () => codexApp,
});
const workspace = createWorkspaceRuntime({
  store: workspaceStore,
  tmux: workspaceTmux,
  projectCarriers: workspaceProjectCarriers,
  lock: workspaceLock,
  checkpointer: workspaceBackground,
  home,
});

// Reconciliation uses a shared pane roster. The legacy Hook sources still inspect tmux.
const tmuxAgentPanes = new TmuxAgentPaneSource({ commands, pollMs: TMUX_DISCOVERY_MS });
const agentPanes = createRexAgentPaneSource({
  tmux: tmuxAgentPanes, socket: cfg.terminalBackends.rex === true ? rexSocket : undefined, agentIds: ['codex'],
});
const agentProcess = createLocalAgentProcessContext({ selectForeground: selectManagedCodexForeground(agentHome) });

async function verifyManagedRexCodexPane(socket: string, pane: string, anchor?: NonNullable<AgentRunLease['process']>) {
  const current = await verifyRexAgentPane(socket, pane);
  if (!current) return false;
  const group = await agentProcess.inspectForegroundGroupFresh?.(current.pane) ?? [];
  const family = verifyManagedCodexProcessFamily(group, codexAppSocketPath(pane, agentHome));
  if (!family) return false;
  const members = [family.tui, family.appServer];
  if (anchor && (anchor.startedAt === undefined || !anchor.tty || !members.some(member => (
    member.pid === anchor.pid && member.startedAt === anchor.startedAt && member.tty === anchor.tty
  )))) return false;
  const verified = await Promise.all(members.map(async member => (
    sameTerminalProcess(await current.inspectProcess(member.pid) ?? undefined, member)
  )));
  return verified.every(Boolean);
}

async function listManagedRexCodexPanes(paneId?: string): Promise<string[]> {
  const socket = rexSocket();
  if (!socket) return [];
  const candidates = paneId ? [paneId] : (await agentPanes.listRexPanes())
    .filter(pane => pane.availability !== 'unknown' && parseRexPaneAddress(pane.paneId) !== null
      && fs.existsSync(codexAppSocketPath(pane.paneId, agentHome)))
    .map(pane => pane.paneId);
  const verified = await Promise.all(candidates.map(async id => await verifyManagedRexCodexPane(socket, id) ? id : null));
  return verified.filter((pane): pane is string => pane !== null);
}

// Claude states come from Hooks; Codex states come only from App Server. Both feed the same inbox and
// workspace checkpointer, but no Codex Hook state is accepted as a fallback.
let events: ReturnType<typeof createClaudeEvents> | null = null;
codexApp = createCodexAppServer({
  home: agentHome,
  listRexPanes: listManagedRexCodexPanes,
  async verifyRexRun(pane, process) {
    const socket = rexSocket();
    return socket ? verifyManagedRexCodexPane(socket, pane, process) : false;
  },
  // Conversation Core is the only queue owner. The legacy file is migrated above and retained as a backup.
  outboxStore: null,
  onStateChange: () => {
    if (!events) return;
    events.getStates().then(() => workspace.requestReconcile()).catch(() => {});
  },
});
// Legacy Hook watching still drives workspace reconciliation and compatibility reads. Canonical Agent
// notifications are delivered below from Inbox Core, so this reader no longer owns Web Push side effects.
events = createClaudeEvents({ commands, codexApp, file: stateFile, onStateChange: workspace.requestReconcile });
events.start();
try {
  codexApp.start();
  health.set('codex', 'ready');
} catch {
  health.set('codex', 'degraded', 'codex-start-failed');
}
// CodeBuddy's state file is read by the Inbox Connector below AND by the conversation lens's pane → session
// bind, so it is resolved once here, above both.
// A refused send is the hardest report to act on: the user sees "终端有未确认的草稿" over an editor they
// cannot do anything about, and the shape that confused the reader exists only on that pane, in that moment.
// Record it (bounded, and only when the editor could not be read at all — a draft we CAN read is somebody's
// text and never reaches the log). Claude's composer carrying its session title in the top rule and an
// empty CodeBuddy editor arriving as the bare prompt both needed a user's own capture to diagnose.
// The wording stays factual: a refused send delivers no prompt, but the reader may still have pressed End,
// and on the path that clears a stale prompt it deliberately sent C-u.
function reportUnreadableEditor(label: string, paneId: string, detail: string): void {
  console.warn(`[handmux] Cannot read the ${label} composer, so the message was not delivered,`
    + ` ${paneId}: ${detail}`);
}

const codebuddyStateFile = process.env.CODEBUDDY_STATE_FILE || codebuddyStatePath(home);
const codebuddyProjectsRoot = path.join(agentHome, '.codebuddy', 'projects');
const codebuddyEvents = createCodebuddyEvents({ stateFile: codebuddyStateFile, projectsRoot: codebuddyProjectsRoot });

const rexPaneControl = {
  paneEpoch: terminalBackends.rexAgentPaneEpoch,
  async runPaneCommand(pane: string, command: string, verify: () => Promise<void>, signal: AbortSignal, beforeSend: () => void) {
    if (!commands.isValidStartupCmd(command)) throw new Error('Invalid terminal recovery command');
    await terminalBackends.rexAgentWrite(pane, { text: command, enter: true }, signal, () => {}, verify, beforeSend);
  },
};

function sameTerminalProcess(actual: ForegroundProcessIdentity | undefined, expected: ForegroundProcessIdentity): boolean {
  return !!actual && actual.pid === expected.pid && actual.startedAt === expected.startedAt
    && actual.tty === expected.tty && actual.executable === expected.executable;
}

async function verifyRexForeground(pane: string, expected: ForegroundProcessIdentity): Promise<void> {
  const socket = rexSocket();
  const current = socket ? await verifyRexAgentPane(socket, pane) : null;
  if (sameTerminalProcess(current?.foreground, expected)) return;
  const group = current ? await agentProcess.inspectForegroundGroupFresh?.(current.pane) ?? [] : [];
  if (!current || !group.some(actual => sameTerminalProcess(actual, expected))
    || !sameTerminalProcess(await current.inspectProcess(expected.pid) ?? undefined, expected)) {
    throw new Error('Rex terminal process changed');
  }
}

const agentRuntime = createBuiltinAgentRuntime({
  onSessionAssociated: (lease, signal) => projectAgentLaunch.rememberSession(lease, signal),
  home: agentHome,
  panes: agentPanes,
  process: agentProcess,
  stateDirectory: agentRuntimeDirectory,
  conversationRestartReceipts: codexRestartReceipts,
  ...(conversationStartupBlockReason === undefined ? {} : { conversationStartupBlockReason }),
  claudeEvents: events,
  claudeProjectsRoot: path.join(agentHome, '.claude', 'projects'),
  codebuddyProjectsRoot,
  codexSessionsRoot: path.join(agentHome, '.codex', 'sessions'),
  piSessionsRoot: path.join(agentHome, '.pi', 'agent', 'sessions'),
  codebuddyEvents,
  codebuddyConversationControl: {
    sendPrompt: (paneId, text, guard) => sendCodeBuddyPanePrompt(
      commands, paneId, text, () => codebuddyEvents.paneSubmittedPrompt(paneId), guard,
      (detail) => reportUnreadableEditor('CodeBuddy', paneId, detail),
    ),
    interrupt: (paneId) => interruptAgentPane(commands, paneId),
  },
  codebuddyInteractionControl: {
    capturePlain: (paneId) => commands.capturePlain(paneId),
    readPermissionRequest: (paneId) => codebuddyEvents.panePermissionRequest(paneId),
    verifyPermissionProcess: async (run) => {
      const processIdentity = run.process;
      const pane = (await agentPanes.list()).find(({ paneId }) => paneId === run.ref.paneId);
      if (!processIdentity || !pane?.tty || pane.tty !== processIdentity.tty) return false;
      const group = await agentProcess.inspectForegroundGroupFresh?.(pane);
      return group?.some(({ pid, startedAt, commandLine }) => pid === processIdentity.pid
        && startedAt === processIdentity.startedAt && isCodeBuddyCommandLine(commandLine ?? '')) ?? false;
    },
    sendChoice: (paneId, choice, expected, validate, verifyBeforeWrite) => (
      sendPaneMenuChoice(commands, paneId, choice, expected, validate, verifyBeforeWrite)
    ),
    sendQuestionResponse: (paneId, expected, response, validate) => sendPaneQuestionResponse(commands, paneId, expected, response, validate),
  },
  claudeConversationControl: {
    sendPrompt: (paneId, text, guard) => sendClaudePanePrompt(
      commands, paneId, text, () => events?.paneRestoredPrompt(paneId) ?? null, guard,
      (detail) => reportUnreadableEditor('Claude', paneId, detail),
    ),
    interrupt: (paneId) => interruptAgentPane(commands, paneId),
  },
  claudeInteractionControl: {
    capturePlain: (paneId) => commands.capturePlain(paneId),
    sendChoice: (paneId, choice, expected, validate) => sendPaneMenuChoice(commands, paneId, choice, expected, validate),
    sendQuestionResponse: (paneId, expected, response, validate) => sendPaneQuestionResponse({
      ...commands,
      captureStyled: (pane) => commands.capturePane(pane, 0),
    }, paneId, expected, response, validate),
  },
  codexApp,
  codexActivationReceipts,
  codexRestartReceipts,
  codexActivationCommands: {
    openOutputCapture: (pane) => commands.openPaneOutputCapture(pane),
    paneEpoch: async () => {
      const environment = await workspaceTmux.observeEnvironment();
      return environment.status === 'present' ? environment.tmuxServerId : null;
    },
    inspectOpenSession: (pid) => inspectCodexOpenRootSession(pid, codexSessionsDir(agentHome)),
    inspectEmptySession: (id) => {
      const codexHome = process.env.CODEX_HOME || path.join(agentHome, '.codex');
      return inspectSharedCodexEmptyRoot(path.join(codexHome, 'app-server-control', 'app-server-control.sock'),
        id, path.join(codexHome, 'sessions'));
    },
    runPaneCommand: (pane, command) => commands.runPaneCommand(pane, command),
    rex: {
      ...rexPaneControl,
      async interrupt(pane, target, verify, signal, beforeSend) {
        await terminalBackends.rexAgentWrite(pane, { keys: ['C-c'] }, signal, () => {}, async () => {
          await verify();
          await verifyRexForeground(pane, target);
        }, beforeSend);
      },
    },
  },
  codexRestartCommands: {
    paneEpoch: async () => {
      const environment = await workspaceTmux.observeEnvironment();
      return environment.status === 'present' ? environment.tmuxServerId : null;
    },
    runPaneCommand: (pane, command) => commands.runPaneCommand(pane, command),
    terminate: (pid, signal) => process.kill(pid, signal),
    rex: {
      ...rexPaneControl,
      async returnShell(pane, wrapper) {
        const socket = rexSocket();
        const current = socket ? await verifyRexAgentPane(socket, pane) : null;
        const shell = current && wrapper.ppid !== undefined ? await current.inspectProcess(wrapper.ppid) : null;
        if (!shell || shell.pid !== wrapper.ppid || shell.tty !== wrapper.tty
          || !/^(?:sh|bash|zsh|fish|dash|ksh|tcsh)$/.test(path.basename(shell.executable))) return null;
        return shell;
      },
      terminate(pane, target, verify, signal, beforeSend) {
        return terminalBackends.rexAgentWithPane(pane, signal, async () => {
          await verify();
          await verifyRexForeground(pane, target);
        }, () => {
          beforeSend();
          return process.kill(target.pid, 'SIGTERM');
        });
      },
    },
  },
  codexClear: async (pane, threadId, binding) => {
    if (!parseRexPaneAddress(pane)) {
      await clearCodexConversationThroughTui(codexApp, commands, pane, threadId);
      return;
    }
    if (!binding) throw new Error('Codex session changed');
    const signal = AbortSignal.any([binding.signal, AbortSignal.timeout(8_000)]);
    const verify = () => codexApp.verifyRunBinding(pane, threadId, binding);
    await clearCodexConversationThroughTui(codexApp, send => (
      terminalBackends.rexAgentInputSequence(pane, signal, () => {}, verify, write => send({
        exitCopyModeIfActive: () => Promise.resolve(),
        sendKey: (_pane, key) => write({ keys: [key] }),
        sendText: (_pane, text) => write({ text, enter: false }),
        sendEnter: () => write({ text: '', enter: true }),
      }))
    ), pane, threadId);
  },
});
const claudeInboxBridge = new ClaudeHookBridgeConnector({
  nativeTail: events.nativeTail,
  socketPath: agentRuntime.socketPath,
  credentialFile: path.join(agentRuntimeDirectory, 'bridge-credential.json'),
  stateDirectory: path.join(agentRuntimeDirectory, 'connectors', 'claude'),
  hookStateFile: stateFile,
  eventDirectory: `${stateFile}.events`,
  panes: tmuxAgentPanes,
  process: agentProcess,
  logger: (message, error) => {
    const detail = logDetail(error);
    console.warn(`[handmux] ${message}${detail}`);
  },
});
// CodeBuddy drives the same Hook pipeline into its own state file. Its out-of-band reconciliation — the
// transcript read that closes a gate no Hook closes — is CodeBuddy's own (see connectors/codebuddy and
// agents/codebuddyNativeTail.ts); the connector supplies it, so nothing is configured here.
const codebuddyInboxBridge = new CodeBuddyHookBridgeConnector({
  socketPath: agentRuntime.socketPath,
  credentialFile: path.join(agentRuntimeDirectory, 'bridge-credential.json'),
  stateDirectory: path.join(agentRuntimeDirectory, 'connectors', 'codebuddy'),
  hookStateFile: codebuddyStateFile,
  eventDirectory: `${codebuddyStateFile}.events`,
  panes: tmuxAgentPanes,
  process: agentProcess,
  logger: (message, error) => {
    const detail = logDetail(error);
    console.warn(`[handmux] ${message}${detail}`);
  },
});
const projectAgentLaunch = createProjectAgentLaunchService({
    conversation: agentRuntime.conversation,
    onProcessHandoff: (paneId,result)=>console.info('[handmux] Project Agent process handoff',paneId,result),
    processGeneration: identity=>agentProcess.inspectProcessGenerationFresh!(identity),
    verifyForegroundProcess: async (source,identity,pids) => {
      const group=await agentProcess.inspectForegroundGroupFresh!(source);
      if(pids)for(const row of group)pids.add(row.pid);
      return group.some(row=>row.pid===identity.pid && row.startedAt===identity.startedAt && row.tty===identity.tty);
    },
    runtime: projectTask, carrier: createOwnedAgentTmux(commands.runTmux, commands.paneSnapshot), lock: workspaceLock,
    launchFor: id => agentRuntime.cliLaunchFor(id), currentRun: pane => agentRuntime.runs.currentForPane(pane),
  });
const projectTaskExecution=createProjectTaskExecutionService({runtime:projectTask,agentLaunch:projectAgentLaunch,agentRuntime});
const projectTerminals=createProjectTerminalRuntime({runtime:projectTask,currentRun:pane=>agentRuntime.runs.currentForPane(pane),carrier:createProjectTerminalTmux(commands.runTmux, undefined, undefined, commands.paneSnapshot),lock:workspaceLock,resolveCwd:cwd=>defaultDocs.resolveCwd(cwd)});
const inboxPush = new InboxPushProjection({
  inbox: agentRuntime.inbox,
  runs: agentRuntime.runs,
  panes: agentPanes,
  push,
  projectLocation: async pane => {
    if (parseRexPaneAddress(pane.paneId)) return undefined;
    const role = await projectAgentLaunch.notificationLocation(pane.paneId, pane.sessionName);
    return role === undefined ? projectTerminals.notificationLocation(pane.paneId, pane.sessionName) : role;
  },
});
inboxPush.start();
agentRuntime.start().catch((error) => {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  console.warn(`[handmux] Agent Runtime unavailable\n${detail}`);
  for (const entry of agentRuntime.health()) {
    console.warn(`[handmux] Agent Runtime adapter ${entry.adapterId}: ${entry.availability}${entry.message ? ` — ${entry.message}` : ''}`);
  }
});
claudeInboxBridge.start();
codebuddyInboxBridge.start();
workspace.start().catch(() => {});

// Keep an already-opted-in user's Claude hooks in step with this handmux version on restart: newly-added
// lifecycle events (e.g. SessionStart, which rebinds the 对话 lens after /clear) and a refreshed
// handmux-write.cjs land via `./deploy.sh` alone — no phone re-enable. A strict no-op unless our hooks are
// already installed; best-effort and must never block or crash startup (pure fs, no subprocess).
try {
  syncHooks(agentHome, {
    srcDir: path.resolve(here, '../hooks'),
    stateFile,
  });
} catch { /* best effort — hook sync never fails startup */ }
// The same roll-forward for an already-opted-in CodeBuddy: newly-added lifecycle events and a refreshed
// notify script land via a plain restart. A strict no-op unless its hooks are installed.
try {
  syncCodebuddyHooks(agentHome, {
    srcDir: path.resolve(here, '../hooks'),
    stateFile: codebuddyStateFile,
  });
} catch { /* best effort — hook sync never fails startup */ }
// Keep an explicitly installed Pi wrapper pointed at this package version (notably across Homebrew
// Cellar upgrades). Absent or foreign extensions are untouched; this never opts a user in silently.
try {
  syncPiExtension(home, { entryFile: path.resolve(here, '../connectors/pi/index.js') });
} catch { /* best effort — Pi integration never fails startup */ }
// Versions before App Server support installed a marked Handmux block under ~/.codex. Remove only that
// exact legacy block and Handmux-owned files; all user Codex configuration and third-party hooks remain.
try { removeLegacyCodexHooks(home); } catch { /* best effort — migration never fails startup */ }

// Static directory preview remains for folders without a web server. Arbitrary sites and local ports
// use the built-in browser below; previewDomain may provide its dedicated public origin.
const previews = createPreviews({ home, isDeviceActive: (id: string) => auth.isDeviceActive(id) });
const preview = createPreview({ previews });
const handmuxOrigin = (() => {
  try {
    return new URL(process.env.HANDMUX_PUBLIC_URL || `http://127.0.0.1:${cfg.port}`).origin;
  } catch {
    return `http://127.0.0.1:${cfg.port}`;
  }
})();
const browserWorker = createBrowserWorkerClient({ appToken: token, previewDomain, handmuxOrigin,
  deviceAuthorization: {
    getDeviceId: (req: import('node:http').IncomingMessage) => deviceAccess.authenticate(req)?.deviceId ?? null,
    isActive: (id: string) => auth.isDeviceActive(id),
    isMainRequest: (req: import('node:http').IncomingMessage) => resolveAuthOrigin(req) !== null,
  },
});
auth.onRevoke((id) => { push.revokeDevice(id); });
auth.onRevoke((id) => { previews.revokeDevice(id); });
auth.onRevoke((id) => { browserWorker.revokeDevice(id); });
const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  if (SERVER_VERSION) res.setHeader(SERVER_VERSION_HEADER, SERVER_VERSION);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use('/api/auth', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); },
  express.json({ limit: '16kb' }), createDeviceAuthRouter({
    service: auth,
    resolveOrigin: resolveAuthOrigin,
    previewDomain,
    resolvePublicUrl: runtimeAdvertisedUrl,
  }));
app.use(healthRoutes({
  health,
  refresh: async () => {
    const browser = browserWorker.health();
    health.set('browser', browser.status, browser.detail);
    const workspaceStatus = workspace.health();
    health.set('workspace', workspaceStatus.status, workspaceStatus.detail);
  },
}));
// Browser proxy leases stay behind normal Handmux auth. Client-owned direct tabs never enter
// server state; proxy operations and all claimed Hammerhead paths use the isolated worker.
app.use(browserWorker.publicHandler);
app.use('/api/browser-proxy', apiRequestContext(), authenticate, express.json(), browserWorker.apiHandler);
app.use('/api', createApiRouter({
  token, events, uploadExts, previews, shortcuts: cfg.shortcuts, workspace, previewDomain,
  agentRuntime, projectTask, projectTaskExecution, projectAgentLaunch, projectTerminals, apiAccounts, authentication: authenticate, deviceAuth: true, shortcutState,
  terminalBackends,
  agentIntegrationContext: defaultAgentIntegrationContext({
    home: agentHome,
    piEntryFile: path.resolve(here, '../connectors/pi/index.js'),
    hooksSrcDir: path.resolve(here, '../hooks'),
    claudeStateFile: stateFile,
    codebuddyStateFile,
  }),
}));
app.use('/preview', preview.router);
app.use(preview.refererFallback);

// Serve the built web client so one process hosts both the API and the frontend (single origin, no dev
// proxy). Prefer the bundled copy inside the package (server/public — what `npm publish` ships); fall back
// to the sibling web/dist of a source checkout. Override either with HANDMUX_STATIC_DIR.
const bundledDir = path.resolve(here, '../public');
const sourceDir = path.resolve(here, '../../web/dist');
const staticDir = process.env.HANDMUX_STATIC_DIR || (fs.existsSync(bundledDir) ? bundledDir : sourceDir);
const indexPath = path.join(staticDir, 'index.html');

// Optional custom instance name (handmux start --name). When set, the prebuilt shell + manifest are
// rewritten on the way out so the browser-tab title and "Add to Home Screen" label match the user's
// name — the bundle ships generic and is renamed at serve time, never rebuilt. Unset → serve as-is.
const appName = process.env.HANDMUX_APP_NAME || null;
let renamedIndex: string | null = null; // computed once; the name is fixed for the process lifetime
if (appName) {
  app.get('/manifest.webmanifest', (req, res, next) => {
    try {
      const raw = fs.readFileSync(path.join(staticDir, 'manifest.webmanifest'), 'utf8');
      res.type('application/manifest+json').send(JSON.stringify(applyManifestName(JSON.parse(raw), appName)));
    } catch { next(); }
  });
}

// index:false so the renamed shell below owns "/" too (otherwise static would serve the generic one).
app.use(compressStaticAssets);
// Only the main app owns this policy. Browser proxy documents use a separate origin and must be
// embeddable by handmux; static previews already set their own opaque-origin sandbox policy above.
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', "base-uri 'self'; object-src 'none'; frame-ancestors 'self'");
  next();
});
app.use(express.static(staticDir, {
  index: false,
  // Cache-Control policy lives in staticCache.js (unit-tested): index.html + sw.js are never cached
  // (stale-shell / stale-SW trap), content-hashed assets cache forever.
  setHeaders: (res, filePath) => res.setHeader('Cache-Control', cacheControlFor(filePath)),
}));
// SPA fallback: serve index.html for any non-API GET (client routing lives in the URL hash, so
// the server only ever needs to hand back the one HTML shell). API 404s pass through untouched.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.setHeader('Cache-Control', 'no-store');
  if (appName) {
    try {
      if (renamedIndex == null) renamedIndex = applyAppName(fs.readFileSync(indexPath, 'utf8'), appName);
      return res.type('html').send(renamedIndex);
    } catch { /* fall through to sendFile */ }
  }
  res.sendFile(indexPath);
});
app.use(apiErrorBoundary());

const server = app.listen(cfg.port, cfg.host, () => {
  console.log(`[handmux] listening on http://${cfg.host}:${cfg.port} (serving ${staticDir}) · version ${SERVER_VERSION ?? 'unknown'}`);
});
const terminalStream = createTerminalStream({ token, commands,
  onTopologyChange: () => commands.paneSnapshot.invalidate(),
  terminalBackends,
  deviceAuth: { service: auth, resolveOrigin: resolveAuthOrigin },
});
server.on('upgrade', (req, socket, head) => {
  if (terminalStream.onUpgrade(req, socket, head)) return;
  if (!browserWorker.onUpgrade(req, socket, head)) socket.destroy();
});

const shutdown = createGracefulShutdown({ events, workspace, browser: browserWorker, server });
const handleSignal = () => {
  deviceAccess.close();
  terminalStream.close();
  codexApp.close();
  inboxPush.close();
  Promise.all([
    claudeInboxBridge.close(),
    codebuddyInboxBridge.close(),
    authControl.close().then(() => { auth.close(); }).finally(() => projectTask.close()),
    agentRuntime.close(),
    shutdown(),
  ]).catch(() => {});
};
process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);
