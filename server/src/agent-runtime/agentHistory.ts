import { readBeforeAbort } from '../readBeforeAbort.js';
import { PublicApiError } from '../apiErrors.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import type { AgentRunRef, AgentSessionRef } from './run.js';

export type AgentHistorySelection = AgentSessionRef;
export type HistoryEntry = AgentSessionRef & { title: string; cwd: string; updatedAt: number };
export type VerifiedHistoryEntry = HistoryEntry & { release(): void };
type HistoryState = 'available' | 'bound' | 'running' | 'pending';
type LaunchTarget = 'tmux' | 'rex' | {tmuxSession: string};
interface HistoryOptions {
  read(input: { agentId: string; cwd: string; signal: AbortSignal; sessionId?: string; target: LaunchTarget }):
    Promise<(Omit<HistoryEntry,'agentId'> & {running?: boolean})[]>;
  supports(agentId: string): boolean;
  active(): AgentRunRef[];
  bound(exceptRole?: string): AgentSessionRef[];
  terminalCommand(row: HistoryEntry): string;
}
export interface AgentHistory {
  verify(selection: unknown, cwd: string, signal: AbortSignal, roleId?: string, reserve?: boolean): Promise<VerifiedHistoryEntry>;
}
export type HistoryService = ReturnType<typeof createAgentHistory>;
export function invalidHistory(): never {
  throw new PublicApiError(400, 'AGENT_HISTORY_INVALID', 'Choose a conversation from this directory.');
}
function unavailable(): never {
  throw new PublicApiError(503, 'AGENT_HISTORY_UNAVAILABLE', 'Cannot read local conversation history. Check the agent and retry.');
}
function conflict(): never {
  throw new PublicApiError(409, 'AGENT_HISTORY_CONFLICT', 'The conversation changed or is in use. Refresh history.');
}
export function historySelection(input: unknown): AgentHistorySelection {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidHistory();
  const {agentId, sessionId} = input as Record<string, unknown>;
  if (Object.keys(input).length !== 2 || typeof agentId !== 'string' || typeof sessionId !== 'string'
    || !/^[a-z0-9-]{1,64}$/.test(agentId) || !/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$/.test(sessionId)) return invalidHistory();
  return {agentId, sessionId};
}

export function createAgentHistory(options: HistoryOptions) {
  const pending = new Set<string>();
  const key = (row: AgentSessionRef) => row.agentId + '/' + row.sessionId;
  function occupancy(exceptRole?: string) {
    const bound = new Set(options.bound(exceptRole).map(key));
    const running = new Set(options.active().flatMap(r => r.sessionId ? [key({...r,sessionId:r.sessionId})] : []));
    return (row: AgentSessionRef, nativeRunning = false): HistoryState => {
      const id = key(row);
      return bound.has(id) ? 'bound' : nativeRunning || running.has(id) ? 'running' : pending.has(id) ? 'pending' : 'available';
    };
  }
  async function read(agentId: string, cwd: string, signal: AbortSignal, target: LaunchTarget, sessionId?: string) {
    if (!options.supports(agentId) || !cwd.startsWith('/')) return invalidHistory();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const rows = await readBeforeAbort(deadline, () => options.read({
      agentId, cwd, signal: deadline, target, ...(sessionId ? {sessionId} : {}),
    })).catch(() => unavailable());
    assertRequestAuthority();
    return rows.filter(row => row.cwd === cwd);
  }
  async function verify(input: unknown, cwd: string, signal: AbortSignal, roleId?: string, reserve = false, target: LaunchTarget = 'tmux'): Promise<VerifiedHistoryEntry> {
    const selected = historySelection(input);
    const {agentId, sessionId} = selected;
    const rows = await read(agentId, cwd, signal, target, sessionId);
    const matches = rows.filter(row => row.sessionId === sessionId);
    const row = matches[0];
    if (!row || matches.length !== 1 || occupancy(roleId)(selected, row.running) !== 'available') return conflict();
    const id = key(selected);
    if (reserve) pending.add(id);
    let held = reserve;
    return {...row, agentId, release() { if (held) { held = false; pending.delete(id); } }};
  }
  return {
    supports: options.supports,
    verify,
    async list(agentId: string, cwd: string, signal: AbortSignal, target: LaunchTarget) {
      const rows = await read(agentId, cwd, signal, target);
      const state = occupancy();
      return rows.sort((a,b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId))
        .slice(0,100).map(({sessionId,title,updatedAt,running}) => ({
          sessionId, title: title.slice(0,200), updatedAt, cwd, state: state({agentId,sessionId}, running),
        }));
    },
    async terminal(input: unknown, cwd: string, target: LaunchTarget, signal: AbortSignal) {
      const row = await verify(input,cwd,signal,undefined,true,target);
      try {
        const command = options.terminalCommand(row);
        return {command, release: row.release};
      } catch (error) { row.release(); throw error; }
    },
  };
}

// Keep a reservation across terminal creation and command dispatch. A new process
// can take a discovery round to become visible, including after a lost response.
export async function withHistoryCommand<T>(
  service: HistoryService | undefined, input: unknown, cwd: string | undefined, cmd: string,
  target: LaunchTarget, run: (command: string, onDispatch?: () => void) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (input === undefined) return run(cmd);
  if (cmd || !cwd) return invalidHistory();
  if (!service) return unavailable();
  const launch = await service.terminal(input, cwd, target, signal ?? AbortSignal.timeout(15_000));
  let dispatched = false;
  try {
    assertRequestAuthority();
    return await run(launch.command, () => { dispatched = true; });
  } finally {
    if (dispatched) setTimeout(launch.release, 10_000).unref();
    else launch.release();
  }
}
