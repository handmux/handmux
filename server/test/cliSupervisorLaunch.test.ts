import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { supervisorConfigPath } from '../src/cli/state.js';
import {
  parseSupervisorConfig, readSupervisorLaunchConfig, supervisorLaunchArgs,
} from '../src/cli/supervisorLaunch.js';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'handmux-supervisor-launch-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('supervisor launch contract', () => {
  it('places secrets only in the private config file and passes its path in argv', () => {
    const config = { token: 'secret-token', vapid: { private: 'secret-vapid' } };
    const args = supervisorLaunchArgs(config, {
      home, entry: '/opt/handmux/bin/handmux.js', executable: '/usr/bin/node',
    });

    expect(args).toEqual([
      '/usr/bin/node', '/opt/handmux/bin/handmux.js', '__supervise',
      '--payload-file', supervisorConfigPath(home),
    ]);
    expect(args.join(' ')).not.toContain('secret-token');
    expect(args.join(' ')).not.toContain('secret-vapid');
    expect(readSupervisorLaunchConfig({ payloadFile: supervisorConfigPath(home) }, home)).toEqual(config);
    expect(fs.statSync(supervisorConfigPath(home)).mode & 0o777).toBe(0o600);
  });

  it('rejects another config path and accepts one legacy payload for upgrade compatibility', () => {
    expect(() => readSupervisorLaunchConfig({ payloadFile: path.join(home, 'other.json') }, home))
      .toThrow(/invalid supervisor config path/);
    const payload = Buffer.from(JSON.stringify({ token: 'legacy' })).toString('base64');
    expect(readSupervisorLaunchConfig({ legacyPayload: payload }, home)).toEqual({ token: 'legacy' });
  });

  it('round-trips the selected backends through the private payload used by background and autostart', () => {
    const base = { tunnel: 'none', port: 19999, host: '127.0.0.1', token: 'secret' };
    const terminalBackends = { tmux: true, rex: { socket: '/tmp/Rex Server.sock' } };
    const args = supervisorLaunchArgs({ ...base, terminalBackends }, { home, entry: '/opt/handmux/bin/handmux.js' });
    expect(args.join(' ')).not.toContain('/tmp/Rex Server.sock');
    const config = readSupervisorLaunchConfig({ payloadFile: args.at(-1) }, home);
    expect(parseSupervisorConfig(config).terminalBackends).toEqual(terminalBackends);
    expect(parseSupervisorConfig({ ...base, terminalBackends: { tmux: true } }).terminalBackends).toEqual({ tmux: true });
    expect(parseSupervisorConfig(base).terminalBackends).toEqual({ tmux: true });
    expect(() => parseSupervisorConfig({ ...base, terminalBackends: { tmux: true, rex: { socket: 'relative' } } })).toThrow(/absolute/);
  });

  it('validates persisted data before it reaches the supervisor', () => {
    expect(parseSupervisorConfig({
      tunnel: 'none', port: 19999, host: '0.0.0.0', token: 'secret',
      shortcuts: { command: [], chat: [] },
    })).toMatchObject({
      tunnel: 'none', port: 19999, host: '0.0.0.0', token: 'secret',
      shortcuts: { command: [], chat: [] },
    });
    expect(() => parseSupervisorConfig({
      tunnel: 'none', port: '19999', host: '0.0.0.0', token: 'secret',
    })).toThrow(/port must be an integer/);
    expect(() => parseSupervisorConfig({
      tunnel: 'bogus', port: 19999, host: '0.0.0.0', token: 'secret',
    })).toThrow(/unknown tunnel/);
  });
  it('validates and retains provider-neutral voice configuration', () => {
    const voice = {
      provider: 'tencent',
      mode: 'streaming',
      providers: { tencent: { appId: '1', secretId: 'ID', secretKey: 'KEY', engineModelType: '16k_zh' } },
    };
    expect(parseSupervisorConfig({
      tunnel: 'none', port: 19999, host: '0.0.0.0', token: 'secret',
      shortcuts: { command: [], chat: [] }, voice,
    }).voice).toEqual(voice);
  });
  it('retains the disabled marker with the saved provider credentials', () => {
    const voice = {
      enabled: false,
      provider: 'tencent',
      mode: 'sentence',
      providers: { tencent: { appId: '1', secretId: 'ID', secretKey: 'KEY' } },
    };
    expect(parseSupervisorConfig({
      tunnel: 'none', port: 19999, host: '0.0.0.0', token: 'secret',
      shortcuts: { command: [], chat: [] }, voice,
    }).voice).toEqual(voice);
  });
});
