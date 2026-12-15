import { sharedObservation } from '../sharedObservation.js';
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
  'HANDMUX_PROJECT_OPERATION', 'HANDMUX_AGENT_PROJECT', 'HANDMUX_TERMINAL_PROJECT', '@handmux_session_id',
];
const format = tmuxFormat(columns);
// One discovery tick supplies every display reader. Expiry also bounds the
// age when the background subscriber is absent or its timer is delayed.
export const TMUX_DISCOVERY_MS = 3_000;
type Projection<T extends readonly string[]> = { -readonly [K in keyof T]: string };
export type TmuxPaneSnapshot = Readonly<Pick<ReturnType<typeof createTmuxPaneSnapshot>, 'rows' | 'project'>>;

export function createTmuxPaneSnapshot(run: (args: string[]) => Promise<string>) {
  const observation = sharedObservation(() =>
    run(['list-panes', '-a', '-F', format])
      .then(output => ({
        generation: Object.freeze({}),
        rows: parseTmuxRows(output, columns.length, 'pane snapshot'),
      })), TMUX_DISCOVERY_MS);

  // Consumers can key derived display data by this opaque token. Capture it
  // alongside the projection so invalidation during an await cannot mislabel it.
  async function read<const T extends readonly string[]>(fields: T, refresh: boolean) {
    assertRequestAuthority();
    const indexes = fields.map(field => {
      const index = columns.indexOf(field);
      if (index < 0) throw new Error('Unsupported tmux pane snapshot field: ' + field);
      return index;
    });
    const { generation, rows } = await observation.read(refresh);
    return { generation, rows: rows.map(row => indexes.map(index => row[index]!) as Projection<T>) };
  }

  return {
    invalidate: observation.invalidate,
    project<const T extends readonly string[]>(fields: T) { return read(fields, false); },
    async rows<const T extends readonly string[]>(fields: T) {
      return (await read(fields, false)).rows;
    },
    async refreshRows<const T extends readonly string[]>(fields: T) {
      return (await read(fields, true)).rows;
    },
  };
}
