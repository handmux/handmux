import { nativeTerminalLaunch } from './nativeTerminalLaunch.js';
import type { AgentAdapter } from '../agent-runtime/adapter.js';

import { createNativeProjectCliLaunch } from './nativeProjectLaunch.js';

export const createPiCliLaunch = () => createNativeProjectCliLaunch('pi');

function isNativePiCommandLine(value: string): boolean {
  const trimmed = value.trim();
  if (/^pi(?:\s|$)/i.test(trimmed)) return true;
  return /(?:^|[\s"'])[^\s"']*\/node_modules\/@(?:mariozechner|earendil-works)\/pi-coding-agent\/dist\/(?:bundle\/)?cli\.js(?:[\s"']|$)/i
    .test(trimmed);
}

export const piAgentAdapter: AgentAdapter = {
  adapterApiVersion: 1,
  id: 'pi',
  label: 'Pi',
  process: {
    commands: ['pi'],
    ambiguousCommands: ['node'],
    verify: async (pane, context) => {
      const foreground = await context.inspectForeground(pane);
      if (!foreground?.commandLine) throw new Error('Pi foreground command line is unavailable');
      return isNativePiCommandLine(foreground.commandLine);
    },
  },
  capabilities: {
    terminalLaunch: nativeTerminalLaunch({ command: 'pi' }, '--session', ['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR']),
    cliLaunch: { apiVersion: 1 },
    inbox: { apiVersion: 1 },
    conversation: { apiVersion: 1, experimental: true },
    conversationContext: { apiVersion: 1 },
    sessionControl: { apiVersion: 1 },
  },
  presentation: { iconId: 'pi' },
};
