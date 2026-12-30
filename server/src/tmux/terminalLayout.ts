import type { ReleasedProjectCarriers } from '../projectTask/agentLaunchStore.js';
import { sessionsFromRows, type TmuxPane, type TmuxWindow } from './commands.js';
import { isTmuxServerAbsent } from './format.js';
import type { TmuxPaneSnapshot } from './paneSnapshot.js';

// Pin one generation for the whole response, including when Rex is slow.
// Project ownership fields are consumed here and never sent to the client.
export async function terminalLayout(snapshot: TmuxPaneSnapshot) {
  const sessions = new Map<string, Parameters<typeof sessionsFromRows>[0][number]>();
  const windows = new Map<string, TmuxWindow[]>();
  const panes = new Map<string, TmuxPane[]>();
  const rows = await snapshot.rows(['session_id', 'session_name', 'HANDMUX_PROJECT_ROLE',
    'HANDMUX_PROJECT_TERMINAL', 'HANDMUX_AGENT_PROJECT', 'HANDMUX_PROJECT_OPERATION', 'HANDMUX_TERMINAL_PROJECT',
    'window_id', 'window_name', 'window_active', 'window_panes', 'window_width', 'window_height',
    'pane_id', 'pane_index', 'pane_active', 'pane_width', 'pane_height', 'pane_current_command',
    'pane_current_path', 'pane_left', 'pane_top', 'pane_tty', '@handmux_session_id', 'pid', 'start_time']).catch(error => {
    if (error instanceof Error && isTmuxServerAbsent(error.message)) return [];
    throw error;
  });
  const seen = new Set<string>();
  let epoch: string | undefined;
  for (const [session, sessionName, role, terminal, project, operation, terminalProject,
    window, name, selected, count, cols, lines, id, index, active, width, height, command, cwd, left, top, tty, logicalId, pid, start] of rows) {
    // All rows come from one tmux server. Keep its identity with this pinned generation.
    epoch ??= `${pid}:${start}`;
    if (!sessions.has(session)) {
      sessions.set(session, [session, sessionName, role, terminal, project, operation, terminalProject, logicalId, epoch]);
      windows.set(session, []);
    }
    if (active === '1') windows.get(session)!.push({
      id: window, name, active: selected === '1', panes: Number(count), width: Number(cols),
      height: Number(lines), activePaneId: id,
    });
    // Linked windows occur in every parent session, but share their panes.
    if (seen.has(id)) continue;
    seen.add(id);
    if (!panes.has(window)) panes.set(window, []);
    panes.get(window)!.push({
      id, index: Number(index), active: active === '1', width: Number(width), height: Number(height),
      command, cwd, left: Number(left), top: Number(top), tty,
    });
  }
  return {
    ...(epoch ? { epoch } : {}),
    async listSessions(released?: ReleasedProjectCarriers) { return sessionsFromRows([...sessions.values()], released); },
    async listWindows(session: string) {
      const result = windows.get(session);
      if (!result) throw new Error(`can't find session: ${session}`);
      return result;
    },
    async listPanes(window: string) {
      const result = panes.get(window);
      if (!result) throw new Error(`can't find window: ${window}`);
      return result;
    },
    async listAllPanes(session: string) {
      return (windows.get(session) ?? []).flatMap(({ id: windowId }) =>
        (panes.get(windowId) ?? []).map(pane => ({ ...pane, windowId })));
    },
  };
}
