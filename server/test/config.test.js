import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('server config', () => {
  it('reads normalized shortcuts passed by the supervisor', () => {
    const shortcuts = { command: [], chat: [{ type: 'text', text: 'ok', enter: true }] };
    expect(loadConfig({ HANDMUX_SHORTCUTS: JSON.stringify(shortcuts) }).shortcuts).toEqual(shortcuts);
  });

  it('defaults to tmux and validates terminal backends passed by the supervisor', () => {
    expect(loadConfig({}).terminalBackends).toEqual({ tmux: true });
    const terminalBackends = { tmux: true, rex: { socket: '/tmp/Rex Server.sock' } };
    expect(loadConfig({ HANDMUX_TERMINAL_BACKENDS: JSON.stringify(terminalBackends) }).terminalBackends).toEqual(terminalBackends);
    expect(() => loadConfig({ HANDMUX_TERMINAL_BACKENDS: JSON.stringify({ tmux: false }) })).toThrow(/tmux: true/);
  });
});
