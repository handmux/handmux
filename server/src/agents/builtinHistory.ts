import { createAgentHistory, invalidHistory } from '../agent-runtime/agentHistory.js';
import type { ReadLaunchEnvironment } from '../agent-runtime/cliLaunch.js';
import type { AgentRunRef, AgentSessionRef } from '../agent-runtime/run.js';
import type { AgentAdapter } from '../agent-runtime/adapter.js';

export function builtinHistory(options: {
  adapters: readonly AgentAdapter[];
  active(): AgentRunRef[];
  bound(exceptRole?: string): AgentSessionRef[];
  environment: ReadLaunchEnvironment;
}) {
  const launcher = (id: string) => options.adapters.find(adapter => adapter.id === id)?.capabilities.terminalLaunch;
  return createAgentHistory({
    active: options.active,
    bound: options.bound,
    supports: id => !!launcher(id)?.history,
    async read({target, ...input}) {
      const history = launcher(input.agentId)?.history;
      if (!history) return invalidHistory();
      const env = target === 'rex' ? process.env : {...process.env,
        ...await options.environment(['HOME','PATH',...history.keys], {
          ...(target === 'tmux' ? {allowAbsentServer: true} : target), signal: input.signal,
        })};
      return history.read({...input,env});
    },
    terminalCommand({agentId,sessionId}) {
      const launch = launcher(agentId);
      if (!launch?.history) return invalidHistory();
      return [launch.preset.command, launch.history.resumeArg, sessionId].join(' ');
    },
  });
}
