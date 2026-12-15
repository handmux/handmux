import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as commands from '../src/tmux/commands.js';
import { createTmuxPaneSnapshot } from '../src/tmux/paneSnapshot.js';
import { terminalLayout } from '../src/tmux/terminalLayout.js';
import { createTerminalBackends } from '../src/terminalBackends.js';

const exec = promisify(execFile);
it('reads sessions, windows, and split panes once and refreshes after an external change', async () => {
  try { await exec('tmux', ['-V']); } catch { return; }
  const dir = await mkdtemp(join(tmpdir(), 'hm-layout-'));
  const env = { ...process.env };
  delete env.HANDMUX_PROJECT_ROLE;
  delete env.HANDMUX_PROJECT_TERMINAL;
  const run = async (args: string[]) => (await exec('tmux', ['-S', join(dir, 's'), '-f', '/dev/null', ...args], { env })).stdout;
  try {
    await run(['new-session', '-d', '-s', 'alpha', '-n', 'one', 'sleep 30']);
    await run(['split-window', '-h', '-t', 'alpha', 'sleep 30']);
    await run(['new-window', '-d', '-t', 'alpha', '-n', 'two', 'sleep 30']);
    await run(['new-session', '-d', '-s', 'beta', '-e', 'HANDMUX_PROJECT_ROLE=role', 'sleep 30']);
    const logicalId = '20000000-0000-4000-8000-000000000001';
    await run(['set-option', '-t', 'alpha', '@handmux_session_id', logicalId]);
    await run(['set-option', '-t', 'beta', '@handmux_session_id', 'not-a-uuid']);
    const count = vi.fn(run);
    const snapshot = createTmuxPaneSnapshot(count);
    const display = await terminalLayout(snapshot);
    const listWindows = vi.fn(commands.listWindows).mockResolvedValue([]);
    const listPanes = vi.fn(commands.listPanes).mockResolvedValue([]);
    const backend = createTerminalBackends({ ...commands, listWindows, listPanes }, undefined, () => terminalLayout(snapshot));
    const rows = await backend.topology(new Set(['$0']));
    expect(rows.map(row => row.session)).toEqual((await commands.listSessions(undefined, run))
      .map(session => ({ ...session, epoch: expect.stringMatching(/^\d+:\d+$/), logicalId: session.name === 'alpha' ? logicalId : null })));
    expect(rows[1]?.windows).toEqual([]);
    expect(rows[0]?.windows.map(window => window.name)).toEqual(['one', 'two']);
    await backend.windows('$0', true);
    await backend.panes('@0', true);
    expect(listWindows).toHaveBeenCalledWith('$0');
    expect(listPanes).toHaveBeenCalledWith('@0');
    const panes = await display.listPanes('@0');
    expect((await backend.panes('@0')).panes).toEqual(panes);
    expect(panes).toHaveLength(2);
    expect(rows[0]?.windows[0]?.activePaneId).toEqual(panes.find(pane => pane.active)?.id);
    expect(rows[0]?.windows[0]?.paneList).toEqual(panes.map(({tty: _, ...pane}) => pane));
    expect(count).toHaveBeenCalledTimes(1);
    await run(['rename-window', '-t', '@0', 'renamed']);
    snapshot.invalidate();
    expect((await display.listWindows('$0'))[0]?.name).toBe('one');
    expect((await backend.windows('$0'))[0]?.name).toBe('renamed');
    expect(count).toHaveBeenCalledTimes(2);
    const original = rows[0]!.session;
    const changed = { ...original, name: 'two words' };
    await run(['rename-session', '-t', original.id, changed.name]);
    await expect(commands.changeSession(original.id, original, 'delete', run)).rejects.toThrow();
    await expect(commands.changeSession(original.id, { ...changed, epoch: '1:1' }, 'delete', run)).rejects.toThrow();
    await run(['new-session', '-d', '-s', 'alpha', 'sleep 30']);
    await expect(commands.changeSession(original.id, original, 'delete', run)).rejects.toThrow();
    await run(['kill-session', '-t', 'alpha']);
    await commands.changeSession(original.id, changed, { rename: '-next' }, run);
    await commands.changeSession(original.id, { ...original, name: '-next' }, 'delete', run);
    expect((await commands.listSessions(undefined, run)).map(session => session.name)).toEqual(['beta']);
  } finally {
    await run(['kill-server']).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
