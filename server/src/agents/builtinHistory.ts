import { createAgentHistory, invalidHistory } from '../agent-runtime/agentHistory.js';
import type { ReadLaunchEnvironment } from '../agent-runtime/cliLaunch.js';
import type { AgentRunRef, AgentSessionRef } from '../agent-runtime/run.js';
import { listAgentHistory } from './sessionHistorySource.js';

// The shell receives a fixed launcher and one strictly validated native identifier.
// Neither the history title nor a client-provided file path can become shell source.
const launchers = new Map([
  ['codex', { command: 'handmux codex resume', keys: ['CODEX_HOME','CODEX_SQLITE_HOME'] }],
  ['claude', { command: 'claude --resume', keys: ['CLAUDE_CONFIG_DIR'] }],
  ['codebuddy', { command: 'codebuddy --resume', keys: ['CODEBUDDY_CONFIG_DIR'] }],
  ['pi', { command: 'pi --session', keys: ['PI_CODING_AGENT_DIR','PI_CODING_AGENT_SESSION_DIR'] }],
]);

export function builtinHistory(options: {
  active(): AgentRunRef[];
  bound(exceptRole?: string): AgentSessionRef[];
  environment: ReadLaunchEnvironment;
}) {
  return createAgentHistory({
    active: options.active,
    bound: options.bound,
    supports: id => launchers.has(id),
    async read({target, ...input}) {
      const launcher = launchers.get(input.agentId);
      if (!launcher) return invalidHistory();
      const env = target === 'rex' ? process.env : {...process.env,
        ...await options.environment(['HOME','PATH',...launcher.keys], target === 'tmux' ? {allowAbsentServer:true} : target)};
      return listAgentHistory({...input,env});
    },
    terminalCommand({agentId,sessionId}) {
      const launcher = launchers.get(agentId);
      if (!launcher) return invalidHistory();
      return launcher.command + ' ' + sessionId;
    },
  });
}
