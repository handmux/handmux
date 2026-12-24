import type { MutableRefObject } from 'react';
import type { AgentHistoryRef } from '../../agentHistory.js';
import type { RootView } from '../../storage.js';
import type { HostWindow } from '../../workspace/types.js';
import type { useProjectTabs } from '../../workspace/useProjectTabs.js';
import type {
  Project,
  ProjectAgentRole,
  ProjectAgentRuntimeState,
  ProjectTerminalSnapshot,
} from '../../projectTask/contracts.js';
import type { ProjectItem } from '../../projectTask/projectItems.js';
import type { useProjectAgentRuntime } from '../../projectTask/useProjectAgentRuntime.js';
import type { useProjectTerminalRuntime } from '../../projectTask/useProjectTerminalRuntime.js';
import type { useProjectForms } from './useProjectForms.js';

export type ProjectTabs = ReturnType<typeof useProjectTabs>;
export type SelectProjectItem = (project: Project, item: ProjectItem) => void;

export interface ProjectManagementOptions {
  forms: ReturnType<typeof useProjectForms>;
  tabs: ProjectTabs;
  projectAgent: ReturnType<typeof useProjectAgentRuntime>;
  projectTerminal: ReturnType<typeof useProjectTerminalRuntime>;
  sessionSelectionRef: MutableRefObject<number>;
  perspectiveRef: MutableRefObject<RootView>;
  projectSelectionRef: MutableRefObject<{ projectId: string; roleId: string | null; terminalId?: string } | null>;
  enterProjectAgent(
    project: Project,
    role: ProjectAgentRole,
    options?: {
      requireBound?: boolean;
      restore?: AgentHistoryRef;
      preparedRuntime?: {
        navigationEpoch: number;
        projectId: string;
        roleId: string;
        value: ProjectAgentRuntimeState;
        launchMode?: 'new' | 'resume';
      };
    },
  ): Promise<boolean>;
  enterProjectTerminal(
    project: Project,
    snapshot: ProjectTerminalSnapshot,
    options?: { requireBound?: boolean },
  ): Promise<boolean>;
  selectProjectItem: SelectProjectItem;
  leaveProjectTerminal(project: Project, id: string, items: ProjectItem[], navigationEpoch: number): void;
  blockInput(): void;
  onSelectedRoleStopped(): void;
  onProjectEmptied(project: Project): void;
  refreshResources(): void;
  handledAuth(error: unknown): boolean;
  needToken: boolean;
  windowInManagement: HostWindow | null;
  setManageWindow(window: HostWindow): void;
}
