import { requestJson } from './apiRequest.js';
import { ApiError } from './apiErrors.js';
import { t } from './i18n';
import type { TerminalBackend } from './terminalSessions.js';

export interface AgentHistoryRef { agentId: string; sessionId: string }
export type TerminalHistorySource = {cwd: string; backend: TerminalBackend; tmuxSession?: string};
export type HistorySource = {projectId: string} | TerminalHistorySource;
export interface HistoryRow {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAt: number;
  state: 'available' | 'running' | 'bound' | 'pending';
}
export type Startup = string | AgentHistoryRef;
export function startupFields(startup?: Startup) {
  if (startup === undefined) return {};
  return typeof startup === 'object' ? {history: startup} : {cmd: startup};
}

export async function listAgentHistory(agentId: string, source: HistorySource, signal: AbortSignal): Promise<HistoryRow[]> {
  const response = await requestJson('/api/agents/history', {
    method: 'POST', signal, timeoutMs: 30_000, body: JSON.stringify({agentId, ...source}),
  });
  if (!response || typeof response !== 'object' || !('sessions' in response) || !Array.isArray(response.sessions))
    throw new Error('Invalid history');
  const seen = new Set<string>();
  for (const row of response.sessions) {
    if (!row || typeof row.sessionId !== 'string' || !row.sessionId || seen.has(row.sessionId)
      || typeof row.title !== 'string' || typeof row.cwd !== 'string' || !row.cwd
      || !Number.isFinite(row.updatedAt) || !Number.isFinite(new Date(row.updatedAt).getTime()) || !['available', 'bound', 'pending', 'running'].includes(row.state))
      throw new Error('Invalid history entry');
    seen.add(row.sessionId);
  }
  return response.sessions.sort((a: HistoryRow,b: HistoryRow) => b.updatedAt - a.updatedAt);
}

export function historyError(error: unknown, fallback = t('agentHistory.failed')): string {
  if (error instanceof ApiError) {
    if (error.code === 'AGENT_HISTORY_CONFLICT') return t('agentHistory.conflict');
    if (error.code === 'AGENT_HISTORY_INVALID') return t('agentHistory.invalid');
    if (error.code === 'AGENT_HISTORY_UNAVAILABLE') return t('agentHistory.unavailable');
  }
  return fallback;
}
