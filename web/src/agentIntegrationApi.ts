import { requestJson } from './apiRequest.js';

export type AgentIntegrationName = string;
export type AgentIntegrationStatus =
  | 'ready'
  | 'not-installed'
  | 'not-enabled'
  | 'needs-repair'
  | 'conflict';

export interface AgentIntegrationSnapshot {
  name: AgentIntegrationName;
  label?: string;
  managed?: boolean;
  status: AgentIntegrationStatus;
  reason?: 'initialize-first';
}

export interface AgentIntegrationEnableResult extends AgentIntegrationSnapshot {
  changed: boolean;
}

const AGENT_ID = /^[a-z][a-z0-9-]{0,63}$/;
const STATUSES = new Set<AgentIntegrationStatus>([
  'ready', 'not-installed', 'not-enabled', 'needs-repair', 'conflict',
]);

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
);

function snapshotOf(value: unknown): AgentIntegrationSnapshot | null {
  const item = recordOf(value);
  if (!item || typeof item.name !== 'string' || !AGENT_ID.test(item.name)
    || (item.label !== undefined && (typeof item.label !== 'string' || !item.label.trim()))
    || (item.managed !== undefined && typeof item.managed !== 'boolean')
    || typeof item.status !== 'string'
    || !STATUSES.has(item.status as AgentIntegrationStatus)) return null;
  return {
    name: item.name,
    ...(item.label !== undefined ? { label: item.label } : {}),
    ...(item.managed !== undefined ? { managed: item.managed } : {}),
    status: item.status as AgentIntegrationStatus,
    ...(item.reason === 'initialize-first' ? { reason: item.reason } : {}),
  };
}

export function parseAgentIntegrations(value: unknown): AgentIntegrationSnapshot[] | null {
  const response = recordOf(value);
  if (!Array.isArray(response?.integrations)) return null;
  const snapshots: AgentIntegrationSnapshot[] = [];
  const names = new Set<string>();
  for (const raw of response.integrations) {
    // A future status can be skipped without hiding other usable integrations.
    const row = recordOf(raw);
    if (!row || typeof row.name !== 'string' || names.has(row.name)) return null;
    names.add(row.name);
    if (typeof row.status === 'string' && !STATUSES.has(row.status as AgentIntegrationStatus)) continue;
    const item = snapshotOf(row);
    if (!item) return null;
    snapshots.push(item);
  }
  return snapshots.length || !response.integrations.length ? snapshots : null;
}

function parseEnableResult(value: unknown): AgentIntegrationEnableResult | null {
  const result = recordOf(value);
  const snapshot = snapshotOf(result);
  if (!snapshot || typeof result?.changed !== 'boolean') return null;
  return { ...snapshot, changed: result.changed };
}

export async function readAgentIntegrations(): Promise<AgentIntegrationSnapshot[]> {
  const parsed = parseAgentIntegrations(await requestJson('/api/agent-integrations', { timeoutMs: 8_000 }));
  if (!parsed) throw new Error('Invalid Agent integration response');
  return parsed;
}

export async function enableAgentIntegration(
  name: AgentIntegrationName,
): Promise<AgentIntegrationEnableResult> {
  const parsed = parseEnableResult(await requestJson(
    `/api/agent-integrations/${encodeURIComponent(name)}/enable`,
    { method: 'POST', timeoutMs: 15_000 },
  ));
  if (!parsed || parsed.name !== name) throw new Error('Invalid Agent integration response');
  return parsed;
}
