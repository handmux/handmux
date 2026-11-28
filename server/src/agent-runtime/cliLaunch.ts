/** Provider-only launch material. Never accepted from, or returned to, an HTTP client. */
export interface PreparedAgentLaunch { executable: string; args: string[] }
export interface AgentCliLaunchAdapterV1 {
  apiVersion: 1;
  prepare(input: { cwd: string; instructions: string }, signal: AbortSignal): Promise<PreparedAgentLaunch>;
  prepareResume?(input: { cwd: string; instructions: string; sessionId: string }, signal: AbortSignal): Promise<PreparedAgentLaunch>;
  /** Restore a session that was already running when it joined the project. Its original instructions belong to the CLI. */
  prepareNativeResume?(input: { cwd: string; sessionId: string }, signal: AbortSignal): Promise<PreparedAgentLaunch>;
}
export function validCliLaunch(value: AgentCliLaunchAdapterV1 | undefined): value is AgentCliLaunchAdapterV1 {
  return value?.apiVersion === 1 && typeof value.prepare === 'function';
}

/** Only for failures proved to occur before any carrier could be created. */
export class AgentLaunchNotCreatedError extends Error {}
