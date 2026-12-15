import { expect, it } from 'vitest';
import { createOwnedAgentTmux } from '../src/agent-runtime/ownedTmux.js';
import { createStandaloneWorkspaceRuntime } from '../src/cli/workspaceCmd.js';
import { createProjectAgentLaunchService } from '../src/projectTask/agentLaunch.js';
import { createProjectTaskRuntime } from '../src/projectTask/runtime.js';
import { createProjectTerminalRuntime } from '../src/projectTask/terminalRuntime.js';
import { createProjectTerminalTmux } from '../src/projectTask/terminalTmux.js';
import type { AgentRunLease } from '../src/agent-runtime/run.js';
import { createWorkspaceLock } from '../src/workspace/lock.js';
import { createWorkspaceStore } from '../src/workspace/store.js';
import type { CapturedTopology } from '../src/workspace/capture.js';
import { tmpHome } from './tmphome.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function topology(names: readonly string[], cwd: string): CapturedTopology {
  const sessions = names.map((name, i) => ({
    id: uuid(1 + i), runtimeId: `$${1 + i}`, name, activeWindowId: uuid(11 + i),
    windowLinks: [{ windowId: uuid(11 + i), index: 0 }],
  }));
  const windows = names.map((_name, i) => ({
    id: uuid(11 + i), runtimeId: `@${1 + i}`, name: 'work', index: 0, layout: 'layout',
    activePaneId: uuid(21 + i), panes: [{ id: uuid(21 + i), runtimeId: `%${1 + i}`, index: 0, cwd, agent: null }],
  }));
  return {
    sessions, windows, tmuxVersion: '3.7b', status: names.length ? 'ok' : 'empty',
    active: names.length ? { sessionId: uuid(1), windowId: uuid(11), paneId: uuid(21) } : null,
  };
}

async function saveLegacyCheckpoint(home: string, names: readonly string[]) {
  const store = createWorkspaceStore({ home });
  await store.writeLive({ ...topology(names, home), schemaVersion: 1, capturedAt: new Date().toISOString(),
    environment: { id: 'old', bootIdentity: 'old-boot', tmuxServerId: uuid(51) } });
  expect((await store.archiveEnvironment({ endedReason: 'tmux-changed', detectedAt: new Date().toISOString() })).status).toBe('ok');
  return store;
}

it('keeps a same-name legacy session when the project launch was never observed', async () => {
  const home = tmpHome('hm-workspace-unconfirmed-project-');
  const projectDb = await createProjectTaskRuntime({ home });
  try {
    const projects = projectDb.requireStore();
    const project = await projects.createProject({ name: 'Demo', rootPath: home });
    const role = await projects.createProjectAgent(project.id, { name: 'Review', agentId: 'codex' });
    const lock = createWorkspaceLock({ dir: createWorkspaceStore({ home }).paths.lockDir });
    const agent = createProjectAgentLaunchService({
      runtime: projectDb, carrier: createOwnedAgentTmux(async () => ''), lock, currentRun: () => null,
      launchFor: () => ({ apiVersion: 1, prepare: async () => { throw Error('Could not prepare CLI'); } }),
    });
    const prepared = await agent.start(project.id, role.id, { expectedVersion: 1, requestId: 'unconfirmed' });
    expect(prepared.target).toBeUndefined();
    const name = `hm-a-${prepared.operationId}`;
    await saveLegacyCheckpoint(home, [name]);
    const workspace = createStandaloneWorkspaceRuntime({
      home, createTmux: () => ({ async captureTopology() { return topology([], home); } }),
      createCheckpointer: () => ({}),
    });
    const preview = await workspace.getRestorePlan({ checkpointId: 'latest' });
    expect(preview.sessions.map(row => row.sourceName)).toEqual([name]);
  } finally {
    await projectDb.close();
  }
});

it('workspace startup saves ordinary and released terminals while omitting private carrier windows', async () => {
  const home = tmpHome('hm-workspace-project-live-');
  const projectDb = await createProjectTaskRuntime({ home });
  const projects = projectDb.requireStore();
  const active = await projects.createProject({ name: 'Active', rootPath: home });
  const released = await projects.createProject({ name: 'Released', rootPath: tmpHome('hm-released-') });
  await projects.archiveProject(released.id, { expectedVersion: 1 });
  const captured = topology(['hm-t-private', 'hm-a-personal', 'hm-t-released'], home);
  const workspace = createStandaloneWorkspaceRuntime({
    home,
    runTmux: async args => {
      if (args[0] !== 'list-sessions') throw Error(`Unexpected tmux command ${args[0]}`);
      return [
        `$1|hm-t-private||private||op1|${active.id}`,
        '$2|hm-a-personal|||||',
        `$3|hm-t-released||released||op2|${released.id}`,
      ].join('\n');
    },
    createTmux: () => ({ async captureTopology() { return captured; } }),
    observeEnvironment: async () => ({ status: 'present', id: 'current', bootIdentity: 'boot', tmuxServerId: uuid(50) }),
  });
  try {
    await workspace.start();
    const live = await createWorkspaceStore({ home }).readLive();
    expect(live).toMatchObject({ status: 'ok', value: {
      sessions: [{ name: 'hm-a-personal' }, { name: 'hm-t-released' }],
      windows: [{ id: uuid(12) }, { id: uuid(13) }],
      active: { sessionId: uuid(2), windowId: uuid(12), paneId: uuid(22) },
    } });
  } finally {
    await workspace.stop();
    await projectDb.close();
  }
});

it('leaves the last snapshot alone when the ownership scan loses tmux mid-capture', async () => {
  const home = tmpHome('hm-workspace-carrier-scan-');
  const store = createWorkspaceStore({ home });
  const environment = { id: 'current', bootIdentity: 'boot', tmuxServerId: uuid(50) };
  await store.writeLive({ ...topology(['previous'], home), schemaVersion: 1, capturedAt: new Date().toISOString(), environment });
  const workspace = createStandaloneWorkspaceRuntime({
    home,
    runTmux: async () => { throw Error('no server running'); },
    createTmux: () => ({
      async captureTopology() { return topology(['uncertain'], home); },
    }),
    observeEnvironment: async () => ({ status: 'present', ...environment }),
  });
  try {
    await workspace.start();
    expect(await store.readLive()).toMatchObject({ status: 'ok', value: { sessions: [{ name: 'previous' }] } });
  } finally {
    await workspace.stop();
  }
});

it.each([
  { order: 'workspace first', hasOrdinarySessions: true },
  { order: 'project first', hasOrdinarySessions: true },
  { order: 'project first', hasOrdinarySessions: false },
])(
  'keeps project carriers out of pre-upgrade checkpoints ($order, ordinary: $hasOrdinarySessions)', async ({ order, hasOrdinarySessions }) => {
    const home = tmpHome('hm-project-workspace-');
    const projectDb = await createProjectTaskRuntime({ home });
    try {
      const store = createWorkspaceStore({ home });
      const lock = createWorkspaceLock({ dir: store.paths.lockDir });
      let epoch = '12|100';
      let serial = 0;
      let lease: AgentRunLease | null = {
        ref: { agentId: 'codex', paneId: '%1', runId: 'first-run', sessionId: 'saved-native-session' },
        process: { pid: 110, startedAt: 1000, tty: 'tty1' }, signal: new AbortController().signal,
      };
      const tmuxRows = new Map<string, { id: number; owner: string; role: string; terminal: string; operation: string }>();
      const run = async (args: string[]) => {
        if (args[0] === 'list-panes') {
          const isRole = args.at(-1)!.includes('HANDMUX_PROJECT_ROLE');
          return [...tmuxRows].map(([name, row]) => [
            epoch, `$${row.id}`, name, `@${row.id}`, `%${row.id}`, '0', String(row.id * 100), '1', '1', '0',
            row.owner, isRole ? row.role : row.terminal, row.operation,
          ].join('|')).join('\n');
        }
        if (args[0] !== 'new-session') throw Error(`Unexpected tmux command ${args[0]}`);
        const env = (key: string) => args.find(value => value.startsWith(key + '='))?.slice(key.length + 1) ?? '';
        tmuxRows.set(args[args.indexOf('-s') + 1]!, {
          id: ++serial, owner: env('HANDMUX_PROJECT_OWNER'), role: env('HANDMUX_PROJECT_ROLE'),
          terminal: env('HANDMUX_PROJECT_TERMINAL'), operation: env('HANDMUX_PROJECT_OPERATION'),
        });
        return '';
      };
      const project = await projectDb.requireStore().createProject({ name: 'Demo', rootPath: home });
      const role = await projectDb.requireStore().createProjectAgent(project.id, { name: 'Review', agentId: 'codex' });
      const prepare = async () => ({ executable: '/bin/cat', args: [] });
      const agent = createProjectAgentLaunchService({
        runtime: projectDb, carrier: createOwnedAgentTmux(run), lock, currentRun: paneId => paneId === lease?.ref.paneId ? lease : null,
        launchFor: () => ({ apiVersion: 1, prepare, prepareResume: prepare }),
      });
      const terminals = createProjectTerminalRuntime({
        runtime: projectDb, carrier: createProjectTerminalTmux(run), lock, resolveCwd: async cwd => ({ real: cwd }),
      });
      const first = await agent.start(project.id, role.id, { expectedVersion: 1, requestId: 'first' });
      expect(first.status).toBe('running');
      const terminal = await terminals.create(project.id, { name: 'debug', requestId: 'terminal' });
      const ordinaryNames: string[] = [];
      if (hasOrdinarySessions) {
        const released = await projectDb.requireStore().createProject({ name: 'Released', rootPath: tmpHome('hm-released-') });
        const shell = await terminals.create(released.id, { name: 'shell', requestId: 'released' });
        await agent.archiveProject(released.id, { expectedVersion: 1 });
        ordinaryNames.push(shell.runtime.target!.sessionName, 'hm-a-personal');
      }
      const priorStore = await saveLegacyCheckpoint(home, [first.target!.sessionName, terminal.runtime.target!.sessionName, ...ordinaryNames]);
      tmuxRows.clear(); epoch = '30|200'; lease = null;

      async function startProjectAgent() {
        expect(await agent.read(project.id, role.id)).toMatchObject({ canStart: true, canResume: true });
        const next = await agent.start(project.id, role.id, {
          expectedVersion: 1, requestId: 'next', mode: 'resume', expectedOperationId: first.operationId,
        });
        expect(next.status).toBe('starting');
        expect(next.target?.sessionName).not.toBe(first.target?.sessionName);
      }
      if (order === 'project first') await startProjectAgent();

      let temporary = '';
      const workspace = createStandaloneWorkspaceRuntime({
        home, createTmux: () => ({
          captureTopology: async () => topology([], home),
          async createTemporarySession() { temporary = `$${++serial}`; return { sessionId: temporary, windowId: `@${serial}`, paneId: `%${serial}` }; },
          async renameCreatedSession(id: string, name: string) {
            expect(id).toBe(temporary);
            tmuxRows.set(name, {id: serial, owner: '', role: '', terminal: '', operation: ''});
          },
          async applyLayout() {}, async selectPane() {}, async selectWindow() {},
        }),
        createCheckpointer: () => ({ stop() {}, requestReconcile() {}, confirmEmpty() {}, async reconcile() { return { status: 'unchanged' }; } }),
      });
      const [archive] = await workspace.listCheckpoints();
      expect(archive?.status === 'ok' && archive.value.sessions.map(row => row.name)).toEqual(ordinaryNames);
      expect(await workspace.getProtectionStatus()).toMatchObject({
        recovery: { pendingCount: ordinaryNames.length, promptEligible: hasOrdinarySessions },
      });
      const preview = await workspace.getRestorePlan({ checkpointId: 'latest' });
      expect(preview.sessions.map(row => row.sourceName)).toEqual(ordinaryNames);
      expect(preview).toMatchObject({ pendingCount: ordinaryNames.length, promptEligible: hasOrdinarySessions });
      expect(await workspace.restoreNow({ checkpointId: 'latest' })).toMatchObject({ status: 'succeeded', restored: ordinaryNames.length });
      const after = await workspace.getRestorePlan({ checkpointId: 'latest' });
      expect(after).toMatchObject({ pendingCount: 0, promptEligible: false });
      expect(await priorStore.readLatestCheckpoint()).toMatchObject({ status: 'ok', value: {
        sessions: [{ name: first.target!.sessionName }, { name: terminal.runtime.target!.sessionName }, ...ordinaryNames.map(name => ({ name }))],
      } });
      for (const name of ordinaryNames) expect(tmuxRows.has(name)).toBe(true);
      expect(tmuxRows.has(first.target!.sessionName)).toBe(false);
      expect(tmuxRows.has(terminal.runtime.target!.sessionName)).toBe(false);
      expect((await terminals.read(project.id, terminal.terminal.id)).runtime.status).toBe('exited');
      if (order === 'workspace first') await startProjectAgent();
    } finally {
      await projectDb.close();
    }
  },
);
