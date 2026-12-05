import { useMemo, useRef, useState } from 'react';

type Tool = 'files' | 'git';

export interface ProjectToolDirectory {
  owner: string;
  path: string | null;
  message?: string;
}

interface Opening {
  owner: string;
  kind: Tool;
}

export function useProjectDirectoryTool(owner: string | null, rootPath: string | null, message: string | null) {
  const nextOpening = useRef(0);
  const [opening, setOpening] = useState<(Opening & {id: number}) | null>(null);
  const activeOpening = opening?.owner === owner ? opening : null;
  if (opening && !activeOpening) setOpening(null);
  const active = useMemo<(ProjectToolDirectory & {kind: Tool}) | null>(() => activeOpening && ({
    owner: JSON.stringify([activeOpening.owner, activeOpening.id]),
    kind: activeOpening.kind,
    path: rootPath,
    ...(message ? {message} : {}),
  }), [activeOpening, rootPath, message]);
  const open = (kind: Tool) => {
    if (owner) setOpening({owner, kind, id: ++nextOpening.current});
  };
  return {active, open, close: () => setOpening(null)};
}
