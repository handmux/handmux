import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../apiErrors.js';
import { getProject, getProjectTerminal } from './api.js';
import type { Project, ProjectTerminalSnapshot } from './contracts.js';
import { subscribeProjectTerminals } from './useProjectTerminals.js';

export function useProjectTerminalRuntime() {
  const [selection, setSelection] = useState<{projectId: string; terminalId: string} | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [snapshot, setSnapshot] = useState<ProjectTerminalSnapshot | null>(null);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const held = useRef(false);
  const request = useRef(0);
  const owner = useRef(0);
  const current = useRef(selection);
  current.current = selection;

  const clear = useCallback(() => {
    owner.current++;
    held.current = false;
    current.current = null;
    setSelection(null);
    setProject(null);
    setSnapshot(null);
    setVerified(false);
    setError(null);
  }, []);

  const select = useCallback((project: Project, snapshot: ProjectTerminalSnapshot) => {
    owner.current++;
    held.current = false;
    const next = {projectId: project.id, terminalId: snapshot.terminal.id};
    current.current = next;
    setSelection(next);
    setProject(project);
    setSnapshot(snapshot);
    setVerified(true);
    setError(null);
    try {
      localStorage.setItem('handmux.project-agent-selection', JSON.stringify({...next, roleId: null}));
    } catch { /* optional navigation preference */ }
  }, []);

  const refresh = useCallback(async () => {
    const selected = current.current;
    if (!selected || held.current) return;
    const epoch = owner.current;
    const sequence = ++request.current;
    try {
      const [snapshot, project] = await Promise.all([
        getProjectTerminal(selected.projectId, selected.terminalId),
        getProject(selected.projectId),
      ]);
      if (epoch !== owner.current || sequence !== request.current) return;
      setSnapshot(previous => previous && previous.terminal.version > snapshot.terminal.version
        ? {...snapshot, terminal: previous.terminal} : snapshot);
      setProject(previous=>previous?.id===project.id && previous.version>project.version?previous:project);
      setVerified(true);
      setError(null);
    } catch (error) {
      if (epoch !== owner.current || sequence !== request.current) return;
      if (error instanceof ApiError && error.code === 'PROJECT_NOT_FOUND') {
        clear();
        return;
      }
      setVerified(false);
      setError(error instanceof Error ? error.message : String(error));
    }
  }, [clear]);

  useEffect(() => {
    if (!selection) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (!cancelled) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selection, refresh]);

  useEffect(() => subscribeProjectTerminals(change => {
    if (change.kind === 'removed') {
      if (current.current?.terminalId !== change.terminalId) return;
      owner.current++;
      setVerified(false);
      setSnapshot(previous => previous ? {
        ...previous, runtime: {status: 'exited', operationId: previous.runtime.operationId},
      } : previous);
      return;
    }
    const terminal = change.kind === 'saved' ? change.snapshot.terminal : change.terminal;
    if (current.current?.terminalId !== terminal.id || current.current.projectId !== terminal.projectId) return;
    // Broadcasts carry display metadata only. Fresh reads under this selection's owner are the
    // only way to change runtime authority; metadata versions do not order runtime observations.
    setSnapshot(previous => previous && previous.terminal.version <= terminal.version
      ? {...previous, terminal} : previous);
  }), []);

  useEffect(() => () => { owner.current++; }, []);

  const hold = useCallback((id: string) => {
    if (current.current?.terminalId !== id) return () => {};
    const epoch = ++owner.current;
    held.current = true;
    setVerified(false);
    return () => {
      if (epoch === owner.current) {
        held.current = false;
        void refresh();
      }
    };
  }, [refresh]);

  const recordProject=useCallback((saved:Project)=>{
    if(current.current?.projectId===saved.id)setProject(previous=>previous?.id===saved.id && previous.version>saved.version?previous:saved);
  },[]);
  return {recordProject, selection, project, snapshot, verified, error, clear, select, refresh, hold};
}
