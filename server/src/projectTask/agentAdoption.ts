import { createHash, randomUUID } from 'node:crypto';
import type { ProcessGenerationStatus } from '../agent-runtime/adapter.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { createProjectAgentLaunchStore, type ReleasedProjectCarriers, type AdoptionSource, type AdoptedPaneIdentity, type ProjectAgentLaunchIntent } from './agentLaunchStore.js';
import type { ProjectAgentCarrier } from './agentLaunch.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { ProjectTaskError, requireTrimmedString } from './schema.js';

type Process = NonNullable<AgentRunLease['process']>;
export type ProbeGeneration = (process: Process) => Promise<ProcessGenerationStatus>;
export interface PaneAdoption {
  list(released?: ReleasedProjectCarriers): Promise<AdoptionSource[]>;
  move(intent: ProjectAgentLaunchIntent, source: AdoptionSource, beforeMove: () => Promise<void>): Promise<void>;
  discardStaging(intent: ProjectAgentLaunchIntent): Promise<boolean>;
}
const changed = () => new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH', 409, 'Agent or terminal changed. Refresh the list and select it again.');
function sourceToken(source: AdoptedPaneIdentity) {
  const { epoch, sessionId, windowId, paneId, runnerPid, tty } = source;
  return createHash('sha256').update(JSON.stringify([epoch, sessionId, windowId, paneId, runnerPid, tty])).digest('base64url');
}
const sameSource = (a: AdoptedPaneIdentity, b: AdoptedPaneIdentity) => a.epoch === b.epoch && a.sessionId === b.sessionId && a.windowId === b.windowId
  && a.paneId === b.paneId && a.runnerPid === b.runnerPid && a.tty === b.tty;
const sameProcess = (a: Process | undefined, b: Process | undefined) => !!a && !!b && a.pid === b.pid && a.startedAt === b.startedAt && a.tty === b.tty;

export function createAgentAdoption(options: {
  runtime: ProjectTaskRuntime; carrier: ProjectAgentCarrier;
  currentRun: (paneId: string) => AgentRunLease | null;
  verifyAdoptionProcess?: (source: AdoptionSource, process: Process) => Promise<boolean>;
  lock: { withLock<T>(owner: { operationId: string; }, fn: () => Promise<T>): Promise<T>; };
}, reconcile: (intent: ProjectAgentLaunchIntent, persist: boolean) => Promise<{ target?: unknown; }>) {
  const store = () => createProjectAgentLaunchStore(options.runtime.requireDatabase(), () => options.runtime.successfulWrite());
  async function project(projectId: string) {
    const row = await options.runtime.requireStore().getProject(projectId);
    if (row.archivedAt) throw new ProjectTaskError('PROJECT_NOT_FOUND', 404, 'Project is archived');
    return row;
  }
  function adapter() {
    if (!options.carrier.adoption || !options.verifyAdoptionProcess)
      throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED', 503, 'Agent terminal access is unavailable. Retry after reconnecting.');
    return options.carrier.adoption;
  }
  function current(source: AdoptionSource) {
    const lease = options.currentRun(source.paneId);
    if (!lease || lease.signal.aborted || !lease.process?.startedAt || lease.process.tty !== source.tty) return null;
    return lease;
  }
  const releasedCarriers: ReleasedProjectCarriers = claims => {
    try { return store().releasedCarriers(claims); }
    catch { return new Set(); }
  };
  return {
    releasedCarriers,
    async candidates(projectId: string) {
      await project(projectId);
      return (await adapter().list(releasedCarriers)).flatMap(source => {
        const lease = current(source);
        if (!lease) return [];
        const { paneId, sessionName, windowName, windowIndex, paneIndex } = source;
        return [{ paneId, runId: lease.ref.runId, agentId: lease.ref.agentId, sessionName, windowName, windowIndex, paneIndex, sourceToken: sourceToken(source) }];
      });
    },
    async adopt(projectId: string, input: Record<string, unknown>) {
      const paneId = requireTrimmedString(input.paneId, 'paneId', 64, 'PROJECT_AGENT_VALIDATION');
      const runId = requireTrimmedString(input.runId, 'runId', 128, 'PROJECT_AGENT_VALIDATION');
      const requestId = requireTrimmedString(input.requestId, 'requestId', 128, 'PROJECT_AGENT_VALIDATION');
      const selectedSource = requireTrimmedString(input.sourceToken, 'sourceToken', 128, 'PROJECT_AGENT_VALIDATION');
      if (!/^%\d+$/.test(paneId)) throw new ProjectTaskError('PROJECT_AGENT_VALIDATION', 400, 'Invalid pane ID');
      return options.lock.withLock({ operationId: 'adopt-' + paneId.slice(1) }, async () => {
        const targetProject = await project(projectId);
        const carrier = adapter();
        const launches = store();
        const roles = options.runtime.requireStore();
        const records = launches.list();
        const request = records.find(row => row.projectId === projectId && row.adoption?.requestId === requestId);
        if (request && (request.adoption!.source.paneId !== paneId || request.adoption!.runId !== runId)) throw changed();
        const live = options.currentRun(paneId);
        let intent: ProjectAgentLaunchIntent | undefined = request ?? records.find(row =>
          row.projectId === projectId && row.adoption?.source.paneId === paneId
          && (row.adoption.runId === runId || (row.target && row.adoption.operationId === row.operationId
            && live?.ref.runId === runId && !live.signal.aborted && sameProcess(row.process, live.process))));
        if (intent?.adoption && sourceToken(intent.adoption.source) !== selectedSource) throw changed();
        const finish = async (record: ProjectAgentLaunchIntent) => {
          const observed = await options.carrier.read(record);
          if (observed.kind !== 'owned') return false;
          assertRequestAuthority();
          const latest = launches.get(record.roleId);
          if (!latest || latest.operationId !== record.operationId) throw changed();
          const final = { ...latest, target: observed.target, phase: 'observed' as const };
          launches.put(final, record.operationId);
          await reconcile(final, true);
          return true;
        };
        if (intent && (intent.target || intent.adoption!.operationId !== intent.operationId || await finish(intent))) {
          return roles.getProjectAgent(projectId, intent.roleId);
        }
        const source = (await carrier.list(releasedCarriers)).find(candidate => candidate.paneId === paneId);
        if (!source || sourceToken(source) !== selectedSource) throw changed();
        const lease = current(source);
        if (!lease?.process || lease.ref.runId !== runId) throw changed();
        const process = { ...lease.process };
        const verify = async () => {
          if (!await options.verifyAdoptionProcess!(source, process) || current(source) !== lease || lease.ref.runId !== runId) throw changed();
          assertRequestAuthority();
        };
        await verify();
        // A server restart may issue a new lease for the same process. Continue a pending move only
        // when the recorded source, process generation and owning project still match exactly.
        const reserved = records.find(row => row.adoption?.operationId === row.operationId && !row.target && sameSource(row.adoption.source, source));
        if (reserved && (reserved.projectId !== projectId || !sameProcess(reserved.process, process))) throw changed();
        intent ??= reserved;
        if (intent && (!sameSource(intent.adoption!.source, source) || !sameProcess(intent.process, process))) throw changed();
        if (!intent) {
          const operationId = randomUUID();
          const { epoch, sessionId, windowId, runnerPid, tty } = source;
          const sourceName = source.formerOwner ? source.windowName : [source.sessionName, source.windowName].join('-');
          const slug = sourceName.normalize('NFKC')
            .replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
          const label = Array.from(slug).slice(0, 48).join('');
          const draft = {
            projectId, operationId, requestId, ownerToken: randomUUID(), agentId: lease.ref.agentId, roleVersion: 1,
            cwd: source.cwd, projectRoot: targetProject.rootPath, instructions: '', nativeInstructions: true as const,
            sessionName: ['hm-a', label || lease.ref.agentId, operationId.slice(0, 8)].join('-'), phase: 'dispatched' as const, process,
            ...(lease.ref.sessionId ? {
              nativeSession: {
                agentId: lease.ref.agentId, sessionId: lease.ref.sessionId,
                operationId, runId, cwd: source.cwd, instructions: '', nativeInstructions: true as const
              }
            } : {}),
            adoption: { operationId, requestId, runId, source: { epoch, sessionId, windowId, paneId, runnerPid, tty } }
          };
          const name = (source.windowName.trim() || lease.ref.agentId) + ' · ' + source.paneIndex;
          const role = roles.reserveAgentAdoption(projectId, name.slice(0, 120), draft);
          intent = { ...draft, roleId: role.id };
        }
        const pinned = intent;
        const beforeMove = async () => {
          const role = await roles.getProjectAgent(projectId, pinned.roleId);
          if (role.version !== pinned.roleVersion || launches.get(role.id)?.operationId !== pinned.operationId) throw changed();
          if (source.formerOwner && !releasedCarriers([source.formerOwner]).has(source.sessionId)) throw changed();
          await verify();
        };
        try {
          await carrier.move(pinned, source, beforeMove);
        } catch (error) {
          // A lost response can follow a successful tmux command. Confirm ownership before retrying.
          assertRequestAuthority();
          if (await finish(pinned)) return roles.getProjectAgent(projectId, pinned.roleId);
          // We may discard only a verified staging pane. An ambiguous/moved target survives for reconciliation.
          if (await carrier.discardStaging(pinned)) {
            const latest = launches.get(pinned.roleId);
            if (latest?.operationId === pinned.operationId && !latest.target) {
              assertRequestAuthority();
              await roles.deleteProjectAgent(projectId, pinned.roleId, pinned.roleVersion);
            }
          }
          if (error instanceof ProjectTaskError) throw error;
          throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED', 503, 'Could not confirm the move. Refresh the project and retry.');
        }
        if (!await finish(pinned)) throw changed();
        return roles.getProjectAgent(projectId, pinned.roleId);
      });
    },
  };
}
