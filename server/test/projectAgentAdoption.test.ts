import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorkspaceLock } from '../src/workspace/lock.js';
import express from 'express';
import request from 'supertest';
import { createApiRouter } from '../src/httpApi.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import { createOwnedAgentTmux } from '../src/agent-runtime/ownedTmux.js';
import { createLocalAgentProcessContext } from '../src/agent-runtime/tmuxRuntime.js';
import type { AdoptionSource } from '../src/projectTask/agentLaunchStore.js';
import type { AgentRunLease } from '../src/agent-runtime/run.js';
import * as commands from '../src/tmux/commands.js';
import { tmpHome } from './tmphome.js';

const execute = promisify(execFile);
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function fixture() {
  const scratch = await fs.mkdtemp('/tmp/hm-adopt-');
  const socket = path.join(scratch, 'tmux');
  const run = async (args: string[]) => (await execute('tmux', ['-f', '/dev/null', '-S', socket, ...args])).stdout;
  cleanup.push(async () => { await run(['kill-server']).catch(() => { }); await fs.rm(scratch, { force: true, recursive: true }); });
  const runtime = await createProjectTaskRuntime({ home: tmpHome('hm-adopt-db-') });
  cleanup.push(() => runtime.close());
  const { id: projectId } = await runtime.requireStore().createProject({ name: 'Demo', rootPath: scratch });
  const roles = runtime.requireStore();
  const leases = new Map<string, AgentRunLease>();
  const carrier = createOwnedAgentTmux(run);
  let generation: 'same' | 'exited' | 'unknown' = 'same';
  const shell = { executable: '/bin/cat', args: ['-u'] };
  const launcher = { apiVersion: 1 as const, prepare: vi.fn(async () => shell), prepareResume: vi.fn(async () => shell), prepareNativeResume: vi.fn(async () => shell) };
  const processes = createLocalAgentProcessContext();
  const verify = vi.fn(async (source: AdoptionSource, identity: NonNullable<AgentRunLease['process']>) => {
    const rows = await processes.inspectForegroundGroupFresh!(source);
    return rows.some(row => row.pid === identity.pid && row.startedAt === identity.startedAt && row.tty === identity.tty);
  });
  const makeLaunch = () => createProjectAgentLaunchService({
    runtime, carrier,
    lock: createWorkspaceLock({ dir: path.join(scratch, 'mutation-lock'), retryMs: 5 }), launchFor: () => launcher,
    currentRun: paneId => leases.get(paneId) ?? null, processGeneration: async () => generation, verifyAdoptionProcess: verify,
  });
  const launch = makeLaunch();
  const app = express();
  app.use('/api', createApiRouter({
    token: 'test', projectTask: runtime, projectAgentLaunch: launch,
    commands: { ...commands, listSessions: released => commands.listSessions(released, run) }
  }));
  const base = '/api/projects/' + projectId;
  const auth = (call: request.Test) => call.set('Authorization', 'Bearer test');
  const tokens = new Map<string, string>();
  const adopt = (paneId: string, runId: string, requestId: string, sourceToken = tokens.get(paneId)) =>
    auth(request(app).post(base + '/adopt-agent')).send({ paneId, runId, requestId, sourceToken });
  const list = () => auth(request(app).get(base + '/agent-candidates'));
  async function pane(args: string[], name: string, returnsToShell = false) {
    const command = returnsToShell ? ['/bin/sh', '-c', '/bin/cat -u; exec /bin/sh -i'] : ['/bin/cat', '-u'];
    const [paneId, pid, tty] = (await run([...args, '-P', '-F', '#{pane_id}|#{pane_pid}|#{pane_tty}', ...command])).trim().split('|') as [string, string, string];
    const source = (await carrier.adoption!.list()).find(row => row.paneId === paneId)!;
    const rows = await processes.inspectForegroundGroupFresh!(source);
    const process = rows.find(row => row.tty === tty && (returnsToShell
      ? row.pid !== Number(pid) && row.commandLine?.includes('/bin/cat') : row.pid === Number(pid)));
    expect(process?.startedAt).toBeGreaterThan(0);
    const lease = {
      ref: { agentId: 'codex', sessionId: 'thread-' + name, paneId, runId: 'run-' + name }, signal: new AbortController().signal,
      process: { pid: process!.pid, startedAt: process!.startedAt!, tty }
    };
    leases.set(paneId, lease);
    const candidates = (await list().expect(200)).body as Array<{ paneId: string; sourceToken: string; }>;
    tokens.set(paneId, candidates.find(row => row.paneId === paneId)!.sourceToken);
    return lease;
  }
  const sessions = async () => (await auth(request(app).get('/api/sessions')).expect(200)).body as commands.TmuxSession[];
  return { makeLaunch, processes, sessions, tokens, run, runtime, projectId, roles, leases, launch, adopt, list, pane, scratch, launcher, verify, carrier, app, setGeneration: (value: typeof generation) => { generation = value; } };
}

it('moves only the selected original pane, keeps the same run, and replays a request without moving twice', async () => {
  const f = await fixture();
  const first = await f.pane(['new-session', '-d', '-s', 'source', '-n', 'Work', '-c', f.scratch], 'left');
  const second = await f.pane(['split-window', '-h', '-d', '-t', first.ref.paneId], 'right');
  const marker = 'adoption-screen-survives';
  await f.run(['send-keys', '-t', first.ref.paneId, '-l', marker]);
  await f.run(['send-keys', '-t', first.ref.paneId, 'Enter']);
  const capture = () => f.run(['capture-pane', '-p', '-S', '-', '-t', first.ref.paneId]);
  expect(await capture()).toContain(marker);
  const candidates = await f.list().expect(200);
  expect(candidates.body).toEqual(expect.arrayContaining([
    expect.objectContaining({ paneId: first.ref.paneId, paneIndex: 0, runId: first.ref.runId, windowName: 'Work', sessionName: 'source' }),
    expect.objectContaining({ paneId: second.ref.paneId, paneIndex: 1, runId: second.ref.runId }),
  ]));
  await f.adopt(first.ref.paneId, 'stale', 'invalid').expect(409);
  const responses = await Promise.all([1, 2].map(() => f.adopt(first.ref.paneId, first.ref.runId, 'one').expect(200)));
  const role = responses[0]!.body; expect(responses[1]!.body.id).toBe(role.id);
  expect(role).toMatchObject({ projectId: f.projectId, agentId: 'codex' });
  expect((await f.adopt(first.ref.paneId, first.ref.runId, 'one').expect(200)).body.id).toBe(role.id);
  expect(await f.roles.listProjectAgents(f.projectId)).toHaveLength(1);
  expect((await f.run(['list-panes', '-t', 'source:Work', '-F', '#{pane_id}'])).trim()).toBe(second.ref.paneId);
  expect((await f.run(['list-panes', '-t', 'source:Work', '-F', '#{pane_id}|#{pane_pid}'])).trim())
    .toBe(second.ref.paneId + '|' + second.process.pid);
  expect(await capture()).toContain(marker);
  const state = await f.launch.read(f.projectId, role.id);
  expect(state).toMatchObject({ status: 'running', run: first.ref, target: { paneId: first.ref.paneId, runnerPid: first.process!.pid } });
  expect((await f.list()).body.map((row: { paneId: string; }) => row.paneId)).toEqual([second.ref.paneId]);
  await f.launch.remove(f.projectId, role.id, { expectedVersion: role.version });
  expect((await f.run(['list-panes', '-a', '-F', '#{pane_id}'])).trim()).toBe(second.ref.paneId);

});

it('moving the only pane closes the empty source session and an exited Agent is restartable', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'only', '-c', f.scratch], 'sole');
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'once').expect(200)).body;
  expect((await f.run(['list-sessions', '-F', '#{session_name}'])).split('\n')).not.toContain('only');
  f.leases.clear(); f.setGeneration('unknown');
  expect((await f.launch.read(f.projectId, role.id)).canStart).toBe(false);
  f.setGeneration('exited');
  expect(await f.launch.read(f.projectId, role.id)).toMatchObject({ status: 'interrupted', canStart: true });
});

it('discards a verified temporary carrier and reservation when the Agent changes before the move', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'changed');
  f.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await f.adopt(source.ref.paneId, source.ref.runId, 'changed').expect(409);
  expect(await f.roles.listProjectAgents(f.projectId)).toEqual([]);
  expect((await f.run(['list-panes', '-a', '-F', '#{session_name}|#{pane_id}'])).trim()).toBe('source|' + source.ref.paneId);
});

it('reconciles a lost move response and rejects moving a project-owned pane into another project', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'lost');
  const move = f.carrier.adoption!.move.bind(f.carrier.adoption);
  vi.spyOn(f.carrier.adoption!, 'move').mockImplementation(async (...args) => {
    await move(...args); throw new Error('transport closed after command completed');
  });
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'move').expect(200)).body;
  expect(await f.launch.read(f.projectId, role.id)).toMatchObject({ status: 'running', run: source.ref });
  const other = await f.roles.createProject({ name: 'Other', rootPath: tmpHome('hm-adopt-other-') });
  await request(f.app).post('/api/projects/' + other.id + '/adopt-agent').set('Authorization', 'Bearer test')
    .send({ paneId: source.ref.paneId, runId: source.ref.runId, requestId: 'other', sourceToken: f.tokens.get(source.ref.paneId) }).expect(409);
  expect(await f.roles.listProjectAgents(other.id)).toEqual([]);
});

it('restores an adopted native session with its original directory and no project configuration override', async () => {
  const f = await fixture();
  const original = tmpHome('hm-adopt-original-cwd-');
  const source = await f.pane(['new-session', '-d', '-s', 'source', '-c', original], 'native');
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'one').expect(200)).body;
  await f.roles.updateProject(f.projectId, { expectedVersion: 1, instructions: 'new project rules' });
  const edited = await f.roles.updateProjectAgent(f.projectId, role.id, { expectedVersion: 1, responsibilities: 'later role edits' });
  const old = await f.launch.read(f.projectId, role.id);
  // Kill only the opted-in test pane on this fixture's private socket.
  await f.run(['kill-pane', '-t', source.ref.paneId]);
  f.leases.clear();
  const stopped = await f.launch.read(f.projectId, role.id);
  expect(stopped).toMatchObject({ status: 'interrupted', canResume: true });
  const resumed = await f.launch.start(f.projectId, role.id, { expectedVersion: edited.version, mode: 'resume', expectedOperationId: old.operationId, requestId: 'resume-one' });
  expect(f.launcher.prepareNativeResume).toHaveBeenCalledWith({ cwd: await fs.realpath(original), sessionId: source.ref.sessionId }, expect.any(AbortSignal));
  expect(f.launcher.prepareResume).not.toHaveBeenCalled();
  const target = resumed.target!;
  const lease = { ...source, ref: { ...source.ref, paneId: target.paneId, runId: 'resumed-run' }, signal: new AbortController().signal };
  f.leases.set(target.paneId, lease); await f.launch.rememberSession(lease, new AbortController().signal);
  await f.run(['kill-pane', '-t', target.paneId]); f.leases.clear();
  const twice = await f.launch.read(f.projectId, role.id);
  expect(twice.canResume).toBe(true);
  await f.launch.start(f.projectId, role.id, { expectedVersion: edited.version, mode: 'resume', expectedOperationId: twice.operationId, requestId: 'resume-two' });
  expect(f.launcher.prepareNativeResume).toHaveBeenCalledTimes(2);
});

it('requires a fresh choice when the original pane moves between the list and confirmation', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'original');
  const other = await f.pane(['new-session', '-d', '-s', 'other'], 'other');
  await f.run(['swap-pane', '-d', '-s', source.ref.paneId, '-t', other.ref.paneId]);
  await f.adopt(source.ref.paneId, source.ref.runId, 'stale-location').expect(409);
  expect(await f.roles.listProjectAgents(f.projectId)).toEqual([]);
  const fresh = (await f.list().expect(200)).body.find((row: { paneId: string; }) => row.paneId === source.ref.paneId);
  expect(fresh.sessionName).toBe('other');
  await f.adopt(source.ref.paneId, source.ref.runId, 'new-location', fresh.sourceToken).expect(200);
});

it('keeps a surviving shell accessible in the terminal perspective after starting a new Agent', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source', '-n', 'Driver'], 'shell', true);
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'move-shell').expect(200)).body;
  const old = await f.launch.read(f.projectId, role.id);
  await f.run(['send-keys', '-t', source.ref.paneId, 'C-d']);
  await expect.poll(() => f.processes.inspectProcessGenerationFresh!(source.process)).toBe('exited');
  f.leases.clear();
  f.setGeneration('exited');
  expect(await f.launch.read(f.projectId, role.id)).toMatchObject({ canStart: true, canResume: true });
  expect(await f.sessions()).toContainEqual(expect.objectContaining({ id: old.target!.sessionId, projectOwned: true }));
  await f.launch.start(f.projectId, role.id, { expectedVersion: role.version, mode: 'new', requestId: 'fresh' });
  const returned = (await f.sessions()).find(session => session.id === old.target!.sessionId);
  expect(returned).toEqual({ id: old.target!.sessionId, name: old.target!.sessionName });
  expect(returned!.name).toContain('source-Driver');
  expect((await f.run(['display-message', '-p', '-t', source.ref.paneId, '#{window_name}'])).trim()).toBe('Driver');
});

it('releases the retained Agent to terminal selection on project archive and permits adopting it again', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', '研发', '-n', '评审'], 'solo');
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'first').expect(200)).body;
  const state = await f.launch.read(f.projectId, role.id);
  expect(state.target?.sessionName).toContain('研发-评审');
  await f.roles.archiveProject(f.projectId, { expectedVersion: 1 });
  const sessions = await f.sessions();
  expect(sessions).toEqual([{ id: state.target!.sessionId, name: state.target!.sessionName }]);
  const foreign = await fixture();
  const foreignSessions = await commands.listSessions(foreign.launch.releasedCarriers, f.run);
  expect(foreignSessions[0]?.projectOwned).toBe(true);
  const other = await f.roles.createProject({ name: 'New', rootPath: tmpHome('hm-adopt-next-') });
  const [candidate] = await f.launch.candidates(other.id);
  expect(candidate?.paneId).toBe(source.ref.paneId);
  const next = await f.launch.adopt(other.id, { ...candidate, requestId: 'again' });
  expect(await f.launch.read(other.id, next.id)).toMatchObject({ status: 'running', run: source.ref, target: { paneId: source.ref.paneId } });
});

it('resumes a reserved move after restart with a new lease, excluding competing projects', async () => {
  const f = await fixture();
  const seed = await f.pane(['new-session', '-d', '-s', 'original'], 'restart');
  const adapter = f.carrier.adoption!;
  const move = adapter.move.bind(adapter);
  const interrupted = vi.spyOn(adapter, 'move').mockImplementationOnce(async (intent, source, check) => {
    let count = 0;
    await move(intent, source, async () => {
      if (++count === 2) throw new Error('transport disconnected before swap');
      await check();
    });
  });
  vi.spyOn(adapter, 'discardStaging').mockResolvedValueOnce(false);
  await f.adopt(seed.ref.paneId, seed.ref.runId, 'old-request').expect(503);
  expect(await f.roles.listProjectAgents(f.projectId)).toHaveLength(1);
  await expect(f.roles.archiveProject(f.projectId, { expectedVersion: 1 })).rejects.toMatchObject({ code: 'PROJECT_AGENT_STOP_UNCONFIRMED' });
  interrupted.mockRestore();
  f.leases.set(seed.ref.paneId, { ...seed, ref: { ...seed.ref, runId: 'rediscovered' } });
  const fresh = f.makeLaunch();
  const [candidate] = await fresh.candidates(f.projectId);
  const other = await f.roles.createProject({ name: 'Other', rootPath: tmpHome('hm-adopt-pending-') });
  await expect(fresh.adopt(other.id, { ...candidate, requestId: 'competing' })).rejects.toMatchObject({ status: 409 });
  const adopted = await fresh.adopt(f.projectId, { ...candidate, requestId: 'after-restart' });
  expect(await f.roles.listProjectAgents(f.projectId)).toEqual([adopted]);
  expect(await fresh.read(f.projectId, adopted.id)).toMatchObject({ status: 'running', run: { runId: 'rediscovered' } });
});

it('recovers a completed move on reopening the role after losing the acknowledgement', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'ack');
  const adapter = f.carrier.adoption!;
  const move = adapter.move.bind(adapter);
  vi.spyOn(adapter, 'move').mockImplementationOnce(async (...args) => {
    await move(...args);
    vi.spyOn(f.carrier, 'read').mockRejectedValueOnce(new Error('lost ownership response'));
  });
  await f.adopt(source.ref.paneId, source.ref.runId, 'move').expect(500);
  const [role] = await f.roles.listProjectAgents(f.projectId);
  const writes = vi.spyOn(f.runtime, 'successfulWrite');
  const db = f.runtime.requireDatabase();
  const record = () => db.prepare('SELECT record_json FROM project_agent_launches WHERE role_id = ?').get(role!.id)?.record_json;
  const pending = record();
  expect(JSON.parse(String(pending)).target).toBeUndefined();
  const readonly = f.makeLaunch();
  const recovered = await readonly.read(f.projectId, role!.id);
  expect(recovered).toMatchObject({ status: 'running', run: source.ref, target: { paneId: source.ref.paneId } });
  expect(await readonly.roster([f.projectId])).toHaveLength(1);
  expect(record()).toBe(pending);
  expect(writes).not.toHaveBeenCalled();
  await request(f.app).post('/api/projects/'+f.projectId+'/archive').set('Authorization','Bearer test').send({expectedVersion:1}).expect(200);
  expect((await f.sessions())[0]?.projectOwned).toBeUndefined();
});
