import {useCallback, useEffect, useRef, useState} from 'react';
import {listProjectAgents} from './api.js';
import type {ProjectAgentRole} from './contracts.js';

export interface ProjectAgentsState {
  roles: ProjectAgentRole[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}
const empty = (): ProjectAgentsState => ({roles: [], loaded: false, loading: false, error: null});

export function useProjectAgents(projectIds: readonly string[], active: boolean) {
  const [states, setStates] = useState<Record<string, ProjectAgentsState>>({});
  const epochs = useRef(new Map<string, number>());
  const mutations = useRef(new Map<string, {revision: number; role: ProjectAgentRole}>());
  const revision = useRef(0);
  const tombstones = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refresh = useCallback(async (projectId: string): Promise<void> => {
    if (tombstones.current.has(projectId)) return;
    const epoch = (epochs.current.get(projectId) ?? 0) + 1;
    epochs.current.set(projectId, epoch);
    const startedRevision = revision.current;
    const current = () => mounted.current && epochs.current.get(projectId) === epoch && !tombstones.current.has(projectId);
    setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: true, error: null}}));
    try {
      const roles = await listProjectAgents(projectId);
      if (!current()) return;
      const merged = new Map(roles.map(role => [role.id, role]));
      for (const mutation of mutations.current.values()) {
        if (mutation.role.projectId === projectId && mutation.revision > startedRevision) merged.set(mutation.role.id, mutation.role);
      }
      setStates(rows => ({...rows, [projectId]: {roles: [...merged.values()], loaded: true, loading: false, error: null}}));
    } catch (cause) {
      if (current()) setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: false, error: cause instanceof Error ? cause.message : String(cause)}}));
    }
  }, []);
  const idsKey = JSON.stringify(projectIds);
  useEffect(() => {
    if (!active) return;
    const ids = JSON.parse(idsKey) as string[];
    for (const id of ids) void refresh(id);
    return () => { for (const id of ids) epochs.current.set(id, (epochs.current.get(id) ?? 0) + 1); };
  }, [idsKey, active, refresh]);
  const record = (role: ProjectAgentRole): void => {
    if (!mounted.current || tombstones.current.has(role.projectId)) return;
    mutations.current.set(role.id, {revision: ++revision.current, role});
    setStates(rows => {
      const state = rows[role.projectId] ?? empty();
      const roles = state.roles.some(row => row.id === role.id) ? state.roles.map(row => row.id === role.id ? role : row) : [...state.roles, role];
      // A successful save is not proof that the complete list has loaded.
      return {...rows, [role.projectId]: {...state, roles}};
    });
  };
  const removeProject = (projectId: string): void => {
    tombstones.current.add(projectId);
    epochs.current.set(projectId, (epochs.current.get(projectId) ?? 0) + 1);
    for (const [id, mutation] of mutations.current) if (mutation.role.projectId === projectId) mutations.current.delete(id);
    setStates(rows => {const next = {...rows}; delete next[projectId]; return next;});
  };
  return {states, refresh, record, removeProject};
}
