import fsp from 'node:fs/promises';
import { constants } from 'node:fs';
import { AGENTS } from '../agents/index.js';
import { resolveCodexRollout, sessionsDir as codexSessionsDir } from '../agents/codex.js';
import { canonicalizeSnapshot, WORKSPACE_SCHEMA_VERSION } from './schema.js';
import { omitWorkspaceSessions, type WorkspaceProjectCarriers } from './projectCarriers.js';
import type {
  WorkspaceActive,
  WorkspaceEnvironment,
  WorkspacePane,
  WorkspaceSession,
  WorkspaceSnapshot,
  WorkspaceWindow,
} from './schema.js';

interface AgentDriver {
  id: string;
  sessions?: { isId(value: unknown): boolean };
}
export interface AgentBinding {
  id: string;
  sessionId: string;
  transcriptPath: string;
  [key: string]: unknown;
}
type BindingMap = Map<string, AgentBinding>;
type ReadFile = (path: string, encoding: 'utf8') => Promise<string | Buffer>;
type Access = (path: string, mode: number) => Promise<unknown>;
type Stat = (path: string) => Promise<{ isFile(): boolean }>;

export interface CapturedTopology {
  status: 'ok' | 'empty';
  tmuxVersion: string;
  active: WorkspaceActive | null;
  sessions: WorkspaceSession[];
  windows: WorkspaceWindow[];
}
export interface TmuxCaptureAdapter {
  captureTopology(options: { expectedServerId: string | null }): Promise<
    CapturedTopology | { status: 'unknown'; error?: unknown } | { status: 'changed-during-capture' }
  >;
}
export interface CodexDiscovery {
  managedTmuxCandidates?(): ReadonlySet<string>;
  discover(paneId: string): Promise<{ managed?: boolean | null; threadId?: unknown } | null | undefined>;
}

function agentMap(agents: readonly AgentDriver[]): Map<string, AgentDriver> {
  return new Map(agents.map((agent) => [agent.id, agent]));
}

export async function readAgentBindings(
  stateFile: string,
  agents: readonly AgentDriver[] = AGENTS,
  readFile: ReadFile = fsp.readFile as ReadFile,
  access: Access = fsp.access,
  stat: Stat = fsp.stat,
): Promise<BindingMap> {
  let state: unknown;
  try {
    state = JSON.parse(String(await readFile(stateFile, 'utf8')));
    if (!state || typeof state !== 'object' || Array.isArray(state)) return new Map();
  } catch {
    return new Map();
  }

  const known = agentMap(agents);
  const bindings: BindingMap = new Map();
  for (const [paneRuntimeId, record] of Object.entries(state)) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    // This is the Claude Hook state file. Legacy Codex-tagged rows are deliberately ignored; managed
    // Codex identity belongs to App Server and must not be reconstructed from the removed Hook path.
    if (record.agent !== undefined && record.agent !== 'claude') continue;
    const id = 'claude';
    if (!known.has(id)) continue;
    const payload = record.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
    const sessionId = (payload as Record<string, unknown>).session_id;
    const transcriptPath = (payload as Record<string, unknown>).transcript_path;
    const driver = known.get(id);
    if (typeof sessionId !== 'string' || !driver?.sessions?.isId(sessionId)
      || typeof transcriptPath !== 'string' || !transcriptPath) continue;
    try {
      await access(transcriptPath, constants.R_OK);
      if (!(await stat(transcriptPath)).isFile()) continue;
    } catch { continue; }
    bindings.set(paneRuntimeId, { id, sessionId, transcriptPath });
  }
  return bindings;
}

function topologyPanes(topology: CapturedTopology): WorkspacePane[] {
  return topology.windows.flatMap((window) => window.panes);
}

async function addManagedCodexBindings(topology: CapturedTopology, bindings: BindingMap, {
  previous,
  codexApp,
  codexSessions = codexSessionsDir(),
  agents = AGENTS,
  findRollout = resolveCodexRollout,
  access = fsp.access,
  stat = fsp.stat,
}: {
  previous?: WorkspaceSnapshot;
  codexApp?: CodexDiscovery;
  codexSessions?: string;
  agents?: readonly AgentDriver[];
  findRollout?: (sessionsDir: string, sessionId: string) => Promise<string | null>;
  access?: Access;
  stat?: Stat;
} = {}): Promise<void> {
  const driver = agents.find((agent) => agent.id === 'codex');
  if (!driver?.sessions || typeof codexApp?.discover !== 'function') return;
  // A fresh socket inventory also covers startup before Runtime has attached any runs.
  let candidates: ReadonlySet<string> | undefined | null;
  try { candidates = codexApp.managedTmuxCandidates?.(); }
  catch { candidates = null; } // Unreadable inventory is inconclusive for every pane, not an empty directory.
  const panes = topologyPanes(topology).filter(pane => !candidates || candidates.has(pane.runtimeId));
  // Socket names are hints. A disconnected App Server cannot invalidate the
  // tmux topology or the independent observations for other panes.
  const observations = candidates === null ? [] : await Promise.allSettled(panes.map(async pane => codexApp.discover(pane.runtimeId)));
  let prior: Map<string, WorkspacePane> | undefined;
  for (const [index, pane] of panes.entries()) {
    const observation = observations[index];
    const state = observation?.status === 'fulfilled' ? observation.value : undefined;
    // Only an inconclusive read can inherit a recovery hint from the same
    // tmux generation. Never override a current binding from another Agent.
    if (state?.managed == null && previous && !bindings.has(pane.runtimeId)) {
      prior ??= new Map(previous.windows.flatMap(w => w.panes.map(p => [p.id, p] as const)));
      const old = prior.get(pane.id);
      const agent = old?.agent;
      if (old?.runtimeId === pane.runtimeId && agent?.id === 'codex'
        && typeof agent.sessionId === 'string' && driver.sessions.isId(agent.sessionId)
        && typeof agent.transcriptPath === 'string' && agent.transcriptPath) {
        bindings.set(pane.runtimeId, { id: 'codex', sessionId: agent.sessionId, transcriptPath: agent.transcriptPath });
      }
    }
    if (!state?.managed) continue;
    const sessionId = state.threadId;
    if (typeof sessionId !== 'string' || !driver.sessions?.isId(sessionId)) continue;
    let transcriptPath;
    try {
      transcriptPath = await findRollout(codexSessions, sessionId);
      if (typeof transcriptPath !== 'string' || !transcriptPath) continue;
      await access(transcriptPath, constants.R_OK);
      if (!(await stat(transcriptPath)).isFile()) continue;
    } catch { continue; }
    bindings.set(pane.runtimeId, { id: 'codex', sessionId, transcriptPath });
  }
}

export function attachBindings<T extends { windows: WorkspaceWindow[] }>(
  topology: T,
  bindings: ReadonlyMap<string, AgentBinding>,
): T {
  return {
    ...topology,
    windows: topology.windows.map((window) => ({
      ...window,
      panes: window.panes.map((pane) => ({ ...pane, agent: bindings.get(pane.runtimeId) || null })),
    })),
  } as T;
}

export type WorkspaceCaptureResult =
  | { status: 'unknown' | 'changed-during-capture' }
  | { status: 'ok' | 'empty'; snapshot: WorkspaceSnapshot };

export async function captureWorkspace({
  tmux,
  stateFile,
  environment,
  previous,
  agents = AGENTS,
  readFile = fsp.readFile,
  access = fsp.access,
  stat = fsp.stat,
  codexApp,
  codexSessions = codexSessionsDir(),
  findCodexRollout = resolveCodexRollout,
  projectCarriers,
  now = Date.now,
}: {
  tmux: TmuxCaptureAdapter;
  stateFile: string;
  environment: WorkspaceEnvironment;
  previous?: WorkspaceSnapshot;
  agents?: readonly AgentDriver[];
  readFile?: ReadFile;
  access?: Access;
  stat?: Stat;
  codexApp?: CodexDiscovery;
  codexSessions?: string;
  findCodexRollout?: (sessionsDir: string, sessionId: string) => Promise<string | null>;
  projectCarriers?: Pick<WorkspaceProjectCarriers, 'liveSessionIds'>;
  now?: () => number;
}): Promise<WorkspaceCaptureResult> {
  try {
    const guard = { expectedServerId: environment.tmuxServerId };
    const captured = await tmux.captureTopology(guard);
    if (!captured || captured.status === 'unknown') return { status: 'unknown' };
    if (captured.status === 'changed-during-capture') return captured;
    // Compare the complete canonical topology, including sessions hidden by project ownership.
    const before = JSON.stringify(captured);
    const privateSessions = projectCarriers && captured.sessions.length
      ? await projectCarriers.liveSessionIds(captured.sessions) : undefined;
    if (privateSessions === null) return { status: 'changed-during-capture' };
    const topology = privateSessions ? omitWorkspaceSessions(captured, privateSessions) : captured;
    const bindings = await readAgentBindings(stateFile, agents, readFile, access, stat);
    const sameServer = previous && environment.tmuxServerId
      && previous.environment.tmuxServerId === environment.tmuxServerId
      && previous.environment.bootIdentity === environment.bootIdentity;
    await addManagedCodexBindings(topology, bindings, {
      ...(sameServer ? { previous } : {}),
      ...(codexApp ? { codexApp } : {}), codexSessions, agents,
      findRollout: findCodexRollout, access, stat,
    });
    const after = await tmux.captureTopology(guard);
    if (!after || after.status === 'unknown') return { status: 'unknown' };
    if (after.status === 'changed-during-capture' || before !== JSON.stringify(after)) return { status: 'changed-during-capture' };

    const snapshot = canonicalizeSnapshot(attachBindings({
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      capturedAt: new Date(now()).toISOString(),
      environment: { ...environment },
      tmuxVersion: topology.tmuxVersion,
      active: topology.active,
      sessions: topology.sessions,
      windows: topology.windows,
    }, bindings));
    return { status: topology.sessions.length ? 'ok' : 'empty', snapshot };
  } catch {
    return { status: 'unknown' };
  }
}
