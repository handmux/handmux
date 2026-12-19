import { randomUUID } from 'node:crypto';
import { access, constants, stat } from 'node:fs/promises';
import type { AgentCliLaunchAdapterV1 } from '../agent-runtime/cliLaunch.js';
import { createProjectTerminalStore } from './terminals.js';
import { adoptedDisplayName, adoptedSessionName, sourceToken } from '../agent-runtime/adoptPane.js';
import type { ProcessGenerationStatus } from '../agent-runtime/adapter.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { createProjectAgentLaunchStore, type ReleasedProjectCarriers, type AdoptionSource, type AdoptedPaneIdentity, type ProjectAgentLaunchIntent } from './agentLaunchStore.js';
import type { ProjectAgentCarrier } from './agentLaunch.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { ProjectTaskError, requireTrimmedString } from './schema.js';

type Process = NonNullable<AgentRunLease['process']>;
export type ProbeGeneration = (process: Process) => Promise<ProcessGenerationStatus>;
const changed = () => new ProjectTaskError('PROJECT_AGENT_IDENTITY_MISMATCH', 409, 'Agent or terminal changed. Refresh the list and select it again.');
const sameSource = (a: AdoptedPaneIdentity, b: AdoptedPaneIdentity) => a.epoch === b.epoch && a.sessionId === b.sessionId && a.windowId === b.windowId
  && a.paneId === b.paneId && a.runnerPid === b.runnerPid && a.tty === b.tty;
const sameProcess = (a: Process | undefined, b: Process | undefined) => !!a && !!b && a.pid === b.pid && a.startedAt === b.startedAt && a.tty === b.tty;

export function createAgentAdoption(options: {
  runtime: ProjectTaskRuntime; carrier: ProjectAgentCarrier;
  launchFor(agentId: string): AgentCliLaunchAdapterV1 | null;
  currentRun: (paneId: string) => AgentRunLease | null;
  verifyForegroundProcess?: (source: Pick<AdoptionSource,'tty'>, process: Process) => Promise<boolean>;
  lock: { withLock<T>(owner: { operationId: string; }, fn: () => Promise<T>): Promise<T>; };
}, reconcile: (intent: ProjectAgentLaunchIntent, persist: boolean) => Promise<{ target?: unknown; }>) {
  const store = () => createProjectAgentLaunchStore(options.runtime.requireDatabase(), () => options.runtime.successfulWrite());
  async function project(projectId: string) {
    const row = await options.runtime.requireStore().getProject(projectId);
    if (row.archivedAt) throw new ProjectTaskError('PROJECT_NOT_FOUND', 404, 'Project is archived');
    return row;
  }
  function adapter() {
    if (!options.carrier.adoption || !options.verifyForegroundProcess)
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
        const terminal = createProjectTerminalStore(options.runtime.requireDatabase(), () => { }).adoptionFor(selectedSource);
        if (terminal && !terminal.target) throw changed();
        const lease = current(source);
        if (!lease?.process || lease.ref.runId !== runId) throw changed();
        const process = { ...lease.process };
        const { agentId, sessionId: nativeId } = lease.ref;
        const verify = async () => {
          if (!await options.verifyForegroundProcess!(source, process) || current(source) !== lease || !sameProcess(lease.process, process)
            || lease.ref.runId !== runId || lease.ref.agentId !== agentId || lease.ref.sessionId !== nativeId) throw changed();
          assertRequestAuthority();
        };
        await verify();
        // A server restart may issue a new lease for the same process. Continue a pending move only
        // when the recorded source, process generation and owning project still match exactly.
        const reserved = records.find(row => row.adoption?.operationId === row.operationId && !row.target && sameSource(row.adoption.source, source));
        if (reserved && (reserved.projectId !== projectId || !sameProcess(reserved.process, process))) throw changed();
        intent ??= reserved;
        if (intent && (!sameSource(intent.adoption!.source, source) || !sameProcess(intent.process, process))) throw changed();
        if (intent && (intent.agentId !== agentId || (intent.nativeSession && intent.nativeSession.sessionId !== nativeId))) throw changed();
        let cwd = source.cwd;
        const resolve = options.launchFor(agentId)?.resolveAdoptionCwd;
        if (resolve) {
          try {
            if (nativeId) {
              if (!options.carrier.readLaunchEnvironment) throw changed();
              cwd = await resolve({sessionId: nativeId}, lease.signal, options.carrier.readLaunchEnvironment);
            } else {
              if (!(await stat(cwd)).isDirectory()) throw changed();
              await access(cwd, constants.R_OK | constants.X_OK);
            }
          } catch {
            assertRequestAuthority();
            throw new ProjectTaskError('PROJECT_AGENT_RECOVERY_UNVERIFIED', 409, 'Could not verify the original conversation or its directory. Check the terminal before retrying.');
          }
          await verify();
        }
        const handoff = (operationId: string) => ({
          cwd, projectRoot: targetProject.rootPath, instructions: '',
          ...(nativeId ? {nativeSession: {agentId, sessionId: nativeId, operationId, runId, cwd, instructions: ''}} : {})
        });
        if (intent) {
          // Only an unfinished reservation reaches here. Its lease may now have a verified thread ID.
          const {nativeInstructions: _, ...pending} = intent;
          intent = {...pending, ...handoff(intent.operationId)};
          launches.put(intent, intent.operationId);
        } else {
          const operationId = randomUUID();
          const { epoch, sessionId, windowId, runnerPid, tty } = source;
          const draft = {
            projectId, operationId, requestId, ownerToken: randomUUID(), agentId, roleVersion: 1, ...handoff(operationId),
            sessionName: adoptedSessionName('hm-a', source, lease.ref.agentId, operationId), phase: 'dispatched' as const, process,
            adoption: { operationId, requestId, runId, source: { epoch, sessionId, windowId, paneId, runnerPid, tty } }
          };
          const name = adoptedDisplayName(source.windowName, lease.ref.agentId);
          const role = roles.reserveAgentWithLaunch(projectId, name, draft);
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
