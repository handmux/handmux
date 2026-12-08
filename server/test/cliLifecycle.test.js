import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpHome } from './tmphome.js';
import { writeState } from '../src/cli/state.js';
import { writeCache } from '../src/cli/updateCheck.js';
import { initialSupervisorComponentState } from '../src/cli/supervisorState.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../bin/handmux.js');
const require = createRequire(import.meta.url);
const VERSION = require('../package.json').version;

function runCli(home, args = ['status'], psOut = '') {
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const fakePs = path.join(bin, 'ps');
  fs.writeFileSync(fakePs, '#!/usr/bin/env node\nconst output = process.env.HANDMUX_TEST_PS;\nif (output === "fail-scan") process.exit(1);\nprocess.stdout.write(output || "");\n', { mode: 0o755 });
  return spawnSync(process.execPath, [CLI, ...args], {
    env: {
      ...process.env,
      HOME: home,
      LANG: 'en_US.UTF-8',
      PATH: `${bin}:${process.env.PATH}`,
      HANDMUX_TEST_PS: psOut,
    },
    encoding: 'utf8',
    timeout: 3000,
  });
}

const serverState = {
  version: VERSION,
  tunnel: 'none',
  localUrl: 'http://localhost:19999',
  publicUrl: 'http://localhost:19999',
  token: 'test-token',
  ready: false,
};

function lifecycleFixture(command, { state, existingState, staleState, probeState, lang = 'en' } = {}) {
  const home = tmpHome('hm-startup-');
  const preload = path.join(home, 'lifecycle.cjs');
  fs.writeFileSync(preload, `
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const childProcess = require('node:child_process');
    const { syncBuiltinESMExports } = require('node:module');
    const home = process.env.HANDMUX_STARTUP_TEST_HOME;
    const statePath = path.join(home, '.handmux', 'state.json');
    os.homedir = () => home;
    const spawnSync = childProcess.spawnSync;
    childProcess.spawnSync = (file, args, options) => {
      if (file === 'ps') return { status: 0, stdout: '' };
      if (file === 'tmux') return { status: 0, stdout: 'tmux 3.6' };
      if (file === 'which' && args[0] === 'cloudflared') return { status: 0, stdout: '/mock/cloudflared' };
      return spawnSync(file, args, options);
    };
    const spawn = childProcess.spawn;
    childProcess.spawn = (file, args, options) => {
      if (!args.includes('__supervise')) return spawn(file, args, options);
      const state = JSON.parse(process.env.HANDMUX_STARTUP_TEST_STATE);
      if (state) {
        fs.writeFileSync(statePath,
          JSON.stringify({ ...state, supervisorPid: process.pid }), { mode: 0o600 });
      }
      // Let the CLI poll once, then advance time past its startup deadline.
      let now = Date.now();
      Date.now = () => (now += 26_000);
      return { unref() {} };
    };
    const probeState = JSON.parse(process.env.HANDMUX_STARTUP_TEST_PROBE_STATE);
    if (probeState) globalThis.fetch = async () => {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      fs.writeFileSync(statePath, JSON.stringify({ ...state, ...probeState }));
      throw new Error('Server stopped responding during the public URL probe');
    };
    syncBuiltinESMExports();
  `);
  if (staleState) writeState({ ...staleState, supervisorPid: 2147483647 }, home);
  if (existingState) writeState({ ...existingState, supervisorPid: process.pid }, home);
  writeCache(home, { checkedAt: Date.now(), latest: VERSION, whatsNew: null });
  const args = command === 'start' ? ['--tunnel', state?.tunnel ?? 'none'] : [];
  const result = spawnSync(process.execPath, ['--require', preload, CLI, command, '--lang', lang, ...args], {
    env: {
      ...process.env,
      HANDMUX_STARTUP_TEST_HOME: home,
      HANDMUX_STARTUP_TEST_STATE: JSON.stringify(state ?? null),
      HANDMUX_STARTUP_TEST_PROBE_STATE: JSON.stringify(probeState ?? null),
    },
    encoding: 'utf8',
    timeout: 3000,
  });
  expect(result.error).toBeUndefined();
  return result;
}

describe('CLI lifecycle', () => {
  it('start exits nonzero with troubleshooting instructions when no supervisor state appears', () => {
    const r = lifecycleFixture('start', { lang: 'zh' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('启动超时');
    expect(r.stderr).toContain('handmux logs');
  });

  it('start ignores ready state left by a dead supervisor', () => {
    const r = lifecycleFixture('start', { staleState: { ...serverState, ready: true } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('supervisor');
    expect(r.stdout).not.toContain(serverState.publicUrl);
  });

  it('start exits nonzero when the Server has yet to become ready', () => {
    const r = lifecycleFixture('start', { state: serverState });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Server did not become ready');
    expect(r.stderr).toContain('handmux logs');
    expect(r.stdout).not.toContain(serverState.publicUrl);
  });

  it('start prints the local address when the Server is ready and the tunnel is delayed', () => {
    const r = lifecycleFixture('start', {
      state: { ...serverState, ready: true, tunnel: 'cloudflare', publicUrl: null },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(serverState.localUrl);
    expect(r.stderr).toContain('waiting for the tunnel');
  });

  it('start exits nonzero if the Server loses readiness while probing the public URL', () => {
    const r = lifecycleFixture('start', {
      state: { ...serverState, ready: true, tunnel: 'cloudflare', publicUrl: 'https://fixture.invalid' },
      probeState: { ready: false },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Server lost readiness');
    expect(r.stderr).toContain('handmux logs');
  });

  it('start reports an existing supervisor whose Server is still starting', () => {
    const r = lifecycleFixture('start', { existingState: serverState });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('Server starting');
    expect(r.stdout).not.toContain(serverState.publicUrl);
  });

  it('start exits nonzero when an existing ready Server reports an explicit tunnel error', () => {
    const error = 'cloudflared not found';
    const r = lifecycleFixture('start', {
      existingState: { ...serverState, ready: true, tunnel: 'cloudflare', publicUrl: null, error },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(error);
  });

  it.each([
    ['starting', 0, 'starting'],
    ['backoff', 1, 'restarting'],
    ['starting', 1, 'restarting'],
  ])('status shows phase %s after %i restart attempts as Server %s', (phase, restartAttempt, label) => {
    const state = {
      ...serverState,
      components: {
        server: { ...initialSupervisorComponentState('server'), phase, restartAttempt },
        tunnel: initialSupervisorComponentState('tunnel'),
      },
    };
    const r = lifecycleFixture('status', { existingState: state });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Server ${label}`);
    expect(r.stdout).not.toContain(serverState.publicUrl);
  });

  it('status shows the installed version and exits when stopped', () => {
    const r = runCli(tmpHome('hm-cli-'));
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`handmux ${VERSION} stopped`);
  });

  it('repairs legacy config permissions while reading the CLI language hint', () => {
    const home = tmpHome('hm-cli-');
    const directory = path.join(home, '.handmux');
    const file = path.join(directory, 'config.json');
    fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
    fs.chmodSync(directory, 0o755);
    fs.writeFileSync(file, '{"lang":"en"}', { mode: 0o644 });
    fs.chmodSync(file, 0o644);

    const r = runCli(home);

    expect(r.status).toBe(0);
    expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('status distinguishes the running version after an upgrade and exits', () => {
    const home = tmpHome('hm-cli-');
    writeState({
      supervisorPid: process.pid,
      version: '0.1.0',
      tunnel: 'none',
      publicUrl: null,
      lanUrl: null,
      localUrl: 'http://localhost:19999',
      token: 'test-token',
    }, home);
    // Keep status on its cache-only hot path, without spawning the detached update worker in this test.
    writeCache(home, { checkedAt: Date.now(), latest: VERSION, whatsNew: null });

    const r = runCli(home, ['status'], `${process.pid} S /usr/bin/node /x/handmux.js __supervise --payload test`);
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('handmux 0.1.0 running');
    expect(r.stdout).toContain(`installed version ${VERSION} (takes effect after restart)`);
  });

  it('status reports duplicate supervisor pids and exits non-zero', () => {
    const home = tmpHome('hm-cli-');
    const supervisorConfig = path.join(home, '.handmux', 'supervisor-config.json');
    writeState({
      supervisorPid: process.pid,
      version: VERSION,
      tunnel: 'none',
      publicUrl: null,
      lanUrl: null,
      localUrl: 'http://localhost:19999',
      token: 'test-token',
    }, home);
    writeCache(home, { checkedAt: Date.now(), latest: VERSION, whatsNew: null });
    const ps = [
      `${process.pid} S /usr/bin/node /x/handmux.js __supervise --payload ${supervisorConfig}`,
      `999999 S /usr/bin/node /old/handmux.js __supervise --payload ${supervisorConfig}`,
    ].join('\n');

    const r = runCli(home, ['status'], ps);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`multiple handmux supervisors detected (pids: ${process.pid}, 999999)`);
    expect(r.stderr).toContain('run `handmux stop` to reap every copy');
  });

  it('status reports a supervisor that exists without live state', () => {
    const home = tmpHome('hm-cli-');
    const supervisorConfig = path.join(home, '.handmux', 'supervisor-config.json');
    const r = runCli(home, ['status'], `888888 S /usr/bin/node /old/handmux.js __supervise --payload ${supervisorConfig}`);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('state is stale, but supervisor processes still exist (pids: 888888)');
  });

  it('reports a saved Rex socket change when a supervisor is already running', () => {
    const home = tmpHome('hm-cli-rex-');
    writeState({ supervisorPid: process.pid, tunnel: 'none', port: 19999, terminalBackends: { tmux: true, rex: { socket: '/tmp/live.sock' } } }, home);
    const file = path.join(home, '.handmux', 'config.json');
    fs.writeFileSync(file, JSON.stringify({ terminalBackends: { tmux: true, rex: { socket: '/tmp/next.sock' } } }), { mode: 0o600 });
    writeCache(home, { checkedAt: Date.now(), latest: VERSION, whatsNew: null });
    const r = runCli(home, ['start', '--no-qr']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('rexSocket: /tmp/live.sock → /tmp/next.sock');
    expect(r.stdout).toContain('handmux restart');
  });

  it('rejects invalid saved backend settings before restart reaches process cleanup', () => {
    const home = tmpHome('hm-cli-rex-');
    const file = path.join(home, 'invalid.json');
    fs.writeFileSync(file, JSON.stringify({ terminalBackends: { tmux: true, rex: { socket: 'relative' } } }), { mode: 0o600 });
    const r = runCli(home, ['restart', '--config', file], 'fail-scan');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('terminalBackends.rex.socket must be an absolute local Unix socket path');
  });
});
