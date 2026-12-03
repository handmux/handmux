import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchPaneCwd } from '../api.js';

type Tool = 'files' | 'git';

export interface ProjectToolDirectory {
  owner: string;
  path: string | null;
  failed: boolean;
  message?: string;
}

interface Opening {
  owner: string;
  kind: Tool;
}

export function useProjectDirectoryTool(
  owner: string | null, homePath: string | null, carrier: string | null, paneId: string | null,
  message: string | null,
) {
  const nextOpening = useRef(0);
  const [opening, setOpening] = useState<(Opening & {id: number}) | null>(null);
  const activeOpening = opening?.owner === owner ? opening : null;
  if (opening && !activeOpening) setOpening(null);
  const [attempt, setAttempt] = useState(0);
  // An opening survives uncertain verification. Its cwd response belongs to one uninterrupted
  // period of verified carrier access, and a new tap or Retry starts a new read.
  const lookup = useMemo(() => activeOpening && carrier ? {} : null, [activeOpening, carrier, attempt]);
  const [result, setResult] = useState<{lookup: object; path: string | null} | null>(null);

  useEffect(() => {
    if (!lookup || !paneId) return;
    let cancelled = false;
    const finish = (path: string | null) => {
      if (!cancelled) setResult({lookup, path});
    };
    void fetchPaneCwd(paneId).then(result => {
      const cwd = result && typeof result === 'object' && 'cwd' in result ? result.cwd : null;
      finish(typeof cwd === 'string' && cwd.startsWith('/') ? cwd : null);
    }, () => finish(null));
    return () => { cancelled = true; };
  }, [lookup, paneId]);

  const currentResult = lookup && result?.lookup === lookup ? result : null;
  const active = useMemo<(ProjectToolDirectory & {kind: Tool}) | null>(() => activeOpening && ({
    owner: JSON.stringify([activeOpening.owner, activeOpening.id]),
    kind: activeOpening.kind,
    path: homePath ?? currentResult?.path ?? null,
    failed: !!currentResult && !currentResult.path,
    ...(message ? {message} : {}),
  }), [activeOpening, homePath, currentResult, message]);
  const open = (kind: Tool) => {
    if (owner) setOpening({owner, kind, id: ++nextOpening.current});
  };
  return {active, open, close: () => setOpening(null), retry: () => setAttempt(attempt => attempt + 1)};
}
