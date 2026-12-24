import { useMemo, useState } from 'react';

type Tool = 'files' | 'git';

export interface ProjectToolDirectory {
  owner: string;
  path: string | null;
  message?: string;
}

export function useProjectDirectoryTool(owner: string | null, rootPath: string | null, message: string | null,
  docked: boolean, navigation: string) {
  // A resize changes presentation only. Navigation closes a mobile sheet, while
  // desktop remembers each project's tool without caching paths or credentials.
  const [choices, setChoices] = useState(new Map<string, Tool>());
  const [previous, setPrevious] = useState(navigation);
  if (previous !== navigation) {
    setPrevious(navigation);
    if (!docked && choices.size) setChoices(new Map());
  }
  const kind = owner ? choices.get(owner) : undefined;
  const directory = useMemo(() => owner ? {
    owner, path: rootPath, ...(message ? {message} : {}),
  } : null, [owner, rootPath, message]);
  const choose = (nextKind?: Tool) => {
    if (!owner) return;
    setChoices(previous => {
      const next = new Map(previous);
      if (nextKind) next.set(owner, nextKind);
      else next.delete(owner);
      return next;
    });
  };
  return {directory, kind, open: choose, close: () => choose()};
}
