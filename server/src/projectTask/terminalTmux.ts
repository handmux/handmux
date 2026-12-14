import type { TmuxPaneSnapshot } from '../tmux/paneSnapshot.js';
import { basename } from 'node:path';
import { defaultRun, isForegroundProcess, isShell, normTty, parseTtyProcessRows, TTY_PROCESS_FORMAT } from '../agents/scanUtils.js';
import type { RunCommand, TtyProcessRow } from '../agents/scanUtils.js';
import { createPaneAdoption, originalPaneObservation } from '../agent-runtime/adoptPane.js';
import { createOwnedProjectTmux } from '../agent-runtime/ownedProjectTmux.js';
import { serializePaneInput } from '../paneInput.js';
import { runPaneCommand } from '../tmux/commands.js';
import type { ProjectTerminalIntent } from './terminals.js';
import type { ProjectTerminalCarrier } from './terminalRuntime.js';

function foregroundStatus(rows: readonly TtyProcessRow[], tty: string, runnerPid?: number): 'idle' | 'running' | undefined {
    const paneRows = rows.filter(row => row.tty === tty);
    const runner = paneRows.find(row => row.pid === runnerPid && !/^[TZ]/.test(row.stat));
    if (!runner) return undefined;

    const foreground = paneRows.filter(isForegroundProcess);
    if (foreground.some(row => row.pid !== runnerPid)) return 'running';
    if (foreground.length !== 1) return undefined;

    // Only the verified pane runner can be a prompt. A shell invocation may itself be a script.
    const [executable, ...args] = runner.command.trim().split(/\s+/);
    if (!executable) return undefined;
    if (!isShell(basename(executable))) return 'running';
    const otherArg = args.find(arg => !/^(?:-[il]+|--interactive|--login)$/.test(arg));
    if (!otherArg) return 'idle';
    if (!otherArg.startsWith('-') || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(otherArg)) return 'running';
    return undefined;
}

export function createProjectTerminalTmux(run: (args: string[]) => Promise<string>, command = runPaneCommand, runProcess: RunCommand = defaultRun, snapshot?: TmuxPaneSnapshot): ProjectTerminalCarrier {
    const shared = createOwnedProjectTmux(run, 'HANDMUX_PROJECT_TERMINAL', 'hm-t-', snapshot);
    const owned = (intent: ProjectTerminalIntent) => ({ ...intent, identityId: intent.terminal.id, projectId: intent.terminal.projectId, source: intent.adoption?.source });
    return {
        adoption: createPaneAdoption(run, shared, owned),
        read: async intent => originalPaneObservation(intent.adoption?.source, await shared.read(owned(intent))),
        async readMany(intents, includeResourceStatus, roster) {
            const observations = (await shared.readMany(intents.map(owned), includeResourceStatus, roster))
                .map((obs, i) => originalPaneObservation(intents[i]?.adoption?.source, obs));
            if (!includeResourceStatus) return observations;
            const ttys = new Set(observations.flatMap(obs => obs.kind === 'owned' && !obs.dead ? [normTty(obs.paneTty)] : []));
            ttys.delete('');
            if (!ttys.size) return observations;

            // Read every live, owned pane in one snapshot; Agent process identity probes inspect individual processes.
            let output: string;
            try { output = await runProcess('ps', ['-ww', '-t', [...ttys].join(','), '-o', TTY_PROCESS_FORMAT]); }
            catch { return observations; }
            if (!output.trim()) return observations;
            const rows = parseTtyProcessRows(output);
            return observations.map(obs => obs.kind === 'owned' && !obs.dead
                ? { ...obs, foregroundStatus: foregroundStatus(rows, normTty(obs.paneTty), obs.target.runnerPid) }
                : obs);
        },
        create: (intent, before) => shared.create(owned(intent), before, undefined, intent.terminal.name),
        destroy: (intent, before) => shared.destroy(owned(intent), before), rename: (intent, name, before) => shared.rename(owned(intent), name, before),
        async command(intent, cmd, before) {
            const paneId = intent.target?.paneId;
            if (!paneId) throw Error('Terminal target unavailable');
            const beforePaneWrite = () => shared.beforeWrite(owned(intent), async () => {
                await before();
                const mode = await run(['display-message', '-p', '-t', paneId, '#{pane_in_mode}']);
                if (mode.trim() !== '0') throw Error('Terminal pane input mode could not be confirmed');
            });
            await serializePaneInput(paneId, () => command(paneId, cmd, beforePaneWrite));
        },
    };
}
