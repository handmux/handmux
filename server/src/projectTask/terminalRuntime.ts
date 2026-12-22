import { historySelection, withHistoryCommand, type HistoryService } from '../agent-runtime/agentHistory.js';
import type { ProjectCarrierRead } from '../agent-runtime/ownedProjectTmux.js';
import { randomUUID } from 'node:crypto';
import { AgentLaunchNotCreatedError } from '../agent-runtime/cliLaunch.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { PublicApiError } from '../apiErrors.js';
import { createTerminalAdoption } from './terminalAdoption.js';
import type { PaneAdoption } from '../agent-runtime/adoptPane.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { isValidSessionName, isValidStartupCmd } from '../tmux/commands.js';
import { createProjectTerminalStore, isValidTerminalName, type ProjectTerminal, type ProjectTerminalIntent } from './terminals.js';
import type { ProjectTaskRuntime } from './runtime.js';
import type { CarrierObservation } from './agentLaunch.js';
import { liveResourceStatus, type ProjectResourceStatus, type ReadResourceInbox } from './resourceStatus.js';
import { ProjectTaskError, requireExpectedVersion, requireTrimmedString } from './schema.js';
export interface ProjectTerminalSnapshot {
    terminal: ProjectTerminal;
    runtime: {
        status: 'creating' | 'running' | 'dead' | 'unavailable' | 'exited';
        operationId: string;
        target?: NonNullable<Extract<CarrierObservation, {
            kind: 'owned';
        }>['target']>;
        commandUnconfirmed?: boolean;
        error?: 'identity-mismatch' | 'terminal-unknown';
    };
}
export type ProjectTerminalObservation = CarrierObservation & {
    foregroundStatus?: 'idle' | 'running';
};

export interface ProjectTerminalCarrier {
    adoption?: PaneAdoption<ProjectTerminalIntent>;
    read(intent: ProjectTerminalIntent): Promise<CarrierObservation>;
    readMany(intents: ProjectTerminalIntent[], options?: ProjectCarrierRead): Promise<ProjectTerminalObservation[]>;
    create(intent: ProjectTerminalIntent, beforeCreate: () => Promise<void>): Promise<CarrierObservation>;
    destroy(intent: ProjectTerminalIntent, beforeDestroy: () => Promise<void>): Promise<CarrierObservation>;
    rename(intent: ProjectTerminalIntent, name: string, beforeWrite: () => Promise<void>): Promise<void>;
    command(intent: ProjectTerminalIntent, cmd: string, beforeWrite: () => Promise<void>): Promise<void>;
}
export function createProjectTerminalRuntime(options: {
    history?: HistoryService;
    runtime: ProjectTaskRuntime;
    currentRun?: (paneId: string) => AgentRunLease | null;
    carrier: ProjectTerminalCarrier;
    lock: {
        withLock<T>(owner: {
            operationId: string;
        }, fn: () => Promise<T>): Promise<T>;
    };
    resolveCwd: (cwd: string) => Promise<{
        real: string;
    } | {
        error: string;
        status: number;
    }>;
}) {
    const creating = new Set<string>();
    const store = () => createProjectTerminalStore(options.runtime.requireDatabase(), () => options.runtime.successfulWrite());
    async function active(projectId: string) { const project = await options.runtime.requireStore().getProject(projectId); if (project.archivedAt)
        throw new PublicApiError(404, 'PROJECT_NOT_FOUND', 'Project is archived'); return project; }
    function requireIntent(projectId: string, id: string) { const intent = store().get(projectId, id); if (!intent)
        throw new PublicApiError(404, 'PROJECT_TERMINAL_NOT_FOUND', 'Terminal no longer exists in this project'); return intent; }
    function snapshot(intent: ProjectTerminalIntent, observed: CarrierObservation): ProjectTerminalSnapshot {
        const commandUnconfirmed = intent.cmd && (intent.cmdPhase === 'dispatched'
            || (intent.cmdPhase === 'prepared' && !intent.closedAt && observed.kind === 'owned' && !observed.dead));
        const base = { terminal: { ...intent.terminal }, runtime: { operationId: intent.operationId, ...(commandUnconfirmed ? { commandUnconfirmed: true } : {}) } };
        if (intent.closedAt)
            return { ...base, runtime: { ...base.runtime, status: 'exited' } };
        if (observed.kind === 'owned')
            return { ...base, runtime: { ...base.runtime, status: observed.dead ? 'dead' : 'running', target: observed.target } };
        if (creating.has(intent.operationId))
            return { ...base, runtime: { ...base.runtime, status: 'creating' } };
        if (observed.kind === 'missing' && intent.target)
            return { ...base, runtime: { ...base.runtime, status: 'exited' } };
        return { ...base, runtime: { ...base.runtime, status: 'unavailable', error: observed.kind === 'mismatch' ? 'identity-mismatch' : 'terminal-unknown' } };
    }
    async function readSelection(projectId: string, id: string, fresh = false) {
        const project = await active(projectId);
        const intent = requireIntent(projectId, id);
        const observed = !fresh
            ? (await options.carrier.readMany([intent]))[0] ?? { kind: 'unknown' as const }
            : await options.carrier.read(intent);
        return {project, ...snapshot(intent, observed)};
    }
    async function finishCreation(intent: ProjectTerminalIntent, observed: CarrierObservation, source: 'created' | 'recovered', onDispatch?: () => void): Promise<ProjectTerminalSnapshot> {
        const projectId = intent.terminal.projectId;
        assertRequestAuthority();
        await active(projectId);
        assertRequestAuthority();
        if (intent.closedAt || observed.kind !== 'owned')
            return snapshot(intent, observed);

        intent.target = observed.target;
        intent.phase = 'observed';
        store().put(intent);
        // A recovered shell can already contain a draft, even with no foreground job.
        if (source === 'recovered' || observed.dead || !intent.cmd || intent.cmdPhase !== 'prepared')
            return snapshot(intent, observed);

        // Persist before any pane write so an uncertain dispatch is never replayed.
        intent.cmdPhase = 'dispatched';
        store().put(intent);
        try {
            onDispatch?.();
            await options.carrier.command(intent, intent.cmd, async () => {
                const fresh = await options.carrier.read(intent);
                await active(projectId);
                assertRequestAuthority();
                if (fresh.kind !== 'owned' || fresh.dead)
                    throw new PublicApiError(409, 'PROJECT_TERMINAL_IDENTITY_MISMATCH', 'Terminal identity changed; refresh its status');
            });
            intent.cmdPhase = 'complete';
            store().put(intent);
        }
        catch (error) {
            assertRequestAuthority();
            if (error instanceof PublicApiError && error.code === 'PROJECT_NOT_FOUND')
                throw error;
        }
        return snapshot(intent, await options.carrier.read(intent));
    }
    function assertGone(intent: ProjectTerminalIntent, observation: CarrierObservation) {
        if (observation.kind !== 'missing' || !intent.target)
            throw new PublicApiError(409, 'PROJECT_TERMINAL_STOP_UNCONFIRMED', 'Terminal stop could not be confirmed; refresh its status before closing');
    }
    async function prepareStop(intent: ProjectTerminalIntent, check: () => Promise<void>, scope: 'project' | 'terminal'): Promise<() => Promise<void>> {
        const observation = await options.carrier.read(intent);
        assertRequestAuthority();
        if (observation.kind !== 'owned') {
            // A dispatched create can outlive its caller. Missing alone cannot prove that it stopped.
            if (scope === 'project' && observation.kind === 'missing' && !intent.target && !intent.adoption && intent.phase === 'dispatched')
                throw new PublicApiError(409, 'PROJECT_TERMINAL_CREATE_UNCONFIRMED', 'A terminal creation was never confirmed and its session is missing. Retry deletion or archive without closing sessions.');
            if (intent.adoption && !intent.target && await options.carrier.adoption?.discardStaging(intent))
                return async () => {};
            assertGone(intent, observation);
            return async () => {};
        }
        intent.target = observation.target;
        intent.phase = 'observed';
        store().put(intent);
        return async () => {
            const result = await options.carrier.destroy(intent, check);
            assertRequestAuthority();
            assertGone(intent, result);
        };
    }
    return {
        ...createTerminalAdoption(options, active, snapshot),
        readSelection,
        async read(projectId: string, id: string, fresh = false) {
            const { terminal, runtime } = await readSelection(projectId, id, fresh);
            return { terminal, runtime };
        },
        async notificationLocation(paneId: string, sessionName: string) {
            const intent = store().all().find(row => row.sessionName === sessionName);
            if (!intent)
                return undefined;
            try {
                const project = await options.runtime.requireStore().getProject(intent.terminal.projectId);
                if (project.archivedAt) return undefined;
                const state = snapshot(intent, await options.carrier.read(intent));
                if (state.runtime.status !== 'running' || state.runtime.target?.paneId !== paneId)
                    return null;
                return { projectId: project.id, terminalId: intent.terminal.id, projectName: project.name, terminalName: intent.terminal.name };
            }
            catch {
                return null;
            }
        },
        async roster(projectIds: readonly string[]) {
            const result: Array<{
                paneId: string;
                sessionName: string;
                projectTerminal: {
                    projectId: string;
                    terminalId: string;
                    projectName: string;
                    terminalName: string;
                };
            }> = [];
            const projects = await options.runtime.requireStore().listProjects({ archived: false });
            const entries = projects.filter(project => projectIds.includes(project.id))
                .flatMap(project => store().list(project.id).map(intent => ({ project, intent })));
            if (!entries.length) return result;
            const observations = await options.carrier.readMany(entries.map(entry => entry.intent));
            for (const [index, { project, intent }] of entries.entries()) {
                const observed = observations[index];
                if (observed?.kind !== 'owned' || observed.dead) continue;
                result.push({ paneId: observed.target.paneId, sessionName: observed.target.sessionName, projectTerminal: { projectId: project.id, terminalId: intent.terminal.id, projectName: project.name, terminalName: intent.terminal.name } });
            }
            return result;
        },
        async rename(projectId: string, id: string, input: Record<string, unknown>): Promise<ProjectTerminal> {
            const expected = requireExpectedVersion(input.expectedVersion);
            const name = input.name === undefined ? undefined : requireTrimmedString(input.name, 'name', 120, 'PROJECT_VALIDATION');
            if ((name !== undefined && !isValidTerminalName(name)) || (input.description !== undefined && typeof input.description !== 'string'))
                throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Use a single-line name and text description');
            const description = input.description as string | undefined;
            if (name === undefined && description === undefined)
                throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Provide a terminal name or description');
            return options.lock.withLock({ operationId: `project-terminal-${id}` }, async () => {
                const check = async () => { await active(projectId); assertRequestAuthority(); const current = requireIntent(projectId, id); if (current.closedAt)
                    throw new PublicApiError(404, 'PROJECT_TERMINAL_NOT_FOUND', 'Terminal was closed'); if (current.terminal.version !== expected)
                    throw new PublicApiError(409, 'VERSION_CONFLICT', 'Terminal changed; refresh before renaming'); };
                await check();
                const intent = requireIntent(projectId, id);
                // Project labels can be any readable single line. Keep the physical-window rename for existing short tmux names.
                if (name && name !== intent.terminal.name && isValidSessionName(name)) {
                    const observed = await options.carrier.read(intent);
                    if (observed.kind === 'owned') {
                        intent.target = observed.target;
                        store().put(intent);
                        try { await options.carrier.rename(intent, name, check); }
                        catch (error) {
                            assertRequestAuthority();
                            if (error instanceof PublicApiError || error instanceof ProjectTaskError) throw error;
                            throw new PublicApiError(409, 'PROJECT_TERMINAL_UPDATE_UNCONFIRMED', 'Terminal rename could not be confirmed; refresh its status and retry');
                        }
                    } else if (observed.kind !== 'missing' || !intent.target) {
                        throw new PublicApiError(409, 'PROJECT_TERMINAL_IDENTITY_MISMATCH', 'Terminal identity could not be confirmed; refresh its status');
                    }
                }
                await check();
                const pinned = requireIntent(projectId, id);
                pinned.terminal = {
                    ...pinned.terminal, name: name ?? pinned.terminal.name, description: description ?? pinned.terminal.description,
                    version: expected + 1, updatedAt: new Date().toISOString(),
                };
                store().put(pinned);
                return { ...pinned.terminal };
            });
        },
        // The archive operation holds the workspace lock. Mark terminal receipts closed
        // together with the project in the final transaction, never during preflight.
        async prepareProjectStops(projectId: string, check: () => Promise<void>) {
            const stops = [];
            for (const intent of store().list(projectId)) {
                const { id, version } = intent.terminal;
                stops.push(await prepareStop(intent, async () => {
                    await check();
                    const current = requireIntent(projectId, id);
                    if (current.closedAt || current.terminal.version !== version || current.operationId !== intent.operationId)
                        throw new PublicApiError(409, 'VERSION_CONFLICT', 'Terminal changed; refresh before closing');
                }, 'project'));
            }
            return stops;
        },
        async close(projectId: string, id: string, input: Record<string, unknown>): Promise<void> {
            const expected = requireExpectedVersion(input.expectedVersion);
            return options.lock.withLock({ operationId: `project-terminal-${id}` }, async () => {
                const check = async () => { await active(projectId); assertRequestAuthority(); if (requireIntent(projectId, id).terminal.version !== expected)
                    throw new PublicApiError(409, 'VERSION_CONFLICT', 'Terminal changed; refresh before closing'); };
                await check();
                const intent = requireIntent(projectId, id);
                if (intent.closedAt)
                    return;
                const stop = await prepareStop(intent, check, 'terminal');
                await stop();
                await check();
                intent.closedAt = new Date().toISOString();
                store().put(intent);
            });
        },
        async list(projectId: string, fresh = false) {
            await active(projectId);
            const intents = store().list(projectId);
            const observed = await options.carrier.readMany(intents, { fresh });
            return intents.map((intent, i) => snapshot(intent, observed[i] ?? { kind: 'unknown' }));
        },
        async resourceStatuses(projectId: string, readInbox?: ReadResourceInbox, fresh = false): Promise<Record<string, ProjectResourceStatus>> {
            await active(projectId);
            const intents = store().list(projectId);
            const observations = await options.carrier.readMany(intents, { resourceStatus: true, fresh });
            return Object.fromEntries(intents.map((intent, index): [string, ProjectResourceStatus] => {
                const observed = observations[index];
                const id = intent.terminal.id;
                if (observed?.kind === 'missing' && intent.target) return [id, { status: 'stopped' }];
                if (observed?.kind !== 'owned') return [id, {}];
                if (observed.dead) return [id, { status: 'stopped', ...(observed.activityAt ? { activityAt: observed.activityAt } : {}) }];
                const run = options.currentRun?.(observed.target.paneId);
                const record = run && !run.signal.aborted && observed.paneTty && run.process?.tty === observed.paneTty
                    && run.ref.paneId === observed.target.paneId ? readInbox?.(run.ref) : undefined;
                return [id, liveResourceStatus(observed.foregroundStatus, observed.activityAt, record)];
            }));
        },
        async create(projectId: string, input: Record<string, unknown>): Promise<ProjectTerminalSnapshot> {
            const requestId = requireTrimmedString(input.requestId, 'requestId', 128, 'PROJECT_VALIDATION');
            return options.lock.withLock({ operationId: `project-terminal-${requestId}` }, async () => {
                assertRequestAuthority();
                const project = await active(projectId);
                assertRequestAuthority();
                const previous = store().byRequest(projectId, requestId);
                const name = typeof input.name === 'string' ? input.name.trim() : '';
                if (input.name !== undefined && typeof input.name !== 'string' || name && !isValidSessionName(name))
                    throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Use letters, numbers or hyphens for the terminal name');
                const cmd = typeof input.cmd === 'string' ? input.cmd.trim() : '';
                if (input.cmd !== undefined && typeof input.cmd !== 'string' || cmd && !isValidStartupCmd(cmd))
                    throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Startup command must be a single line');
                if (input.cwd !== undefined && typeof input.cwd !== 'string')
                    throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'Directory must be a path');
                const history = input.history === undefined ? undefined : historySelection(input.history);
                const frozen = { name, cwd: typeof input.cwd === 'string' ? input.cwd : null, cmd, ...(history ? {history} : {}) };
                if (previous) {
                    if (previous.adoption) throw new PublicApiError(409, 'VERSION_CONFLICT', 'This request was used to move an existing terminal');
                    if (previous.input && JSON.stringify(previous.input) !== JSON.stringify(frozen))
                        throw new PublicApiError(409, 'VERSION_CONFLICT', 'Terminal creation request changed; start a new request');
                    return finishCreation(previous, await options.carrier.read(previous), 'recovered');
                }
                const cwd = await options.resolveCwd(input.cwd === undefined ? project.rootPath : input.cwd as string);
                if ('error' in cwd)
                    throw new PublicApiError(cwd.status, 'PROJECT_TERMINAL_VALIDATION', cwd.error);
                return withHistoryCommand(options.history, history, cwd.real, cmd, 'tmux', async (command, onDispatch) => {
                    const id = randomUUID(), operationId = randomUUID(), now = new Date().toISOString();
                    const intent: ProjectTerminalIntent = { terminal: { id, projectId, name: name || 'Terminal', description: '', cwd: cwd.real, version: 1, createdAt: now, updatedAt: now }, requestId, ownerToken: randomUUID(), operationId, sessionName: `hm-t-${operationId}`, cwd: cwd.real, cmd: command, input: frozen, phase: 'prepared', cmdPhase: 'prepared' };
                    await active(projectId);
                    assertRequestAuthority();
                    store().put(intent);
                    intent.phase = 'dispatched';
                    store().put(intent);
                    creating.add(intent.operationId);
                    let observed: CarrierObservation;
                    try {
                        observed = await options.carrier.create(intent, async () => { await active(projectId); assertRequestAuthority(); });
                    }
                    catch (error) {
                        assertRequestAuthority();
                        if (error instanceof AgentLaunchNotCreatedError) {
                            store().discardReservation(intent);
                            throw new PublicApiError(400, 'PROJECT_TERMINAL_VALIDATION', 'The terminal directory is unavailable. Choose or restore the directory and retry.');
                        }
                        if (error instanceof PublicApiError || error instanceof ProjectTaskError)
                            throw error;
                        observed = { kind: 'unknown' };
                    }
                    finally {
                        creating.delete(intent.operationId);
                    }
                    return finishCreation(intent, observed, 'created', onDispatch);
                });
            });
        },
    };
}
export type ProjectTerminalRuntime = ReturnType<typeof createProjectTerminalRuntime>;
