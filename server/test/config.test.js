import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { resolveRexSocket } from '../src/terminalBackendConfig.js';

describe('server config', () => {
  it('reads normalized shortcuts passed by the supervisor', () => {
    const shortcuts = { command: [], chat: [{ type: 'text', text: 'ok', enter: true }] };
    expect(loadConfig({ HANDMUX_SHORTCUTS: JSON.stringify(shortcuts) }).shortcuts).toEqual(shortcuts);
  });

  it('defaults to tmux and validates terminal backends passed by the supervisor', () => {
    expect(loadConfig({}).terminalBackends).toEqual({ tmux: true });
    const terminalBackends = { tmux: true, rex: true };
    expect(loadConfig({ HANDMUX_TERMINAL_BACKENDS: JSON.stringify(terminalBackends) }).terminalBackends).toEqual(terminalBackends);
    expect(() => loadConfig({ HANDMUX_TERMINAL_BACKENDS: JSON.stringify({ tmux: false }) })).toThrow(/tmux: true/);
  });
});

describe('local Rex socket selection', () => {
  const enabled = { tmux: true, rex: true };
  const owned = (uid = 501, mode = 0o040700) => ({ uid, mode, isDirectory: () => true });
  const select = context => resolveRexSocket(enabled, { home: '/home/local', env: {}, uid: 501, ...context });

  it('uses the macOS account home or the absolute native runtime override', () => {
    expect(select({ platform: 'darwin' })).toBe('/home/local/Library/Application Support/rex/server.sock');
    for (const platform of ['darwin', 'linux']) {
      expect(select({ platform, env: { REX_RUNTIME_DIR: '/opt/rex run' } })).toBe('/opt/rex run/server.sock');
    }
    expect(select({ platform: 'darwin', env: { REX_RUNTIME_DIR: 'relative', REX_SERVER: 'https://other.example' } }))
      .toBe('/home/local/Library/Application Support/rex/server.sock');
  });

  it('uses only an owned, private Linux runtime directory and falls back to the current uid', () => {
    const env = { XDG_RUNTIME_DIR: '/run/my-runtime' };
    const eligible = path => path === '/run/my-runtime' ? owned() : undefined;
    expect(select({ platform: 'linux', env, statRuntimeDirectory: eligible })).toBe('/run/my-runtime/rex/server.sock');
    for (const unsuitable of [undefined, owned(502), owned(501, 0o040755), { ...owned(), isDirectory: () => false }]) {
      const examined = [];
      const statRuntimeDirectory = path => {
        examined.push(path);
        return path === '/run/my-runtime' ? unsuitable : owned();
      };
      expect(select({ platform: 'linux', env, statRuntimeDirectory })).toBe('/run/user/501/rex/server.sock');
      expect(examined).toEqual(['/run/my-runtime', '/run/user/501']);
    }
  });

  it('falls back to the state directory if neither Linux runtime directory is suitable', () => {
    const missing = () => undefined;
    expect(select({ platform: 'linux', statRuntimeDirectory: missing })).toBe('/home/local/.local/state/rex/run/server.sock');
    expect(select({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/some/runtime', XDG_STATE_HOME: '/some/state' },
      statRuntimeDirectory: () => owned(501, 0o040755) })).toBe('/some/state/rex/run/server.sock');
  });

  it('does not use an XDG runtime symlink even if it points to an owned private directory', () => {
    const parent = mkdtempSync(join(tmpdir(), 'hm-rex-xdg-'));
    const real = mkdtempSync(join(parent, 'runtime-'));
    const symlink = join(parent, 'alias');
    try {
      symlinkSync(real, symlink);
      const uid = process.getuid?.();
      const path = select({ platform: 'linux', env: { XDG_RUNTIME_DIR: symlink }, uid });
      expect([`/run/user/${uid}/rex/server.sock`, '/home/local/.local/state/rex/run/server.sock']).toContain(path);
    } finally { rmSync(parent, { recursive: true, force: true }); }
  });

  it('discovers Rex by default and skips all runtime directories when explicitly disabled', () => {
    const context = {
      platform: 'linux', env: { REX_RUNTIME_DIR: '/tmp/test' },
      statRuntimeDirectory: () => { throw new Error('unexpected filesystem access'); },
    };
    expect(resolveRexSocket({ tmux: true }, context)).toBe('/tmp/test/server.sock');
    expect(resolveRexSocket({ tmux: true, rex: false }, context)).toBeUndefined();
  });
});
