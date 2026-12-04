import { createPaneAdoption, originalPaneObservation } from '../agent-runtime/adoptPane.js';
import { createOwnedProjectTmux } from '../agent-runtime/ownedProjectTmux.js';
import { runPaneCommand } from '../tmux/commands.js';
import type { ProjectTerminalIntent } from './terminals.js';
import type { ProjectTerminalCarrier } from './terminalRuntime.js';
export function createProjectTerminalTmux(run: (args: string[]) => Promise<string>, command = runPaneCommand): ProjectTerminalCarrier {
    const shared = createOwnedProjectTmux(run, 'HANDMUX_PROJECT_TERMINAL', 'hm-t-');
    const owned = (intent: ProjectTerminalIntent) => ({ ...intent, identityId: intent.terminal.id, projectId: intent.terminal.projectId, source: intent.adoption?.source });
    return {
        adoption: createPaneAdoption(run, shared, owned),
        read: async intent => originalPaneObservation(intent.adoption?.source, await shared.read(owned(intent))),
        readMany: async (intents, includeActivity) => (await shared.readMany(intents.map(owned), includeActivity)).map((obs, i) => originalPaneObservation(intents[i]?.adoption?.source, obs)),
        create: (intent, before) => shared.create(owned(intent), before, undefined, intent.terminal.name),
        destroy: (intent, before) => shared.destroy(owned(intent), before), rename: (intent, name, before) => shared.rename(owned(intent), name, before),
        command: async (intent, cmd, before) => { if (!intent.target)
            throw Error('Terminal target unavailable'); await command(intent.target.paneId, cmd, () => shared.beforeWrite(owned(intent), before)); },
    };
}
