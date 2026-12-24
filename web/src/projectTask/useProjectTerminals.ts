import {projectListReads, useProjectListDemand} from './projectListReads.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeProjectAgents } from './useProjectAgents.js';
import { listProjectTerminals } from './api.js';
import type { ProjectTerminal, ProjectTerminalSnapshot } from './contracts.js';

const EVENT = 'handmux-project-terminal-change';
const KEY = 'handmux.project-terminal-change';
export type ProjectTerminalChange =
  | {kind: 'saved'; snapshot: ProjectTerminalSnapshot}
  | {kind: 'metadata'; terminal: ProjectTerminal}
  | {kind: 'removed'; projectId: string; terminalId: string};

function publish(change: ProjectTerminalChange) {
  window.dispatchEvent(new CustomEvent(EVENT, {detail: change}));
  try {
    localStorage.setItem(KEY, JSON.stringify({...change, nonce: Math.random()}));
  } catch { /* optional preference */ }
}

export function subscribeProjectTerminals(listener: (change: ProjectTerminalChange) => void) {
  const local = (event: Event) => listener((event as CustomEvent<ProjectTerminalChange>).detail);
  const external = (event: StorageEvent) => {
    if (event.key !== KEY || !event.newValue) return;
    try {
      const value = JSON.parse(event.newValue) as ProjectTerminalChange;
      if (value.kind === 'saved' || value.kind === 'metadata' || value.kind === 'removed') listener(value);
    } catch { /* invalid preference */ }
  };
  window.addEventListener(EVENT, local);
  window.addEventListener('storage', external);
  return () => {
    window.removeEventListener(EVENT, local);
    window.removeEventListener('storage', external);
  };
}

export const recordProjectTerminal = (snapshot: ProjectTerminalSnapshot) => publish({kind: 'saved', snapshot});
export const recordProjectTerminalMetadata = (terminal: ProjectTerminal) => publish({kind: 'metadata', terminal});
export const removeProjectTerminal = (projectId: string, terminalId: string) => publish({kind: 'removed', projectId, terminalId});

interface State {
  snapshots: ProjectTerminalSnapshot[];
  loaded: boolean;
  initialReadSettled: boolean;
  loading: boolean;
  error: string | null;
}
const empty = (): State => ({snapshots: [], loaded: false, initialReadSettled: false, loading: false, error: null});

const displayLists = projectListReads(id => listProjectTerminals(id));

export function useProjectTerminals(projectIds: readonly string[], active: boolean) {
  const [states, setStates] = useState<Record<string, State>>({});
  const archived = useRef(new Set<string>());
  const pending = useRef(new Map<string, Map<string, ProjectTerminalSnapshot>>());
  const removed = useRef(new Set<string>());
  const metadata = useRef(new Map<string, Map<string, ProjectTerminal>>());
  const mounted = useRef(true);
  const isRemoved = useCallback((id: string) => removed.current.has(id), []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => subscribeProjectAgents(change => {
    if (change.kind !== 'projectRemoved') return;
    const {projectId} = change;
    displayLists.invalidate(projectId);
    archived.current.add(projectId);
    pending.current.delete(projectId);
    metadata.current.delete(projectId);
    setStates(rows => {
      if (!rows[projectId]) return rows;
      const next = {...rows};
      delete next[projectId];
      return next;
    });
  }), []);

  const apply = useCallback((change: ProjectTerminalChange) => {
    if (change.kind === 'removed') {
      displayLists.invalidate(change.projectId);
      removed.current.add(change.terminalId);
      metadata.current.get(change.projectId)?.delete(change.terminalId);
      pending.current.get(change.projectId)?.delete(change.terminalId);
      setStates(rows => rows[change.projectId] ? {
        ...rows,
        [change.projectId]: {
          ...rows[change.projectId]!,
          snapshots: rows[change.projectId]!.snapshots.filter(row => row.terminal.id !== change.terminalId),
        },
      } : rows);
      return;
    }
    const terminal = change.kind === 'saved' ? change.snapshot.terminal : change.terminal;
    const {id, projectId} = terminal;
    displayLists.invalidate(projectId);
    if (archived.current.has(projectId) || removed.current.has(id)) return;
    const project = metadata.current.get(projectId) ?? new Map<string, ProjectTerminal>();
    const known = project.get(id);
    const newest = known && known.version > terminal.version ? known : terminal;
    if (change.kind === 'saved' && change.snapshot.runtime.status === 'exited') project.delete(id);
    else {
      project.set(id, newest);
      metadata.current.set(projectId, project);
    }
    if (change.kind === 'saved') {
      pending.current.get(projectId)?.set(id, {...change.snapshot, terminal: newest});
    }
    setStates(rows => {
      const state = rows[projectId] ?? empty();
      const items = new Map(state.snapshots.map(row => [row.terminal.id, row]));
      const previous = items.get(id);
      if (change.kind === 'saved') items.set(id, {...change.snapshot, terminal: newest});
      else if (previous) items.set(id, {...previous, terminal: newest});
      return {
        ...rows,
        [projectId]: {...state, snapshots: [...items.values()].filter(row => row.runtime.status !== 'exited')},
      };
    });
  }, []);

  useEffect(() => subscribeProjectTerminals(apply), [apply]);

  const read = useCallback(async (projectId: string, display: boolean) => {
    if (archived.current.has(projectId)) return;
    const saved = new Map<string, ProjectTerminalSnapshot>();
    pending.current.set(projectId, saved);
    const current = () => mounted.current && pending.current.get(projectId) === saved;
    setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: true, error: null}}));
    try {
      const snapshots = display
        ? await displayLists.read(projectId, pending)
        : await listProjectTerminals(projectId);
      if (!current()) return;
      const items = new Map(snapshots.filter(row => !removed.current.has(row.terminal.id))
        .map(row => [row.terminal.id, row]));
      for (const [id, snapshot] of saved) items.set(id, snapshot);
      // Replace this project's metadata only after its current request succeeded.
      const previous = metadata.current.get(projectId);
      const live = new Map<string, ProjectTerminal>();
      for (const [id, snapshot] of items) {
        if (snapshot.runtime.status === 'exited') {
          items.delete(id);
          continue;
        }
        const known = previous?.get(id);
        const newest = known && known.version > snapshot.terminal.version ? known : snapshot.terminal;
        live.set(id, newest);
        if (newest !== snapshot.terminal) items.set(id, {...snapshot, terminal: newest});
      }
      if (live.size) metadata.current.set(projectId, live);
      else metadata.current.delete(projectId);
      setStates(rows => ({
        ...rows,
        [projectId]: {
          snapshots: [...items.values()],
          loaded: true, initialReadSettled: true, loading: false, error: null,
        },
      }));
    } catch (error) {
      if (current()) setStates(rows => ({
        ...rows,
        [projectId]: {...rows[projectId] ?? empty(), initialReadSettled: true, loading: false, error: error instanceof Error ? error.message : String(error)},
      }));
    } finally {
      if (current()) pending.current.delete(projectId);
    }
  }, []);

  const refresh = useCallback((id: string) => {
    displayLists.invalidate(id);
    return read(id, false);
  }, [read]);
  const load = useCallback((id: string) => read(id, true), [read]);
  const release = useCallback((id: string) => {
    pending.current.delete(id);
    displayLists.release(id, pending);
  }, []);
  useProjectListDemand(projectIds, active, load, release);

  return {states, refresh, record: recordProjectTerminal, recordMetadata: recordProjectTerminalMetadata, remove: removeProjectTerminal, isRemoved};
}
