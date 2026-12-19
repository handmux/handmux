import type { CodexBackgroundObserver } from '../codexAppServer.js';
import type { LivePane } from './adapter.js';
import type { HookBridgeConnector } from '../../connectors/hookBridge.js';
import {createCodexCliLaunch} from '../agents/codexCliLaunch.js';
import { createPiCliLaunch } from '../agents/pi.js';
import { createClaudeCliLaunch } from '../agents/claude.js';
import { createCodeBuddyCliLaunch } from '../agents/codebuddy.js';
import { BUILTIN_AGENT_ADAPTERS } from '../agents/index.js';
import { createClaudeConversationAdapter } from '../agents/claudeConversation.js';
import type { ClaudeConversationControl } from '../agents/claudeConversation.js';
import { createClaudeInteractionAdapter } from '../agents/claudeInteraction.js';
import type { ClaudeInteractionControl } from '../agents/claudeInteraction.js';
import { NativeInboxCoordinator } from '../agents/nativeInbox.js';
import {
  createCodexNativeInboxSource,
} from '../agents/nativeInboxSources.js';
import { createCodeBuddyConversationAdapter } from '../agents/codebuddyConversation.js';
import { createCodeBuddyInteractionAdapter } from '../agents/codebuddyInteraction.js';
import type { CodeBuddyInteractionControl } from '../agents/codebuddyInteraction.js';
import type { CodeBuddyConversationControl } from '../agents/codebuddyConversation.js';
import { createCodexConversationAdapter } from '../agents/codexConversation.js';
import { createCodexInteractionAdapter } from '../agents/codexInteraction.js';
import {
  createPiConversationActivityReader,
  createPiConversationAdapter,
} from '../agents/piConversation.js';
import { createPiConversationContextAdapter } from '../agents/piConversationContext.js';
import { createPiSessionControlAdapter } from '../agents/piSessionControl.js';
import { createCodexSessionControlAdapter } from '../agents/codexSessionControl.js';
import { createCodexConversationControls } from '../agents/codexConversationControls.js';
import { resolveCodexRollout, sessionsDir as codexSessionsDir } from '../agents/codex.js';
import { readLatestContextUsage } from '../codexUsageSnapshot.js';
import { CODEX_APP_CONNECTION_GENERATION, codexRunBinding } from '../codexAppServer.js';
import type { CodexRunBinding } from '../codexAppServer.js';
import { createCodexConversationActivationController } from '../agents/codexConversationActivation.js';
import type { CodexActivationCommands } from '../agents/codexConversationActivation.js';
import type { CodexActivationReceiptStore } from '../agents/codexActivationReceipt.js';
import { createCodexConversationRestartController } from '../agents/codexConversationRestart.js';
import type { CodexRestartCommands } from '../agents/codexConversationRestart.js';
import type { CodexRestartReceiptStore } from '../agents/codexRestartReceipt.js';
import { createClaudeSubscriptionUsageAdapter } from '../agents/claudeSubscriptionUsage.js';
import { createCodexSubscriptionUsageAdapter } from '../agents/codexSubscriptionUsage.js';
import {
  BridgeInboxCoordinator,
  PiInboxBridgeCoordinator,
} from '../agents/piInboxBridge.js';
import { hookEventSequence } from '../agents/hookEvents.js';
import {
  AgentRuntime,
} from './runtime.js';
import type {
  AgentRuntimeAdapterBinding,
  AgentRuntimeAdapterFactory,
  AgentRuntimeOptions,
} from './runtime.js';
import type { AgentConversationActivityReader } from './conversationActivity.js';

export type CodexRuntimeApp =
  Parameters<typeof createCodexConversationAdapter>[0]['app']
  & Parameters<typeof createCodexInteractionAdapter>[0]
  & Parameters<typeof createCodexSessionControlAdapter>[0]
  & Parameters<typeof createCodexConversationControls>[0]
  & Parameters<typeof createCodexNativeInboxSource>[0]
  & {
    start?(wake: () => void, observer: CodexBackgroundObserver): void;
    inboxSubscribed?(pane: string): boolean;
    close?(): void;
    refreshSockets?(roster: readonly LivePane[]): Promise<void>;
    hasSocketCandidate?(pane: string): boolean;
  };

export interface BuiltinAgentRuntimeOptions
  extends Omit<AgentRuntimeOptions, 'adapters' | 'adapterFactories'> {
  home?: string;
  claudeConnector?: HookBridgeConnector;
  codebuddyConnector?: HookBridgeConnector;
  codebuddyEvents?: Partial<NonNullable<Parameters<typeof createCodeBuddyConversationAdapter>[0]>['sessions']>
    & {
      paneKind?(paneId: string, process?: { pid: number; startedAt?: number }, sessionId?: string): string | null;
    };
  codebuddyConversationControl?: CodeBuddyConversationControl;
  codebuddyInteractionControl?: CodeBuddyInteractionControl;
  claudeEvents?: Partial<NonNullable<Parameters<typeof createClaudeConversationAdapter>[0]>['sessions']>
    & {
      paneKind?(paneId: string, process?: { pid: number; startedAt?: number }): 'done' | 'working' | 'permission' | 'compacting' | 'error' | 'end' | 'idle' | null;
      paneCompletionToken?(paneId: string, process?: { pid: number; startedAt?: number }): string | null;
    };
  claudeProjectsRoot?: string;
  codebuddyProjectsRoot?: string;
  claudeConversationControl?: ClaudeConversationControl;
  claudeInteractionControl?: ClaudeInteractionControl;
  codexApp?: CodexRuntimeApp;
  codexClear?: (pane: string, threadId: string, binding?: CodexRunBinding) => Promise<void>;
  codexActivationCommands?: CodexActivationCommands;
  codexActivationReceipts?: CodexActivationReceiptStore;
  codexRestartCommands?: CodexRestartCommands;
  codexRestartReceipts?: CodexRestartReceiptStore;
  codexSessionsRoot?: string;
  piSessionsRoot?: string;
}

export function createClaudeConversationActivityReader(
  events: NonNullable<BuiltinAgentRuntimeOptions['claudeEvents']> | undefined,
): AgentConversationActivityReader {
  return {
    async read(run) {
      if (events?.paneSession && events.paneSession(run.ref.paneId)?.sessionId !== run.ref.sessionId) {
        return { activity: 'unknown', activeTurn: { state: 'unknown' } };
      }
      const kind = events?.paneKind?.(run.ref.paneId, run.process) ?? null;
      const activity = kind === 'working' ? 'working'
        : kind === 'permission' ? 'waiting'
          : kind === 'compacting' ? 'compacting'
            : kind === 'done' || kind === 'idle' || kind === 'end' || kind === 'error'
              ? 'idle' : 'unknown';
      const completionToken = events?.paneCompletionToken?.(run.ref.paneId, run.process) ?? null;
      return {
        activity,
        activeTurn: activity === 'idle' ? { state: 'none' as const }
          : activity === 'unknown' ? { state: 'unknown' as const }
            : { state: 'active' as const, nativeTurnId: `claude-run:${run.ref.runId}` },
        ...(completionToken ? { completionToken } : {}),
      };
    },
  };
}

// The readiness and turn edges come from CodeBuddy's hook reader for the current session.
export function createCodebuddyConversationActivityReader(
  events: NonNullable<BuiltinAgentRuntimeOptions['codebuddyEvents']> | undefined,
): AgentConversationActivityReader {
  return {
    async read(run) {
      if (!run.ref.sessionId) {
        return { activity: 'unknown', activeTurn: { state: 'unknown' } };
      }
      const kind = events?.paneKind?.(run.ref.paneId, run.process, run.ref.sessionId) ?? null;
      const activity = kind === 'working' ? 'working'
        : kind === 'permission' ? 'waiting'
          : kind === 'compacting' ? 'compacting'
            : kind === 'done' || kind === 'idle' || kind === 'end' || kind === 'error'
              ? 'idle' : 'unknown';
      return {
        activity,
        activeTurn: activity === 'idle' ? { state: 'none' as const }
          : activity === 'unknown' ? { state: 'unknown' as const }
            : { state: 'active' as const, nativeTurnId: `codebuddy-run:${run.ref.runId}` },
      };
    },
  };
}

export function createCodexConversationActivityReader(
  app: CodexRuntimeApp,
): AgentConversationActivityReader {
  return {
    async read(run) {
      if (!run.ref.sessionId) {
        return { activity: 'unknown' as const, activeTurn: { state: 'unknown' as const } };
      }
      const binding = codexRunBinding(run);
      const raw = await app.status(run.ref.paneId, run.ref.sessionId, ...(binding ? [binding] as const : []));
      const status = raw && typeof raw === 'object' ? raw as Record<PropertyKey, unknown> : {};
      const native = status.status && typeof status.status === 'object'
        ? status.status as Record<string, unknown> : {};
      const lastTurn = status.lastTurn && typeof status.lastTurn === 'object'
        ? status.lastTurn as Record<string, unknown> : {};
      const terminalLastTurn = typeof lastTurn.id === 'string' && lastTurn.id
        && ['completed', 'failed', 'interrupted'].includes(String(lastTurn.status))
        ? lastTurn.id : null;
      const recoverableSystemError = native.type === 'systemError'
        && status.canAcceptDirectInput === true && terminalLastTurn !== null;
      if (status.managed !== true
        || (native.type !== 'active' && native.type !== 'idle' && !recoverableSystemError)) {
        return { activity: 'unknown' as const, activeTurn: { state: 'unknown' as const } };
      }
      const flags = Array.isArray(native.activeFlags) ? native.activeFlags : [];
      const activity = status.activityKind === 'compacting' ? 'compacting'
        : flags.includes('waitingOnApproval') || flags.includes('waitingOnUserInput')
          || (Array.isArray(status.approvals) && status.approvals.length)
          || (Array.isArray(status.userInputs) && status.userInputs.length) ? 'waiting'
          : native.type === 'active' ? 'working' : 'idle';
      const activeTurnId = typeof status.activeTurnId === 'string' && status.activeTurnId
        ? status.activeTurnId : null;
      const terminalTurnId = terminalLastTurn;
      const providerGeneration = status[CODEX_APP_CONNECTION_GENERATION];
      return {
        activity,
        activeTurn: activeTurnId
          ? { state: 'active' as const, nativeTurnId: activeTurnId }
          : activity === 'idle' ? { state: 'none' as const } : { state: 'unknown' as const },
        ...(typeof providerGeneration === 'string' ? { providerGeneration } : {}),
        ...(!activeTurnId && terminalTurnId
          ? { completionToken: `codex-completed:${terminalTurnId}:${String(lastTurn.status)}` }
          : {}),
      };
    },
  };
}

function hookLifecycle(
  inbox: BridgeInboxCoordinator,
  connector?: HookBridgeConnector,
): Pick<AgentRuntimeAdapterBinding, 'start' | 'onDiscovery' | 'onBridgeConnected'> {
  return {
    ...(connector ? { onDiscovery: round => connector.onDiscovery(round) } : {}),
    start: () => {
      inbox.start();
      try { connector?.start('runtime'); }
      catch (error) { inbox.close(); throw error; }
      return async () => {
        try { await connector?.close(); }
        finally { inbox.close(); }
      };
    },
    onBridgeConnected: lease => inbox.bind(lease).then(() => undefined),
  };
}

// Built-in wiring is deliberately static and product-owned. This is not a plugin loader: Agent identity
// still comes only from BUILTIN_AGENT_ADAPTERS, while factories close over local provider clients/Bridge.
export function createBuiltinAgentRuntime({
  home,
  claudeConnector,
  codebuddyConnector,
  codebuddyEvents,
  codebuddyConversationControl,
  codebuddyInteractionControl,
  claudeEvents,
  claudeProjectsRoot,
  codebuddyProjectsRoot,
  claudeConversationControl,
  claudeInteractionControl,
  codexApp,
  codexClear,
  codexActivationCommands,
  codexActivationReceipts,
  codexRestartCommands,
  codexRestartReceipts,
  codexSessionsRoot,
  piSessionsRoot,
  ...runtimeOptions
}: BuiltinAgentRuntimeOptions): AgentRuntime {
  const factories: Record<string, AgentRuntimeAdapterFactory> = {
    claude: (context) => {
      const subscriptionUsage = createClaudeSubscriptionUsageAdapter({
        ...(home === undefined ? {} : { home }),
      });
      const inbox = new BridgeInboxCoordinator({
        host: context.bridge,
        projector: context.inbox,
        agentId: 'claude',
        sourceId: 'claude.hooks',
        label: 'Claude',
        // The Hook spool's event ID carries its durable source sequence; the interpreter is the SHARED one
        // because CodeBuddy's spool is written by the same script with the same ID shape.
        sourceEventSequence: hookEventSequence,
      });
      const conversationSessions = claudeEvents && typeof claudeEvents.paneSession === 'function'
        ? claudeEvents as NonNullable<Parameters<typeof createClaudeConversationAdapter>[0]>['sessions']
        : undefined;
      return {
        inbox: true,
        cliLaunch: createClaudeCliLaunch(),
        conversation: createClaudeConversationAdapter({
          ...(conversationSessions === undefined ? {} : { sessions: conversationSessions }),
          ...(claudeProjectsRoot === undefined ? {} : { projectsRoot: claudeProjectsRoot }),
          ...(claudeConversationControl === undefined ? {} : { control: claudeConversationControl }),
        }),
        conversationActivity: createClaudeConversationActivityReader(claudeEvents),
        ...(claudeInteractionControl === undefined ? {} : {
          interaction: createClaudeInteractionAdapter(
            claudeInteractionControl,
            750,
            (availability, message) => context.health.report({
              capability: 'interaction', availability,
              ...(message ? { message } : {}),
              ...(availability === 'ready' ? { lastSuccessAt: Date.now() } : {}),
            }),
          ),
        }),
        subscriptionUsage,
        subscriptionUsageLegacy: subscriptionUsage,
        ...hookLifecycle(inbox, claudeConnector),
      };
    },
    pi: (context) => {
      const inbox = new PiInboxBridgeCoordinator({
        host: context.bridge,
        projector: context.inbox,
      });
      return {
        inbox: true,
        cliLaunch: createPiCliLaunch(),
        conversation: createPiConversationAdapter({
          host: context.bridge,
          ...(piSessionsRoot === undefined ? {} : { sessionsRoot: piSessionsRoot }),
        }),
        conversationActivity: createPiConversationActivityReader(context.bridge),
        conversationContext: createPiConversationContextAdapter({ host: context.bridge }),
        sessionControl: createPiSessionControlAdapter({ host: context.bridge }),
        start: () => {
          inbox.start();
          return () => inbox.close();
        },
        onBridgeConnected: (lease) => inbox.bind(lease).then(() => undefined),
      };
    },
    // CodeBuddy is Claude's twin on this path: the same file Hooks, the same shared writer, the same Bridge
    // durable lane, so it reuses the same coordinator. There is deliberately no native/legacy source — the
    // Connector publishes both the neutral pane baseline and every lifecycle edge, and the ordered projector
    // is the only authority for CodeBuddy state from day one.
    codebuddy: (context) => {
      const inbox = new BridgeInboxCoordinator({
        host: context.bridge,
        projector: context.inbox,
        agentId: 'codebuddy',
        sourceId: 'codebuddy.hooks',
        label: 'CodeBuddy',
        sourceEventSequence: hookEventSequence,
      });
      const conversationSessions = codebuddyEvents && typeof codebuddyEvents.paneSession === 'function'
        ? codebuddyEvents as NonNullable<Parameters<typeof createCodeBuddyConversationAdapter>[0]>['sessions']
        : undefined;
      return {
        inbox: true,
        cliLaunch: createCodeBuddyCliLaunch(),
        conversation: createCodeBuddyConversationAdapter({
          ...(conversationSessions === undefined ? {} : { sessions: conversationSessions }),
          ...(codebuddyProjectsRoot === undefined ? {} : { projectsRoot: codebuddyProjectsRoot }),
          ...(codebuddyConversationControl === undefined ? {} : { control: codebuddyConversationControl }),
        }),
        conversationActivity: createCodebuddyConversationActivityReader(codebuddyEvents),
        ...(codebuddyInteractionControl === undefined ? {} : {
          interaction: createCodeBuddyInteractionAdapter(
            codebuddyInteractionControl,
            750,
            (availability, message) => context.health.report({
              capability: 'interaction', availability,
              ...(message ? { message } : {}),
              ...(availability === 'ready' ? { lastSuccessAt: Date.now() } : {}),
            }),
          ),
        }),
        ...hookLifecycle(inbox, codebuddyConnector),
      };
    },
    codex: (context) => {
      const resolvedCodexSessionsRoot = codexSessionsRoot ?? codexSessionsDir(home);
      const subscriptionUsage = createCodexSubscriptionUsageAdapter({
        ...(home === undefined ? {} : { home }),
      });
      if (codexApp === undefined) {
        return { subscriptionUsage, subscriptionUsageLegacy: subscriptionUsage };
      }
      const sessionControl = typeof codexApp.models === 'function'
        && typeof codexApp.status === 'function'
        && typeof codexApp.updateSettings === 'function'
        ? createCodexSessionControlAdapter(codexApp) : undefined;
      const conversationControls = codexClear
        ? createCodexConversationControls(codexApp, codexClear, {
          sessionsRoot: resolvedCodexSessionsRoot,
          findRollout: resolveCodexRollout,
          reader: readLatestContextUsage,
        }) : undefined;
      const conversationActivation = codexActivationCommands
        ? createCodexConversationActivationController({
          app: codexApp,
          panes: context.panes, process: context.process, commands: codexActivationCommands,
          ...(home === undefined ? {} : { home }),
          ...(codexActivationReceipts === undefined ? {} : { receipts: codexActivationReceipts }),
        }) : undefined;
      const conversationRestart = codexRestartCommands && codexRestartReceipts
        ? createCodexConversationRestartController({
          app: codexApp,
          panes: context.panes,
          process: context.process,
          commands: codexRestartCommands,
          receipts: codexRestartReceipts,
          pauseSessionDelivery: (session) => context.pauseSessionDelivery(session),
          resolveRun: (ref) => context.runs.resolve(ref),
          isRuntimeRunReady: (paneId, sessionId, previousRunId) => {
            const current = context.currentRunForPane(paneId);
            return current !== null && current.ref.agentId === 'codex'
              && current.ref.sessionId === sessionId && current.ref.runId !== previousRunId
              && !current.signal.aborted;
          },
          ...(home === undefined ? {} : { home }),
        })
        : undefined;
      const codexInboxSource = createCodexNativeInboxSource(codexApp);
      const ownsPane = (id: string) => context.currentRunForPane(id)?.ref.agentId === 'codex';
      const hasSource = (pane: LivePane) => ownsPane(pane.paneId)
        && (codexApp.hasSocketCandidate?.(pane.paneId) ?? true);
      const inbox = new NativeInboxCoordinator({
        agentId: 'codex', sourceId: 'codex.app-server', context,
        source: {
          async read(panes) {
            // Runtime discovers and verifies new runs independently of the Inbox.
            const sources = panes.filter(hasSource);
            const snapshot = await codexInboxSource.read(sources);
            let retryRestart = false;
            if (conversationRestart) {
              for (const row of snapshot.rows) {
                const run = context.currentRunForPane(row.paneId);
                if (!run || run.ref.agentId !== 'codex' || !row.sessionId
                  || run.ref.sessionId !== row.sessionId) continue;
                try {
                  if (!codexRestartReceipts?.isPending('codex', row.sessionId)) continue;
                  await conversationRestart.reconcileRun(run);
                  if (codexRestartReceipts?.isPending('codex', row.sessionId)) retryRestart = true;
                } catch { retryRestart = true; }
              }
            }
            snapshot.subscribed = !retryRestart && !!codexApp.start && sources.length > 0 && sources.every(pane =>
              codexApp.inboxSubscribed?.(pane.paneId) === true);
            return snapshot;
          },
        },
      });
      return {
        inbox: true,
        cliLaunch: createCodexCliLaunch({ process: context.process, app: codexApp, home }),
        conversation: createCodexConversationAdapter({
          app: codexApp,
          sessionsRoot: resolvedCodexSessionsRoot,
        }),
        conversationActivity: createCodexConversationActivityReader(codexApp),
        interaction: createCodexInteractionAdapter(codexApp),
        ...(conversationActivation === undefined ? {} : { conversationActivation }),
        ...(conversationRestart === undefined ? {} : { conversationRestart }),
        ...(conversationControls === undefined ? {} : {
          conversationGoal: conversationControls.goal,
          conversationPlan: conversationControls.plan,
          conversationContext: conversationControls.context,
          conversationPermission: conversationControls.permission,
          conversationCommands: conversationControls.commands,
        }),
        ...(sessionControl === undefined ? {} : { sessionControl }),
        subscriptionUsage,
        subscriptionUsageLegacy: subscriptionUsage,
        start() {
          codexApp.start?.(() => {
            const panes = context.inboxPanes?.();
            if (panes) inbox.onDiscovery(panes.filter(hasSource));
          }, { ownsTmuxPane: ownsPane, inboxChanged: () => inbox.wake() });
          const stop = inbox.start();
          return async () => {
            codexApp.close?.();
            await stop();
          };
        },
        onDiscovery({ panes }) {
          void codexApp.refreshSockets?.(panes).catch(() => {});
          inbox.onDiscovery(panes.filter(hasSource));
        },
      };
    },
  };
  return new AgentRuntime({
    ...runtimeOptions,
    adapters: BUILTIN_AGENT_ADAPTERS,
    adapterFactories: factories,
  });
}
