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
import { createProjectTerminalRuntime } from '../src/projectTask/terminalRuntime.js';
import { createProjectTerminalTmux } from '../src/projectTask/terminalTmux.js';
import { withRequestAuthority } from '../src/requestAuthority.js';
import { adoptedDisplayName } from '../src/agent-runtime/adoptPane.js';
import * as commands from '../src/tmux/commands.js';
import { tmpHome } from './tmphome.js';

const execute = promisify(execFile);
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function fixture() {
  const scratch = await fs.mkdtemp('/tmp/hm-adopt-');
  const socket = path.join(scratch, 'tmux');
  // A test launched by a project Agent must still start with ordinary, unowned panes.
  const env = { ...process.env };
  for (const key of ['HANDMUX_PROJECT_OWNER', 'HANDMUX_PROJECT_ROLE', 'HANDMUX_PROJECT_TERMINAL',
    'HANDMUX_PROJECT_OPERATION', 'HANDMUX_AGENT_PROJECT', 'HANDMUX_TERMINAL_PROJECT']) delete env[key];
  const run = async (args: string[]) => (await execute('tmux', ['-f', '/dev/null', '-S', socket, ...args], { env })).stdout;
  cleanup.push(async () => { await run(['kill-server']).catch(() => { }); await fs.rm(scratch, { force: true, recursive: true }); });
  const runtime = await createProjectTaskRuntime({ home: tmpHome('hm-adopt-db-') });
  cleanup.push(() => runtime.close());
  const { id: projectId } = await runtime.requireStore().createProject({ name: 'Demo', rootPath: scratch });
  const roles = runtime.requireStore();
  const leases = new Map<string, AgentRunLease>();
  const carrier = createOwnedAgentTmux(run);
  let generation: 'same' | 'exited' | 'unknown' = 'same';
  const shell = { executable: '/bin/cat', args: ['-u'] };
  const launcher = { apiVersion: 1 as const, prepare: vi.fn(async () => shell), prepareResume: vi.fn(async () => shell), resolveAdoptionCwd: vi.fn(async () => fs.realpath(scratch)), verifyStopRecovery: vi.fn(async () => {}) };
  const processes = createLocalAgentProcessContext();
  const verify = vi.fn(async (source: Pick<AdoptionSource,'tty'>, identity: NonNullable<AgentRunLease['process']>,pids?:Set<number>) => {
    const rows = await processes.inspectForegroundGroupFresh!(source);
    if(pids)for(const row of rows)pids.add(row.pid);
    return rows.some(row => row.pid === identity.pid && row.startedAt === identity.startedAt && row.tty === identity.tty);
  });
  const makeLaunch = () => createProjectAgentLaunchService({
    runtime, carrier, conversation: {pauseSessionDelivery:async()=>()=>{}},
    lock: createWorkspaceLock({ dir: path.join(scratch, 'mutation-lock'), retryMs: 5 }), launchFor: agentId => agentId === 'codex' ? launcher : null,
    currentRun: paneId => leases.get(paneId) ?? null, processGeneration: async () => generation, verifyForegroundProcess: verify,
  });
  const launch = makeLaunch();
  const terminalCarrier = createProjectTerminalTmux(run);
  const terminals = createProjectTerminalRuntime({    runtime, carrier: terminalCarrier,
    lock: createWorkspaceLock({ dir: path.join(scratch, 'mutation-lock'), retryMs: 5 }),
    currentRun: (paneId: string) => leases.get(paneId) ?? null, resolveCwd: async cwd => ({ real: cwd })  });
  const app = express();
  app.use('/api', createApiRouter({
    token: 'test', projectTask: runtime, projectAgentLaunch: launch, projectTerminals: terminals,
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
    const process = await vi.waitFor(async () => {
      const rows = await processes.inspectForegroundGroupFresh!(source);
      const candidate = rows.find(row => row.tty === tty && (returnsToShell
        ? row.pid !== Number(pid) && row.commandLine?.includes('/bin/cat') : row.pid === Number(pid)));
      expect(candidate?.startedAt ?? 0).toBeGreaterThan(0);
      return candidate!;
    });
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
  return { auth, base, terminals, terminalCarrier, makeLaunch, processes, sessions, tokens, run, runtime, projectId, roles, leases, launch, adopt, list, pane, scratch, launcher, verify, carrier, app, setGeneration: (value: typeof generation) => { generation = value; } };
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
  expect(role).toMatchObject({ projectId: f.projectId, agentId: 'codex', name: 'Work' });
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

it('keeps the original pane and project untouched if native verification fails or the thread changes', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'verify');
  const move = vi.spyOn(f.carrier.adoption!, 'move');
  f.launcher.resolveAdoptionCwd.mockRejectedValueOnce(new Error('unknown thread'));
  await f.adopt(source.ref.paneId, source.ref.runId, 'verify').expect(409);
  f.launcher.resolveAdoptionCwd.mockImplementationOnce(async () => {
    source.ref.sessionId = 'changed';
    return f.scratch;
  });
  await f.adopt(source.ref.paneId, source.ref.runId, 'changed').expect(409);
  expect(move).not.toHaveBeenCalled();
  expect(await f.roles.listProjectAgents(f.projectId)).toEqual([]);
  expect((await f.run(['list-panes', '-a', '-F', '#{session_name}|#{pane_id}'])).trim()).toBe('source|' + source.ref.paneId);
});

it('keeps non-Codex adoption available without a launch adapter', async () => {
  const f = await fixture();
  const source = await f.pane(['new-session', '-d', '-s', 'source'], 'other');
  source.ref.agentId = 'claude';
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'other').expect(200)).body;
  expect(role.agentId).toBe('claude');
  expect(await f.launch.read(f.projectId, role.id)).toMatchObject({status:'running',run:source.ref});
  expect(f.launcher.resolveAdoptionCwd).not.toHaveBeenCalled();
});

it('freezes the real pane directory without a native ID and associates the session without a probe', async () => {
  const f = await fixture();
  const cwd = path.join(await fs.realpath(f.scratch), '健康-JDQ');
  await fs.mkdir(cwd);
  const source = await f.pane(['new-session', '-d', '-s', 'source', '-c', cwd], 'late');
  const lease = {...source, ref:{agentId:'codex', paneId:source.ref.paneId, runId:source.ref.runId}};
  f.leases.set(lease.ref.paneId,lease);
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'late').expect(200)).body;
  f.leases.set(source.ref.paneId,source);
  await f.launch.rememberSession(source,new AbortController().signal);
  const old = await f.launch.read(f.projectId, role.id);
  await f.run(['kill-session','-t',old.target!.sessionId]);
  f.leases.clear();
  await f.launch.start(f.projectId, role.id, {expectedVersion:1,mode:'resume',expectedOperationId:old.operationId,requestId:'again'});
  expect(f.launcher.prepareResume).toHaveBeenCalledWith({cwd,instructions:'',sessionId:source.ref.sessionId},expect.any(AbortSignal));
  expect(f.launcher.resolveAdoptionCwd).not.toHaveBeenCalled();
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

it('restarts an adopted Agent via the standard project recovery path and never accepts a client-selected session', async () => {
  const f = await fixture();
  const original = tmpHome('hm-adopt-restart-');
  const source = await f.pane(['new-session', '-d', '-s', 'source', '-c', original], 'restart');
  f.launcher.resolveAdoptionCwd.mockResolvedValueOnce(await fs.realpath(original));
  await f.run(['new-session', '-d', '-s', 'keep']);
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'one').expect(200)).body;
  const old = await f.launch.read(f.projectId, role.id);
  const restart = () => f.auth(request(f.app).post(f.base + '/agents/' + role.id + '/restart'));
  const choice = {expectedVersion: role.version, expectedOperationId: old.operationId, expectedRunId: source.ref.runId};
  const body = {...choice, requestId: 'restart'};
  await restart().send(choice).expect(400);
  await restart().send({...body, sessionId: 'other'}).expect(400);
  expect(f.launcher.verifyStopRecovery).not.toHaveBeenCalled();
  const [first, again] = await Promise.all([restart().send(body).expect(200), restart().send(body).expect(200)]);
  expect(first.body.status).toBe('starting');
  expect(first.body.operationId).toBe(again.body.operationId);
  expect(first.body.target.paneId).not.toBe(source.ref.paneId);
  expect(first.body.target.runnerPid).toBeUndefined();
  expect(f.launcher.prepareResume).toHaveBeenCalledTimes(1);
  expect(f.launcher.prepareResume).toHaveBeenCalledWith({instructions:'',cwd:await fs.realpath(original),sessionId:source.ref.sessionId},expect.any(AbortSignal));
  expect(f.launcher.prepare).not.toHaveBeenCalled();
  expect(f.launcher.resolveAdoptionCwd).toHaveBeenCalledTimes(1);
});

it('restores an adopted native session with its original directory and no project configuration override', async () => {
  const f = await fixture();
  const original = tmpHome('hm-adopt-original-cwd-');
  const source = await f.pane(['new-session', '-d', '-s', 'source', '-c', f.scratch], 'native');
  f.launcher.resolveAdoptionCwd.mockResolvedValueOnce(await fs.realpath(original));
  const role = (await f.adopt(source.ref.paneId, source.ref.runId, 'one').expect(200)).body;
  await f.roles.updateProject(f.projectId, { expectedVersion: 1, description: 'Updated project' });
  const edited = await f.roles.updateProjectAgent(f.projectId, role.id, { expectedVersion: 1, responsibilities: 'later role edits' });
  const old = await f.launch.read(f.projectId, role.id);
  expect(old.canStop).toBe(true);
  const stop = f.base + '/agents/' + role.id + '/stop';
  const choice = {expectedVersion: edited.version, expectedOperationId: old.operationId, expectedRunId: source.ref.runId};
  await f.auth(request(f.app).post(stop)).send({...choice, sessionId: source.ref.sessionId}).expect(400);
  const result = (await f.auth(request(f.app).post(stop)).send(choice).expect(200)).body;
  expect(result).toMatchObject({canStart: true, canResume: true});
  expect(result.target).toBeUndefined();
  expect(f.launcher.verifyStopRecovery).toHaveBeenCalledWith({cwd:await fs.realpath(original),sessionId:source.ref.sessionId},expect.any(AbortSignal),f.carrier.readLaunchEnvironment);
  expect(await f.roles.getProjectAgent(f.projectId, role.id)).toEqual(edited);
  f.leases.clear();
  const stopped = await f.launch.read(f.projectId, role.id);
  expect(stopped).toMatchObject({ status: 'interrupted', canResume: true });
  const resumed = await f.launch.start(f.projectId, role.id, { expectedVersion: edited.version, mode: 'resume', expectedOperationId: old.operationId, requestId: 'resume-one' });
  expect(f.launcher.prepareResume).toHaveBeenCalledWith({ instructions:'', cwd: await fs.realpath(original), sessionId: source.ref.sessionId }, expect.any(AbortSignal));
  expect(f.launcher.resolveAdoptionCwd).toHaveBeenCalledTimes(1);
  const target = resumed.target!;
  const lease = { ...source, ref: { ...source.ref, paneId: target.paneId, runId: 'resumed-run' }, signal: new AbortController().signal };
  f.leases.set(target.paneId, lease); await f.launch.rememberSession(lease, new AbortController().signal);
  await f.run(['kill-pane', '-t', target.paneId]); f.leases.clear();
  const twice = await f.launch.read(f.projectId, role.id);
  expect(twice.canResume).toBe(true);
  await f.launch.start(f.projectId, role.id, { expectedVersion: edited.version, mode: 'resume', expectedOperationId: twice.operationId, requestId: 'resume-two' });
  expect(f.launcher.prepareResume).toHaveBeenCalledTimes(2);
  expect(f.launcher.resolveAdoptionCwd).toHaveBeenCalledTimes(1);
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

it('closes only the current project sessions after explicit deletion confirmation', async () => {
  const f = await fixture();
  const sibling = await f.pane(['new-session', '-d', '-s', 'source'], 'keep');
  const agent = await f.pane(['split-window', '-h', '-d', '-t', sibling.ref.paneId], 'move');
  await f.adopt(agent.ref.paneId, agent.ref.runId, 'agent').expect(200);
  const shell = (await f.run(['new-session', '-d', '-s', 'work', '-P', '-F', '#{pane_id}', '/bin/sh', '-i'])).trim();
  const choice = (await f.terminals.candidates(f.projectId)).find(row => row.paneId === shell)!;
  await f.terminals.adopt(f.projectId, { ...choice, requestId: 'shell' });
  await f.terminals.create(f.projectId, { requestId: 'created' });
  const archive = (expectedVersion = 1, closeSessions: unknown = true) =>
    f.auth(request(f.app).post(f.base + '/archive')).send({ expectedVersion, closeSessions });
  await archive(1, 'true').expect(400);
  await archive(2).expect(409);
  expect(await f.sessions()).toHaveLength(4);
  await archive().expect(200);
  await archive().expect(200);
  expect((await f.run(['list-panes', '-a', '-F', '#{pane_id}'])).trim()).toBe(sibling.ref.paneId);
  expect((await f.roles.getProject(f.projectId)).archivedAt).toBeTruthy();
});

it('checks pending deliveries and every identity before closing, then preserves receipts for retry', async () => {
  const f = await fixture();
  const role = await f.roles.createProjectAgent(f.projectId, { name: 'Dev', agentId: 'codex' });
  await f.launch.start(f.projectId, role.id, { expectedVersion: 1, requestId: 'agent' });
  await f.terminals.create(f.projectId, { requestId: 'terminal' });
  const archive = () => f.auth(request(f.app).post(f.base + '/archive')).send({ expectedVersion: 1, closeSessions: true });
  const destroy = vi.spyOn(f.carrier, 'destroy');
  const task = await f.roles.createTask({ projectId: f.projectId, title: 'Queue', status: 'draft' });
  const db = f.runtime.requireDatabase();
  db.prepare(`INSERT INTO project_task_executions(id,task_id,project_id,role_id,request_id,phase,record_json)
    VALUES ('e',?,?,?,'request','queued','{}')`).run(task.id, f.projectId, role.id);
  await archive().expect(409);
  db.exec("UPDATE project_task_executions SET closed_at='done' WHERE id='e'");
  vi.spyOn(f.terminalCarrier, 'read').mockResolvedValueOnce({kind: 'mismatch'});
  await archive().expect(409);
  expect(destroy).not.toHaveBeenCalled();
  expect(await f.sessions()).toHaveLength(2);
  vi.spyOn(f.terminalCarrier, 'destroy').mockResolvedValueOnce({kind: 'unknown'});
  await archive().expect(409);
  expect(await f.sessions()).toHaveLength(1);
  expect((await f.roles.getProject(f.projectId)).archivedAt).toBeNull();
  expect(await f.roles.listProjectAgents(f.projectId)).toHaveLength(1);
  expect(await f.terminals.list(f.projectId)).toHaveLength(1);
  await archive().expect(200);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(await f.sessions()).toHaveLength(0);
  expect(db.prepare('SELECT count(*) AS n FROM project_terminals WHERE closed_at IS NULL').get()?.n).toBe(0);
});

it('allows explicit configuration-only archive after a lost terminal create receipt blocks deletion', async () => {
  const f = await fixture();
  vi.spyOn(f.terminalCarrier, 'create').mockRejectedValueOnce(new Error('lost response'));
  const lost = await f.terminals.create(f.projectId, { requestId: 'lost' });
  expect(lost.runtime.status).toBe('unavailable');
  const read = vi.spyOn(f.terminalCarrier, 'read').mockResolvedValue({ kind: 'missing' });
  const destroy = vi.spyOn(f.terminalCarrier, 'destroy');
  const archive = () => f.auth(request(f.app).post(f.base + '/archive'));
  await expect(f.terminals.close(f.projectId, lost.terminal.id, { expectedVersion: 1 }))
    .rejects.toMatchObject({ code: 'PROJECT_TERMINAL_STOP_UNCONFIRMED' });
  for (const kind of ['unknown', 'mismatch'] as const) {
    read.mockResolvedValueOnce({ kind });
    const failure = await archive().send({ expectedVersion: 1, closeSessions: true }).expect(409);
    expect(failure.body.code).toBe('PROJECT_TERMINAL_STOP_UNCONFIRMED');
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const failure = await archive().send({ expectedVersion: 1, closeSessions: true }).expect(409);
    expect(failure.body.code).toBe('PROJECT_TERMINAL_CREATE_UNCONFIRMED');
    expect((await f.roles.getProject(f.projectId)).archivedAt).toBeNull();
  }
  await archive().send({ expectedVersion: 1 }).expect(200);
  expect((await f.roles.getProject(f.projectId)).archivedAt).toBeTruthy();
  expect(destroy).not.toHaveBeenCalled();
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
  f.leases.set(seed.ref.paneId, { ...seed, ref: { ...seed.ref, runId: 'rediscovered', sessionId: 'another' } });
  await expect(fresh.adopt(f.projectId, { ...candidate, requestId: 'different' })).rejects.toMatchObject({ status: 409 });
  expect((await f.run(['list-panes', '-t', 'original', '-F', '#{pane_id}'])).trim()).toBe(seed.ref.paneId);
  f.leases.set(seed.ref.paneId, { ...seed, ref: { ...seed.ref, runId: 'rediscovered' } });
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
  const readCarrier=vi.spyOn(f.carrier,'read').mockClear();
  await expect(f.launch.remove(f.projectId,role!.id,{expectedVersion:1,configOnly:true}))
    .rejects.toMatchObject({code:'PROJECT_AGENT_ADOPTION_PENDING'});
  expect(readCarrier).not.toHaveBeenCalled();
  expect(record()).toBe(pending);
  const readonly = f.makeLaunch();
  const recovered = await readonly.read(f.projectId, role!.id);
  expect(recovered).toMatchObject({ status: 'running', run: source.ref, target: { paneId: source.ref.paneId } });
  expect(await readonly.roster([f.projectId])).toHaveLength(1);
  expect(record()).toBe(pending);
  expect(writes).not.toHaveBeenCalled();
  await request(f.app).post('/api/projects/'+f.projectId+'/archive').set('Authorization','Bearer test').send({expectedVersion:1}).expect(200);
  expect((await f.sessions())[0]?.projectOwned).toBeUndefined();
});

it('moves an ordinary terminal directly, retains its process and edits its original window title and description', async () => {
  const f = await fixture();
  const agent = await f.pane(['new-session', '-d', '-s', '开发', '-n', '调试 窗口'], 'agent');
  const [paneId, pid] = (await f.run(['split-window', '-h', '-d', '-t', agent.ref.paneId, '-P', '-F', '#{pane_id}|#{pane_pid}', '/bin/cat', '-u'])).trim().split('|');
  await expect.poll(async () => (await f.run(['display-message', '-p', '-t', paneId!, '#{pane_current_command}'])).trim())
    .toBe('cat');
  const candidates = await f.auth(request(f.app).get(f.base + '/terminal-candidates')).expect(200);
  expect(candidates.body).toEqual([expect.objectContaining({ paneId, windowName: '调试 窗口', paneIndex: 1, currentCommand: 'cat' })]);
  const { sourceToken } = candidates.body[0];
  const adopt = () => f.auth(request(f.app).post(f.base + '/adopt-terminal')).send({ paneId, sourceToken, requestId: 'take' });
  const [one, two] = await Promise.all([adopt().expect(200), adopt().expect(200)]);
  const { terminal } = one.body;
  expect(two.body.terminal.id).toBe(terminal.id);
  expect(terminal).toMatchObject({ name: '调试 窗口', description: '', projectId: f.projectId });
  expect((await f.run(['display-message', '-p', '-t', paneId!, '#{pane_pid}'])).trim()).toBe(pid);
  expect((await f.run(['list-panes', '-t', agent.ref.paneId, '-F', '#{pane_id}'])).trim()).toBe(agent.ref.paneId);
  const title = "发布 O'Brien ; 终端";
  const edit = await f.auth(request(f.app).patch(f.base + '/terminals/' + terminal.id))
    .send({ expectedVersion: 1, name: title, description: '检查输出' }).expect(200);
  expect(edit.body).toMatchObject({ name: title, description: '检查输出', version: 2 });
  expect((await f.run(['display-message', '-t', paneId!, '-p', '#{window_name}'])).trim()).toBe('调试 窗口');
  const saved = (await f.terminals.list(f.projectId))[0]!.terminal;
  expect(saved).toMatchObject({ name: title, description: '检查输出' });
  await f.auth(request(f.app).patch(f.base + '/terminals/' + terminal.id))
    .send({ expectedVersion: 2, description: '仅更新说明' }).expect(200);
  expect((await f.run(['display-message', '-p', '-t', paneId!, '#{pane_pid}|#{window_name}'])).trim()).toBe(pid + '|调试 窗口');
  const short = await f.terminals.rename(f.projectId, terminal.id, { expectedVersion: 3, name: 'Review' });
  expect(short).toMatchObject({ name: 'Review', description: '仅更新说明' });
  expect((await f.run(['display-message', '-p', '-t', paneId!, '#{window_name}'])).trim()).toBe('Review');
  await f.auth(request(f.app).delete(f.base + '/terminals/' + terminal.id)).send({ expectedVersion: 4 }).expect(200);
  expect((await f.run(['list-panes', '-a', '-F', '#{pane_id}'])).trim()).toBe(agent.ref.paneId);
});

it('keeps a terminal reachable after archiving the project and permits re-adopting the same shell', async () => {
  const f = await fixture();
  const source = (await f.run(['new-session', '-d', '-s', 'work', '-n', 'Console', '-P', '-F', '#{pane_id}', '/bin/sh', '-i'])).trim();
  const [choice] = await f.terminals.candidates(f.projectId);
  const first = await f.terminals.adopt(f.projectId, { ...choice, requestId: 'once' });
  expect(first.runtime.target?.paneId).toBe(source);
  expect((await f.sessions())[0]?.projectOwned).toBe(true);
  expect(await f.terminals.candidates(f.projectId)).toEqual([]);
  await f.auth(request(f.app).post(f.base + '/archive')).send({ expectedVersion: 1 }).expect(200);
  expect((await f.sessions())[0]?.projectOwned).toBeUndefined();
  const other = await fixture();
  expect((await commands.listSessions(other.launch.releasedCarriers, f.run))[0]?.projectOwned).toBe(true);
  const next = await f.roles.createProject({ name: 'Next', rootPath: tmpHome('hm-adopt-shell-next-') });
  const [again] = await f.terminals.candidates(next.id);
  const moved = await f.terminals.adopt(next.id, { ...again, requestId: 'again' });
  expect(moved.runtime.target?.paneId).toBe(source);
  expect((await f.run(['list-panes', '-a', '-F', '#{pane_id}'])).trim()).toBe(source);
});

it('rejects a terminal selection when its Agent is recognized during preparation, preserving the source and cleaning the reservation', async () => {
  const f = await fixture();
  const recognized = await f.pane(['new-session', '-d', '-s', 'source'], 'late');
  const { paneId } = recognized.ref;
  f.leases.clear();
  const [choice] = await f.terminals.candidates(f.projectId);
  const adapter = f.terminalCarrier.adoption!;
  const move = adapter.move.bind(adapter);
  vi.spyOn(adapter, 'move').mockImplementationOnce(async (intent, source, check) => {
    let checks = 0;
    await move(intent, source, async () => {
      if (++checks === 2) f.leases.set(paneId, recognized);
      await check();
    });
  });
  await expect(f.terminals.adopt(f.projectId, { ...choice, requestId: 'late' })).rejects.toMatchObject({ status: 409 });
  expect(await f.terminals.list(f.projectId)).toEqual([]);
  expect((await f.run(['list-panes', '-a', '-F', '#{session_name}|#{pane_id}'])).trim()).toBe('source|' + paneId);
  expect(await f.terminals.candidates(f.projectId)).toEqual([]);
  expect((await f.list()).body[0]?.paneId).toBe(paneId);
});

it('reconciles a moved terminal after acknowledgement loss and rejects stale locations or another project claiming the reservation', async () => {
  const f = await fixture();
  const paneId = (await f.run(['new-session', '-d', '-s', 'main', '-n', 'Debug', '-P', '-F', '#{pane_id}', '/bin/cat', '-u'])).trim();
  const otherPane = (await f.run(['new-session', '-d', '-s', 'second', '-n', 'Other', '-P', '-F', '#{pane_id}', '/bin/cat', '-u'])).trim();
  const old = (await f.terminals.candidates(f.projectId)).find(row => row.paneId === paneId)!;
  await f.run(['swap-pane', '-d', '-s', paneId, '-t', otherPane]);
  await expect(f.terminals.adopt(f.projectId, { ...old, requestId: 'stale' })).rejects.toMatchObject({ status: 409 });
  const choice = (await f.terminals.candidates(f.projectId)).find(row => row.paneId === paneId)!;
  const adapter = f.terminalCarrier.adoption!, move = adapter.move.bind(adapter);
  vi.spyOn(adapter, 'move').mockImplementationOnce(async (intent, source, check) => {
    let count = 0;
    await move(intent, source, async () => {
      if (++count === 2) throw new Error('transport lost before moving');
      await check();
    });
  });
  vi.spyOn(adapter, 'discardStaging').mockResolvedValueOnce(false);
  await expect(f.terminals.adopt(f.projectId, { ...choice, requestId: 'pending' })).rejects.toMatchObject({ status: 503 });
  expect((await f.terminals.list(f.projectId))[0]?.runtime.target).toBeUndefined();
  await f.auth(request(f.app).post(f.base + '/archive')).send({ expectedVersion: 1 }).expect(409);
  const next = await f.roles.createProject({ name: 'Next', rootPath: tmpHome('hm-terminal-other-') });
  await expect(f.terminals.adopt(next.id, { ...choice, requestId: 'competing' })).rejects.toMatchObject({ status: 409 });
  vi.spyOn(adapter, 'move').mockImplementationOnce(async (...args) => { await move(...args); throw Error('lost success response'); });
  const moved = await f.terminals.adopt(f.projectId, { ...choice, requestId: 'retry' });
  expect(moved.runtime.target?.paneId).toBe(paneId);
  expect((await f.terminals.list(f.projectId)).map(row => row.terminal.id)).toEqual([moved.terminal.id]);
});

it('prefills names that the project editor accepts and reads terminal descriptions written by earlier versions', async () => {
  expect(adoptedDisplayName('研发 日志', 'Terminal')).toBe('研发 日志');
  expect(adoptedDisplayName('第一行\n第二行', 'Terminal')).toBe('第一行 第二行');
  expect(adoptedDisplayName('x'.repeat(119) + '𠮷', 'Terminal')).toBe('x'.repeat(119));
  expect(adoptedDisplayName('\n', 'Terminal')).toBe('Terminal');
  const f = await fixture();
  const prior = await f.terminals.create(f.projectId, { requestId: 'old-format' });
  f.runtime.requireDatabase().prepare("UPDATE project_terminals SET record_json=json_remove(record_json,'$.terminal.description') WHERE id=?").run(prior.terminal.id);
  const previous = await f.terminals.read(f.projectId, prior.terminal.id);
  expect(previous.terminal.description).toBe('');
  const edited = await f.terminals.rename(f.projectId, prior.terminal.id, { expectedVersion: 1, description: '兼容已有终端' });
  expect(edited).toMatchObject({ description: '兼容已有终端', name: 'Terminal' });
});

it('keeps the original shell in place when authorization is revoked before the final move', async () => {
  const f = await fixture();
  const paneId = (await f.run(['new-session','-d','-s','source','-P','-F','#{pane_id}','/bin/sh','-i'])).trim();
  const [choice] = await f.terminals.candidates(f.projectId);
  const adapter = f.terminalCarrier.adoption!;
  const move = adapter.move.bind(adapter);
  let authorized = true;
  vi.spyOn(adapter,'move').mockImplementationOnce(async(intent,source,check) => {
    let checks = 0;
    await move(intent,source,async () => {
      await check();
      if (++checks === 2) authorized = false;
    });
  });
  await expect(withRequestAuthority(() => { if (!authorized) throw new Error('revoked'); },
    () => f.terminals.adopt(f.projectId,{...choice,requestId:'revoked'}))).rejects.toThrow('revoked');
  const writes = vi.spyOn(f.runtime,'successfulWrite');
  const [pending] = await f.terminals.list(f.projectId);
  expect(pending?.runtime.target).toBeUndefined();
  expect((await f.terminals.read(f.projectId,pending!.terminal.id)).runtime.target).toBeUndefined();
  expect(await f.terminals.roster([f.projectId])).toEqual([]);
  expect(writes).not.toHaveBeenCalled();
  await f.terminals.close(f.projectId,pending!.terminal.id,{expectedVersion:1});
  await expect(f.terminals.adopt(f.projectId,{...choice,requestId:'revoked'})).rejects.toMatchObject({
    status:404,code:'PROJECT_TERMINAL_NOT_FOUND',
  });
  expect(await f.terminals.list(f.projectId)).toEqual([]);
  expect((await f.run(['list-panes','-a','-F','#{session_name}|#{pane_id}'])).trim()).toBe('source|'+paneId);
});
