import type { TmuxPaneSnapshot } from '../tmux/paneSnapshot.js';
import { stat } from 'node:fs/promises';
import { assertRequestAuthority } from '../requestAuthority.js';
import { AgentLaunchNotCreatedError } from './cliLaunch.js';
import { isTmuxServerAbsent, tmuxFormat, tmuxLiteral, parseTmuxRows } from '../tmux/format.js';
import type { CarrierObservation } from '../projectTask/agentLaunch.js';
import type { OwnedAgentTarget } from '../projectTask/agentLaunchStore.js';
export interface ProjectCarrierRead { resourceStatus?: boolean; fresh?: boolean }
export interface OwnedProjectIntent {
    identityId: string;
    projectId?: string;
    ownerToken: string;
    operationId: string;
    sessionName: string;
    cwd: string;
    phase: 'prepared' | 'dispatched' | 'observed';
    target?: OwnedAgentTarget;
}
const safe = (value: string) => /^[a-zA-Z0-9-]+$/.test(value);
const positiveInteger = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const validEpoch = (value: string) => value.split(':').length === 2 && value.split(':').every(positiveInteger);
const validId = (value: string, prefix: string) => value.startsWith(prefix) && /^\d+$/.test(value.slice(1)) && Number.isSafeInteger(Number(value.slice(1)));
type TmuxObservation = CarrierObservation & { deadWithoutPid?: true };
function validTarget(target: OwnedAgentTarget, sessionName: string): boolean {
    return validEpoch(target.epoch) && target.sessionName === sessionName
        && validId(target.sessionId, '$') && validId(target.windowId, '@') && validId(target.paneId, '%')
        && Number.isSafeInteger(target.runnerPid) && (target.runnerPid ?? 0) > 0;
}
/** Shared carrier facts, independent of Agent lifecycle or the process running in a shell. */
export function createOwnedProjectTmux(run: (args: string[]) => Promise<string>, identityKey: 'HANDMUX_PROJECT_ROLE' | 'HANDMUX_PROJECT_TERMINAL', prefix: 'hm-a-' | 'hm-t-', snapshot?: TmuxPaneSnapshot) {
    async function readMany(intents: readonly OwnedProjectIntent[], { resourceStatus: includeActivity, fresh }: ProjectCarrierRead = {}): Promise<{ generation?: object; observations: TmuxObservation[] }> {
        if (!intents.length) return { observations: [] };
        try {
            const fields = ['pid', 'start_time', 'session_id', 'session_name', 'window_id', 'pane_id', 'pane_dead', 'pane_pid', 'session_windows', 'window_panes', 'window_linked', 'HANDMUX_PROJECT_OWNER', identityKey, 'HANDMUX_PROJECT_OPERATION'];
            if (includeActivity) fields.push('window_activity', 'pane_tty');
            const projection = !fresh && snapshot ? await snapshot.project(fields) : undefined;
            const rows = projection?.rows ?? parseTmuxRows(await run(['list-panes', '-a', '-F', tmuxFormat(fields)]), fields.length, 'owned carrier');
            const observations = intents.map((intent): TmuxObservation => {
                const matches = rows.filter(row => row[3] === intent.sessionName);
                if (!matches.length) {
                    if (intent.target && rows.length) {
                        const target = intent.target;
                        if (!validTarget(target, intent.sessionName))
                            return { kind: 'unknown' };
                        const epoch = `${rows[0]![0]}:${rows[0]![1]}`;
                        if (!validEpoch(epoch) || rows.some(row => `${row[0]}:${row[1]}` !== epoch))
                            return { kind: 'unknown' };
                        // IDs may be reused in a new server. Its complete observation proves the
                        // old carrier is gone; it never grants access to any target in that server.
                        if (epoch !== intent.target.epoch)
                            return { kind: 'missing', reason: 'epoch-changed' };
                    }
                    if (intent.target && rows.some(row => row[2] === intent.target!.sessionId || row[5] === intent.target!.paneId || row[7] === String(intent.target!.runnerPid)))
                        return { kind: 'mismatch' };
                    return { kind: 'missing' };
                }
                if (matches.length !== 1)
                    return { kind: 'mismatch' };
                const [serverPid, start, sessionId, sessionName, windowId, paneId, dead, pid, windows, panes, linked, owner, identity, operation, activity, paneTty] = matches[0]!;
                // tmux 3.8 clears pane_pid after exit. Keep the previously verified target only
                // for this exact retained pane. An empty PID can never establish a new target.
                const deadWithoutPid = dead === '1' && pid === '';
                if (deadWithoutPid && (!intent.target || !validTarget(intent.target, intent.sessionName)))
                    return { kind: 'unknown' };
                if (!/^\d+$/.test(serverPid!) || !/^\d+$/.test(start!) || !/^\$\d+$/.test(sessionId!) || !/^@\d+$/.test(windowId!) || !/^%\d+$/.test(paneId!) || (!deadWithoutPid && !positiveInteger(pid!)))
                    return { kind: 'unknown' };
                if (windows !== '1' || panes !== '1' || linked !== '0' || owner !== intent.ownerToken || identity !== intent.identityId || operation !== intent.operationId)
                    return { kind: 'mismatch' };
                const target = { epoch: `${serverPid}:${start}`, sessionId: sessionId!, sessionName: sessionName!, windowId: windowId!, paneId: paneId!, runnerPid: deadWithoutPid ? intent.target!.runnerPid! : Number(pid) };
                if (intent.target && (['epoch', 'sessionId', 'sessionName', 'windowId', 'paneId', 'runnerPid'] as const).some(key => intent.target![key] !== target[key]))
                    return { kind: 'mismatch' };
                const activityAt = activity && positiveInteger(activity) ? Number(activity) * 1000 : 0;
                return { kind: 'owned', target, dead: dead === '1',
                    ...(deadWithoutPid ? { deadWithoutPid: true as const } : {}),
                    ...(Number.isSafeInteger(activityAt) && activityAt ? { activityAt } : {}), ...(paneTty ? { paneTty } : {}) };
            });
            return projection ? { observations, generation: projection.generation } : { observations };
        }
        catch (error) {
            // As with an empty list, callers still need a verified target to resolve a dispatched create.
            const stderr = error instanceof Error && 'stderr' in error ? error.stderr : undefined;
            const missing = error instanceof Error && isTmuxServerAbsent(String(stderr || error.message));
            return { observations: intents.map(() => ({ kind: missing ? 'missing' : 'unknown' })) };
        }
    }
    const read = async (intent: OwnedProjectIntent, includeActivity = false): Promise<TmuxObservation> => (await readMany([intent], { resourceStatus: includeActivity, fresh: true })).observations[0] ?? { kind: 'unknown' };
    function guard(intent: OwnedProjectIntent, target: OwnedAgentTarget, deadWithoutPid = false): string {
        if (!safe(intent.ownerToken) || !safe(intent.identityId) || !safe(intent.operationId) || !intent.sessionName.startsWith(prefix) || !/^[\p{L}\p{N}-]+$/u.test(intent.sessionName) || !target.runnerPid)
            throw Error('Owned carrier identity unavailable');
        const facts: Array<[
            string,
            string
        ]> = [['pid', target.epoch.split(':')[0]!], ['start_time', target.epoch.split(':')[1]!], ['session_id', target.sessionId], ['session_name', intent.sessionName], ['window_id', target.windowId], ['pane_id', target.paneId], ['session_windows', '1'], ['window_panes', '1'], ['window_linked', '0'], ['HANDMUX_PROJECT_OWNER', intent.ownerToken], [identityKey, intent.identityId], ['HANDMUX_PROJECT_OPERATION', intent.operationId]];
        if (deadWithoutPid) facts.push(['pane_dead', '1'], ['pane_pid', '']);
        else facts.push(['pane_pid', String(target.runnerPid)]);
        return facts.map(([key, value]) => `#{==:#{${key}},${value}}`).reduce((left, right) => `#{&&:${left},${right}}`);
    }
    async function exact(intent: OwnedProjectIntent, beforeWrite: () => Promise<void>, allowDead = false) {
        await beforeWrite();
        assertRequestAuthority();
        const observation = await read(intent);
        assertRequestAuthority();
        if (observation.kind !== 'owned' || (!allowDead && observation.dead))
            throw Error('Owned carrier identity changed');
        return observation;
    }
    const projectKey = identityKey==='HANDMUX_PROJECT_ROLE' ? 'HANDMUX_AGENT_PROJECT' : 'HANDMUX_TERMINAL_PROJECT';
    return { read, readMany, guard, identityKey, projectKey,
        async create(intent: OwnedProjectIntent, beforeCreate?: () => Promise<void>, launch?: {
            executable: string;
            args: string[];
        }, name?: string) {
            assertRequestAuthority();
            try {
                if (!(await stat(intent.cwd)).isDirectory())
                    throw Error('not directory');
            }
            catch {
                throw new AgentLaunchNotCreatedError('Project directory is unavailable');
            }
            await beforeCreate?.();
            assertRequestAuthority();
            const args = ['new-session', '-d', '-s', intent.sessionName, '-c', tmuxLiteral(intent.cwd), '-e', `HANDMUX_PROJECT_OWNER=${intent.ownerToken}`, '-e', `${identityKey}=${intent.identityId}`, '-e', `HANDMUX_PROJECT_OPERATION=${intent.operationId}`];
            if (intent.projectId) args.push('-e', projectKey+'='+intent.projectId);
            if (name)
                args.push('-n', name);
            if (launch)
                args.push(launch.executable, ...launch.args);
            await run(args);
            return read(intent);
        },
        async destroy(intent: OwnedProjectIntent, beforeDestroy: () => Promise<void>, liveOnly=false): Promise<CarrierObservation> {
            const observation = await read(intent);
            assertRequestAuthority();
            if (observation.kind !== 'owned' || (liveOnly && observation.dead))
                return observation;
            const identity = guard(intent, observation.target, observation.deadWithoutPid);
            const condition = liveOnly ? `#{&&:${identity},#{==:#{pane_dead},0}}` : identity;
            await beforeDestroy();
            assertRequestAuthority();
            try {
                await run(['if-shell', '-F', '-t', observation.target.paneId, condition, `kill-session -t ${observation.target.sessionId}`, 'display-message -p handmux-owned-identity-mismatch']);
            }
            catch {
                return { kind: 'unknown' };
            }
            assertRequestAuthority();
            return read({ ...intent, target: observation.target });
        },
        async rename(intent: OwnedProjectIntent, name: string, beforeWrite: () => Promise<void>) {
            const observation = await exact(intent, beforeWrite, true);
            if (!/^[A-Za-z0-9-]{1,16}$/.test(name)) throw Error('Invalid window name');
            const result = await run(['if-shell', '-F', '-t', observation.target.paneId, guard(intent, observation.target, observation.deadWithoutPid), `rename-window -t ${observation.target.windowId} ${name}`, 'display-message -p handmux-owned-identity-mismatch']);
            if (result.includes('handmux-owned-identity-mismatch'))
                throw Error('Owned carrier identity changed');
            await exact(intent, beforeWrite, true);
        },
        async beforeWrite(intent: OwnedProjectIntent, beforeWrite: () => Promise<void>) { await exact(intent, beforeWrite); },
    };
}
