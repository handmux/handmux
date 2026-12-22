import type { TerminalLaunchCapability } from '../agent-runtime/adapter.js';
import type { TerminalLauncher } from '../terminalLauncher.js';

// Resolve the native readers only on demand. Some readers depend on adapter process helpers.
export function nativeTerminalLaunch(preset: TerminalLauncher, resumeArg: string, keys: string[]): TerminalLaunchCapability {
  return {
    apiVersion: 1, preset,
    history: {
      keys, resumeArg,
      async read(input) {
        const { listAgentHistory } = await import('./sessionHistorySource.js');
        return listAgentHistory(input);
      },
    },
  };
}
