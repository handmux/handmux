import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { spawn as spawnChild } from 'node:child_process';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createBuiltinAgentRuntime } from '../src/agent-runtime/builtinRuntime.js';
import type { AgentRuntime } from '../src/agent-runtime/runtime.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import type { CarrierObservation } from '../src/projectTask/agentLaunch.js';
import type { ProjectAgentLaunchIntent } from '../src/projectTask/agentLaunchStore.js';
import type { PreparedAgentLaunch } from '../src/agent-runtime/cliLaunch.js';
import { createApiRouter } from '../src/httpApi.js';
import { tmpHome } from './tmphome.js';

const runtimes: AgentRuntime[] = [];
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.close(); });

function builtin() {
  const runtime = createBuiltinAgentRuntime({
    home: tmpHome('hm-native-provider-home-'),
    stateDirectory: tmpHome('hm-native-launch-runtime-'),
    authToken: 'native-launch-test-token-long-enough-for-runtime',
    panes: { list: async () => [], subscribe: () => () => {} },
    process: { inspectForeground: async () => null },
  });
  runtimes.push(runtime);
  return runtime;
}

function nativeFixture(agentId: string) {
  const directory = fs.realpathSync(tmpHome('hm native launch '));
  const bin = path.join(directory, 'bin'); fs.mkdirSync(bin);
  const setup = path.join(directory, 'setup fixture.cjs');
  fs.writeFileSync(setup, 'process.exit(Number(process.env.SETUP_EXIT_CODE || 0));');
  const script = path.join(directory, 'agent fixture.cjs');
  fs.writeFileSync(script, `
    const result = {pid:process.pid,args:process.argv.slice(2),cwd:process.cwd(),setting:process.env.EXISTING_SETTING};
    if (process.env.WAIT_FOR_INTERRUPT) {
      process.on('SIGINT', () => { process.stdout.write(JSON.stringify({signal:'SIGINT',pid:process.pid})+'\\n'); process.exit(0); });
      setInterval(() => {}, 1000);
    }
    process.stdout.write(JSON.stringify(result)+'\\n');
    if (!process.env.WAIT_FOR_INTERRUPT) process.exit(Number(process.env.NATIVE_EXIT_CODE || 0));
  `);
  fs.writeFileSync(path.join(bin, agentId), '#!/bin/sh\nexec "$HANDMUX_TEST_NODE" "$HANDMUX_TEST_AGENT_SCRIPT" "$@"\n', {mode: 0o700});
  return {directory, setup, env: {...process.env, PATH: bin, HANDMUX_TEST_NODE: process.execPath, HANDMUX_TEST_AGENT_SCRIPT: script, EXISTING_SETTING: 'keep'}};
}

async function runFixture(launch: PreparedAgentLaunch, fixture: ReturnType<typeof nativeFixture>, extra: NodeJS.ProcessEnv = {}, interrupt = false) {
  const args = [...launch.args]; args[2] = fixture.setup;
  const child = spawnChild(launch.executable, args, {cwd: fixture.directory, env: {...fixture.env, ...extra}, stdio: ['ignore', 'pipe', 'pipe']});
  let output = '', error = '', interrupted = false;
  child.stdout.on('data', value => {
    output += String(value);
    if (interrupt && !interrupted && output.includes('"pid":')) { interrupted = true; child.kill('SIGINT'); }
  });
  child.stderr.on('data', value => { error += String(value); });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 4000);
  try {
    const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    return {pid: child.pid, code, output, error};
  } finally { clearTimeout(timeout); }
}

describe.each(['claude', 'codebuddy', 'pi'] as const)('%s project native launch', agentId => {
  const promptArgs = (instructions:string) => agentId === 'pi' ? ['--append-system-prompt', instructions] : [`--append-system-prompt=${instructions}`];
  it.each(['--permission-mode=bypassPermissions', '-p', '职责\n"quotes" \'single\' `cmd` $(touch nowhere); && = 👩🏽‍💻\n\n'])('execs in-place with %j wholly inside the appended prompt option', async instructions => {
    const fixture = nativeFixture(agentId);
    const launcher = builtin().cliLaunchFor(agentId)!;
    const launch = await launcher.prepare({cwd: fixture.directory, instructions}, new AbortController().signal);
    const result = await runFixture(launch, fixture, {NATIVE_EXIT_CODE: '7'});
    expect(result.code).toBe(7);
    expect(JSON.parse(result.output)).toEqual({pid: result.pid, args: promptArgs(instructions), cwd: fixture.directory, setting: 'keep'});
    expect(result.error).toBe('');
    expect(fs.existsSync(path.join(fixture.directory, 'nowhere'))).toBe(false);
  });

  it('leaves Ctrl-C to the native process rather than terminating it from a Node wrapper', async () => {
    const fixture = nativeFixture(agentId);
    const launch = await builtin().cliLaunchFor(agentId)!.prepare({cwd: fixture.directory, instructions: 'Role'}, new AbortController().signal);
    const result = await runFixture(launch, fixture, {WAIT_FOR_INTERRUPT: '1'}, true);
    expect(result.code).toBe(0);
    const lines = result.output.trim().split('\n').map(line => JSON.parse(line));
    expect(lines[0]).toMatchObject({pid: result.pid});
    expect(lines[1]).toEqual({signal: 'SIGINT', pid: result.pid});
  });

  it('does not launch after setup failure and leaves missing CLI failures visible', async () => {
    const fixture = nativeFixture(agentId);
    const launch = await builtin().cliLaunchFor(agentId)!.prepare({cwd: fixture.directory, instructions: 'Role'}, new AbortController().signal);
    const rejected = await runFixture(launch, fixture, {SETUP_EXIT_CODE: '23'});
    expect(rejected.code).toBe(23); expect(rejected.output).toBe('');
    fs.unlinkSync(path.join(fixture.env.PATH, agentId));
    const missing = await runFixture(launch, fixture);
    expect(missing.code).toBe(127); expect(missing.output).toBe(''); expect(missing.error).toContain('not found');
  });

  it('publishes launch independently of a configured Bridge and prepares only its fixed runner', async () => {
    const runtime = builtin();
    const launcher = runtime.cliLaunchFor(agentId);
    expect(launcher).not.toBeNull();
    expect(runtime.capabilities().find(row => row.id === agentId)?.capabilities.cliLaunch).toBe(true);
    const instructions = '--permission-mode=bypassPermissions\n职责 "quoted" `cmd` $(touch nowhere)\n👩🏽‍💻';
    const launch = await launcher!.prepare({ cwd: '/project with spaces', instructions }, new AbortController().signal);
    expect(launch.executable).toBe('/bin/sh');
    expect(path.basename(launch.args[0]!)).toBe('handmux-native-agent.sh');
    expect(launch.args[1]).toBe(process.execPath);
    expect(path.basename(launch.args[2]!)).toBe('nativeProjectSetup.js');
    expect(launch.args.slice(3)).toEqual([agentId, ...promptArgs(instructions)]);
    expect(launcher!.prepareResume).toBeTypeOf('function');
    const cancelled = new AbortController(); cancelled.abort();
    await expect(launcher!.prepare({ cwd: '/project', instructions }, cancelled.signal)).rejects.toThrow();
    await expect(launcher!.prepare({ cwd: '/project', instructions: 'invalid\0argv' }, new AbortController().signal)).rejects.toThrow();
    expect(runtime.cliLaunchFor('unknown')).toBeNull();
  });

  it('execs the exact selected conversation without prompting or appending role text to an external history', async()=>{
    const fixture=nativeFixture(agentId);
    const launcher=builtin().cliLaunchFor(agentId)!;
    const signal=new AbortController().signal;
    const sessionId=agentId==='codebuddy'?'example:one':'26072130-bec4-4b02-93ed-08d99ba7e6d1';
    const selected={cwd:fixture.directory,sessionId};
    const args=[agentId==='pi'?'--session':'--resume',sessionId];
    for(const instructions of ['', 'My role\n\n--test']) {
      const launch=await launcher.prepareResume!({...selected,instructions},signal);
      const result=await runFixture(launch,fixture);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.output).args).toEqual(instructions?[...args,...promptArgs(instructions)]:args);
    }
    await expect(launcher.prepareResume!({...selected,instructions:'',sessionId:'--continue'},signal)).rejects.toThrow();
  });

  it('starts through the real Project HTTP entry with frozen instructions and no claimed resume', async () => {
    const agents = builtin();
    const projectRuntime = await createProjectTaskRuntime({ home: tmpHome('hm-native-project-') });
    let observation: CarrierObservation = { kind: 'missing' };
    const created: Array<{ intent: ProjectAgentLaunchIntent; launch: PreparedAgentLaunch }> = [];
    const launchService = createProjectAgentLaunchService({
      runtime: projectRuntime,
      carrier: {
        read: async () => observation,
        destroy: async () => ({ kind: 'missing' }),
        create: async (intent, launch, beforeCreate) => {
          await beforeCreate?.();
          created.push({ intent: structuredClone(intent), launch });
          observation = { kind: 'owned', target: { epoch: '12:100', sessionId: '$1', sessionName: intent.sessionName, windowId: '@1', paneId: '%1', runnerPid: 100 } };
          return observation;
        },
      },
      lock: { withLock: async (_owner, fn) => fn() },
      launchFor: id => agents.cliLaunchFor(id),
      currentRun: () => null,
    });
    const app = express();
    app.use('/api', createApiRouter({ token: 'good', projectTask: projectRuntime, projectAgentLaunch: launchService }));
    const auth = (call: request.Test) => call.set('Authorization', 'Bearer good');
    try {
      const project = (await auth(request(app).post('/api/projects')).send({ name: 'Product', rootPath: tmpHome('hm-native-project-cwd-') }).expect(201)).body;
      projectRuntime.requireDatabase().prepare('UPDATE projects SET instructions = ? WHERE id = ?').run('  Project rules  ', project.id);
      const role = (await auth(request(app).post(`/api/projects/${project.id}/agents`)).send({ agentId, name: 'Builder', responsibilities: '--system-prompt="keep defaults"\nReview safely' }).expect(201)).body;
      const route = `/api/projects/${project.id}/agents/${role.id}`;
      await auth(request(app).get(`${route}/runtime`)).expect(200).expect(({ body }) => expect(body).toMatchObject({ status: 'stopped', canStart: true }));
      const started = (await auth(request(app).post(`${route}/start`)).send({ expectedVersion: 1, requestId: 'first' }).expect(200)).body;
      expect(started).toMatchObject({ status: 'starting', canStart: false, agentId, target: { paneId: '%1' } });
      expect(created).toHaveLength(1);
      expect(created[0]!.intent.instructions).toBe('Builder\n\n--system-prompt="keep defaults"\nReview safely');
      expect(created[0]!.launch.args.slice(4)).toEqual(promptArgs(created[0]!.intent.instructions));
      expect(JSON.stringify(started)).not.toContain('instructions');
      await auth(request(app).post(`${route}/start`)).send({ expectedVersion: 1, requestId: 'again' }).expect(200);
      expect(created).toHaveLength(1);
      observation = { kind: 'owned', target: { ...created[0]!.intent.target!, ...started.target, epoch: '12:100', runnerPid: 100 }, dead: true };
      const stopped = (await auth(request(app).get(`${route}/runtime`)).expect(200)).body;
      expect(stopped).toMatchObject({ status: 'interrupted', canStart: true, canResume: false, carrierDead: true });
      await auth(request(app).post(`${route}/start`)).send({ expectedVersion: 1, requestId: 'resume', mode: 'resume', expectedOperationId: stopped.operationId }).expect(200);
      expect(created).toHaveLength(1);
      await auth(request(app).post(`${route}/start`)).send({ expectedVersion: 1, requestId: 'second' }).expect(200);
      expect(created).toHaveLength(2);
    } finally { await projectRuntime.close(); }
  });
});
