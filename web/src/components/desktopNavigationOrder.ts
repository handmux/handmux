import type { TmuxSession, TmuxSessionTopology, TmuxWindow } from '../api.js';

// Match the visible order in the drawer and picker. Never expose a backend window address
// just to disambiguate otherwise identical labels.
export function siblingLabels<T extends {id: string}>(siblings: readonly T[], label: (item: T) => string) {
  const names = siblings.map(label);
  const totals = new Map<string, number>();
  for (const name of names) totals.set(name, (totals.get(name) ?? 0) + 1);
  return new Map(siblings.map((item, index) => {
    const name = names[index]!;
    return [item.id, totals.get(name) === 1 ? name : name + ' · ' + (index + 1)];
  }));
}

export function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

// Keep unavailable bindings in their original slots, even when moving across several visible rows.
export function insertAt(all: readonly string[], visible: readonly string[], id: string, destination: number) {
  const from = visible.indexOf(id);
  const slots = new Set(visible);
  if (from < 0 || !visible[destination] || from === destination || slots.size !== visible.length
    || !sameOrder(all.filter(item => slots.has(item)), visible)) return null;
  const order = [...visible];
  order.splice(from, 1);
  order.splice(destination, 0, id);
  let index = 0;
  return all.map(item => slots.has(item) ? order[index++]! : item);
}

export function sameOwner(current: TmuxSession, expected: TmuxSession): boolean {
  return !current.projectOwned && current.id === expected.id && current.name === expected.name
    && current.epoch === expected.epoch && current.backend === expected.backend
    && (!expected.logicalId || current.logicalId === expected.logicalId);
}

interface WindowOperations {
  read: () => Promise<TmuxSessionTopology[]>;
  swap: (a: string, b: string, owner: TmuxSession) => Promise<unknown>;
}

// Both backends support an adjacent swap. Never fall back to an old index if another client
// changes the roster between swaps. An already applied prefix is retained by the host.
export async function reorderWindows(session: TmuxSession, ids: readonly string[], source: string,
  destination: number, { read, swap }: WindowOperations): Promise<TmuxWindow[]> {
  const expected = [...ids];
  let position = expected.indexOf(source);
  if (position < 0 || !ids[destination] || new Set(ids).size !== ids.length) throw new Error('Invalid move');
  for (;;) {
    const row = (await read()).find(entry => sameOwner(entry.session, session));
    if (!row || !sameOrder(row.windows.map(window => window.id), expected)) throw new Error('Window order changed');
    if (position === destination) return row.windows;
    const next = position + Math.sign(destination - position);
    const neighbor = expected[next]!;
    // tmux verifies the original left-to-right pair. Rex moves the source relative to its neighbor.
    if (row.session.backend !== 'rex' && next < position) await swap(neighbor, source, row.session);
    else await swap(source, neighbor, row.session);
    expected[next] = source;
    expected[position] = neighbor;
    position = next;
  }
}
