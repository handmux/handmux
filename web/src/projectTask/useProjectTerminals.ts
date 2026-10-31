import { useCallback, useEffect, useRef, useState } from 'react';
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
  loading: boolean;
  error: string | null;
}
const empty = (): State => ({snapshots: [], loaded: false, loading: false, error: null});

export function useProjectTerminals(projectIds: readonly string[], active: boolean) {
  const [states, setStates] = useState<Record<string, State>>({});
  const epochs = useRef(new Map<string, number>());
  const removed = useRef(new Set<string>());
  const metadata = useRef(new Map<string, ProjectTerminal>());
  const mutations = useRef(new Map<string, {revision: number; snapshot: ProjectTerminalSnapshot}>());
  const revision = useRef(0);
  const mounted = useRef(true);
  const isRemoved = useCallback((id: string) => removed.current.has(id), []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const apply = useCallback((change: ProjectTerminalChange) => {
    if (change.kind === 'removed') {
      removed.current.add(change.terminalId);
      metadata.current.delete(change.terminalId);
      mutations.current.delete(change.terminalId);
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
    if (removed.current.has(id)) return;
    const known = metadata.current.get(id);
    const newest = known && known.version > terminal.version ? known : terminal;
    metadata.current.set(id, newest);
    if (change.kind === 'saved') {
      mutations.current.set(id, {revision: ++revision.current, snapshot: {...change.snapshot, terminal: newest}});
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

  const refresh = useCallback(async (projectId: string) => {
    const epoch = (epochs.current.get(projectId) ?? 0) + 1;
    epochs.current.set(projectId, epoch);
    const started = revision.current;
    const current = () => mounted.current && epochs.current.get(projectId) === epoch;
    setStates(rows => ({...rows, [projectId]: {...rows[projectId] ?? empty(), loading: true, error: null}}));
    try {
      const snapshots = await listProjectTerminals(projectId);
      if (!current()) return;
      const items = new Map(snapshots.filter(row => !removed.current.has(row.terminal.id))
        .map(row => [row.terminal.id, row]));
      for (const {snapshot, revision: changed} of mutations.current.values()) {
        if (changed > started && snapshot.terminal.projectId === projectId && !removed.current.has(snapshot.terminal.id)) {
          items.set(snapshot.terminal.id, snapshot);
        }
      }
      for (const [id, snapshot] of items) {
        const known = metadata.current.get(id);
        if (known && known.version > snapshot.terminal.version) items.set(id, {...snapshot, terminal: known});
        else metadata.current.set(id, snapshot.terminal);
      }
      setStates(rows => ({
        ...rows,
        [projectId]: {
          snapshots: [...items.values()].filter(row => row.runtime.status !== 'exited'),
          loaded: true, loading: false, error: null,
        },
      }));
    } catch (error) {
      if (current()) setStates(rows => ({
        ...rows,
        [projectId]: {...rows[projectId] ?? empty(), loading: false, error: error instanceof Error ? error.message : String(error)},
      }));
    }
  }, []);

  const key = JSON.stringify(projectIds);
  useEffect(() => {
    if (!active) return;
    const ids = JSON.parse(key) as string[];
    for (const id of ids) void refresh(id);
    return () => {
      for (const id of ids) epochs.current.set(id, (epochs.current.get(id) ?? 0) + 1);
    };
  }, [key, active, refresh]);

  return {states, refresh, record: recordProjectTerminal, recordMetadata: recordProjectTerminalMetadata, remove: removeProjectTerminal, isRemoved};
}
