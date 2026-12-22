import type { AgentRunLease } from './run.js';

/** Provider-only launch material. Never accepted from, or returned to, an HTTP client. */
export interface PreparedAgentLaunch { executable: string; args: string[] }
export type ReadLaunchEnvironment = (keys: readonly string[], options?: ({allowAbsentServer: true} | {tmuxSession: string}) & {signal?: AbortSignal}) => Promise<NodeJS.ProcessEnv>;
export interface AgentCliLaunchAdapterV1 {
  apiVersion: 1;
  prepare(input: { cwd: string; instructions: string }, signal: AbortSignal): Promise<PreparedAgentLaunch>;
  /** Revalidate stored history on each resume. */
  verifyHistoryBeforeResume?: true;
  prepareResume?(input: { cwd: string; instructions: string; sessionId: string }, signal: AbortSignal): Promise<PreparedAgentLaunch>;
  /** Prove a legacy and current process belong to one owned runner and native session. */
  verifyProcessHandoff?(input: {
    paneId: string; runnerPid: number; sessionId: string; requireResume: boolean;
    previous: NonNullable<AgentRunLease['process']>; current: NonNullable<AgentRunLease['process']>;
  }, signal: AbortSignal): Promise<boolean>;
  /** Recover an adopted session's original directory only from verified native metadata. */
  resolveAdoptionCwd?(input: { sessionId: string }, signal: AbortSignal, readLaunchEnvironment: ReadLaunchEnvironment): Promise<string>;
  /** Independently verify this exact native conversation can be reopened after the carrier exits. */
  verifyStopRecovery?(input: { cwd: string; sessionId: string }, signal: AbortSignal, readLaunchEnvironment: ReadLaunchEnvironment): Promise<void>;
}
export function validCliLaunch(value: AgentCliLaunchAdapterV1 | undefined): value is AgentCliLaunchAdapterV1 {
  return value?.apiVersion === 1 && typeof value.prepare === 'function';
}

/** Only for failures proved to occur before any carrier could be created. */
export class AgentLaunchNotCreatedError extends Error {}
