import type { TerminalLauncher } from '../terminalLauncher.js';
import { validCliLaunch } from './cliLaunch.js';
import type { AgentCliLaunchAdapterV1 } from './cliLaunch.js';
import { ScheduledMessagesService, FileScheduledStore, ScheduledError } from './scheduledMessages.js';
import type { ScheduledScope, ScheduledTarget } from './scheduledMessages.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { PrivateStateStore } from '../privateStateStore.js';
import { parseRexPaneAddress } from '../terminalBackends.js';
import {
  resolveAgentIdentity,
  validateAgentAdapters,
} from './adapter.js';
import type {
  AdapterAvailability,
  AdapterHealthReporter,
  AdapterLogger,
  AgentAdapter,
  AgentAdapterContext,
  AgentAdapterIssue,
  ForegroundProcessIdentity,
  LivePane,
  PaneBackend,
  ProcessContext,
  ReadonlyPaneSource,
} from './adapter.js';
import { BridgeContractError, LocalAgentBridge } from './bridge.js';
import { FileBridgeStateStore } from './bridgeStore.js';
import {
  LocalAgentBridgeTransportServer,
} from './bridgeTransport.js';
import type { LocalAgentBridgeConnection, LocalAgentBridgeHost } from './bridgeTypes.js';
import { ConversationContractError, ConversationService } from './conversation.js';
import {
  RuntimeConversationActivitySource,
} from './conversationActivity.js';
import type { AgentConversationActivityReader } from './conversationActivity.js';
import { AgentConversationControlService } from './conversationControls.js';
import { AgentConversationActivationService } from './conversationActivation.js';
import type { AgentConversationActivationControllerV1 } from './conversationActivation.js';
import { AgentConversationRestartService } from './conversationRestart.js';
import type { AgentConversationRestartControllerV1 } from './conversationRestart.js';
import type {
  AgentConversationCommandControllerV1,
  AgentConversationContextControllerV1,
  AgentConversationGoalControllerV1,
  AgentConversationPlanControllerV1,
  AgentConversationPermissionControllerV1,
  AgentConversationControlBindings,
} from './conversationControls.js';
import { FileConversationStateStore } from './conversationStore.js';
import type { AgentConversationAdapterV1 } from './conversationTypes.js';
import { InboxContractError, InboxService } from './inbox.js';
import { FileInboxStateStore } from './inboxStore.js';
import type { InboxOrderedProjector } from './inboxTypes.js';
import {InteractionLiveHub} from './interactionLiveHub.js';
import { InteractionContractError, InteractionService } from './interaction.js';
import { FileInteractionStateStore } from './interactionStore.js';
import type { AgentInteractionAdapterV1 } from './interactionTypes.js';
import { AgentResourceService } from './resources.js';
import { AgentSessionControlService } from './sessionControl.js';
import type { AgentSessionControlAdapterV1 } from './sessionControl.js';
import { SubscriptionUsageService } from './subscriptionUsage.js';
import type { AgentSubscriptionUsageAdapterV1 } from './subscriptionUsage.js';
import { DeprecatedSubscriptionUsageFacade } from './subscriptionUsageLegacy.js';
import type { DeprecatedSubscriptionUsageLegacyProjector } from './subscriptionUsageLegacy.js';
import { AgentRunRuntime } from './run.js';
import type {
  AgentAttachmentCandidate,
  AgentRunLease,
  AgentRunRef,
  RunRevokeReason,
  AgentSessionRef,
  ScopedAgentRunController,
} from './run.js';

const DEFAULT_ACTIVATION_TIMEOUT_MS = 5_000;
// Pane navigation tolerates a short stale window; send/control paths do not use this projection.
const PANE_IDENTITY_CACHE_MS = 2_000;
// Allow one missed 3s topology poll. A stalled subscription cannot pin an old roster forever.
const INBOX_ROSTER_MAX_AGE_MS = 6_000;
const MAX_PANE_IDENTITY_CACHE = 512;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,1024}$/;

function rexScheduledBlock(paneId: string): string | undefined {
  const pane = parseRexPaneAddress(paneId);
  return pane ? `${pane.instance}\0${pane.block}` : undefined;
}

function scheduledRexMoves(panes: ReadonlyMap<string, LivePane>, targets: readonly ScheduledTarget[]): Map<string, ScheduledTarget[]> {
  const physicalPanes = new Map<string, LivePane | null>();
  for (const pane of panes.values()) {
    const block = rexScheduledBlock(pane.paneId);
    if (block) physicalPanes.set(block, physicalPanes.has(block) ? null : pane);
  }
  const moves = new Map<string, ScheduledTarget[]>();
  for (const target of targets) {
    const block = rexScheduledBlock(target.paneId);
    if (!block || panes.has(target.paneId)) continue;
    const pane = physicalPanes.get(block);
    if (!pane || pane.availability === 'unknown' || !pane.agentIds?.includes(target.agentId)) continue;
    const candidates = moves.get(pane.paneId);
    if (candidates) candidates.push(target);
    else moves.set(pane.paneId, [target]);
  }
  return moves;
}

interface StoredBridgeCredential {
  version: 1;
  authToken: string;
}

interface TrackedRun {
  adapter: AgentAdapter;
  lease: AgentRunLease;
  candidate: AgentAttachmentCandidate;
  bridgeGenerationId?: string;
  associationRetries?: number;
}

interface AdapterLifecycle {
  adapter: AgentAdapter;
  abort: AbortController;
  cleanup: Array<() => void | Promise<void>>;
}

interface PaneIdentityCacheEntry {
  value: string | null;
  expiresAt: number;
}

interface ReconcileWaiter {
  resolve(): void;
  reject(error: unknown): void;
}

function backendOf(id: string): PaneBackend {
  return parseRexPaneAddress(id) ? 'rex' : 'tmux';
}

// Replace only the observed half. The other half of an event can predate a newer queued read.
function mergeObservation(previous: readonly LivePane[], snapshot: readonly LivePane[], backend?: PaneBackend) {
  if (!backend) return snapshot;
  const tmux = backend === 'tmux' ? snapshot : previous;
  const rex = backend === 'rex' ? snapshot : previous;
  return [...tmux.filter(pane => backendOf(pane.paneId) === 'tmux'), ...rex.filter(pane => backendOf(pane.paneId) === 'rex')];
}

interface PendingReconcile {
  backend: PaneBackend | undefined;
  snapshot: readonly LivePane[];
  waiters: ReconcileWaiter[];
}

export interface AgentRuntimeCapabilityContext extends AgentAdapterContext {
  inbox: InboxOrderedProjector;
  /** Read-only projection, never an authority for commands or process ownership. */
  inboxPanes?(): readonly LivePane[] | undefined;
  process: ProcessContext;
  currentRunForPane(paneId: string): AgentRunLease | null;
  pauseSessionDelivery(session: AgentSessionRef): Promise<() => void>;
}

// Observation only. Attachment and every operation still authorize against live evidence.
export interface AgentDiscoveryRound {
  panes: readonly LivePane[];
  candidates: ReadonlyMap<string, ForegroundProcessIdentity>;
  unknown: ReadonlySet<string>;
}

interface DiscoveryRoster {
  panes: readonly LivePane[];
  at: Record<PaneBackend, number>;
  candidates: Map<string, Map<string, ForegroundProcessIdentity>>;
  unknown: Set<string>;
}

export interface AgentRuntimeAdapterBinding {
  onDiscovery?(round: AgentDiscoveryRound): void;
  cliLaunch?: AgentCliLaunchAdapterV1;
  inbox?: true;
  conversation?: AgentConversationAdapterV1;
  conversationActivity?: AgentConversationActivityReader;
  conversationActivation?: AgentConversationActivationControllerV1;
  conversationRestart?: AgentConversationRestartControllerV1;
  conversationGoal?: AgentConversationGoalControllerV1;
  conversationPlan?: AgentConversationPlanControllerV1;
  conversationContext?: AgentConversationContextControllerV1;
  conversationPermission?: AgentConversationPermissionControllerV1;
  conversationCommands?: AgentConversationCommandControllerV1;
  interaction?: AgentInteractionAdapterV1;
  sessionControl?: AgentSessionControlAdapterV1;
  subscriptionUsage?: AgentSubscriptionUsageAdapterV1;
  subscriptionUsageLegacy?: DeprecatedSubscriptionUsageLegacyProjector;
  start?(): void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
  onBridgeConnected?(lease: AgentRunLease, connection: LocalAgentBridgeConnection): void | Promise<void>;
}

export type AgentRuntimeAdapterFactory = (
  context: AgentRuntimeCapabilityContext,
) => AgentRuntimeAdapterBinding;

export interface AgentRuntimeHealthEntry {
  adapterId: string;
  capability?: string;
  availability: AdapterAvailability | 'starting';
  message?: string;
  lastSuccessAt?: number;
}

export interface AgentCapabilityDescriptor {
  id: string;
  label: string;
  iconId?: string;
  capabilities: {
    cliLaunch: boolean;
    inbox: boolean;
    conversation: boolean;
    conversationActivation: boolean;
    conversationRestart: boolean;
    conversationGoal: boolean;
    conversationPlan: boolean;
    conversationContext: boolean;
    conversationPermission: boolean;
    conversationCommands: boolean;
    interaction: boolean;
    sessionControl: boolean;
    subscriptionUsage: boolean;
  };
  capabilityMetadata?: {
    terminalLaunch?: TerminalLauncher;
    conversation?: { experimental: boolean };
  };
}

export interface AgentRuntimeOptions {
  adapters: readonly AgentAdapter[];
  panes: ReadonlyPaneSource;
  process: ProcessContext;
  stateDirectory: string;
  adapterFactories?: Readonly<Record<string, AgentRuntimeAdapterFactory>>;
  adapterOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  allowedResourceRoots?: Readonly<Record<string, readonly string[]>>;
  logger?: AdapterLogger;
  socketPath?: string;
  authToken?: string;
  activationTimeoutMs?: number;
  verifyTimeoutMs?: number;
  newRunId?: () => string;
  newBridgeConnectionId?: () => string;
  newBridgeAuthToken?: () => string;
  /** Fail closed without quarantining state when a prerequisite migration could not be verified. */
  conversationDispatchFences?: Readonly<Record<string, string>>;
  /** Loaded before Runtime construction so pending restarts fence queue dispatch from the first send. */
  conversationRestartReceipts?: { isPending(agentId: string, sessionId: string): boolean };
  /** Lifecycle persistence only; implementations must recheck this signal immediately before writing. */
  onSessionAssociated?: (lease: AgentRunLease, signal: AbortSignal) => Promise<void>;
}

const NOOP_LOGGER: AdapterLogger = Object.freeze({
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
});

function cloneCandidate(candidate: AgentAttachmentCandidate): AgentAttachmentCandidate {
  return structuredClone(candidate);
}

function validConversationAdapter(value: unknown): value is AgentConversationAdapterV1 {
  const adapter = value as Partial<AgentConversationAdapterV1> | null;
  return adapter !== null && typeof adapter === 'object' && adapter.apiVersion === 1
    && typeof adapter.discoverNative === 'function' && typeof adapter.readNativePage === 'function'
    && (adapter.dispatchPrompt === undefined || typeof adapter.dispatchPrompt === 'function')
    && (adapter.dispatchQuestionAnswer === undefined || typeof adapter.dispatchQuestionAnswer === 'function')
    && (adapter.dispatchSteer === undefined || typeof adapter.dispatchSteer === 'function');
}

function validController(
  value: unknown,
  methods: readonly string[],
): value is { apiVersion: 1 } {
  const controller = value as Record<string, unknown> | null;
  return controller !== null && typeof controller === 'object' && controller.apiVersion === 1
    && methods.every((method) => typeof controller[method] === 'function');
}

function validInteractionAdapter(value: unknown): value is AgentInteractionAdapterV1 {
  const adapter = value as Partial<AgentInteractionAdapterV1> | null;
  return adapter !== null && typeof adapter === 'object' && adapter.apiVersion === 1
    && typeof adapter.observeNative === 'function' && typeof adapter.dispatchResponse === 'function';
}

function validSessionControlAdapter(value: unknown): value is AgentSessionControlAdapterV1 {
  const adapter = value as Partial<AgentSessionControlAdapterV1> | null;
  return adapter !== null && typeof adapter === 'object' && adapter.apiVersion === 1
    && typeof adapter.readModelControl === 'function'
    && (adapter.updateModelControl === undefined || typeof adapter.updateModelControl === 'function');
}

export function validSubscriptionUsageAdapter(
  value: unknown,
): value is AgentSubscriptionUsageAdapterV1 {
  const adapter = value as Partial<AgentSubscriptionUsageAdapterV1> | null;
  return adapter !== null && typeof adapter === 'object' && adapter.apiVersion === 1
    && typeof adapter.snapshot === 'function';
}

function compareProcess(
  candidate: AgentAttachmentCandidate,
  pane: LivePane,
  foreground: ForegroundProcessIdentity,
): 'valid' | 'invalid' | 'unknown' {
  if (foreground.pid !== candidate.process.pid) return 'invalid';
  if (pane.foregroundPid !== undefined
    && pane.foregroundPid !== candidate.process.pid) return 'invalid';
  if (candidate.process.startedAt !== undefined
    && foreground.startedAt !== undefined
    && foreground.startedAt !== candidate.process.startedAt) return 'invalid';
  const observedTty = foreground.tty ?? pane.tty;
  if (candidate.process.tty !== undefined && observedTty
    && observedTty !== candidate.process.tty) return 'invalid';
  if ((candidate.process.startedAt !== undefined && foreground.startedAt === undefined)
    || (candidate.process.tty !== undefined && !observedTty)) return 'unknown';
  return 'valid';
}

function processAttachmentCandidate(
  adapter: AgentAdapter,
  pane: LivePane,
  foreground: ForegroundProcessIdentity,
): AgentAttachmentCandidate {
  const process = {
    pid: foreground.pid,
    ...(foreground.startedAt === undefined ? {} : { startedAt: foreground.startedAt }),
    ...(foreground.tty === undefined
      ? (pane.tty === undefined ? {} : { tty: pane.tty })
      : { tty: foreground.tty }),
  };
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    agentId: adapter.id,
    paneId: pane.paneId,
    process,
  })).digest('hex');
  return {
    paneId: pane.paneId,
    attachmentId: `runtime.process:${fingerprint}`,
    process,
  };
}

function recoverCorruptState<T>({
  file,
  kind,
  logger,
  create,
  isContractError,
}: {
  file: string;
  kind: string;
  logger: AdapterLogger;
  create: () => T;
  isContractError: (error: unknown) => boolean;
}): T {
  try {
    return create();
  } catch (error) {
    if (!(error instanceof SyntaxError) && !isContractError(error)) throw error;
    const quarantinedFile = new PrivateStateStore(file).quarantine();
    try {
      logger.warn('Corrupt Agent Runtime state was quarantined', {
        kind,
        file,
        quarantinedFile,
        error: error instanceof Error ? error.message : String(error),
      });
    } catch { /* diagnostics must not prevent recovery */ }
    return create();
  }
}

function credential(
  file: string,
  requested: string | undefined,
  create: () => string,
): string {
  const store = new PrivateStateStore<StoredBridgeCredential>(file);
  const existing = store.readStrict();
  if (existing !== null) {
    if (existing.version !== 1 || !TOKEN_RE.test(existing.authToken)) {
      throw new Error('Agent Runtime Bridge credential is corrupt');
    }
    if (requested !== undefined && requested !== existing.authToken) {
      throw new Error('Agent Runtime Bridge credential does not match persisted state');
    }
    return existing.authToken;
  }
  const authToken = requested ?? create();
  if (!TOKEN_RE.test(authToken)) throw new Error('Agent Runtime Bridge credential is invalid');
  store.write({ version: 1, authToken });
  return authToken;
}

async function lifecycleWithin<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class AgentRuntime {
  readonly adapters: readonly AgentAdapter[];
  readonly issues: readonly AgentAdapterIssue[];
  readonly runs: AgentRunRuntime;
  readonly bridge: LocalAgentBridge;
  readonly inbox: InboxService;
  readonly conversation: ConversationService | null;
  conversationMaintenance?: () => Promise<void>;
  readonly scheduledMessages: ScheduledMessagesService | null;
  #scheduledTimer: NodeJS.Timeout | undefined;
  #scheduledPoll: Promise<void> | undefined;
  readonly conversationActivation: AgentConversationActivationService | null;
  readonly conversationRestart: AgentConversationRestartService | null;
  readonly conversationControls: AgentConversationControlService | null;
  readonly interaction: InteractionService | null;
  readonly interactionLive:InteractionLiveHub|null;
  readonly sessionControl: AgentSessionControlService | null;
  readonly subscriptionUsage: SubscriptionUsageService | null;
  readonly deprecatedSubscriptionUsage: DeprecatedSubscriptionUsageFacade | null;
  readonly resources: AgentResourceService;
  readonly socketPath: string;
  readonly bridgeAuthToken: string;

  readonly #panes: ReadonlyPaneSource;
  readonly #process: ProcessContext;
  readonly #logger: AdapterLogger;
  readonly #onSessionAssociated: AgentRuntimeOptions['onSessionAssociated'];
  readonly #adapterOptions: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly #activationTimeoutMs: number;
  readonly #verifyTimeoutMs: number;
  readonly #controllers = new Map<string, ScopedAgentRunController>();
  readonly #bindings = new Map<string, AgentRuntimeAdapterBinding>();
  readonly #startedBindings = new Set<string>();
  readonly #lifecycles = new Map<string, AdapterLifecycle>();
  readonly #tracked = new Map<string, TrackedRun>();
  readonly #authorizationQueues = new Map<string, Promise<void>>();
  readonly #health = new Map<string, AgentRuntimeHealthEntry>();
  // This cache feeds the UI pane projection only. Runtime attachment and command authorization always
  // perform their own live process-generation checks.
  readonly #paneIdentityCache = new Map<string, PaneIdentityCacheEntry>();
  readonly #transport: LocalAgentBridgeTransportServer;
  #unsubscribePanes: (() => void) | undefined;
  #pendingReconcile: PendingReconcile | undefined;
  #inboxRoster: DiscoveryRoster | undefined;
  #reconcileDrain: Promise<void> | undefined;
  #startPromise: Promise<void> | undefined;
  #started = false;
  #closed = false;
  #closePromise: Promise<void> | undefined;

  constructor({
    adapters,
    panes,
    process,
    stateDirectory,
    adapterFactories = {},
    adapterOptions = {},
    allowedResourceRoots = {},
    logger = NOOP_LOGGER,
    socketPath = path.join(stateDirectory, 'bridge', 'agent.sock'),
    authToken,
    activationTimeoutMs = DEFAULT_ACTIVATION_TIMEOUT_MS,
    verifyTimeoutMs,
    newRunId,
    newBridgeConnectionId,
    newBridgeAuthToken = () => crypto.randomBytes(32).toString('base64url'),
    conversationDispatchFences = {},
    conversationRestartReceipts,
    onSessionAssociated,
  }: AgentRuntimeOptions) {
    if (!path.isAbsolute(stateDirectory) || !path.isAbsolute(socketPath) || !panes || !process
      || !Number.isSafeInteger(activationTimeoutMs) || activationTimeoutMs <= 0) {
      throw new TypeError('AgentRuntime requires absolute private paths, panes, and process context');
    }
    const validation = validateAgentAdapters(adapters);
    if (!validation.available.length) throw new Error('AgentRuntime has no valid Agent adapters');
    this.adapters = Object.freeze([...validation.available]);
    this.issues = Object.freeze(structuredClone(validation.issues));
    this.#panes = panes;
    this.#process = process;
    this.#logger = logger;
    this.#onSessionAssociated = onSessionAssociated;
    this.#adapterOptions = adapterOptions;
    this.#activationTimeoutMs = activationTimeoutMs;
    this.#verifyTimeoutMs = Math.max(1, verifyTimeoutMs ?? 1_000);
    this.runs = new AgentRunRuntime({
      verifyTimeoutMs: this.#verifyTimeoutMs,
      ...(newRunId === undefined ? {} : { newRunId }),
    });
    const adapterIds = this.adapters.map((adapter) => adapter.id);
    this.resources = new AgentResourceService({ allowedFileRoots: allowedResourceRoots });
    const bridgeStateFile = path.join(stateDirectory, 'bridge-state.json');
    this.bridge = recoverCorruptState({
      file: bridgeStateFile,
      kind: 'bridge',
      logger,
      isContractError: (error) => error instanceof BridgeContractError,
      create: () => new LocalAgentBridge({
        runs: this.runs,
        adapterIds,
        store: new FileBridgeStateStore(bridgeStateFile),
        onReclaim: (result) => logger.info('Reclaimed Bridge channels for Agent runs that are no longer live', result),
        ...(newBridgeConnectionId === undefined ? {} : { newConnectionId: newBridgeConnectionId }),
      }),
    });
    const inboxStateFile = path.join(stateDirectory, 'inbox-state.json');
    this.inbox = recoverCorruptState({
      file: inboxStateFile,
      kind: 'inbox',
      logger,
      isContractError: (error) => error instanceof InboxContractError,
      create: () => new InboxService({
        runs: this.runs,
        adapterIds,
        store: new FileInboxStateStore(inboxStateFile),
      }),
    });

    for (const adapter of this.adapters) {
      const raw = this.runs.controller(
        adapter.id,
        (candidate) => this.#verifyAttachment(adapter, candidate),
      );
      this.#controllers.set(adapter.id, this.#trackedController(adapter, raw));
      this.#lifecycles.set(adapter.id, { adapter, abort: new AbortController(), cleanup: [] });
      this.#health.set(`${adapter.id}\0`, {
        adapterId: adapter.id,
        availability: 'starting',
      });
    }

    for (const factoryId of Object.keys(adapterFactories)) {
      if (!this.#controllers.has(factoryId)) {
        throw new Error(`Agent Runtime factory has no static adapter: ${factoryId}`);
      }
    }
    const conversations: Record<string, AgentConversationAdapterV1> = {};
    const conversationActivities: Record<string, AgentConversationActivityReader> = {};
    const conversationActivations: Record<string, AgentConversationActivationControllerV1> = {};
    const conversationRestarts: Record<string, AgentConversationRestartControllerV1> = {};
    const conversationControlBindings: Record<string, AgentConversationControlBindings> = {};
    const interactions: Record<string, AgentInteractionAdapterV1> = {};
    const sessionControls: Record<string, AgentSessionControlAdapterV1> = {};
    const subscriptionUsageAdapters: Record<string, AgentSubscriptionUsageAdapterV1> = {};
    const subscriptionUsageLegacy: Record<string, DeprecatedSubscriptionUsageLegacyProjector> = {};
    for (const adapter of this.adapters) {
      const factory = adapterFactories[adapter.id];
      if (!factory) continue;
      try {
        const binding = factory(this.#context(adapter, adapterOptions[adapter.id] ?? {}));
        if (!binding || typeof binding !== 'object'
          || (binding.inbox !== undefined && binding.inbox !== true)
          || (binding.start !== undefined && typeof binding.start !== 'function')
          || (binding.onDiscovery !== undefined && typeof binding.onDiscovery !== 'function')
          || (binding.onBridgeConnected !== undefined
            && typeof binding.onBridgeConnected !== 'function')) {
          throw new Error('factory returned an invalid binding');
        }
        this.#bindings.set(adapter.id, binding);
        if (binding.conversation) {
          if (adapter.capabilities.conversation?.apiVersion === 1
            && validConversationAdapter(binding.conversation)) {
            conversations[adapter.id] = binding.conversation;
          } else {
            this.#report(adapter.id, {
              capability: 'conversation', availability: 'unavailable',
              message: 'invalid Conversation adapter',
            });
          }
        } else if (adapter.capabilities.conversation?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'conversation', availability: 'unavailable',
            message: 'Conversation binding is missing',
          });
        }
        if (binding.conversationActivity) conversationActivities[adapter.id] = binding.conversationActivity;
        if (binding.conversationActivation) {
          if (adapter.capabilities.conversationActivation?.apiVersion === 1
            && validController(binding.conversationActivation, ['describe', 'activate'])) {
            conversationActivations[adapter.id] = binding.conversationActivation;
          } else {
            this.#report(adapter.id, {
              capability: 'conversationActivation', availability: 'unavailable',
              message: 'invalid Conversation activation controller',
            });
          }
        } else if (adapter.capabilities.conversationActivation?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'conversationActivation', availability: 'unavailable',
            message: 'Conversation activation binding is missing',
          });
        }
        if (binding.conversationRestart) {
          if (adapter.capabilities.conversationRestart?.apiVersion === 1
            && validController(binding.conversationRestart, ['restart', 'recovery', 'recover', 'validRecovery'])) {
            conversationRestarts[adapter.id] = binding.conversationRestart;
          } else {
            this.#report(adapter.id, {
              capability: 'conversationRestart', availability: 'unavailable',
              message: 'invalid Conversation restart controller',
            });
          }
        } else if (adapter.capabilities.conversationRestart?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'conversationRestart', availability: 'unavailable',
            message: 'Conversation restart binding is missing',
          });
        }
        const controlBinding: AgentConversationControlBindings = {};
        const controlSpecs = [
          ['conversationGoal', 'goal', ['read']],
          ['conversationPlan', 'plan', ['read']],
          ['conversationContext', 'context', ['read']],
          ['conversationPermission', 'permission', ['read']],
          ['conversationCommands', 'commands', ['execute']],
        ] as const;
        for (const [capability, slot, methods] of controlSpecs) {
          const declared = adapter.capabilities[capability]?.apiVersion === 1;
          const controller = binding[capability];
          const commandsValid = capability !== 'conversationCommands'
            || (Array.isArray(binding.conversationCommands?.commands)
              && binding.conversationCommands.commands.every((command) => (
                command === 'compact' || command === 'clear'
              )));
          if (controller && declared && validController(controller, methods) && commandsValid) {
            Object.assign(controlBinding, { [slot]: controller });
          } else if (controller || declared) {
            this.#report(adapter.id, {
              capability, availability: 'unavailable',
              message: controller ? `invalid ${capability} controller` : `${capability} binding is missing`,
            });
          }
        }
        if (Object.keys(controlBinding).length) conversationControlBindings[adapter.id] = controlBinding;
        if (binding.interaction) {
          if (adapter.capabilities.interaction?.apiVersion === 1
            && validInteractionAdapter(binding.interaction)) {
            interactions[adapter.id] = binding.interaction;
          } else {
            this.#report(adapter.id, {
              capability: 'interaction', availability: 'unavailable',
              message: 'invalid Interaction adapter',
            });
          }
        } else if (adapter.capabilities.interaction?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'interaction', availability: 'unavailable',
            message: 'Interaction binding is missing',
          });
        }
        if (binding.sessionControl) {
          if (adapter.capabilities.sessionControl?.apiVersion === 1
            && validSessionControlAdapter(binding.sessionControl)) {
            sessionControls[adapter.id] = binding.sessionControl;
          } else {
            this.#report(adapter.id, {
              capability: 'sessionControl', availability: 'unavailable',
              message: 'invalid Session Control adapter',
            });
          }
        } else if (adapter.capabilities.sessionControl?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'sessionControl', availability: 'unavailable',
            message: 'Session Control binding is missing',
          });
        }
        if (binding.subscriptionUsage) {
          if (adapter.capabilities.subscriptionUsage?.apiVersion === 1
            && validSubscriptionUsageAdapter(binding.subscriptionUsage)) {
            subscriptionUsageAdapters[adapter.id] = binding.subscriptionUsage;
            if (binding.subscriptionUsageLegacy
              && typeof binding.subscriptionUsageLegacy.legacySnapshot === 'function') {
              subscriptionUsageLegacy[adapter.id] = binding.subscriptionUsageLegacy;
            }
          } else {
            this.#report(adapter.id, {
              capability: 'subscriptionUsage', availability: 'unavailable',
              message: 'invalid Subscription Usage adapter',
            });
          }
        } else if (adapter.capabilities.subscriptionUsage?.apiVersion === 1) {
          this.#report(adapter.id, {
            capability: 'subscriptionUsage', availability: 'unavailable',
            message: 'Subscription Usage binding is missing',
          });
        }
      } catch (error) {
        this.#report(adapter.id, {
          capability: 'factory',
          availability: 'unavailable',
          message: `capability factory failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    const conversationStateFile = path.join(stateDirectory, 'conversation-state.json');
    const createConversation = (): ConversationService => new ConversationService({
      runs: this.runs,
      adapters: conversations,
      activitySource: new RuntimeConversationActivitySource(conversationActivities),
      verifyRevertRun: async (run) => {
        const ref = run.ref;
        const tracked = this.#tracked.get(ref.runId);
        const pane = (await this.#panes.list()).find((item) => item.paneId === ref.paneId);
        return !!tracked && !!pane && await this.#verifyTracked(tracked, pane) === 'valid'
          && this.runs.resolve(ref) === run;
      },
      store: new FileConversationStateStore(conversationStateFile),
      dispatchFences: conversationDispatchFences,
      ...(conversationRestartReceipts === undefined ? {} : {
        isSessionRestartPending: (session) => conversationRestartReceipts.isPending(
          session.agentId, session.sessionId,
        ),
      }),
    });
    if (!Object.keys(conversations).length) this.conversation = null;
    else {
      try { this.conversation = createConversation(); } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        try { logger.error('Conversation state is invalid; dispatch is disabled', {
          kind: 'conversation', file: conversationStateFile, error: message,
        }); } catch { /* diagnostics cannot weaken fail-closed startup */ }
        for (const adapterId of Object.keys(conversations)) this.#report(adapterId, {
          capability: 'conversation', availability: 'unavailable', message,
        });
        this.conversation = null;
      }
    }
    this.scheduledMessages = this.conversation ? new ScheduledMessagesService({
      store: new FileScheduledStore(path.join(stateDirectory, 'scheduled-messages.json')),
      reconcile: async (target, id) => {
        const lease = this.runs.currentForPane(target.paneId);
        if (!lease || lease.ref.agentId !== target.agentId || lease.ref.sessionId !== target.sessionId) return null;
        return this.conversation!.querySubmission(lease, id);
      },
      deliver: async (target, text, id, recurring) => {
        const lease = this.runs.currentForPane(target.paneId);
        const tracked = lease && this.#tracked.get(lease.ref.runId);
        const panes = await this.#panes.list();
        const pane = panes.find((item) => item.paneId === target.paneId);
        if (!lease || !tracked || !pane || pane.sessionName !== target.tmuxSession
          || lease.ref.agentId !== target.agentId || lease.ref.sessionId !== target.sessionId
          || await this.#verifyTracked(tracked, pane) !== 'valid') {
          return { status: 'rejected', reason: 'target_changed' };
        }
        const descriptor = await this.conversation!.discover(lease.ref);
        if (descriptor?.session.sessionId !== target.sessionId || !descriptor.capabilities.sendable) {
          return { status: 'rejected', reason: 'target_changed' };
        }
        if (rexScheduledBlock(target.paneId)) {
          const current = (await this.#panes.list()).find(value => value.paneId === target.paneId);
          if (!current || current.sessionName !== target.tmuxSession || this.runs.resolve(lease.ref) !== lease
            || lease.ref.sessionId !== target.sessionId || await this.#verifyTracked(tracked, current) !== 'valid') {
            return { status: 'rejected', reason: 'target_changed' };
          }
        }
        return lifecycleWithin(this.conversation!.sendScheduled(lease, {
          clientRequestId: id, text, delivery: 'prompt',
        }, recurring), 20_000, 'Scheduled message delivery');
      },
    }) : null;
    for (const [agentId, message] of Object.entries(conversationDispatchFences)) {
      if (!this.conversation || !conversations[agentId]) continue;
      this.#report(agentId, {
        capability: 'conversationDispatch', availability: 'unavailable',
        message,
      });
    }
    this.conversationActivation = Object.keys(conversationActivations).length
      ? new AgentConversationActivationService(conversationActivations) : null;
    this.conversationRestart = Object.keys(conversationRestarts).length
      ? new AgentConversationRestartService(conversationRestarts) : null;
    this.conversationControls = Object.keys(conversationControlBindings).length
      ? new AgentConversationControlService(conversationControlBindings) : null;
    const interactionStateFile = path.join(stateDirectory, 'interaction-state.json');
    this.interaction = Object.keys(interactions).length ? recoverCorruptState({
      file: interactionStateFile,
      kind: 'interaction',
      logger,
      isContractError: (error) => error instanceof InteractionContractError,
      create: () => new InteractionService({
        runs: this.runs,
        adapters: interactions,
        store: new FileInteractionStateStore(interactionStateFile),
      }),
    }) : null;
    this.interactionLive=this.interaction?new InteractionLiveHub({interaction:this.interaction}):null;
    this.sessionControl = Object.keys(sessionControls).length
      ? new AgentSessionControlService(sessionControls) : null;
    this.subscriptionUsage = Object.keys(subscriptionUsageAdapters).length
      ? new SubscriptionUsageService({
        adapters: subscriptionUsageAdapters,
        descriptors: Object.fromEntries(this.adapters.map((adapter) => [adapter.id, {
          label: adapter.label,
          ...(adapter.presentation === undefined ? {} : { presentation: adapter.presentation }),
        }])),
        reportHealth: (adapterId, update) => this.#report(adapterId, {
          capability: 'subscriptionUsage', ...update,
        }),
      }) : null;
    this.deprecatedSubscriptionUsage = this.subscriptionUsage
      && Object.keys(subscriptionUsageLegacy).length
      ? new DeprecatedSubscriptionUsageFacade({
        usage: this.subscriptionUsage, projectors: subscriptionUsageLegacy,
      }) : null;

    this.socketPath = socketPath;
    this.bridgeAuthToken = credential(
      path.join(stateDirectory, 'bridge-credential.json'),
      authToken,
      newBridgeAuthToken,
    );
    this.#transport = new LocalAgentBridgeTransportServer({
      socketPath,
      authToken: this.bridgeAuthToken,
      bridge: this.bridge,
      authorize: (adapterId, candidate, generation) => this.#authorize(adapterId, candidate, generation),
      connected: (lease, connection) => this.#bridgeConnected(lease, connection),
    });
  }

  runControlFor(adapterId: string): ScopedAgentRunController {
    const controller = this.#controllers.get(adapterId);
    if (!controller) throw new Error(`Unknown Agent adapter: ${adapterId}`);
    return controller;
  }

  bridgeHostFor(adapterId: string): LocalAgentBridgeHost {
    return this.bridge.hostFor(adapterId);
  }

  cliLaunchFor(agentId: string): AgentCliLaunchAdapterV1 | null {
    const adapter = this.adapters.find(value => value.id === agentId);
    const binding = this.#bindings.get(agentId)?.cliLaunch;
    return adapter?.capabilities.cliLaunch?.apiVersion === 1 && validCliLaunch(binding) ? binding : null;
  }

  capabilities(): AgentCapabilityDescriptor[] {
    return this.adapters.map((adapter) => {
      const binding = this.#bindings.get(adapter.id);
      const terminalLaunch = adapter.capabilities.terminalLaunch?.preset;
      const conversation = adapter.capabilities.conversation?.apiVersion === 1 && validConversationAdapter(binding?.conversation);
      return {
        id: adapter.id,
        label: adapter.label,
        ...(adapter.presentation?.iconId === undefined ? {} : { iconId: adapter.presentation.iconId }),
        capabilities: {
          cliLaunch: this.cliLaunchFor(adapter.id) !== null,
          inbox: adapter.capabilities.inbox?.apiVersion === 1 && binding?.inbox === true,
          conversation,
          conversationActivation: adapter.capabilities.conversationActivation?.apiVersion === 1
            && validController(binding?.conversationActivation, ['describe', 'activate']),
          conversationRestart: adapter.capabilities.conversationRestart?.apiVersion === 1
            && validController(binding?.conversationRestart, ['restart', 'recovery', 'recover', 'validRecovery']),
          conversationGoal: adapter.capabilities.conversationGoal?.apiVersion === 1
            && validController(binding?.conversationGoal, ['read']),
          conversationPlan: adapter.capabilities.conversationPlan?.apiVersion === 1
            && validController(binding?.conversationPlan, ['read']),
          conversationContext: adapter.capabilities.conversationContext?.apiVersion === 1
            && validController(binding?.conversationContext, ['read']),
          conversationPermission: adapter.capabilities.conversationPermission?.apiVersion === 1
            && validController(binding?.conversationPermission, ['read']),
          conversationCommands: adapter.capabilities.conversationCommands?.apiVersion === 1
            && validController(binding?.conversationCommands, ['execute'])
            && Array.isArray(binding?.conversationCommands?.commands),
          interaction: adapter.capabilities.interaction?.apiVersion === 1
            && validInteractionAdapter(binding?.interaction),
          sessionControl: adapter.capabilities.sessionControl?.apiVersion === 1
            && validSessionControlAdapter(binding?.sessionControl),
          subscriptionUsage: adapter.capabilities.subscriptionUsage?.apiVersion === 1
            && validSubscriptionUsageAdapter(binding?.subscriptionUsage),
        },
        ...(terminalLaunch || conversation ? { capabilityMetadata: {
          ...(terminalLaunch ? { terminalLaunch: {
            command: terminalLaunch.command,
            ...(terminalLaunch.preferred ? {preferred: true} : {}),
            ...(terminalLaunch.legacyCommand ? {legacyCommand: terminalLaunch.legacyCommand} : {}),
          } } : {}),
          ...(conversation ? { conversation: { experimental: adapter.capabilities.conversation?.experimental === true } } : {}),
        } } : {}),
      };
    });
  }

  health(): AgentRuntimeHealthEntry[] {
    return [...this.#health.values()].map((entry) => structuredClone(entry));
  }

  livePanes(mode?: 'roster'): Promise<readonly LivePane[]> {
    return this.#panes.list(mode);
  }

  activeRuns(): AgentRunRef[] {
    return [...this.#tracked.values()]
      .filter((tracked) => !tracked.lease.signal.aborted
        && this.runs.resolve(tracked.lease.ref) === tracked.lease)
      .map((tracked) => structuredClone(tracked.lease.ref))
      .sort((first, second) => first.paneId.localeCompare(second.paneId)
      || first.agentId.localeCompare(second.agentId));
  }

  // Per-pane process evidence for a single identity decision. Both probes are lazily memoized so a decision
  // that only needs one of them costs one `ps` read, and every evidence method the host offers must be
  // forwarded here or adapters silently lose it.
  #processContext(pane: LivePane): ProcessContext {
    const source = this.#process;
    let inspected: Promise<ForegroundProcessIdentity | null> | undefined;
    let group: Promise<readonly ForegroundProcessIdentity[]> | undefined;
    return {
      inspectForeground: () => {
        inspected ??= source.inspectForeground(pane);
        return inspected;
      },
      ...(source.inspectForegroundGroup === undefined ? {} : {
        inspectForegroundGroup: (): Promise<readonly ForegroundProcessIdentity[]> => {
          group ??= source.inspectForegroundGroup!(pane);
          return group;
        },
      }),
    };
  }

  async identifyPanes(panes: readonly LivePane[]): Promise<Record<string, string | null>> {
    const activeAdapters = this.adapters.filter((adapter) => (
      !this.#lifecycles.get(adapter.id)?.abort.signal.aborted
    ));
    const resolved = await Promise.all(panes.map(async (
      pane,
    ): Promise<[string, string | null] | null> => {
      if (pane.availability === 'unknown') return null;
      const adapters = activeAdapters.filter(adapter => pane.agentIds?.includes(adapter.id) ?? true);
      const hasExactOwner = adapters.some((adapter) => adapter.process.commands.includes(pane.currentCommand));
      const cacheKey = `${pane.paneId}\0${pane.tty ?? ''}\0${pane.currentCommand}`;
      if (!hasExactOwner) {
        const cached = this.#paneIdentityCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) return [pane.paneId, cached.value];
      }
      const context = this.#processContext(pane);
      const identity = await resolveAgentIdentity(pane, adapters, context, {
        verifyTimeoutMs: this.#verifyTimeoutMs,
      });
      const cache = (value: string | null): [string, string | null] => {
        if (!hasExactOwner) {
          this.#paneIdentityCache.set(cacheKey, {
            value,
            expiresAt: Date.now() + PANE_IDENTITY_CACHE_MS,
          });
          if (this.#paneIdentityCache.size > MAX_PANE_IDENTITY_CACHE) {
            const now = Date.now();
            for (const [key, entry] of this.#paneIdentityCache) {
              if (entry.expiresAt <= now) this.#paneIdentityCache.delete(key);
              if (this.#paneIdentityCache.size <= MAX_PANE_IDENTITY_CACHE) break;
            }
          }
        }
        return [pane.paneId, value];
      };
      if (identity.kind === 'matched') return cache(identity.adapter.id);
      if (identity.kind === 'conflict') {
        this.#logger.warn('Agent pane identity conflict', {
          paneId: pane.paneId,
          candidateIds: identity.candidateIds,
        });
        return cache(null);
      }
      // Unknown means the verifier failed or timed out. Omitting the pane preserves the last confirmed
      // owner in consumers; only an explicit `none` is authoritative evidence that the Agent exited.
      return identity.kind === 'none' ? cache(null) : null;
    }));
    return Object.fromEntries(resolved.filter(
      (entry): entry is [string, string | null] => entry !== null,
    ));
  }

  async start(): Promise<void> {
    if (this.#closed) throw new Error('AgentRuntime is closed');
    if (this.#started) return;
    if (this.#startPromise) return this.#startPromise;
    const operation = this.#start();
    this.#startPromise = operation;
    try {
      await operation;
    } finally {
      if (this.#startPromise === operation) this.#startPromise = undefined;
    }
  }

  async #start(): Promise<void> {
    let unsubscribe: (() => void) | undefined;
    try {
      // Establish the only fallible shared prerequisite before adapters acquire resources. Connections
      // arriving inside this short starting window fail closed and can retry once #started is committed.
      await this.#transport.start();
      if (this.#closed) throw new Error('AgentRuntime is closed');
      unsubscribe = this.#panes.subscribe((snapshot, backend) => {
        this.#offerReconcile(snapshot, backend);
      });
      this.#unsubscribePanes = unsubscribe;
      // Establish Runtime-owned process runs before capability coordinators consume provider rows.
      // The subscription remains the retry path when this best-effort initial read is unavailable.
      try {
        const initial = await this.#panes.list();
        await this.#waitForReconcile(initial);
      } catch (error) {
        this.#logger.warn('Initial Agent pane reconciliation failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      for (const adapter of this.adapters) {
        if (this.#closed) throw new Error('AgentRuntime is closed');
        await this.#startAdapter(adapter);
      }
      if (this.#closed) throw new Error('AgentRuntime is closed');
      this.#started = true;
      if (this.#inboxRoster) this.#publishDiscovery(this.#inboxRoster);
      this.#scheduleMessagesPoll();
    } catch (error) {
      unsubscribe?.();
      if (this.#unsubscribePanes === unsubscribe) this.#unsubscribePanes = undefined;
      await this.#transport.close();
      if (!this.#closed) {
        const message = error instanceof Error ? error.message : String(error);
        for (const adapter of this.adapters) this.#report(adapter.id, {
          availability: 'unavailable', message,
        });
      }
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closePromise = this.#close();
    return this.#closePromise;
  }

  async #close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#scheduledTimer) clearTimeout(this.#scheduledTimer);
    await this.#scheduledPoll?.catch(() => {});
    await this.scheduledMessages?.close();
    this.#cancelPendingReconcile(new Error('AgentRuntime is closed'));
    await this.#startPromise?.catch(() => {});
    this.#unsubscribePanes?.();
    this.#unsubscribePanes = undefined;
    await this.#reconcileDrain?.catch(() => {});
    await this.#transport.close();
    await this.runs.shutdown();
    this.interactionLive?.close();
    await this.interaction?.shutdown();
    for (const lifecycle of [...this.#lifecycles.values()].reverse()) {
      lifecycle.abort.abort('runtime_shutdown');
      await this.#cleanupLifecycle(lifecycle);
    }
    await this.bridge.close();
  }

  async confirmExecutionStopped(ref: AgentRunRef, process: NonNullable<AgentRunLease['process']>): Promise<boolean> {
    const probe=this.#process.inspectProcessGenerationFresh;
    if(!ref.sessionId || !probe || !process.startedAt)return false;
    let verdict;
    try{verdict=await probe(process)}catch{return false;}
    if(verdict!=='exited' && verdict!=='replaced')return false;
    const retired=[ref];
    const lease=this.runs.currentForPane(ref.paneId);
    if(lease && lease.ref.agentId===ref.agentId && lease.process?.pid===process.pid
      && lease.process.startedAt===process.startedAt && lease.process.tty===process.tty){
      retired.push({...lease.ref});
      try{await this.#controllers.get(ref.agentId)?.revoke(lease,'process_exit')}catch{return false;}
    }
    if(this.activeRuns().some(run=>run.agentId===ref.agentId && run.sessionId===ref.sessionId))return false;
    for(const ended of retired)await this.interaction?.retireRevokedRun(ended);
    return !this.activeRuns().some(run=>run.agentId===ref.agentId && run.sessionId===ref.sessionId)
      && retired.every(ended=>!this.interaction?.hasPendingRun(ended));
  }

  /** Display invalidation only. Never enumerate panes or use this as authority to schedule/send. */
  scheduledScope(lease: AgentRunLease): ScheduledScope | undefined {
    const { paneId } = lease.ref;
    const roster = this.#inboxRoster;
    if (!roster || this.runs.resolve(lease.ref) !== lease || roster.unknown.has(paneId)
      || performance.now() - roster.at[backendOf(paneId)] >= INBOX_ROSTER_MAX_AGE_MS) return;
    const pane = roster.panes.find(candidate => candidate.paneId === paneId);
    if (pane?.sessionName && pane.availability !== 'unknown') return { paneId, tmuxSession: pane.sessionName };
    return undefined;
  }

  async scheduledTarget(ref: AgentRunRef): Promise<ScheduledTarget> {
    const lease = this.runs.resolve(ref);
    const pane = (await this.#panes.list()).find((item) => item.paneId === ref.paneId);
    if (!lease || !pane || !lease.ref.sessionId || !this.conversation) throw new ScheduledError('Agent session is unavailable', 'conflict');
    const tracked = this.#tracked.get(lease.ref.runId);
    if (!tracked || await this.#verifyTracked(tracked, pane) !== 'valid') throw new ScheduledError('Agent identity changed', 'conflict');
    const descriptor = await this.conversation.discover(lease.ref);
    if (!descriptor?.capabilities.sendable || descriptor.session.sessionId !== lease.ref.sessionId) throw new ScheduledError('Conversation sending is unavailable', 'conflict');
    return { agentId: ref.agentId, sessionId: lease.ref.sessionId, paneId: ref.paneId, tmuxSession: pane.sessionName };
  }

  async #rebindMovedSchedules(lease: AgentRunLease, candidates: readonly ScheduledTarget[]): Promise<void> {
    const ref = lease.ref;
    const block = rexScheduledBlock(ref.paneId);
    if (!block || !ref.sessionId || !this.scheduledMessages) return;
    const targets = candidates.filter(target => target.agentId === ref.agentId && target.sessionId === ref.sessionId);
    if (!targets.length) return;
    const matching = (await this.#panes.list()).filter(pane => rexScheduledBlock(pane.paneId) === block);
    const pane = matching[0];
    const tracked = this.#tracked.get(ref.runId);
    if (matching.length !== 1 || !pane || pane.paneId !== ref.paneId || !pane.agentIds?.includes(ref.agentId)
      || !tracked || await this.#verifyTracked(tracked, pane) !== 'valid'
      || this.runs.resolve(ref) !== lease || lease.ref.sessionId !== ref.sessionId) return;
    const destination = { agentId: ref.agentId, sessionId: ref.sessionId, paneId: ref.paneId, tmuxSession: pane.sessionName };
    for (const target of targets) this.scheduledMessages.rebindTarget(target, destination);
  }

  // Runtime owns discovery, reconciliation and Queue activity even with no browser subscriptions.
  #scheduleMessagesPoll(): void {
    if (this.#closed || !this.scheduledMessages) return;
    const operation = (async () => {
      try {
        const scheduled = this.scheduledMessages!;
        // Cleanup still runs on topology changes. A deleted schedule may have queued work left.
        if (!scheduled.paneIds().size && !this.conversation?.pendingScheduledSessions().length) {
          await this.conversationMaintenance?.();
          return;
        }
        const panes = await this.#panes.list();
        await this.#waitForReconcile(panes);
        const targets = scheduled.activeTargets();
        const panesById = new Map(panes.map(pane => [pane.paneId, pane]));
        const moves = scheduledRexMoves(panesById, scheduled.targets());
        const pending = this.conversation?.pendingScheduledSessions() ?? [];
        await Promise.allSettled(this.activeRuns().map(async (ref) => {
          const candidates = moves.get(ref.paneId)?.filter(target => target.agentId === ref.agentId) ?? [];
          const needsQueuePoll = targets.some(target => target.agentId === ref.agentId && target.paneId === ref.paneId)
            || pending.some(target => target.agentId === ref.agentId && target.sessionId === ref.sessionId);
          if (!needsQueuePoll && !candidates.length) return;
          const lease = this.runs.resolve(ref);
          if (!lease || !this.conversation) return;
          const descriptor = await lifecycleWithin(this.conversation.discover(lease.ref), 8_000, 'Conversation discovery');
          if (!descriptor) return;
          if (!lease.ref.sessionId) await this.#controllers.get(ref.agentId)?.associateSession(lease, descriptor.session.sessionId);
          if (lease.ref.sessionId === descriptor.session.sessionId) {
            if (candidates.length) await this.#rebindMovedSchedules(lease, candidates);
            if (needsQueuePoll) {
              await lifecycleWithin(this.conversation.readPage(lease.ref, { limit: 20 }), 8_000, 'Conversation reconciliation');
              await lifecycleWithin(this.conversation.queueSnapshot(lease), 8_000, 'Conversation queue activity');
            }
          }
        }));
        // A missing Rex address may be a move awaiting the original root or a temporary outage.
        // Wait to claim the occurrence until its location is verified; never deliver via the old address.
        await scheduled.tick(target => {
          if (!rexScheduledBlock(target.paneId)) return true;
          const pane = panesById.get(target.paneId);
          return !!pane && pane.availability !== 'unknown';
        });
        await this.conversationMaintenance?.();
      } catch (error) { this.#logger.warn('Scheduled message reconciliation unavailable', { error: error instanceof Error ? error.message : String(error) }); }
    })();
    this.#scheduledPoll = operation;
    void operation.finally(() => {
      if (this.#scheduledPoll === operation) this.#scheduledPoll = undefined;
      if (!this.#closed) { this.#scheduledTimer = setTimeout(() => this.#scheduleMessagesPoll(), 3_000); this.#scheduledTimer.unref?.(); }
    });
  }

  async #startAdapter(adapter: AgentAdapter): Promise<void> {
    const lifecycle = this.#lifecycles.get(adapter.id)!;
    try {
      if (adapter.activate) {
        const cleanup = await lifecycleWithin(
          Promise.resolve().then(() => adapter.activate!(
            this.#context(adapter, this.#adapterOptions[adapter.id] ?? {}),
          )),
          this.#activationTimeoutMs,
          `${adapter.id} activation`,
        );
        if (cleanup) lifecycle.cleanup.push(cleanup);
      }
    } catch (error) {
      lifecycle.abort.abort('adapter_start_failed');
      await this.runs.revokeAdapter(adapter.id);
      await this.#cleanupLifecycle(lifecycle);
      this.#report(adapter.id, {
        availability: 'unavailable',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const binding = this.#bindings.get(adapter.id);
    try {
      if (binding?.start) {
        const cleanup = await lifecycleWithin(
          Promise.resolve().then(() => binding.start!()),
          this.#activationTimeoutMs,
          `${adapter.id} capability start`,
        );
        if (cleanup) lifecycle.cleanup.push(cleanup);
      }
      if (binding) this.#startedBindings.add(adapter.id);
    } catch (error) {
      this.#report(adapter.id, {
        capability: binding?.inbox ? 'inbox' : 'binding',
        availability: 'unavailable',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    this.#report(adapter.id, { availability: 'ready', lastSuccessAt: Date.now() });
  }

  async #cleanupLifecycle(lifecycle: AdapterLifecycle): Promise<void> {
    for (const cleanup of lifecycle.cleanup.splice(0).reverse()) {
      try {
        await lifecycleWithin(Promise.resolve().then(cleanup), this.#activationTimeoutMs, 'Agent cleanup');
      } catch (error) {
        this.#logger.warn('Agent cleanup failed', {
          adapterId: lifecycle.adapter.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  #context(
    adapter: AgentAdapter,
    options: Readonly<Record<string, unknown>>,
  ): AgentRuntimeCapabilityContext {
    const lifecycle = this.#lifecycles.get(adapter.id)!;
    return Object.freeze({
      runs: this.runs,
      runControl: this.#controllers.get(adapter.id)!,
      panes: this.#panes,
      inboxPanes: () => {
        const roster = this.#inboxRoster;
        const cutoff = performance.now() - INBOX_ROSTER_MAX_AGE_MS;
        if (!roster || Math.max(roster.at.tmux, roster.at.rex) <= cutoff
          || roster.panes.some(pane => pane.availability !== 'unknown' && roster.at[backendOf(pane.paneId)] <= cutoff)) return undefined;
        return structuredClone(roster.panes);
      },
      process: this.#process,
      currentRunForPane: (paneId: string) => this.runs.currentForPane(paneId),
      pauseSessionDelivery: async (session: AgentSessionRef) => {
        if (!this.conversation) throw new ConversationContractError('Conversation service is unavailable');
        return await this.conversation.pauseSessionDelivery(session);
      },
      bridge: this.bridge.hostFor(adapter.id),
      resources: this.resources.forAdapter(adapter.id),
      logger: this.#logger,
      health: this.#healthReporter(adapter.id),
      options: Object.freeze({ ...options }),
      signal: lifecycle.abort.signal,
      inbox: this.inbox.projectorFor(adapter.id),
    });
  }

  #healthReporter(adapterId: string): AdapterHealthReporter {
    return Object.freeze({
      report: (update: Parameters<AdapterHealthReporter['report']>[0]) => (
        this.#report(adapterId, update)
      ),
    });
  }

  #report(
    adapterId: string,
    update: Omit<AgentRuntimeHealthEntry, 'adapterId'>,
  ): void {
    const key = `${adapterId}\0${update.capability ?? ''}`;
    this.#health.set(key, { adapterId, ...structuredClone(update) });
  }

  #offerReconcile(snapshot: readonly LivePane[], backend?: PaneBackend, waiter?: ReconcileWaiter): void {
    if (this.#closed) return;
    const pending = this.#pendingReconcile;
    const next = structuredClone(snapshot);
    if (pending) {
      pending.snapshot = mergeObservation(pending.snapshot, next, backend);
      if (pending.backend !== backend) pending.backend = undefined;
      if (waiter) pending.waiters.push(waiter);
    } else {
      this.#pendingReconcile = { snapshot: next, backend, waiters: waiter ? [waiter] : [] };
    }
    this.#ensureReconcileDrain();
  }

  #waitForReconcile(snapshot: readonly LivePane[]): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('AgentRuntime is closed'));
    return new Promise((resolve, reject) => this.#offerReconcile(snapshot, undefined, { resolve, reject }));
  }

  #ensureReconcileDrain(): void {
    if (this.#closed || this.#reconcileDrain || !this.#pendingReconcile) return;
    const drain = this.#drainReconciles();
    this.#reconcileDrain = drain;
    const finish = (): void => {
      if (this.#reconcileDrain === drain) this.#reconcileDrain = undefined;
      if (!this.#closed && this.#pendingReconcile) this.#ensureReconcileDrain();
    };
    void drain.then(finish, (error) => {
      try {
        this.#logger.warn('Agent pane reconciliation drain failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      } catch { /* diagnostics must not create an unhandled rejection */ }
      finish();
    });
  }

  async #drainReconciles(): Promise<void> {
    while (!this.#closed) {
      const pending = this.#pendingReconcile;
      if (!pending) return;
      this.#pendingReconcile = undefined;
      try {
        const { backend, snapshot } = pending;
        const observed = (id: string) => !backend || backendOf(id) === backend;
        const previous = this.#inboxRoster;
        const now = performance.now();
        const roster: DiscoveryRoster = {
          panes: mergeObservation(previous?.panes ?? [], snapshot, backend),
          at: { tmux: now, rex: now }, candidates: new Map(), unknown: new Set(),
        };
        if (backend && previous) {
          roster.at = { ...previous.at, [backend]: now };
          for (const [id, candidates] of previous.candidates) {
            roster.candidates.set(id, new Map([...candidates].filter(([pane]) => !observed(pane))));
          }
          for (const pane of previous.unknown) if (!observed(pane)) roster.unknown.add(pane);
        }
        await this.#reconcile(roster, observed);
        this.#inboxRoster = roster;
        if (this.#started && !this.#closed) this.#publishDiscovery(roster, backend === 'rex'
          ? [...(previous?.panes ?? []), ...roster.panes].filter(pane => observed(pane.paneId)) : undefined);
        pending.waiters.forEach((waiter) => waiter.resolve());
      } catch (error) {
        pending.waiters.forEach((waiter) => waiter.reject(error));
        try {
          this.#logger.warn('Agent pane reconciliation failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        } catch { /* diagnostics must not strand reconciliation waiters */ }
      }
    }
    this.#cancelPendingReconcile(new Error('AgentRuntime is closed'));
  }

  #cancelPendingReconcile(error: Error): void {
    const pending = this.#pendingReconcile;
    this.#pendingReconcile = undefined;
    pending?.waiters.forEach((waiter) => waiter.reject(error));
  }

  #trackedController(
    adapter: AgentAdapter,
    raw: ScopedAgentRunController,
  ): ScopedAgentRunController {
    return Object.freeze({
      attach: async (candidate: AgentAttachmentCandidate) => (
        this.#track(adapter, await raw.attach(candidate), candidate)
      ),
      associateSession: async (lease: AgentRunLease, sessionId: string) => {
        const ref = await raw.associateSession(lease, sessionId);
        const tracked = this.#tracked.get(ref.runId);
        if (tracked && tracked.lease === lease) tracked.candidate.sessionId = sessionId;
        await this.#sessionAssociated(lease);
        return ref;
      },
      replaceSession: async (lease: AgentRunLease, sessionId: string) => {
        const tracked = this.#tracked.get(lease.ref.runId);
        if (!tracked || tracked.adapter.id !== adapter.id || tracked.lease !== lease) {
          throw new Error('Agent run lease is not tracked by Runtime');
        }
        const candidate = { ...cloneCandidate(tracked.candidate), sessionId };
        return this.#track(adapter, await raw.replaceSession(lease, sessionId), candidate);
      },
      replace: async (
        current: AgentRunLease,
        candidate: AgentAttachmentCandidate,
        reason: RunRevokeReason,
      ) => (
        this.#track(adapter, await raw.replace(current, candidate, reason), candidate)
      ),
      revoke: (lease: AgentRunLease, reason: RunRevokeReason) => raw.revoke(lease, reason),
    });
  }

  async #track(
    adapter: AgentAdapter,
    lease: AgentRunLease,
    candidate: AgentAttachmentCandidate,
  ): Promise<AgentRunLease> {
    const tracked: TrackedRun = { adapter, lease, candidate: cloneCandidate(candidate) };
    this.#tracked.set(lease.ref.runId, tracked);
    const remove = (): void => {
      if (this.#tracked.get(lease.ref.runId) === tracked) this.#tracked.delete(lease.ref.runId);
    };
    if (lease.signal.aborted) remove(); else lease.signal.addEventListener('abort', remove, { once: true });
    await this.#sessionAssociated(lease);
    return lease;
  }

  async #sessionAssociated(lease: AgentRunLease, retries = 2): Promise<void> {
    if (!this.#onSessionAssociated || !lease.ref.sessionId || !this.runs.isLive(lease)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#onSessionAssociated(lease, controller.signal),
        new Promise<never>((_, reject) => { timer = setTimeout(() => {
          controller.abort(); reject(new Error('Session association persistence timed out'));
        }, 2_000); }),
      ]);
    } catch {
      const tracked = this.#tracked.get(lease.ref.runId);
      if (tracked?.lease === lease && retries > 0) tracked.associationRetries = retries;
      try { this.#logger.warn('Agent session recovery metadata could not be saved'); } catch { /* isolate diagnostics */ }
    } finally { clearTimeout(timer); controller.abort(); }
  }

  async #authorize(
    adapterId: string,
    candidate: AgentAttachmentCandidate,
    generation?: { id: string; replace: true },
  ): Promise<AgentRunLease> {
    if (!this.#started || this.#closed) throw new Error('AgentRuntime is unavailable');
    const previous = this.#authorizationQueues.get(candidate.paneId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.catch(() => {}).then(() => current);
    this.#authorizationQueues.set(candidate.paneId, queued);
    await previous.catch(() => {});
    try {
      return await this.#authorizeGeneration(adapterId, candidate, generation);
    } finally {
      release();
      if (this.#authorizationQueues.get(candidate.paneId) === queued) {
        this.#authorizationQueues.delete(candidate.paneId);
      }
    }
  }

  async #authorizeGeneration(
    adapterId: string,
    candidate: AgentAttachmentCandidate,
    generation?: { id: string; replace: true },
  ): Promise<AgentRunLease> {
    const controller = this.runControlFor(adapterId);
    const current = this.runs.currentForPane(candidate.paneId);
    if (!generation || !current || current.ref.agentId !== adapterId) {
      const lease = await controller.attach(candidate);
      if (generation) this.#tracked.get(lease.ref.runId)!.bridgeGenerationId = generation.id;
      return lease;
    }
    const tracked = this.#tracked.get(current.ref.runId);
    if (tracked?.bridgeGenerationId === generation.id) {
      return controller.attach(candidate);
    }
    const lease = await controller.replace(current, candidate, 'session_replaced');
    this.#tracked.get(lease.ref.runId)!.bridgeGenerationId = generation.id;
    return lease;
  }

  async #bridgeConnected(lease: AgentRunLease, connection: LocalAgentBridgeConnection): Promise<void> {
    const binding = this.#bindings.get(lease.ref.agentId);
    if (!binding?.onBridgeConnected || !this.#startedBindings.has(lease.ref.agentId)) return;
    try {
      await binding.onBridgeConnected(lease, connection);
      this.#report(lease.ref.agentId, {
        capability: 'bridge', availability: 'ready', lastSuccessAt: Date.now(),
      });
    } catch (error) {
      this.#report(lease.ref.agentId, {
        capability: 'bridge', availability: 'degraded',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async #verifyAttachment(
    adapter: AgentAdapter,
    candidate: AgentAttachmentCandidate,
  ): Promise<boolean> {
    let panes: readonly LivePane[];
    try { panes = await this.#panes.list(); } catch { return false; }
    const pane = panes.find((value) => value.paneId === candidate.paneId);
    if (!pane || pane.availability === 'unknown' || pane.agentIds?.includes(adapter.id) === false) return false;
    if (await this.#anchorStillOwnsPane(candidate, pane)) return true;
    return (await this.#verifyAgainst(adapter, candidate, pane)) === 'valid';
  }

  // The hook that produced this candidate already named the process that owns the pane (pid, start time and
  // tty). While that exact generation is alive on the pane's own tty the pane cannot have changed under it, and
  // re-deriving the identity by scanning the pane's foreground group is both slower and flakier: while the
  // Agent runs a tool, the group's foreground owner is that tool, so the scan intermittently finds no Agent and
  // the attachment is refused — which is what makes an Agent's row blink in and out of the roster, each
  // refusal revoking the run and the next attempt creating a new one. Anything else — the pid gone, a
  // different start time, a tty we cannot tie to this pane, no probe on this host, a probe that threw — falls
  // through to the full verification, so this only ever skips work.
  async #anchorStillOwnsPane(candidate: AgentAttachmentCandidate, pane: LivePane): Promise<boolean> {
    const anchor = candidate.process;
    const inspectProcess = this.#process.inspectProcess;
    if (!inspectProcess || !anchor || anchor.startedAt === undefined) return false;
    try {
      const alive = await inspectProcess(anchor.pid);
      if (alive === null || alive.startedAt !== anchor.startedAt) return false;
      // A recycled pid on another pane is not this attachment.
      const tty = alive.tty ?? anchor.tty;
      return !!tty && !!pane.tty && tty === pane.tty;
    } catch { return false; }
  }

  // Steady-state recheck for a lease that already exists. The lease carries the process generation it was
  // attached to — pid AND start time — and while that exact generation is alive the pane cannot have changed
  // under it, so the full identity probe (a `ps -t` plus the lsof that resolves an executable, ~100ms for a
  // Node pane) would only re-derive what the anchor already proves. Confirm the anchor with the one cheap
  // probe instead. Anything else — the pid gone, a different start time, no probe on this host, a probe that
  // threw — falls through to the full verification, so this can only ever skip work, never revoke on doubt.
  async #verifyTracked(
    tracked: TrackedRun,
    pane: LivePane,
  ): Promise<'valid' | 'invalid' | 'unknown'> {
    if (pane.availability === 'unknown') return 'unknown';
    if (pane.agentIds?.includes(tracked.adapter.id) === false) return 'invalid';
    const anchor = tracked.candidate.process;
    const inspectProcess = this.#process.inspectProcess;
    if (inspectProcess) {
      try {
        const alive = await inspectProcess(anchor.pid);
        // Alive with the start time we anchored on — or alive with no start time to compare, which the hook
        // sometimes cannot read: a live anchor is not doubt. Falling through to the full verification would
        // scan the pane's foreground group, find the TOOL the Agent is running rather than the Agent, and
        // revoke a run that is plainly still there.
        if (alive !== null && (anchor.startedAt === undefined || alive.startedAt === anchor.startedAt)) {
          if (pane.sessionId === undefined) return 'valid';
          const tty = alive.tty ?? anchor.tty;
          if (anchor.startedAt !== undefined && tty && tty === pane.tty) return 'valid';
        }
      } catch { /* fall through to the full verification */ }
    }
    return this.#verifyAgainst(tracked.adapter, tracked.candidate, pane);
  }

  async #verifyAgainst(
    adapter: AgentAdapter,
    candidate: AgentAttachmentCandidate,
    pane: LivePane,
  ): Promise<'valid' | 'invalid' | 'unknown'> {
    const context = this.#processContext(pane);
    try {
      return await lifecycleWithin((async (): Promise<'valid' | 'invalid' | 'unknown'> => {
        const adapters = this.adapters.filter(candidate => pane.agentIds?.includes(candidate.id) ?? true);
        const identity = await resolveAgentIdentity(pane, adapters, context, {
          verifyTimeoutMs: this.#verifyTimeoutMs,
        });
        if (identity.kind === 'unknown') return 'unknown';
        if (identity.kind !== 'matched' || identity.adapter.id !== adapter.id) return 'invalid';
        // An adapter that names its own process anchors the lease on it. The foreground leaf is only the
        // default, for the Agents that are themselves the pane's foreground process.
        const foreground = identity.process ?? await context.inspectForeground(pane);
        if (foreground === null) return 'unknown';
        // A partial best-effort probe cannot prove that the process generation changed. Preserve the
        // complete lease and retry only when every field that is present still agrees.
        return compareProcess(candidate, pane, foreground);
      })(), this.#verifyTimeoutMs, 'Agent process verification');
    } catch { return 'unknown'; }
  }

  #publishDiscovery(roster: DiscoveryRoster, updated?: readonly LivePane[]): void {
    for (const id of this.#startedBindings) {
      const binding = this.#bindings.get(id);
      if (!binding?.onDiscovery || (updated && !updated.some(pane => pane.agentIds?.includes(id) ?? true))) continue;
      try {
        binding.onDiscovery({
          panes: structuredClone(roster.panes.filter(pane => pane.agentIds?.includes(id) ?? true)),
          candidates: structuredClone(roster.candidates.get(id) ?? new Map()),
          unknown: new Set(roster.unknown),
        });
      } catch (error) {
        this.#logger.warn('Agent discovery listener failed', { adapterId: id, error: String(error) });
      }
    }
  }

  async #reconcile(roster: DiscoveryRoster, observed: (paneId: string) => boolean): Promise<void> {
    const snapshot = roster.panes.filter(pane => observed(pane.paneId));
    const remember = (adapterId: string, paneId: string, process: ForegroundProcessIdentity): void => {
      if (!this.#bindings.get(adapterId)?.onDiscovery) return;
      let candidates = roster.candidates.get(adapterId);
      if (!candidates) roster.candidates.set(adapterId, candidates = new Map());
      candidates.set(paneId, process);
    };
    const panes = new Map(snapshot.map((pane) => [pane.paneId, pane]));
    // Pane presence, independent of Agent/process or session name, owns scheduled-data lifetime.
    const scheduledPaneIds = new Set([...(this.scheduledMessages?.paneIds() ?? [])].filter(observed));
    if ([...scheduledPaneIds].some((id) => !panes.has(id))) {
      try {
        // Queued subscription/command snapshots may be old. Re-read only when deletion is possible,
        // and do not include newly scheduled panes that appeared while this read was in flight.
        const fresh = await this.#panes.list();
        const present = new Set(fresh.map((pane) => pane.paneId));
        const verifyMissing = this.#panes.isPaneMissing?.bind(this.#panes);
        if (verifyMissing) {
          await Promise.all([...scheduledPaneIds].filter(paneId => !present.has(paneId)).map(async paneId => {
            if (!await verifyMissing(paneId)) present.add(paneId);
          }));
        }
        this.scheduledMessages?.reconcilePanes(present, scheduledPaneIds);
      } catch (error) {
        this.#logger.warn('Scheduled pane cleanup unavailable', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const tracked of [...this.#tracked.values()]) {
      if (this.#closed) return;
      if (tracked.lease.signal.aborted || this.runs.resolve(tracked.lease.ref) !== tracked.lease) continue;
      if (!observed(tracked.lease.ref.paneId)) continue;
      const pane = panes.get(tracked.lease.ref.paneId);
      const verdict = pane ? await this.#verifyTracked(tracked, pane) : 'invalid';
      if (verdict === 'unknown') roster.unknown.add(tracked.lease.ref.paneId);
      if (verdict === 'valid' && tracked.candidate.process.startedAt !== undefined) {
        remember(tracked.adapter.id, tracked.lease.ref.paneId, tracked.candidate.process);
      }
      // Consume the retry before launching it. Other panes never wait for a metadata write.
      if (verdict === 'valid' && tracked.associationRetries && !this.#closed) {
        const remaining = tracked.associationRetries - 1;
        delete tracked.associationRetries;
        void this.#sessionAssociated(tracked.lease, remaining);
      }
      if (verdict === 'invalid' && this.runs.resolve(tracked.lease.ref) === tracked.lease) {
        await this.runs.revokePane(tracked.lease.ref.paneId, pane ? 'process_exit' : 'pane_detached');
      }
    }
    const activeAdapters = this.adapters.filter((adapter) => (
      !this.#lifecycles.get(adapter.id)?.abort.signal.aborted
    ));
    for (const pane of panes.values()) {
      if (pane.availability === 'unknown') roster.unknown.add(pane.paneId);
      if (this.#closed || pane.availability === 'unknown' || this.runs.currentForPane(pane.paneId)) continue;
      const context = this.#processContext(pane);
      const adapters = activeAdapters.filter(adapter => pane.agentIds?.includes(adapter.id) ?? true);
      const identity = await resolveAgentIdentity(pane, adapters, context, {
        verifyTimeoutMs: this.#verifyTimeoutMs,
      });
      if (identity.kind === 'unknown') roster.unknown.add(pane.paneId);
      if (identity.kind !== 'matched') continue;
      if (!identity.adapter.process.runtimeAttach && !this.#bindings.get(identity.adapter.id)?.onDiscovery) continue;
      let foreground: ForegroundProcessIdentity | null;
      try {
        // Exact command matches skip Adapter verification, so bound this probe at its own use site.
        // A timed-out result must not attach later or block other panes and subsequent snapshots.
        // A verifier-named process was already resolved inside the verification budget.
        foreground = identity.process ?? await lifecycleWithin(
          context.inspectForeground(pane), this.#verifyTimeoutMs, 'Agent process discovery',
        );
      } catch { roster.unknown.add(pane.paneId); continue; }
      // A PID without its start time is not a process generation. Do not publish a lease that
      // destructive capabilities must permanently reject; the next pane poll retries the probe.
      if (!foreground || foreground.startedAt === undefined || !(foreground.tty ?? pane.tty)) {
        roster.unknown.add(pane.paneId);
        continue;
      }
      remember(identity.adapter.id, pane.paneId, foreground);
      if (!identity.adapter.process.runtimeAttach) continue;
      try {
        await this.#controllers.get(identity.adapter.id)!.attach(
          processAttachmentCandidate(identity.adapter, pane, foreground),
        );
      } catch (error) {
        this.#logger.warn('Agent process attachment failed', {
          adapterId: identity.adapter.id,
          paneId: pane.paneId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}
