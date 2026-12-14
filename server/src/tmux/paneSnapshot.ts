import { assertRequestAuthority } from '../requestAuthority.js';
import { parseTmuxRows, tmuxFormat } from './format.js';

// Read-only projections of a single tmux inventory. Keep owner tokens and project
// metadata private to projections which request them; never return the raw rows.
const columns = [
  'pid', 'start_time', 'session_id', 'session_name', 'session_windows',
  'window_id', 'window_name', 'window_index', 'window_active', 'window_panes',
  'window_width', 'window_height', 'window_activity', 'window_linked', 'pane_id', 'pane_index',
  'pane_active', 'pane_width', 'pane_height', 'pane_current_path', 'pane_left',
  'pane_top', 'pane_current_command', 'pane_tty', 'pane_dead', 'pane_pid',
  'HANDMUX_PROJECT_OWNER', 'HANDMUX_PROJECT_ROLE', 'HANDMUX_PROJECT_TERMINAL',
  'HANDMUX_PROJECT_OPERATION', 'HANDMUX_AGENT_PROJECT', 'HANDMUX_TERMINAL_PROJECT',
];
const format = tmuxFormat(columns);
// One discovery tick supplies every display reader. Expiry also bounds the
// age when the background subscriber is absent or its timer is delayed.
export const TMUX_DISCOVERY_MS = 3_000;
type Projection<T extends readonly string[]> = { -readonly [K in keyof T]: string };
export type TmuxPaneSnapshot = ReturnType<typeof createTmuxPaneSnapshot>;

export function createTmuxPaneSnapshot(run: (args: string[]) => Promise<string>) {
  let current: { at: number; pending: boolean; result: Promise<string[][]> } | undefined;

  function read(refresh: boolean) {
    const at = performance.now();
    if (current && (current.pending || (!refresh && at - current.at < TMUX_DISCOVERY_MS))) return current.result;
    const result = run(['list-panes', '-a', '-F', format])
      .then(output => parseTmuxRows(output, columns.length, 'pane snapshot'));
    current = { at, pending: true, result };
    // Invalidated or failed reads must never replace a newer generation.
    result.then(() => {
      if (current?.result === result) current.pending = false;
    }, () => {
      if (current?.result === result) current = undefined;
    });
    return result;
  }

  return {
    invalidate() { current = undefined; },
    async rows<const T extends readonly string[]>(fields: T, refresh = false): Promise<Projection<T>[]> {
      assertRequestAuthority();
      const indexes = fields.map(field => {
        const index = columns.indexOf(field);
        if (index < 0) throw new Error('Unsupported tmux pane snapshot field: ' + field);
        return index;
      });
      const rows = await read(refresh);
      return rows.map(row => indexes.map(index => row[index]!) as Projection<T>);
    },
  };
}
