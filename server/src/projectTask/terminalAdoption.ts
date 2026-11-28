import { randomUUID } from 'node:crypto';
import { adoptedDisplayName, adoptedSessionName, paneIdentity, sourceToken } from '../agent-runtime/adoptPane.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { PublicApiError } from '../apiErrors.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { createProjectAgentLaunchStore, type ReleasedProjectCarriers } from './agentLaunchStore.js';
import type { CarrierObservation } from './agentLaunch.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { ProjectTaskError, requireTrimmedString } from './schema.js';
import type { ProjectTerminalCarrier, ProjectTerminalSnapshot } from './terminalRuntime.js';
import { createProjectTerminalStore, type ProjectTerminalIntent } from './terminals.js';

const changed = () => new PublicApiError(409, 'PROJECT_TERMINAL_IDENTITY_MISMATCH', 'The terminal changed. Refresh and select it again.');
const unavailable = () => new PublicApiError(503, 'PROJECT_TERMINAL_UNAVAILABLE', 'Could not confirm this terminal. Refresh the project and retry.');

export function createTerminalAdoption(options: {
  runtime: ProjectTaskRuntime;
  carrier: ProjectTerminalCarrier;
  currentRun?: (paneId: string) => AgentRunLease | null;
  lock: { withLock<T>(owner: { operationId: string }, fn: () => Promise<T>): Promise<T> };
}, active: (projectId: string) => Promise<unknown>, snapshot: (intent: ProjectTerminalIntent, observed: CarrierObservation) => ProjectTerminalSnapshot) {
  const store = () => createProjectTerminalStore(options.runtime.requireDatabase(), () => options.runtime.successfulWrite());
  const launches = () => createProjectAgentLaunchStore(options.runtime.requireDatabase(), () => options.runtime.successfulWrite());
  const released: ReleasedProjectCarriers = claims => launches().releasedCarriers(claims);

  const isAgent = (paneId: string) => {
    const lease = options.currentRun!(paneId);
    return !!lease && !lease.signal.aborted;
  };
  function adapter() {
    if (!options.carrier.adoption || !options.currentRun) throw unavailable();
    return options.carrier.adoption;
  }
  async function observe(intent: ProjectTerminalIntent) {
    const observation = await options.carrier.read(intent);
    assertRequestAuthority();
    if (observation.kind === 'owned' && !intent.target) {
      intent.target = observation.target;
      intent.phase = 'observed';
      store().put(intent);
    }
    return observation;
  }
  return {
    async candidates(projectId: string) {
      await active(projectId);
      return (await adapter().list(released)).filter(source => !isAgent(source.paneId)).map(source => {
        const { paneId, sessionName, windowName, windowIndex, paneIndex, currentCommand } = source;
        return { paneId, sessionName, windowName, windowIndex, paneIndex, currentCommand, sourceToken: sourceToken(source) };
      });
    },
    // Called only by the archive POST while the shared workspace lock is held.
    async confirmPendingAdoptions(projectId: string) {
      for (const intent of store().list(projectId)) {
        if (intent.adoption && !intent.target) await observe(intent);
      }
    },
    async adopt(projectId: string, input: Record<string, unknown>): Promise<ProjectTerminalSnapshot> {
      const paneId = requireTrimmedString(input.paneId, 'paneId', 64, 'PROJECT_VALIDATION');
      const selection = requireTrimmedString(input.sourceToken, 'sourceToken', 128, 'PROJECT_VALIDATION');
      const requestId = requireTrimmedString(input.requestId, 'requestId', 128, 'PROJECT_VALIDATION');
      if (!/^%\d+$/.test(paneId)) throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Invalid pane ID');
      return options.lock.withLock({ operationId: 'adopt-' + paneId.slice(1) }, async () => {
        await active(projectId);
        const carrier = adapter();
        const records = store();
        const request = records.byRequest(projectId, requestId);
        if (request && (!request.adoption || request.adoption.source.paneId !== paneId
          || request.adoption.sourceToken !== selection)) throw changed();
        let intent = request ?? records.adoptionFor(selection);
        if (intent && (intent.terminal.projectId !== projectId || intent.adoption?.source.paneId !== paneId)) throw changed();
        if (intent) {
          if (intent.closedAt) throw new PublicApiError(404, 'PROJECT_TERMINAL_NOT_FOUND', 'The terminal was closed. Refresh and select it again.');
          const observed = await observe(intent);
          if (intent.target) return snapshot(intent, observed);
        }
        const source = (await carrier.list(released)).find(row => row.paneId === paneId);
        if (!source || sourceToken(source) !== selection || isAgent(paneId)) throw changed();
        // A disconnected Agent move may have reserved the source before its lease disappeared.
        const pendingAgent = launches().list().some(row => !row.target && row.adoption?.operationId === row.operationId
          && sourceToken(row.adoption.source) === selection);
        if (pendingAgent) throw changed();
        if (!intent) {
          const operationId = randomUUID();
          const now = new Date().toISOString();
          intent = {
            terminal: {
              id: randomUUID(), projectId, name: adoptedDisplayName(source.windowName, 'Terminal'),
              description: '', cwd: source.cwd, version: 1, createdAt: now, updatedAt: now,
            },
            requestId, operationId, ownerToken: randomUUID(), sessionName: adoptedSessionName('hm-t', source, 'Terminal', operationId),
            cwd: source.cwd, cmd: '', phase: 'dispatched', cmdPhase: 'complete', adoption: { source: paneIdentity(source), sourceToken: selection },
          };
          assertRequestAuthority();
          records.put(intent);
        }
        const pinned = intent;
        const verify = async () => {
          await active(projectId);
          const latest = records.get(projectId, pinned.terminal.id);
          if (!latest || latest.closedAt || latest.operationId !== pinned.operationId || isAgent(paneId)) throw changed();
          if (source.formerOwner && !released([source.formerOwner]).has(source.sessionId)) throw changed();
          assertRequestAuthority();
        };
        try {
          await carrier.move(pinned, source, verify);
        } catch (error) {
          // tmux may have completed the move before the transport failed. A proven original pane
          // completes the reservation; only a proven unused staging pane may be discarded.
          assertRequestAuthority();
          const observed = await observe(pinned);
          if (observed.kind === 'owned') return snapshot(pinned, observed);
          if (await carrier.discardStaging(pinned)) {
            assertRequestAuthority();
            records.discardReservation(pinned);
          }
          if (error instanceof PublicApiError) throw error;
          if (error instanceof ProjectTaskError && error.code === 'PROJECT_AGENT_IDENTITY_MISMATCH') throw changed();
          throw unavailable();
        }
        const observed = await observe(pinned);
        if (observed.kind !== 'owned') throw unavailable();
        return snapshot(pinned, observed);
      });
    },
  };
}
