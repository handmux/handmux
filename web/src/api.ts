import { isTerminalLauncher } from '../../server/src/terminalLauncher.js';
import { startupFields, type Startup } from './agentHistory.js';
import type { NormalizedPaneLayout } from './paneLayout.js';
import { isPaneGridRestore, isSplitRatio } from '../../server/src/terminalBackendProtocol.js';
import type { PaneGridResize, PaneGridRestore, PaneSplitRatio, PaneSplitRatios, PaneSplitSizeOwner, TmuxDraftTarget } from '../../server/src/terminalBackendProtocol.js';
import type { TerminalBackend, TerminalSessionIdentity } from './terminalSessions.js';
import { isRexSessionBinding, isRexWindowAddress } from './terminalSessions.js';
import { getBrowserDeviceId } from './storage.js';
import { authenticationHeaders, authenticationError } from './authSession.js';
import { mimeFromName } from './mime.js';
import { t } from './i18n';
import { ApiError, SpeechNotRecognizedError } from './apiErrors.js';
import { requestJson as req } from './apiRequest.js';
import { observeServerVersion, SERVER_VERSION_HEADER } from './serverVersion.js';
import { parseAsrSession } from './voice/providerRegistry.js';
import type {
  AsrSignResponse,
  AsrSessionResponse,
  JsonRequestOptions,
  TerminalHistoryResponse,
} from './apiRequest.js';
import type { VoiceFillerFilterLevel } from './storage.js';
import {
  parseWorkspaceCheckpoints,
  parseWorkspaceProtectionStatus,
  parseWorkspaceRecoveryPlan,
  parseWorkspaceRestoreOperation,
  parseWorkspaceRestoreStart,
} from './workspaceRecovery.js';
import type { WorkspaceRecoveryPlan, WorkspaceRestoreOperation } from './workspaceRecovery.js';
import type {
  WorkspaceCheckpoint,
  WorkspaceProtectionStatus,
  WorkspaceRestoreRequest,
  WorkspaceRestoreStart,
} from '../../server/src/workspaceProtocol.js';
import type {
  AgentCatalogDescriptor,
  AgentDiscoverySnapshot,
  AgentHealthEntry,
  AgentRunRef,
} from './agentCatalog.js';

export { ApiError, UnauthorizedError } from './apiErrors.js';

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

const AGENT_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

function parseAgentCatalogDescriptor(value: unknown): AgentCatalogDescriptor | null {
  const descriptor = recordOf(value);
  const capabilities = recordOf(descriptor?.capabilities);
  const capabilityMetadata = descriptor?.capabilityMetadata === undefined
    ? undefined : recordOf(descriptor.capabilityMetadata);
  const conversationMetadata = capabilityMetadata?.conversation === undefined
    ? undefined : recordOf(capabilityMetadata.conversation);
  if (!descriptor || typeof descriptor.id !== 'string' || !AGENT_ID_RE.test(descriptor.id)
    || typeof descriptor.label !== 'string' || !descriptor.label.trim()
    || descriptor.label.length > 128
    || (descriptor.iconId !== undefined
      && (typeof descriptor.iconId !== 'string' || !AGENT_ID_RE.test(descriptor.iconId)))
    || !capabilities
    || typeof capabilities.inbox !== 'boolean'
    || typeof capabilities.conversation !== 'boolean'
    || (capabilities.conversationActivation !== undefined
      && typeof capabilities.conversationActivation !== 'boolean')
    || (capabilities.conversationRestart !== undefined
      && typeof capabilities.conversationRestart !== 'boolean')
    || (capabilities.conversationGoal !== undefined
      && typeof capabilities.conversationGoal !== 'boolean')
    || (capabilities.conversationPlan !== undefined
      && typeof capabilities.conversationPlan !== 'boolean')
    || (capabilities.conversationContext !== undefined
      && typeof capabilities.conversationContext !== 'boolean')
    || (capabilities.conversationPermission !== undefined
      && typeof capabilities.conversationPermission !== 'boolean')
    || (capabilities.conversationCommands !== undefined
      && typeof capabilities.conversationCommands !== 'boolean')
    || typeof capabilities.interaction !== 'boolean'
    || (capabilities.sessionHistory !== undefined && typeof capabilities.sessionHistory !== 'boolean')
    || (capabilities.cliLaunch !== undefined && typeof capabilities.cliLaunch !== 'boolean')
    || (capabilities.sessionControl !== undefined
      && typeof capabilities.sessionControl !== 'boolean')
    || typeof capabilities.subscriptionUsage !== 'boolean') return null;
  if ((descriptor.capabilityMetadata !== undefined && !capabilityMetadata)
    || (capabilityMetadata?.conversation !== undefined
      && (!conversationMetadata || typeof conversationMetadata.experimental !== 'boolean'))) return null;
  const conversationExperimental = conversationMetadata?.experimental as boolean | undefined;
  const terminalLaunch = isTerminalLauncher(capabilityMetadata?.terminalLaunch)
    ? capabilityMetadata.terminalLaunch : undefined;
  return {
    id: descriptor.id,
    label: descriptor.label,
    ...(descriptor.iconId === undefined ? {} : { iconId: descriptor.iconId }),
    capabilities: {
      inbox: capabilities.inbox,
      conversation: capabilities.conversation,
      ...(capabilities.conversationActivation === undefined ? {} : {
        conversationActivation: capabilities.conversationActivation,
      }),
      ...(capabilities.conversationRestart === undefined ? {} : {
        conversationRestart: capabilities.conversationRestart,
      }),
      ...(capabilities.conversationGoal === undefined ? {} : {
        conversationGoal: capabilities.conversationGoal,
      }),
      ...(capabilities.conversationPlan === undefined ? {} : {
        conversationPlan: capabilities.conversationPlan,
      }),
      ...(capabilities.conversationContext === undefined ? {} : {
        conversationContext: capabilities.conversationContext,
      }),
      ...(capabilities.conversationPermission === undefined ? {} : {
        conversationPermission: capabilities.conversationPermission,
      }),
      ...(capabilities.conversationCommands === undefined ? {} : {
        conversationCommands: capabilities.conversationCommands,
      }),
      interaction: capabilities.interaction,
      ...(capabilities.sessionHistory === undefined ? {} : { sessionHistory: capabilities.sessionHistory }),
      ...(capabilities.cliLaunch === undefined ? {} : { cliLaunch: capabilities.cliLaunch }),
      ...(capabilities.sessionControl === undefined ? {} : {
        sessionControl: capabilities.sessionControl,
      }),
      subscriptionUsage: capabilities.subscriptionUsage,
    },
    ...(conversationExperimental === undefined && !terminalLaunch ? {} : { capabilityMetadata: {
      ...(terminalLaunch ? { terminalLaunch } : {}),
      ...(conversationExperimental === undefined ? {} : { conversation: { experimental: conversationExperimental } }),
    } }),
  };
}

function parseAgentRunRef(value: unknown): AgentRunRef | null {
  const run = recordOf(value);
  if (!run || typeof run.agentId !== 'string' || !AGENT_ID_RE.test(run.agentId)
    || typeof run.paneId !== 'string' || !run.paneId || run.paneId.length > 256
    || typeof run.runId !== 'string' || !run.runId || run.runId.length > 256
    || (run.sessionId !== undefined
      && (typeof run.sessionId !== 'string' || !run.sessionId || run.sessionId.length > 1024))) return null;
  return {
    agentId: run.agentId,
    paneId: run.paneId,
    runId: run.runId,
    ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId as string }),
  };
}

const AGENT_AVAILABILITIES = new Set(['starting', 'ready', 'degraded', 'unavailable']);

function parseAgentHealth(value: unknown, knownAgents: ReadonlySet<string>): AgentHealthEntry | null {
  const health = recordOf(value);
  if (!health || typeof health.adapterId !== 'string' || !knownAgents.has(health.adapterId)
    || typeof health.availability !== 'string' || !AGENT_AVAILABILITIES.has(health.availability)
    || (health.capability !== undefined
      && (typeof health.capability !== 'string' || !health.capability || health.capability.length > 64))
    || (health.message !== undefined
      && (typeof health.message !== 'string' || health.message.length > 1_024))
    || (health.lastSuccessAt !== undefined
      && (typeof health.lastSuccessAt !== 'number' || !Number.isFinite(health.lastSuccessAt)))) return null;
  return {
    adapterId: health.adapterId,
    availability: health.availability as AgentHealthEntry['availability'],
    ...(health.capability === undefined ? {} : { capability: health.capability as string }),
    ...(health.message === undefined ? {} : { message: health.message as string }),
    ...(health.lastSuccessAt === undefined ? {} : { lastSuccessAt: health.lastSuccessAt as number }),
  };
}

export async function getAgentDiscovery(signal?: AbortSignal): Promise<AgentDiscoverySnapshot> {
  const response = recordOf(await req('/api/agents/capabilities', { timeoutMs: 4_000, ...(signal ? { signal } : {}) }));
  if (!response || !Array.isArray(response.adapters)) return { descriptors: [], runs: [], health: [] };
  const candidates = response.adapters
    .map(parseAgentCatalogDescriptor)
    .filter((descriptor): descriptor is AgentCatalogDescriptor => descriptor !== null);
  const counts = new Map<string, number>();
  for (const descriptor of candidates) counts.set(descriptor.id, (counts.get(descriptor.id) ?? 0) + 1);
  const descriptors = candidates.filter((descriptor) => counts.get(descriptor.id) === 1);
  const knownAgents = new Set(descriptors.map((descriptor) => descriptor.id));
  const runCandidates = Array.isArray(response.runs)
    ? response.runs.map(parseAgentRunRef)
      .filter((run): run is AgentRunRef => run !== null && knownAgents.has(run.agentId))
    : [];
  const paneCounts = new Map<string, number>();
  for (const run of runCandidates) paneCounts.set(run.paneId, (paneCounts.get(run.paneId) ?? 0) + 1);
  return {
    descriptors,
    // A pane is a control boundary. Conflicting attachments must never be guessed from array order.
    runs: runCandidates.filter((run) => paneCounts.get(run.paneId) === 1),
    health: Array.isArray(response.health)
      ? response.health.map((entry) => parseAgentHealth(entry, knownAgents))
        .filter((entry): entry is AgentHealthEntry => entry !== null)
      : [],
  };
}

export async function getAgentCatalog(): Promise<AgentCatalogDescriptor[]> {
  return (await getAgentDiscovery()).descriptors;
}

export interface AgentTerminalReadReceipt {
  markedIds: string[];
  readAt?: number;
}

export async function markAgentTerminalNotificationsRead(
  notificationIds: readonly string[],
): Promise<AgentTerminalReadReceipt> {
  if (!notificationIds.length || notificationIds.length > 256
    || notificationIds.some((id) => typeof id !== 'string' || !id || id.length > 256)) {
    throw new TypeError('Invalid terminal notification ids');
  }
  const response = recordOf(await req('/api/agents/inbox/notifications/read', {
    method: 'POST', body: JSON.stringify({ notificationIds: [...notificationIds] }), timeoutMs: 4_000,
  }));
  const markedIds = Array.isArray(response?.markedIds)
    ? response.markedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const readAt = finiteOrUndefined(response?.readAt);
  return { markedIds, ...(readAt === undefined ? {} : { readAt }) };
}

export interface TmuxSession extends TerminalSessionIdentity {
  epoch?: string;
  logicalId?: string | null;
  projectOwned?: boolean;
  id: string;
}

export interface TmuxWindow {
  id: string;
  name: string;
  autoName?: string;
  panes: number;
  active?: boolean;
  width?: number;
  height?: number;
  activePaneId?: string;
  paneList?: TmuxPane[];
}

export interface TmuxPane {
  id: string;
  paneType?: string;
  renderable?: boolean;
  layout?: NormalizedPaneLayout;
  splitRatios?: PaneSplitRatios;
  splitSizeOwner?: PaneSplitSizeOwner;
  name?: string;
  agentIdentityPending?: boolean;
  index?: number;
  active?: boolean;
  command?: string | null;
  agent?: string | null;
  left?: number | null;
  top?: number | null;
  width?: number | null;
  height?: number | null;
}

const finiteOrUndefined = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) ? value : undefined
);

function parseSessions(value: unknown): TmuxSession[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate): TmuxSession[] => {
    const session = recordOf(candidate);
    if (typeof session?.id !== 'string' || typeof session.name !== 'string') return [];
    if (session.backend === undefined) return [
      { id: session.id, name: session.name, ...(session.projectOwned === true ? { projectOwned: true } : {}),
        ...(typeof session.epoch === 'string' ? { epoch: session.epoch } : {}),
        ...(session.logicalId !== undefined ? { logicalId: typeof session.logicalId === 'string' ? session.logicalId : null } : {}) },
    ];
    const capabilities = recordOf(session.capabilities);
    if (session.backend !== 'rex' || typeof session.binding !== 'string' || !isRexSessionBinding(session.binding)
      || typeof capabilities?.snapshot !== 'boolean' || typeof capabilities.live !== 'boolean'
      || typeof capabilities.input !== 'boolean' || typeof capabilities.cwd !== 'boolean'
      || typeof capabilities.manage !== 'boolean') return [];
    return [{
      id: session.id, name: session.binding, displayName: session.name, backend: 'rex',
      capabilities: { snapshot: capabilities.snapshot, live: capabilities.live, input: capabilities.input,
        cwd: capabilities.cwd, manage: capabilities.manage },
    }];
  });
}

function parseWindows(value: unknown): TmuxWindow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate): TmuxWindow[] => {
    const win = recordOf(candidate);
    if (!win || typeof win.id !== 'string') return [];
    const width = finiteOrUndefined(win.width);
    const height = finiteOrUndefined(win.height);
    const paneList = Array.isArray(win.paneList) ? parsePanes(win.paneList) : undefined;
    return [{
      id: win.id,
      name: typeof win.name === 'string' ? win.name : isRexWindowAddress(win.id) ? '' : win.id,
      ...(typeof win.autoName === 'string' ? { autoName: win.autoName } : {}),
      panes: finiteOrUndefined(win.panes) ?? 0,
      ...(typeof win.active === 'boolean' ? { active: win.active } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(typeof win.activePaneId === 'string' ? { activePaneId: win.activePaneId } : {}),
      ...(paneList ? { paneList } : {}),
    }];
  });
}

function parseNormalizedPaneLayout(value: unknown): NormalizedPaneLayout | undefined {
  const rect = recordOf(value);
  const x = finiteOrUndefined(rect?.x);
  const y = finiteOrUndefined(rect?.y);
  const width = finiteOrUndefined(rect?.width);
  const height = finiteOrUndefined(rect?.height);
  const layer = finiteOrUndefined(rect?.layer);
  if (x === undefined || y === undefined || width === undefined || width <= 0 || height === undefined
    || height <= 0 || layer === undefined || !Number.isSafeInteger(layer) || layer < 0) return undefined;
  return { x, y, width, height, layer };
}

function parsePaneSplitRatio(value: unknown): PaneSplitRatio | undefined {
  const split = recordOf(value);
  return typeof split?.id === 'string' && split.id && isSplitRatio(split.ratio) && isSplitRatio(split.beforeRatio)
    ? { id: split.id, ratio: split.ratio, beforeRatio: split.beforeRatio } : undefined;
}

function parsePaneSplitSizeOwner(value: unknown): PaneSplitSizeOwner | undefined {
  const owner = recordOf(value);
  if (!Array.isArray(owner?.dividerIds)) return undefined;
  const dividerIds = owner.dividerIds.filter((id): id is string => typeof id === 'string' && !!id);
  const label = typeof owner.label === 'string' ? owner.label.trim() : '';
  return dividerIds.length ? { dividerIds, ...(label ? { label } : {}) } : undefined;
}

function parsePanes(value: unknown): TmuxPane[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate): TmuxPane[] => {
    const pane = recordOf(candidate);
    if (!pane || typeof pane.id !== 'string') return [];
    const left = finiteOrUndefined(pane.left);
    const top = finiteOrUndefined(pane.top);
    const width = finiteOrUndefined(pane.width);
    const height = finiteOrUndefined(pane.height);
    const index = finiteOrUndefined(pane.index);
    const layout = parseNormalizedPaneLayout(pane.layout);
    const splitRatios = recordOf(pane.splitRatios);
    const widthSplit = parsePaneSplitRatio(splitRatios?.width);
    const heightSplit = parsePaneSplitRatio(splitRatios?.height);
    const splitSizeOwner = parsePaneSplitSizeOwner(pane.splitSizeOwner);
    return [{
      id: pane.id,
      ...(typeof pane.name === 'string' ? { name: pane.name } : {}),
      ...(typeof pane.paneType === 'string' ? { paneType: pane.paneType } : {}),
      ...(typeof pane.renderable === 'boolean' ? { renderable: pane.renderable } : {}),
      ...(layout ? { layout } : {}),
      ...(splitSizeOwner ? { splitSizeOwner } : {}),
      ...(widthSplit || heightSplit ? { splitRatios: {
        ...(widthSplit ? { width: widthSplit } : {}),
        ...(heightSplit ? { height: heightSplit } : {}),
      } } : {}),
      ...(index !== undefined && Number.isInteger(index) && index >= 0 ? { index } : {}),
      ...(typeof pane.active === 'boolean' ? { active: pane.active } : {}),
      ...(typeof pane.command === 'string' || pane.command === null ? { command: pane.command } : {}),
      ...(typeof pane.agent === 'string' || pane.agent === null ? { agent: pane.agent } : {}),
      ...(pane.agentIdentityPending === true ? { agentIdentityPending: true } : {}),
      ...(left !== undefined ? { left } : {}),
      ...(top !== undefined ? { top } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    }];
  });
}

export const getSessions = async (): Promise<TmuxSession[]> => parseSessions(await req('/api/sessions'));
export interface TmuxSessionTopology { session: TmuxSession; windows: TmuxWindow[] }
export const getSessionTopology = async (sessionIds?: readonly string[], options?: { fresh?: boolean }): Promise<TmuxSessionTopology[]> => {
  const query = sessionIds === undefined
    ? ''
    : sessionIds.length
      ? `?${sessionIds.map((id) => `session=${encodeURIComponent(id)}`).join('&')}`
      : '?sessionsOnly=1';
  const fresh = options?.fresh ? `${query ? '&' : '?'}fresh=1` : '';
  const value = await req(`/api/sessions/topology${query}${fresh}`);
  // A fresh roster can authorize dropping a local binding. A malformed response
  // must never count as proof that a session disappeared.
  if (!Array.isArray(value)) {
    if (options?.fresh) throw new Error('Invalid session topology');
    return [];
  }
  return value.flatMap((row): TmuxSessionTopology[] => {
    const item = recordOf(row);
    const session = parseSessions([item?.session])[0];
    if (!session || !Array.isArray(item?.windows)) {
      if (options?.fresh) throw new Error('Incomplete session topology');
      return [];
    }
    return [{ session, windows: parseWindows(item.windows) }];
  });
};
export const getUsage = (): Promise<unknown> => req('/api/usage');
export const getAgentUsage = (refresh = false, targetAgentId?: string): Promise<unknown> => req(
  `/api/agents/usage${refresh ? `?refresh=true${targetAgentId ? `&target=${encodeURIComponent(targetAgentId)}` : ''}` : ''}`,
  refresh ? { timeoutMs: 30_000 } : {},
);
export const getApiAccounts = (): Promise<unknown> => req('/api/api-accounts');
export const createApiAccount = (body: unknown, signal?: AbortSignal): Promise<unknown> => req('/api/api-accounts', {
  method: 'POST', body: JSON.stringify(body), timeoutMs: 15_000, ...(signal ? { signal } : {}),
});
export const patchApiAccount = (id: string, body: unknown, signal?: AbortSignal): Promise<unknown> => req(
  `/api/api-accounts/${encodeURIComponent(id)}`,
  { method: 'PATCH', body: JSON.stringify(body), timeoutMs: 15_000, ...(signal ? { signal } : {}) },
);
export const deleteApiAccount = (id: string): Promise<unknown> => req(
  `/api/api-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' },
);
export const queryApiAccount = (id: string): Promise<unknown> => req(
  `/api/api-accounts/${encodeURIComponent(id)}/query`, { method: 'POST', timeoutMs: 15_000 },
);
export const getWindows = async (session: string, options?: { fresh: boolean }): Promise<TmuxWindow[]> => (
  parseWindows(await req(`/api/windows?session=${encodeURIComponent(session)}${options?.fresh ? '&fresh=1' : ''}`))
);
export const getWindowsForSessions = async (sessions: string[]): Promise<Record<string, TmuxWindow[]>> => {
  if (!sessions.length) return {};
  const query = sessions.map((session) => `session=${encodeURIComponent(session)}`).join('&');
  const value = await req(`/api/windows?${query}`);
  if (sessions.length === 1) return { [sessions[0]!]: parseWindows(value) };
  if (!Array.isArray(value)) return {};
  return Object.fromEntries(value.filter((row): row is { session: string; windows: TmuxWindow[] } => (
    !!row && typeof row === 'object' && typeof row.session === 'string' && Array.isArray(row.windows)
  )).map((row) => [row.session, parseWindows(row.windows)]));
};
type PaneRead = TmuxPane[] | { panes: TmuxPane[]; windows: TmuxWindow[]; epoch?: string };
const panesInFlight = new Map<string, Promise<PaneRead>>();
export interface PaneRequestOptions { fresh?: boolean; identity?: boolean; onReadStart?: () => void }
export function getPanes(window: string, options: PaneRequestOptions & { includeWindows: string }): Promise<PaneRead>;
export function getPanes(window: string, options?: PaneRequestOptions): Promise<TmuxPane[]>;
export function getPanes(window: string, options: PaneRequestOptions & { includeWindows?: string } = {}): Promise<PaneRead> {
  // Linked windows can have different strips. A fresh read invalidates all display variants.
  const prefix = window + '\0';
  const key = prefix + (options.identity === false ? 'structure' : 'identity') + '\0' + (options.includeWindows ?? '');
  if (options.fresh) {
    for (const id of panesInFlight.keys()) if (id.startsWith(prefix)) panesInFlight.delete(id);
  }
  const existing = panesInFlight.get(key);
  if (existing) return existing;
  // Local provenance only: a consumer reusing an older in-flight read must not restamp its origin.
  options.onReadStart?.();
  const layout = options.includeWindows ? '&session=' + encodeURIComponent(options.includeWindows) + '&include=windows' : '';
  const request = req(`/api/panes?window=${encodeURIComponent(window)}${options.fresh ? '&fresh=1' : ''}${options.identity === false ? '&identity=0' : ''}${layout}`, { timeoutMs: 8_000 })
    .then(value => {
      // Older servers ignore the extension. Only an actual array permits the legacy follow-up.
      if (!layout || Array.isArray(value)) return parsePanes(value);
      const result = recordOf(value);
      if (!Array.isArray(result?.panes) || !Array.isArray(result.windows)) throw new Error('Invalid terminal layout');
      const panes = parsePanes(result.panes);
      const windows = parseWindows(result.windows);
      if (panes.length !== result.panes.length || windows.length !== result.windows.length ||
          !windows.some(row => row.id === window)) throw new Error('Incomplete terminal layout');
      return { panes, windows, ...(typeof result.epoch === 'string' ? { epoch: result.epoch } : {}) };
    })
    .finally(() => {
      if (panesInFlight.get(key) === request) panesInFlight.delete(key);
    });
  panesInFlight.set(key, request);
  return request;
}
export const getHistory = (
  pane: string,
  lines = 1_500,
  since?: string | null,
  signal?: AbortSignal,
): Promise<TerminalHistoryResponse> => (
  req<TerminalHistoryResponse>(
    `/api/history?pane=${encodeURIComponent(pane)}&lines=${lines}${since ? `&since=${since}` : ''}`,
    { timeoutMs: 8_000, ...(signal ? { signal } : {}) },
  )
);
export const sendText = (pane: string, text: string, enter = true, expected?: TmuxDraftTarget): Promise<unknown> =>
  req('/api/send', { method: 'POST', body: JSON.stringify({ pane, text, enter, expected }) });
export const sendKeys = (pane: string, keys: unknown): Promise<unknown> =>
  req('/api/keys', { method: 'POST', body: JSON.stringify({ pane, keys }) });
export const sendInput = (pane: string, hex: string): Promise<unknown> =>
  req('/api/input', { method: 'POST', body: JSON.stringify({ pane, hex }) });
export interface TerminalMousePoint { col: number; row: number }
export const sendTerminalClick = (pane: string, click: TerminalMousePoint): Promise<unknown> =>
  req('/api/input', { method: 'POST', body: JSON.stringify({ pane, click }) });
// Forward a swipe over a full-screen (alt-screen) pane as `lines` wheel notches; the server injects the
// mouse-wheel events the app scrolls on (no-op reply when the app isn't mouse-reporting — see /scroll).
export const scrollPane = (pane: string, dir: string, lines = 1, point?: TerminalMousePoint): Promise<unknown> =>
  req('/api/scroll', { method: 'POST', body: JSON.stringify({ pane, dir, lines, point }) });
export const resizeWindow = (window: string, cols: number | null, rows?: number | null): Promise<unknown> =>
  req('/api/resize', { method: 'POST', body: JSON.stringify({ window, ...(cols == null ? {} : { cols }), ...(rows == null ? {} : { rows }) }) });
export const resizePane = (pane: string, cols: number | null, rows?: number): Promise<unknown> =>
  req('/api/resize', { method: 'POST', body: JSON.stringify({ pane, cols, ...(rows == null ? {} : { rows }) }) });
export async function resizeRexGrid(pane: string, grid: PaneGridResize): Promise<PaneGridRestore | { ok: true }> {
  const result = recordOf(await req('/api/resize', { method: 'POST', body: JSON.stringify({ pane, grid }) }));
  if ('restore' in grid && result?.ok === true) return { ok: true };
  if (!('restore' in grid) && isPaneGridRestore(result)) return result;
  throw new Error('Invalid split size response');
}
export const getWindowLayout = (window: string): Promise<unknown> =>
  req(`/api/layout?window=${encodeURIComponent(window)}`);
export const applyWindowLayout = (window: string, layout: unknown): Promise<unknown> =>
  req('/api/layout', { method: 'POST', body: JSON.stringify({ window, layout }) });
export const restoreWindowSize = (window: string, layout?: unknown): Promise<unknown> =>
  req('/api/resize', { method: 'POST', body: JSON.stringify({ window, auto: true, layout }) });
export const createSession = (name: string, cwd?: string, cmd?: Startup, backend?: TerminalBackend): Promise<unknown> =>
  req('/api/sessions', { method: 'POST', body: JSON.stringify({ name, cwd, ...startupFields(cmd), ...(backend === 'rex' ? { backend } : {}) }) });
export interface TmuxLocationResult {
  id?: string;
  session?: string;
  name?: string;
  window?: string;
  pane?: string;
  startupUnconfirmed?: boolean;
}

const parseTmuxLocation = (value: unknown): TmuxLocationResult => {
  const result = recordOf(value);
  return result ? {
    ...(typeof result.id === 'string' ? { id: result.id } : {}),
    ...(typeof result.session === 'string' ? { session: result.session } : {}),
    ...(typeof result.name === 'string' ? { name: result.name } : {}),
    ...(typeof result.window === 'string' ? { window: result.window } : {}),
    ...(typeof result.pane === 'string' ? { pane: result.pane } : {}),
    ...(result.startupUnconfirmed === true ? { startupUnconfirmed: true } : {}),
  } : {};
};

export const createWindow = async (
  target: TmuxSession,
  pane: string | undefined,
  name?: string,
  cwd?: string,
  cmd?: Startup,
): Promise<TmuxLocationResult> => parseTmuxLocation(await req(
  '/api/windows', { method: 'POST', body: JSON.stringify({
    session: target.id, expected: target.backend === 'rex' ? undefined : target, pane, name, cwd, ...startupFields(cmd),
  }) },
));
export const renameSession = (id: string, name: string, expected?: TmuxSession): Promise<unknown> =>
  req('/api/sessions', { method: 'PATCH', body: JSON.stringify({ id, name, expected }) });
export const deleteSession = (id: string, expected?: TmuxSession): Promise<unknown> =>
  req(`/api/sessions?session=${encodeURIComponent(id)}`, {
    method: 'DELETE', ...(expected ? { body: JSON.stringify({ expected }) } : {}),
  });
export const renameWindow = (id: string, name: string): Promise<unknown> =>
  req('/api/windows', { method: 'PATCH', body: JSON.stringify({ id, name }) });
export const deleteWindow = (id: string, scope: 'window' | 'session', expected?: TmuxSession): Promise<unknown> =>
  req(`/api/windows?window=${encodeURIComponent(id)}&scope=${scope}`, {
    method: 'DELETE', ...(expected ? { body: JSON.stringify({ expected }) } : {}),
  });
export async function transferWindow(source: TmuxSession, target: TmuxSession, window: string,
  before: string | undefined, last: boolean): Promise<string> {
  const result = recordOf(await req('/api/windows/transfer', {
    method: 'POST', body: JSON.stringify({ source, target, window, before, last }), timeoutMs: 15_000,
  }));
  if (typeof result?.id !== 'string') throw new Error('Invalid window transfer response');
  return result.id;
}
export const swapWindows = (a: string, b: string, owner: TmuxSession): Promise<unknown> =>
  req('/api/windows/swap', { method: 'POST', body: JSON.stringify({ a, b, expected: owner.backend === 'rex' ? undefined : owner }) });
export const splitPane = (pane: string, dir: string): Promise<unknown> =>
  req('/api/panes/split', { method: 'POST', body: JSON.stringify({ pane, dir }) });
export const closePane = (pane: string): Promise<unknown> =>
  req(`/api/panes?pane=${encodeURIComponent(pane)}`, { method: 'DELETE' });
export const createDir = (dir: string, name: string): Promise<unknown> =>
  req('/api/dir', { method: 'POST', body: JSON.stringify({ dir, name }) });

// `sinceMtime` (ms) makes it a conditional GET: an unchanged file comes back as { notModified: true }
// (no content) so revisiting a doc doesn't refetch/re-render when nothing changed. Omit for a full read.
export type DocumentResponse = { notModified: true } | {
  type: string;
  name: string;
  content: unknown;
  mtimeMs?: number | null;
  /** File-info fields for the viewer's info popover. */
  size?: number;
  birthtimeMs?: number | null;
};
export const fetchDoc = async (path: string, sinceMtime: number | null = null): Promise<DocumentResponse> => {
  const value = recordOf(await req(
    `/api/file?path=${encodeURIComponent(path)}${sinceMtime != null ? `&mtime=${encodeURIComponent(sinceMtime)}` : ''}`,
    { timeoutMs: 8_000 },
  ));
  if (value?.notModified === true) return { notModified: true };
  if (!value || typeof value.type !== 'string' || typeof value.name !== 'string') {
    throw new Error('file response is invalid');
  }
  return {
    type: value.type,
    name: value.name,
    content: value.content,
    ...(value.mtimeMs === null ? { mtimeMs: null }
      : typeof value.mtimeMs === 'number' && Number.isFinite(value.mtimeMs) ? { mtimeMs: value.mtimeMs } : {}),
    ...(typeof value.size === 'number' && Number.isFinite(value.size) ? { size: value.size } : {}),
    ...(value.birthtimeMs === null ? { birthtimeMs: null }
      : typeof value.birthtimeMs === 'number' && Number.isFinite(value.birthtimeMs)
        ? { birthtimeMs: value.birthtimeMs } : {}),
  };
};
export interface EditableDoc {
  type: 'markdown' | 'html';
  name: string;
  content: string;
  revision: string;
  mtimeMs?: number;
  size?: number;
  birthtimeMs?: number | null;
}
function parseEditableDoc(raw: unknown): EditableDoc {
  const value = recordOf(raw);
  if (!value || (value.type !== 'markdown' && value.type !== 'html') || typeof value.name !== 'string'
    || typeof value.content !== 'string' || typeof value.revision !== 'string' || !value.revision) {
    throw new Error('editable file response is invalid');
  }
  return {
    type: value.type, name: value.name, content: value.content, revision: value.revision,
    ...(typeof value.mtimeMs === 'number' ? { mtimeMs: value.mtimeMs } : {}),
    ...(typeof value.size === 'number' ? { size: value.size } : {}),
    ...(typeof value.birthtimeMs === 'number' || value.birthtimeMs === null ? { birthtimeMs: value.birthtimeMs } : {}),
  };
}
export const fetchEditableDoc = async (path: string): Promise<EditableDoc> => parseEditableDoc(await req(
  `/api/file?path=${encodeURIComponent(path)}&edit=1`, { timeoutMs: 8_000 },
));
export const saveEditableDoc = async (path: string, revision: string, content: string): Promise<EditableDoc> => (
  parseEditableDoc(await req('/api/file', { method: 'PUT', body: JSON.stringify({ path, revision, content }) }))
);
export const fetchDir = (path?: string): Promise<unknown> =>
  req(`/api/dir${path ? `?path=${encodeURIComponent(path)}` : ''}`, { timeoutMs: 8_000 });
// A pane's current working directory (absolute) — used to land the file browser on the session's dir.
export const fetchPaneCwd = (pane: string): Promise<unknown> =>
  req(`/api/pane-cwd?pane=${encodeURIComponent(pane)}`, { timeoutMs: 8_000 });
// Mint a short-lived signed iFlytek IAT WebSocket URL (server holds the secret). The browser then
// connects to iFlytek directly. 8s timeout so a hung sign call doesn't freeze the mic press.
export async function signAsr(): Promise<AsrSignResponse> {
  const response = recordOf(await req('/api/asr/sign', { timeoutMs: 8_000 }));
  if (!response || typeof response.url !== 'string' || typeof response.appId !== 'string') {
    throw new Error('ASR sign returned an invalid response');
  }
  return { url: response.url, appId: response.appId };
}

// Create a provider-neutral streaming session. Private signing keys remain on the server; the phone receives
// only the selected protocol and its short-lived signed WebSocket URL.
export async function createAsrSession(
  fillerFilter: VoiceFillerFilterLevel = 'medium',
): Promise<AsrSessionResponse> {
  const response = parseAsrSession(await req(
    `/api/asr/session?fillerFilter=${encodeURIComponent(fillerFilter)}`,
    { timeoutMs: 8_000 },
  ));
  if (response) return response;
  throw new Error('ASR session returned an unsupported provider');
}

// Submit one complete 16 kHz mono PCM recording. Unlike streaming sessions this request is proxied by
// Handmux Server because Tencent's TC3 request must be signed with the long-lived SecretKey.
export async function recognizeSentence(
  audio: Uint8Array,
  fillerFilter: VoiceFillerFilterLevel = 'medium',
): Promise<string> {
  const body = new ArrayBuffer(audio.byteLength);
  new Uint8Array(body).set(audio);
  const response = recordOf(await req(
    `/api/asr/sentence?fillerFilter=${encodeURIComponent(fillerFilter)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
    timeoutMs: 70_000,
  }));
  if (!response || typeof response.text !== 'string') {
    throw new Error('Sentence ASR returned an invalid response');
  }
  if (response.text.trim() === '') {
    throw new SpeechNotRecognizedError();
  }
  return response.text;
}

// Which optional integrations this install has configured (e.g. { asr: true, asrProvider: 'tencent' }).
// Drives UI hiding; voice ships disabled on installs without credentials for the selected provider.
export const getConfig = (): Promise<unknown> => req('/api/config', { timeoutMs: 8_000 });
// { current, latest, updateAvailable } — is the installed CLI behind the latest npm release? Checked once
// per app launch; when true the phone hints the user to run `handmux update` on their computer.
export interface ServerVersionInfo {
  current?: string | null;
  latest?: string | null;
  updateAvailable?: boolean;
  whatsNew?: { version: string; zh?: string; en?: string }[];
}

export const getServerVersion = async (): Promise<ServerVersionInfo> => {
  const value = recordOf(await req('/api/version', { timeoutMs: 8_000 }));
  const whatsNew = Array.isArray(value?.whatsNew) ? value.whatsNew.flatMap((candidate) => {
    const release = recordOf(candidate);
    return typeof release?.version === 'string' ? [{
      version: release.version,
      ...(typeof release.zh === 'string' ? { zh: release.zh } : {}),
      ...(typeof release.en === 'string' ? { en: release.en } : {}),
    }] : [];
  }) : undefined;
  return value ? {
    ...(typeof value.current === 'string' || value.current === null ? { current: value.current } : {}),
    ...(typeof value.latest === 'string' || value.latest === null ? { latest: value.latest } : {}),
    ...(typeof value.updateAvailable === 'boolean' ? { updateAvailable: value.updateAvailable } : {}),
    ...(whatsNew ? { whatsNew } : {}),
  } : {};
};
export const getWorkspaceProtectionStatus = async (): Promise<WorkspaceProtectionStatus> => (
  parseWorkspaceProtectionStatus(await req('/api/workspace/status', { timeoutMs: 8_000 })) ?? {}
);
export const getWorkspaceCheckpoints = async (): Promise<WorkspaceCheckpoint[]> => {
  const checkpoints = parseWorkspaceCheckpoints(await req('/api/workspace/checkpoints', { timeoutMs: 8_000 }));
  if (!checkpoints) throw new Error('invalid workspace checkpoints');
  return checkpoints;
};
export const getWorkspaceRestorePlan = async (checkpointId = 'latest', historical = false): Promise<WorkspaceRecoveryPlan | null> => (
  parseWorkspaceRecoveryPlan(await req(
    `/api/workspace/restore-plan?checkpoint=${encodeURIComponent(checkpointId)}${historical ? '&historical=1' : ''}`,
    { timeoutMs: 8_000 },
  ))
);
export const startWorkspaceRestore = async (
  body: WorkspaceRestoreRequest = { checkpointId: 'latest' },
): Promise<WorkspaceRestoreStart> => {
  const value = await req(
    '/api/workspace/restore', { method: 'POST', body: JSON.stringify(body), timeoutMs: 8_000 },
  );
  return parseWorkspaceRestoreStart(value) ?? {};
};
export const getWorkspaceRestoreOperation = async (
  operationId: string,
): Promise<(WorkspaceRestoreOperation & { id?: string }) | null> => parseWorkspaceRestoreOperation(await req(
  `/api/workspace/restore/${encodeURIComponent(operationId)}`,
  { timeoutMs: 8_000 },
));
// Enable the Claude Code lifecycle hooks on the host (one-tap from the inbox). Token-gated like every API;
// 15s timeout covers the file copy + settings merge. Returns { ok, status }.
export const installClaudeHooks = (): Promise<unknown> => (
  req('/api/hooks/install', { method: 'POST', timeoutMs: 15_000 })
);
// Scope the inbox roster to the sessions this device has bound — the server returns only those panes.
export interface PaneStateResponse {
  projectAgent?: import('./inbox.js').ProjectAgentInboxIdentity;
  projectTerminal?: import('./inbox.js').ProjectTerminalInboxIdentity;
  kind?: string | null;
  session?: string | null;
  window?: string | null;
  windowName?: string | null;
  windowAutoName?: string;
  msg?: string | null;
  ts?: number | null;
  agent?: string | null;
  terminalUnread?: boolean;
  terminalNotificationId?: string;
}

export const getStates = async (sessions: string[] = [], projects: string[] = []): Promise<Record<string, PaneStateResponse>> => {
  const response = recordOf(await req(
    `/api/states?sessions=${encodeURIComponent(sessions.join(','))}${projects.length ? `&projects=${encodeURIComponent(projects.join(','))}` : ''}`,
    { timeoutMs: 4_000 },
  ));
  const result: Record<string, PaneStateResponse> = {};
  for (const [pane, candidate] of Object.entries(response || {})) {
    const state = recordOf(candidate);
    if (!state) continue;
    const role=recordOf(state.projectAgent);
    const terminal=recordOf(state.projectTerminal);
    result[pane] = {
      ...(role && typeof role.projectId==='string' && typeof role.roleId==='string' && typeof role.projectName==='string' && typeof role.roleName==='string'
        ? {projectAgent:{projectId:role.projectId,roleId:role.roleId,projectName:role.projectName,roleName:role.roleName}} : {}),
      ...(terminal && typeof terminal.projectId==='string' && typeof terminal.terminalId==='string' && typeof terminal.projectName==='string' && typeof terminal.terminalName==='string'
        ? {projectTerminal:{projectId:terminal.projectId,terminalId:terminal.terminalId,projectName:terminal.projectName,terminalName:terminal.terminalName}} : {}),
      ...(typeof state.kind === 'string' || state.kind === null ? { kind: state.kind } : {}),
      ...(typeof state.session === 'string' || state.session === null ? { session: state.session } : {}),
      ...(typeof state.window === 'string' || state.window === null ? { window: state.window } : {}),
      ...(typeof state.windowName === 'string' || state.windowName === null ? { windowName: state.windowName } : {}),
      ...(typeof state.windowAutoName === 'string' ? { windowAutoName: state.windowAutoName } : {}),
      ...(typeof state.msg === 'string' || state.msg === null ? { msg: state.msg } : {}),
      ...(typeof state.ts === 'number' && Number.isFinite(state.ts) ? { ts: state.ts } : {}),
      ...(typeof state.agent === 'string' || state.agent === null ? { agent: state.agent } : {}),
      ...(typeof state.terminalUnread === 'boolean' ? { terminalUnread: state.terminalUnread } : {}),
      ...(typeof state.terminalNotificationId === 'string' && state.terminalNotificationId
        ? { terminalNotificationId: state.terminalNotificationId } : {}),
    };
  }
  return result;
};

const browserReq = (path: string, options: JsonRequestOptions = {}): Promise<unknown> => req(path, {
  timeoutMs: 15_000,
  ...options,
  headers: { ...(options.headers || {}), 'X-Handmux-Browser-Device': getBrowserDeviceId() ?? '' },
});
export const acquireBrowserProxyLease = (
  tabId: string,
  url: string,
  siteVersion = 'mobile',
): Promise<unknown> =>
  browserReq(`/api/browser-proxy/leases/${encodeURIComponent(tabId)}`, {
    method: 'PUT',
    body: JSON.stringify({ url, siteVersion }),
  });
export const navigateBrowserProxyLease = (
  tabId: string,
  url: string,
  siteVersion = 'mobile',
): Promise<unknown> =>
  browserReq(`/api/browser-proxy/leases/${encodeURIComponent(tabId)}/navigate`, {
    method: 'POST',
    body: JSON.stringify({ url, siteVersion }),
  });
export const deleteBrowserProxyLease = (tabId: string): Promise<unknown> =>
  browserReq(`/api/browser-proxy/leases/${encodeURIComponent(tabId)}`, { method: 'DELETE' });
export const diagnoseBrowserProxyLease = (tabId: string, signal: AbortSignal): Promise<unknown> =>
  browserReq(`/api/browser-proxy/leases/${encodeURIComponent(tabId)}/diagnostics`, { signal, timeoutMs: 5000 });
export const getBrowserProxyStatus = (): Promise<unknown> => browserReq('/api/browser-proxy/status');
export const setBrowserProxyProfilePrefs = (prefs: unknown): Promise<unknown> =>
  browserReq('/api/browser-proxy/profile', { method: 'PUT', body: JSON.stringify(prefs) });
export const clearBrowserProxyProfile = (origin: string | null = null): Promise<unknown> =>
  browserReq('/api/browser-proxy/profile/clear', {
    method: 'POST',
    body: JSON.stringify({ origin }),
  });

// Only a fresh preview can offer a choice of native history for an external Agent.
export interface OrphanProcess {
  manual?: true;
  agent?: string;
  processStart?: number;
  pid: number;
  cwd: string;
  cwdLabel?: string;
  sessionId?: string | null;
  state?: string;
  snippet?: string;
  agentLabel?: string;
  suggestedName?: string;
  startedAt?: number | null;
  lastActivity?: number | null;
}

export const getOrphans = async (pid?: number): Promise<OrphanProcess[]> => {
  const value = await req<unknown>(pid === undefined ? '/api/orphans' : '/api/orphans?pid=' + pid, { timeoutMs: 8_000 });
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate): OrphanProcess[] => {
    const orphan = recordOf(candidate);
    if (!orphan || typeof orphan.pid !== 'number' || !Number.isFinite(orphan.pid)
      || typeof orphan.cwd !== 'string') return [];
    if (orphan.manual === true && (pid !== orphan.pid || !orphan.cwd || orphan.sessionId != null
      || orphan.state !== 'unknown' || typeof orphan.agent !== 'string' || !AGENT_ID_RE.test(orphan.agent)
      || typeof orphan.agentLabel !== 'string' || !orphan.agentLabel.trim()
      || typeof orphan.processStart !== 'number' || !Number.isFinite(orphan.processStart) || orphan.processStart <= 0)) return [];
    const startedAt = finiteOrUndefined(orphan.startedAt);
    const lastActivity = finiteOrUndefined(orphan.lastActivity);
    return [{
      pid: orphan.pid,
      ...(orphan.manual === true && typeof orphan.agent === 'string' ? { manual: true, agent: orphan.agent } : {}),
      ...(typeof orphan.processStart === 'number' && orphan.processStart > 0 ? { processStart: orphan.processStart } : {}),
      cwd: orphan.cwd,
      ...(typeof orphan.cwdLabel === 'string' ? { cwdLabel: orphan.cwdLabel } : {}),
      ...(typeof orphan.sessionId === 'string' || orphan.sessionId === null ? { sessionId: orphan.sessionId } : {}),
      ...(typeof orphan.state === 'string' ? { state: orphan.state } : {}),
      ...(typeof orphan.snippet === 'string' ? { snippet: orphan.snippet } : {}),
      ...(typeof orphan.agentLabel === 'string' ? { agentLabel: orphan.agentLabel } : {}),
      ...(typeof orphan.suggestedName === 'string' ? { suggestedName: orphan.suggestedName } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(lastActivity !== undefined ? { lastActivity } : {}),
    }];
  });
};
export const takeoverOrphan = async (body: unknown, signal?: AbortSignal): Promise<TmuxLocationResult & { killed: boolean }> => {
  const response = await req('/api/orphans/takeover', { method: 'POST', body: JSON.stringify(body), timeoutMs: 15_000, ...(signal ? { signal } : {}) });
  return { ...parseTmuxLocation(response), killed: recordOf(response)?.killed === true };
};

// --- git viewer (read-only) ---
export interface GitWorktree {
  path: string;
}

export const gitWorktree = async (dir: string): Promise<GitWorktree | null> => {
  const response = recordOf(await req(
    `/api/git/worktree?dir=${encodeURIComponent(dir)}`,
    { timeoutMs: 8_000 },
  ));
  const worktree = recordOf(response?.worktree);
  return worktree && typeof worktree.path === 'string' && worktree.path
    ? { path: worktree.path }
    : null;
};
export const gitRepos = (dir: string): Promise<unknown> => (
  req(`/api/git/repos?dir=${encodeURIComponent(dir)}`, { timeoutMs: 8_000 })
);
export const gitStatus = (repo: string, directory?: string): Promise<unknown> => {
  const suffix = directory ? '&directory=' + encodeURIComponent(directory) : '';
  return req(`/api/git/status?repo=${encodeURIComponent(repo)}${suffix}`, { timeoutMs: 8_000 });
};
export const gitStats = (repo: string): Promise<unknown> => (
  req(`/api/git/stats?repo=${encodeURIComponent(repo)}`, { timeoutMs: 8_000 })
);
export interface GitLogOptions {
  limit?: number;
  ref?: string;
}
export const gitLog = (repo: string, { limit = 50, ref }: GitLogOptions = {}): Promise<unknown> => {
  let url = `/api/git/log?repo=${encodeURIComponent(repo)}&limit=${limit}`;
  if (ref) url += `&ref=${encodeURIComponent(ref)}`;
  return req(url, { timeoutMs: 8_000 });
};
export const gitBranches = (repo: string): Promise<unknown> => (
  req(`/api/git/branches?repo=${encodeURIComponent(repo)}`, { timeoutMs: 8_000 })
);
export interface GitDiffOptions {
  path?: string;
  commit?: string;
  staged?: boolean;
  untracked?: boolean;
  unstaged?: boolean;
  oldPath?: string;
  base?: string;
  head?: string;
}
export const gitDiff = (
  repo: string,
  { path, commit, staged, untracked, unstaged, oldPath, base, head }: GitDiffOptions = {},
): Promise<unknown> => {
  let url = `/api/git/diff?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path ?? '')}`;
  if (commit) url += `&commit=${encodeURIComponent(commit)}`;
  if (oldPath) url += '&oldPath=' + encodeURIComponent(oldPath);
  if (base) url += '&base=' + encodeURIComponent(base);
  if (head) url += '&head=' + encodeURIComponent(head);
  if (unstaged) url += '&unstaged=1';
  if (untracked) url += '&untracked=1';
  if (staged) url += '&staged=1';
  return req(url, { timeoutMs: 8_000 });
};
export const gitCommit = (repo: string, hash: string): Promise<unknown> =>
  req(`/api/git/commit?repo=${encodeURIComponent(repo)}&hash=${encodeURIComponent(hash)}`, { timeoutMs: 8_000 });

// Download a file under $HOME. Can't use a plain <a href> (no Authorization header, and the token
// would leak into the URL / history / access log), so XHR with the Bearer header, then save the
// blob via a throwaway object-URL anchor. onProgress(fraction 0..1) fires as bytes arrive (XHR, not
// fetch, so we get progress events for free). 50MB cap is enforced server-side.
export type TransferProgress = (fraction: number) => void;

export function downloadFile(path: string, onProgress?: TransferProgress, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `/api/download?path=${encodeURIComponent(path)}`);
    for (const [name, value] of Object.entries(authenticationHeaders())) xhr.setRequestHeader(name, value);
    xhr.responseType = 'blob';
    xhr.onprogress = (e) => { if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total); };
    if (signal) {
      const abort = () => xhr.abort();
      signal.addEventListener('abort', abort, { once: true });
      xhr.onloadend = () => signal.removeEventListener('abort', abort);
      xhr.onabort = () => reject(signal.reason);
    }
    xhr.onerror = () => reject(new Error('download failed'));
    xhr.onload = () => {
      observeServerVersion(xhr.getResponseHeader?.(SERVER_VERSION_HEADER));
      if (xhr.status === 401) { void authenticationError().then(reject); return; }
      if (xhr.status < 200 || xhr.status >= 300) return reject(new ApiError(`download -> ${xhr.status}`, xhr.status));
      const name = path.split('/').pop() || 'download';
      // Re-tag the blob from its extension when the server's type is generic/empty, so the OS records
      // the right MIME and "Open" launches the gallery/viewer instead of showing raw bytes.
      let blob = xhr.response as Blob;
      const mime = mimeFromName(name);
      if (mime && blob && blob.type !== mime) blob = blob.slice(0, blob.size, mime);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // iOS Safari / Android Chrome 异步读取 blob URL：立刻 revoke 会下载到空文件。延迟到下载已开始
      // 再释放(blob 仅占内存,延迟无害)。
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve();
    };
    xhr.send();
  });
}

// Fetch an image file under $HOME for INLINE viewing — reuses /api/download (which streams any file
// with the right Content-Type, 50MB cap) but keeps the bytes as a blob instead of saving. XHR with the
// Bearer header (an <img src> can't send Authorization, and we won't leak the token into a URL); the
// blob is re-tagged from the extension when the server's type is generic, then turned into an
// object-URL the caller assigns to <img> (and must revokeObjectURL when done).
//
// Resolves { url, mtimeMs } (mtimeMs from the X-Mtime header, for the next conditional check). Passing
// `sinceMtime` makes it a conditional GET: an unchanged image comes back 304 → resolves { notModified:
// true } with no new blob, so re-viewing an unchanged image neither re-downloads nor reloads the <img>.
export type ImageUrlResponse = { notModified: true } | {
  url: string;
  mtimeMs: number | null;
};

export function fetchImageUrl(
  path: string,
  sinceMtime: number | null = null,
): Promise<ImageUrlResponse> {
  return new Promise<ImageUrlResponse>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const q = sinceMtime != null ? `&mtime=${encodeURIComponent(sinceMtime)}` : '';
    xhr.open('GET', `/api/download?path=${encodeURIComponent(path)}${q}`);
    for (const [name, value] of Object.entries(authenticationHeaders())) xhr.setRequestHeader(name, value);
    xhr.responseType = 'blob';
    xhr.onerror = () => reject(new Error(t('api.loadFailed')));
    xhr.onload = () => {
      observeServerVersion(xhr.getResponseHeader?.(SERVER_VERSION_HEADER));
      if (xhr.status === 304) return resolve({ notModified: true });
      if (xhr.status === 401) { void authenticationError().then(reject); return; }
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(`image -> ${xhr.status}`));
      let blob = xhr.response as Blob;
      const mime = mimeFromName(path.split('/').pop() || '');
      if (mime && blob && blob.type !== mime) blob = blob.slice(0, blob.size, mime);
      const m = Number(xhr.getResponseHeader('X-Mtime'));
      resolve({ url: URL.createObjectURL(blob), mtimeMs: Number.isFinite(m) ? m : null });
    };
    xhr.send();
  });
}

// Static preview URLs are issued by the server with an independent runtime capability. Never derive one
// from the main Handmux token on the device.
export const previewUrl = (entry: unknown): string | null => {
  const preview = recordOf(entry);
  return typeof preview?.url === 'string' ? preview.url : null;
};
export const createPreview = (name: string, { dir }: { dir?: string } = {}): Promise<unknown> =>
  req('/api/previews', { method: 'POST', body: JSON.stringify({ name, dir }) });
export const getPreviews = (): Promise<unknown> => req('/api/previews');
export const deletePreview = (name: string): Promise<unknown> =>
  req(`/api/previews/${encodeURIComponent(name)}`, { method: 'DELETE' });

// Upload one file into `dir` (an absolute path under $HOME). `dir` is appended BEFORE the file so
// the server sees the field before the file part (busboy emits parts in order). XHR (not fetch) so
// upload progress is reportable via onProgress(fraction 0..1). We do NOT set Content-Type — the
// browser adds multipart/form-data with the correct boundary.
// stash=true → 传到 ~/.handmux/uploads 下按 cwd 分的空间(服务端按需创建,dir 此时是会话 cwd);
// 返回体含文件绝对路径。文件落在家目录、不进项目树,避免被误提交。
// Thrown when the caller aborts an upload via its AbortSignal — a normal outcome (user hit Cancel),
// NOT a failure, so callers should swallow it silently rather than show a red error.
export class UploadAbort extends Error {
  constructor() {
    super('upload aborted');
    this.name = 'UploadAbort';
  }
}

// onProgress(fraction 0..1, phase) — phase is 'sending' while bytes stream out, then 'processing' once
// the browser has flushed the whole body to the socket/proxy. IMPORTANT: 'sending' 100% does NOT mean
// done — over nginx/a tunnel the body is buffered at the edge fast, then the real wait (server receive
// + disk write + response) happens with nothing left to report. We surface that as the indeterminate
// 'processing' phase so the UI stops sitting at a frozen, misleading 100%. `signal` cancels in flight.
export type UploadPhase = 'sending' | 'processing';
export type UploadProgress = (fraction: number, phase: UploadPhase) => void;
export interface UploadFileOptions {
  signal?: AbortSignal;
}

export function uploadFile(
  dir: string,
  file: File,
  onProgress?: UploadProgress,
  stash = false,
  { signal }: UploadFileOptions = {},
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    if (signal?.aborted) return reject(new UploadAbort());
    const fd = new FormData();
    fd.append('dir', dir);
    if (stash) fd.append('stash', '1');
    fd.append('file', file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    for (const [name, value] of Object.entries(authenticationHeaders())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => { if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total, 'sending'); };
    // Body fully handed off — the browser is done sending; what's left is server-side and unreportable.
    xhr.upload.onload = () => { onProgress?.(1, 'processing'); };
    const onAbort = () => xhr.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
    xhr.onabort = () => { cleanup(); reject(new UploadAbort()); };
    xhr.onerror = () => { cleanup(); reject(new ApiError(t('api.uploadFailed'), 0)); };
    xhr.onload = () => {
      cleanup();
      observeServerVersion(xhr.getResponseHeader?.(SERVER_VERSION_HEADER));
      if (xhr.status === 401) { void authenticationError().then(reject); return; }
      if (xhr.status >= 200 && xhr.status < 300) {
        try { return resolve(JSON.parse(xhr.responseText)); } catch { return resolve({}); }
      }
      const messages: Record<number, string> = {
        400: t('api.uploadBadDir'),
        409: t('api.uploadDuplicate'),
        413: t('api.uploadTooLarge'),
        415: t('api.uploadBadType'),
      };
      const msg = messages[xhr.status] || t('api.uploadFailed');
      reject(new ApiError(msg, xhr.status));
    };
    xhr.send(fd);
  });
}
