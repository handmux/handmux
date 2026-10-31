import type { ProjectAgentRole, ProjectTerminalSnapshot } from './contracts.js';
import { orderedProjectAgents } from './useProjectAgents.js';
export type ProjectItem = {
    kind: 'agent';
    id: string;
    name: string;
    role: ProjectAgentRole;
} | {
    kind: 'terminal';
    id: string;
    name: string;
    snapshot: ProjectTerminalSnapshot;
};
export function projectItems(projectId: string, roles: readonly ProjectAgentRole[], terminals: readonly ProjectTerminalSnapshot[]): ProjectItem[] {
    return orderedProjectAgents(projectId, [...roles.map(role => ({ kind: 'agent' as const, id: role.id, name: role.name, role })), ...terminals.filter(row => row.runtime.status !== 'exited').map(snapshot => ({ kind: 'terminal' as const, id: snapshot.terminal.id, name: snapshot.terminal.name, snapshot }))]);
}
