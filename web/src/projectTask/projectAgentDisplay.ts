import type { TerminalDisplayFrame } from '../terminalSeed.js';
import type { AgentConversationViewItem } from '../hooks/useAgentConversation.js';
import { parseConversationDraft } from '../agentConversationApi.js';
import type { ConversationItem } from '../agentConversationTypes.js';
import type { ProjectAgentRuntimeState } from './contracts.js';

const KEY = 'handmux.project-agent-display.v1';
const TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 2 * 1024 * 1024;
export interface ProjectDisplayWorkspace {
  session: { id: string; name: string; projectOwned?: boolean };
  windows: Array<{ id: string; name: string; panes: number }>;
  window: { id: string; name: string; panes: number };
  panes: Array<{ id: string; cwd?: string | null }>;
  paneId: string;
}
export interface ProjectAgentDisplay {
  projectId: string;
  roleId: string;
  savedAt: number;
  association: string;
  target: NonNullable<ProjectAgentRuntimeState['target']>;
  run: NonNullable<ProjectAgentRuntimeState['run']>;
  operationId: string;
  lens: 'chat' | 'terminal';
  workspace: ProjectDisplayWorkspace;
  items: AgentConversationViewItem[];
  conversationSaved: boolean;
  terminal?: TerminalDisplayFrame;
}
const rows = new Map<string, ProjectAgentDisplay>();
let initialized = false;
let revision = 0;
const revisionListeners = new Set<() => void>();
const invalidationListeners = new Set<(projectId?: string, roleId?: string) => void>();
export function subscribeProjectDisplayInvalidation(listener: (projectId?: string, roleId?: string) => void): () => void {
  invalidationListeners.add(listener);
  return () => { invalidationListeners.delete(listener); };
}
export function subscribeProjectDisplayRevision(listener: () => void): () => void {
  revisionListeners.add(listener);
  return () => { revisionListeners.delete(listener); };
}
let timer: ReturnType<typeof setTimeout> | undefined;
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const str = (value: unknown, max = 1024): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const key = (projectId: string, roleId: string) => JSON.stringify([projectId, roleId]);
export function projectDisplayAssociation(runtime: ProjectAgentRuntimeState | null): string | null {
  const { target, run, operationId } = runtime ?? {};
  return target && run && operationId ? JSON.stringify([operationId, run.agentId, run.runId, run.sessionId ?? null,
    target.sessionId, target.sessionName, target.windowId, target.paneId]) : null;
}
function parse(value: unknown): ProjectAgentDisplay | null {
  const v = record(value), target = record(v?.target), run = record(v?.run), w = record(v?.workspace);
  const session = record(w?.session), win = record(w?.window);
  if (!v || !target || !run || !w || !session || !win || !str(v.projectId) || !str(v.roleId)
    || typeof v.savedAt !== 'number' || !Number.isFinite(v.savedAt) || v.savedAt > Date.now() + 60_000 || Date.now() - v.savedAt > TTL
    || !str(v.operationId) || !str(run.agentId, 64) || !str(run.runId) || !str(run.paneId)
    || (run.sessionId !== undefined && !str(run.sessionId))
    || !str(target.sessionName) || !/^\$\d+$/.test(String(target.sessionId))
    || !/^@\d+$/.test(String(target.windowId)) || !/^%\d+$/.test(String(target.paneId))
    || run.paneId !== target.paneId || session.id !== target.sessionId || session.name !== target.sessionName
    || win.id !== target.windowId || w.paneId !== target.paneId || !str(win.name) || typeof win.panes !== 'number'
    || !Array.isArray(v.items) || v.items.length > 200 || typeof v.conversationSaved !== 'boolean'
    || !['chat', 'terminal'].includes(String(v.lens))) return null;
  const items: AgentConversationViewItem[] = [];
  for (const raw of v.items) {
    const row = record(raw), item = record(row?.item), draft = parseConversationDraft(item);
    if (!row || !item || !draft || !str(row.key, 2048) || !str(item.id, 256) || item.sessionId !== run.sessionId
      || !['complete', 'error', 'truncated'].includes(String(item.status))) return null;
    // Retained content is never a submission, live delta, capability, cursor or receipt.
    const error = record(item.error), truncation = record(item.truncation);
    if (item.status === 'error' && (!error || !str(error.code, 256) || !str(error.message, 4096))) return null;
    if (item.status === 'truncated' && (!truncation || !['size_limit','provider_truncated','redacted','unavailable'].includes(String(truncation.reason)))) return null;
    const clean = { ...draft, id: item.id, sessionId: item.sessionId, status: item.status,
      ...(typeof item.sourceCreatedAt === 'number' && Number.isFinite(item.sourceCreatedAt) ? {sourceCreatedAt:item.sourceCreatedAt} : {}),
      ...(error ? {error:{code:error.code,message:error.message}} : {}),
      ...(truncation ? {truncation:{reason:truncation.reason}} : {}),
    } as ConversationItem;
    items.push({ key: row.key, item: clean, provisional: false });
  }
  const terminal = record(v.terminal);
  if (terminal && (typeof terminal.ansi !== 'string' || terminal.ansi.length * 2 > 256 * 1024
    || !Number.isInteger(terminal.width) || Number(terminal.width) < 1 || Number(terminal.width) > 1000
    || !Number.isInteger(terminal.height) || Number(terminal.height) < 1 || Number(terminal.height) > 1000
    || typeof terminal.alt !== 'boolean' || (terminal.serialized !== undefined && typeof terminal.serialized !== 'boolean'))) return null;
  const result: ProjectAgentDisplay = {
    projectId: v.projectId, roleId: v.roleId, savedAt: v.savedAt, association: String(v.association),
    operationId: v.operationId, target: target as unknown as ProjectAgentDisplay['target'], run: run as unknown as ProjectAgentDisplay['run'],
    lens: v.lens as ProjectAgentDisplay['lens'], conversationSaved: v.conversationSaved,
    workspace: { session: { id: String(session.id), name: String(session.name), projectOwned: true },
      window: { id: String(win.id), name: win.name, panes: win.panes },
      windows: [{ id: String(win.id), name: win.name, panes: win.panes }], panes: [{ id: String(target.paneId) }], paneId: String(target.paneId) },
    items, ...(terminal ? { terminal: terminal as unknown as TerminalDisplayFrame } : {}),
  };
  return result.association === projectDisplayAssociation(result as unknown as ProjectAgentRuntimeState) ? result : null;
}
function persist(): void {
  clearTimeout(timer); timer = undefined;
  const ordered = [...rows.values()].filter(row => Date.now() - row.savedAt <= TTL).sort((a, b) => b.savedAt - a.savedAt).slice(0, 8);
  while (ordered.length && JSON.stringify(ordered).length * 2 > MAX_BYTES) ordered.pop();
  rows.clear(); for (const row of ordered) rows.set(key(row.projectId, row.roleId), row);
  try { if (ordered.length) localStorage.setItem(KEY, JSON.stringify(ordered)); else localStorage.removeItem(KEY); } catch { /* display storage is best effort */ }
}
function initialize(): void {
  if (initialized) return;
  initialized = true;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw && raw.length * 2 <= MAX_BYTES) {
      const values: unknown = JSON.parse(raw);
      if (Array.isArray(values)) for (const value of values.slice(0, 8)) { const row = parse(value); if (row) rows.set(key(row.projectId, row.roleId), row); }
    }
  } catch { /* invalid or unavailable storage is a cold entry */ }
  window.addEventListener('pagehide', persist);
}
export function readProjectAgentDisplay(projectId: string, roleId: string): ProjectAgentDisplay | null {
  initialize(); const row = rows.get(key(projectId, roleId));
  return row && Date.now() - row.savedAt <= TTL ? row : null;
}
export function projectDisplayRevision(): number { return revision; }
export function saveProjectAgentDisplay(value: ProjectAgentDisplay, expectedRevision: number): void {
  initialize(); if (expectedRevision !== revision) return;
  const row = parse({ ...value, items: value.items.filter(item => !item.provisional && !item.live && 'id' in item.item).slice(-200) });
  if (!row || JSON.stringify(row).length * 2 > MAX_BYTES) return;
  rows.delete(key(row.projectId, row.roleId)); rows.set(key(row.projectId, row.roleId), row);
  while (rows.size > 8 || JSON.stringify([...rows.values()]).length * 2 > MAX_BYTES) rows.delete(rows.keys().next().value!);
  if (!timer) timer = setTimeout(persist, 500);
}
export function clearProjectAgentDisplay(projectId?: string, roleId?: string, revokeEntry = true): void {
  initialize(); ++revision;
  for (const [id, row] of rows) if (!projectId || (row.projectId === projectId && (!roleId || row.roleId === roleId))) rows.delete(id);
  persist();
  if (revokeEntry) for (const listener of invalidationListeners) listener(projectId, roleId);
  for (const listener of revisionListeners) listener();
}
