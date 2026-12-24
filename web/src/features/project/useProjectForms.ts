import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project, ProjectAgentRole, ProjectTerminalSnapshot } from '../../projectTask/contracts.js';
import { useBackButton } from '../../hooks/useBackButton.js';

import { useToast } from '../../overlays/Toast.js';
import { getBoundProjects } from '../../storage.js';
import type { ProjectManagementOptions } from './management.js';

export interface ProjectCreationTarget {
  project: Project;
  navigationEpoch: number;
  bindingGeneration: number;
  requireBound: boolean;
}

export function canOpenCreatedItem(target: ProjectCreationTarget, {sessionSelectionRef, forms}: ProjectManagementOptions): boolean {
  return target.navigationEpoch === sessionSelectionRef.current
    && target.bindingGeneration === (forms.projectBindingGenerationRef.current.get(target.project.id) ?? 0)
    && (!target.requireBound || getBoundProjects().includes(target.project.id));
}

export interface ProjectAdoptionTarget {
  id: string;
  kind: 'agent' | 'terminal';
  project: Project;
  navigationEpoch: number;
  bindingGeneration: number;
  account: number;
  edit?:
    | { kind: 'agent'; role: ProjectAgentRole }
    | { kind: 'terminal'; snapshot: ProjectTerminalSnapshot; initialName: string; initialDescription: string };
}

// Keep ownership alive across navigation while async creation and adoption settle.
export function useProjectForms() {
  const projectRemoval = useToast();
  const newWindowGenerationRef = useRef(0);
  const [projectAddTarget, setProjectAddTarget] = useState<{
    project: Project;
    kind: 'agent' | 'terminal' | 'all';
  } | null>(null);
  const openProjectAddMenu = (project: Project, kind: 'agent' | 'terminal' | 'all' = 'all'): void => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setProjectAddTarget({ project, kind });
  };
  const projectBindingGenerationRef = useRef(new Map<string, number>());
  const projectAdoptionContextRef = useRef({ account: 0, live: true });
  useEffect(() => {
    projectAdoptionContextRef.current.live = true;
    return () => {
      projectAdoptionContextRef.current.live = false;
    };
  }, []);
  const [projectAdoption, setProjectAdoption] = useState<ProjectAdoptionTarget | null>(null);
  const projectAdoptionRef = useRef(projectAdoption);
  projectAdoptionRef.current = projectAdoption;
  const closeProjectAdoption = useCallback(() => {
    projectAdoptionRef.current = null;
    setProjectAdoption(null);
  }, []);
  const invalidateAdoptionAccount = useCallback(() => {
    ++projectAdoptionContextRef.current.account;
    closeProjectAdoption();
  }, [closeProjectAdoption]);
  const invalidateProjectBinding = useCallback(
    (projectId: string) => {
      const generations = projectBindingGenerationRef.current;
      generations.set(projectId, (generations.get(projectId) ?? 0) + 1);
      if (projectAdoptionRef.current?.project.id === projectId) closeProjectAdoption();
    },
    [closeProjectAdoption],
  );
  const [projectNewTerminal, setProjectNewTerminal] = useState<(ProjectCreationTarget & {requestId: string}) | null>(null);
  const projectNewTerminalRef = useRef(projectNewTerminal);
  projectNewTerminalRef.current = projectNewTerminal;
  const closeProjectNewTerminal = useCallback(() => {
    projectNewTerminalRef.current = null;
    setProjectNewTerminal(null);
  }, []);
  useBackButton(!!projectAddTarget, () => setProjectAddTarget(null));
  useBackButton(!!projectAdoption?.edit && projectAdoption.edit.kind === 'terminal', closeProjectAdoption);
  return {
    projectRemoval,
    newWindowGenerationRef,
    invalidateAdoptionAccount,
    invalidateProjectBinding,
    closeProjectNewTerminal,
    openProjectAddMenu,
    projectAddTarget,
    setProjectAddTarget,
    projectBindingGenerationRef,
    projectAdoptionContextRef,
    projectAdoption,
    setProjectAdoption,
    projectAdoptionRef,
    closeProjectAdoption,
    projectNewTerminal,
    setProjectNewTerminal,
    projectNewTerminalRef,
  };
}
