import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { BUILTIN_AGENT_ADAPTER_VALIDATION, getAgentAdapter } from '../agents/index.js';
import type { BuiltinAgentAdapter } from '../agents/index.js';
import { codebuddyStatePath } from './state.js';

const adapters: readonly BuiltinAgentAdapter[] = BUILTIN_AGENT_ADAPTER_VALIDATION.available;
export const AGENT_NAMES = adapters.filter(adapter => adapter.integration).map(adapter => adapter.id);
export type AgentName = string;
export type AgentIntegrationStatus =
  | 'ready'
  | 'not-installed'
  | 'not-enabled'
  | 'needs-repair'
  | 'conflict';

export interface AgentIntegrationContext {
  home: string;
  piEntryFile: string;
  hooksSrcDir: string;
  claudeStateFile: string;
  // CodeBuddy's Hook state file, on the same stable per-user path as Claude's. Optional only so callers
  // built before CodeBuddy existed keep compiling; the default is derived from `home`.
  codebuddyStateFile?: string;
  executableAvailable: (command: string) => boolean;
}

export interface AgentIntegrationResult {
  name: AgentName;
  status: AgentIntegrationStatus;
  changed: boolean;
}

export function agentName(value: unknown): AgentName | null {
  const adapter = getAgentAdapter(value);
  return adapter?.integration ? adapter.id : null;
}

export function managedIntegration(value: unknown): boolean {
  const integration = getAgentAdapter(value)?.integration;
  return !!integration && integration !== 'builtin';
}

// Resolve from PATH without running the Agent. This keeps `agent status/list` read-only and avoids startup
// output, prompts, config migrations, or other behavior an upstream CLI may attach to `--version`.
export function executableOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!command || command.includes('/') || command.includes('\\')) return false;
  const pathValue = env.PATH;
  if (!pathValue) return false;
  const extensions = platform === 'win32'
    ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, platform === 'win32' ? `${command}${extension}` : command);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
          return true;
        }
      } catch { /* keep searching */ }
    }
  }
  return false;
}

export function defaultAgentIntegrationContext({
  home = homedir(),
  piEntryFile,
  hooksSrcDir,
  claudeStateFile,
  codebuddyStateFile,
}: Omit<AgentIntegrationContext, 'home' | 'executableAvailable' | 'codebuddyStateFile'>
  & { home?: string; codebuddyStateFile?: string }): AgentIntegrationContext {
  return {
    home,
    piEntryFile,
    hooksSrcDir,
    claudeStateFile,
    codebuddyStateFile: codebuddyStateFile ?? codebuddyStatePath(home),
    executableAvailable: (command) => executableOnPath(command),
  };
}

function inspect(adapter: BuiltinAgentAdapter, context: AgentIntegrationContext) {
  const {id:name, label, integration} = adapter;
  if (!integration) throw new Error('Unknown Agent integration');
  const health = !context.executableAvailable(name) ? {status:'not-installed' as const}
    : integration === 'builtin' ? {status:'ready' as const}
    : integration.inspect(context);
  return {name, label, managed:integration !== 'builtin', ...health};
}

export function listAgentIntegrations(context: AgentIntegrationContext, registry = adapters) {
  return registry.filter(adapter => adapter.integration).map(adapter => inspect(adapter, context))
    .sort((left, right) => Number(right.managed) - Number(left.managed));
}

// Refresh already-owned files on restart, even with a restricted PATH. No implicit enable.
export function syncAgentIntegrations(context: AgentIntegrationContext, localHome = context.home): void {
  for (const {integration} of adapters) {
    if (!integration || integration === 'builtin') continue;
    try { integration.sync?.(context, localHome); }
    catch { /* each integration is best-effort and independent at startup */ }
  }
}

export function agentIntegrationInfo(name: AgentName, context: AgentIntegrationContext) {
  const adapter = getAgentAdapter(name);
  if (!adapter) throw new Error('Unknown Agent integration');
  return inspect(adapter, context);
}

export function agentIntegrationStatus(name: AgentName, context: AgentIntegrationContext): AgentIntegrationStatus {
  return agentIntegrationInfo(name, context).status;
}

export function shouldOfferClaudeIntegration(context: AgentIntegrationContext): boolean {
  const info = agentIntegrationInfo('claude', context);
  return info.status === 'not-enabled' && !info.reason;
}

export function enableAgentIntegration(name: AgentName, context: AgentIntegrationContext): AgentIntegrationResult {
  const integration = getAgentAdapter(name)?.integration;
  if (!integration) throw new Error('Unknown Agent integration');
  const {status, reason} = agentIntegrationInfo(name, context);
  if (integration === 'builtin' || status === 'not-installed' || status === 'conflict' || reason) {
    return {name, status, changed:false};
  }
  return {name, ...integration.enable(context, status)};
}

export function disableAgentIntegration(name: AgentName, context: AgentIntegrationContext): AgentIntegrationResult {
  const integration = getAgentAdapter(name)?.integration;
  if (!integration) throw new Error('Unknown Agent integration');
  if (integration === 'builtin') return {name, status:'ready', changed:false};
  return {name, ...integration.disable(context)};
}
