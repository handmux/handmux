import type {ProjectTaskRecord, ProjectTaskType} from './contracts.js';

export interface ProjectTaskFilters {
  query: string;
  type: 'all' | ProjectTaskType;
  assignee: 'all' | 'unassigned' | 'role';
  roleId: string;
  showEnded: boolean;
}
export const defaultTaskFilters = (): ProjectTaskFilters => ({query:'',type:'all',assignee:'all',roleId:'',showEnded:true});
const preferenceKey = (projectId: string) => `handmux.project-task-filters.${projectId}`;

export function normalizeTaskFilters(value: unknown): ProjectTaskFilters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultTaskFilters();
  const row = value as Record<string,unknown>;
  const roleId = typeof row.roleId === 'string' ? row.roleId.trim() : '';
  const assignee = row.assignee === 'unassigned' ? 'unassigned' : row.assignee === 'role' && roleId ? 'role' : 'all';
  return {
    query:typeof row.query === 'string' ? row.query.trim() : '',
    type:row.type === 'feature' || row.type === 'bug' || row.type === 'task' ? row.type : 'all',
    assignee,roleId:assignee === 'role' ? roleId : '',
    showEnded:typeof row.showEnded === 'boolean' ? row.showEnded : true,
  };
}
export function readTaskFilters(projectId: string): ProjectTaskFilters {
  try {return normalizeTaskFilters(JSON.parse(localStorage.getItem(preferenceKey(projectId)) ?? 'null'));}
  catch {return defaultTaskFilters();}
}
export function saveTaskFilters(projectId: string, filters: ProjectTaskFilters): void {
  try {localStorage.setItem(preferenceKey(projectId),JSON.stringify(normalizeTaskFilters(filters)));}
  catch { /* Applied filters still work for this visit when device storage is unavailable. */ }
}
export function hasTaskFilters(filters: ProjectTaskFilters): boolean {
  return !!filters.query.trim() || filters.type !== 'all' || filters.assignee !== 'all' || !filters.showEnded;
}
export function taskMatchesFilters(task: ProjectTaskRecord, filters: ProjectTaskFilters): boolean {
  const query = filters.query.trim().toLowerCase();
  return (!query || task.description.toLowerCase().includes(query) || task.title.toLowerCase().includes(query))
    && (filters.type === 'all' || task.type === filters.type)
    && (filters.assignee === 'all' || (filters.assignee === 'unassigned' ? task.assigneeRoleId === null : task.assigneeRoleId === filters.roleId))
    && (filters.showEnded || (task.status !== 'completed' && task.status !== 'archived'));
}
