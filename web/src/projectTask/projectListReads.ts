import {useEffect, useRef} from 'react';

// The workspace and drawer may need the same display list concurrently. Only
// outstanding reads are shared. Each consumer still merges its own local edits.
export function projectListReads<T>(load: (id: string) => Promise<T>) {
  const pending = new Map<string, {result: Promise<T>; owners: Set<object>}>();
  return {
    read(id: string, owner: object) {
      const current = pending.get(id);
      if (current) {
        current.owners.add(owner);
        return current.result;
      }
      const entry = {result: load(id), owners: new Set([owner])};
      pending.set(id, entry);
      const done = () => {
        if (pending.get(id) === entry) pending.delete(id);
      };
      void entry.result.then(done, done);
      return entry.result;
    },
    release(id: string, owner: object) {
      const current = pending.get(id);
      if (!current) return;
      current.owners.delete(owner);
      if (!current.owners.size) pending.delete(id);
    },
    // A consumer joining after a write must not inherit a pre-write result.
    invalidate(id: string) { pending.delete(id); },
  };
}

// Keep the pending overlay for an unchanged ID even when a sibling expands,
// collapses or moves. Dropping an ID retires only this consumer's read.
export function useProjectListDemand(
  ids: readonly string[],
  active: boolean,
  load: (id: string) => Promise<void>,
  release: (id: string) => void,
) {
  const previous = useRef(new Set<string>());
  const key = JSON.stringify(active ? ids : []);
  useEffect(() => {
    const next = new Set(JSON.parse(key) as string[]);
    for (const id of previous.current) if (!next.has(id)) release(id);
    for (const id of next) if (!previous.current.has(id)) void load(id);
    previous.current = next;
  }, [key, load, release]);
  useEffect(() => () => {
    for (const id of previous.current) release(id);
    previous.current.clear();
  }, [release]);
}
