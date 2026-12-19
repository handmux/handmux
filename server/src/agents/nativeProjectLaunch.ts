import { fileURLToPath } from 'node:url';
import type { AgentCliLaunchAdapterV1, PreparedAgentLaunch } from '../agent-runtime/cliLaunch.js';
import { validHistorySessionId } from './sessionHistorySource.js';

/** Provider-private helper: neither an executable nor arbitrary argv comes from HTTP. */
export function createNativeProjectCliLaunch(executable: 'claude' | 'codebuddy' | 'pi'): AgentCliLaunchAdapterV1 {
  function launch(instructions: string, resume: string[] = []): PreparedAgentLaunch {
    if (instructions.includes('\0')) throw new Error('Agent instructions contain an invalid character');
    // Pi consumes the following argument literally. The other CLIs accept an attached
    // value so a role beginning with '-' cannot become a CLI option.
    const prompt = !instructions && resume.length ? [] : executable === 'pi'
      ? ['--append-system-prompt', instructions] : [`--append-system-prompt=${instructions}`];
    return {
      executable: '/bin/sh',
      args: [
        fileURLToPath(new URL('../../hooks/handmux-native-agent.sh', import.meta.url)),
        process.execPath,
        fileURLToPath(new URL('./nativeProjectSetup.js', import.meta.url)),
        executable,
        ...resume,
        ...prompt,
      ],
    };
  }
  return {
    apiVersion: 1,
    async prepare({ instructions }, signal) {
      signal.throwIfAborted();
      return launch(instructions);
    },
    verifyHistoryBeforeResume: true,
    async prepareResume({ instructions, sessionId }, signal) {
      signal.throwIfAborted();
      if (!validHistorySessionId(executable, sessionId)) throw new Error('Invalid native session');
      // Pi accepts a full UUID. A file path or --session-id can create a blank session on miss.
      return launch(instructions, [executable === 'pi' ? '--session' : '--resume', sessionId]);
    },
  };
}
