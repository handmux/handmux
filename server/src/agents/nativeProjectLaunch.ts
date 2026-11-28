import { fileURLToPath } from 'node:url';
import type { AgentCliLaunchAdapterV1 } from '../agent-runtime/cliLaunch.js';

function validInstructions(instructions: string): void {
  // NUL is not representable in a process argument. Reject before creating a
  // carrier rather than silently truncating the frozen role instructions.
  if (instructions.includes('\0')) throw new Error('Agent instructions contain an invalid character');
}

/** Provider-private helper: neither an executable nor arbitrary argv comes from HTTP. */
export function createNativeProjectCliLaunch(executable: 'claude' | 'codebuddy'): AgentCliLaunchAdapterV1 {
  return {
    apiVersion: 1,
    async prepare({ instructions }, signal) {
      signal.throwIfAborted();
      validInstructions(instructions);
      return {
        executable: '/bin/sh',
        args: [
          fileURLToPath(new URL('../../hooks/handmux-native-agent.sh', import.meta.url)),
          process.execPath,
          fileURLToPath(new URL('./nativeProjectSetup.js', import.meta.url)),
          executable,
          // An attached value cannot turn leading '-' in a role into options.
          `--append-system-prompt=${instructions}`,
        ],
      };
    },
  };
}
