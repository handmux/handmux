import { useEffect, useState } from 'react';
import { fetchPaneCwd } from '../api.js';

type Tool = 'files' | 'git';

export interface ProjectToolDirectory {
  owner: string;
  path: string | null;
  failed: boolean;
}

interface OpenTool extends ProjectToolDirectory {
  kind: Tool;
}

// Home has an explicit directory. A member's cwd can change between toolbar taps,
// so resolve it only while this particular opening still owns the verified pane.
export function useProjectDirectoryTool(owner: string | null, homePath: string | null, paneId: string | null) {
  const [request, setRequest] = useState<OpenTool | null>(null);
  const active = request?.owner === owner ? request : null;
  if (request && !active) setRequest(null);

  useEffect(() => {
    if (!active || active.path || active.failed || !paneId) return;
    let cancelled = false;
    const finish = (path: string | null) => {
      if (!cancelled) setRequest(previous => previous === active ? {...active, path, failed: !path} : previous);
    };
    void fetchPaneCwd(paneId).then(result => {
      const cwd = result && typeof result === 'object' && 'cwd' in result ? result.cwd : null;
      finish(typeof cwd === 'string' && cwd ? cwd : null);
    }, () => finish(null));
    return () => { cancelled = true; };
  }, [active, paneId]);

  const open = (kind: Tool) => {
    if (owner) setRequest({owner, kind, path: homePath, failed: false});
  };
  return {active, open, close: () => setRequest(null)};
}
