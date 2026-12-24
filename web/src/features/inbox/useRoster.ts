import {useEffect, useState} from 'react';
import {inboxRows} from '../../inbox.js';
import {pendingCount, syncBadge} from './appBadge.js';
import { getStates } from '../../api.js';
import { usePollingLoop } from '../../hooks/usePollingLoop.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useBoundSessions } from '../session/useBoundSessions.js';
import type { useInboxState } from './useInboxState.js';
import type { useConversationAccess } from '../conversation/useConversationAccess.js';
import type { useAccessState } from '../../app/useAccessState.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'bound'>;
  inboxState: Pick<ReturnType<typeof useInboxState>, 'setStates' | 'activityTick' | 'states' | 'seen' | 'readTs'>;
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>, 'chatLens'>;
  access: Pick<ReturnType<typeof useAccessState>, 'needToken'>;
}

export function useRoster({ projects, boundSessions, inboxState, conversationAccess, access }: Inputs) {
  const { projectAgent } = projects;
  const { bound } = boundSessions;
  const { setStates, activityTick } = inboxState;
  const { chatLens } = conversationAccess;
  const { needToken } = access;

  const [loaded, setLoaded] = useState(false);
  const count = pendingCount(inboxRows(inboxState.states, inboxState.seen, inboxState.readTs ?? Infinity));
  useEffect(() => {
    if (needToken) { setLoaded(false); void syncBadge(0); }
    else if (loaded) void syncBadge(count);
  }, [count, loaded, needToken]);

  // Poll pane states for the inbox. Light cadence; paused while the tab is hidden. This is
  // separate from the terminal's own poll — it only feeds the inbox roster / unread count. Re-polls
  // immediately when `bound` changes (the deps) so a bind/unbind updates the filtered roster at once.
  // Only successful terminal submissions accelerate this roster; ordinary typing and native chat do not.
  usePollingLoop({
    fetch: () => {
      let projects: string[]=[];
      try { const saved:unknown=JSON.parse(localStorage.getItem('handmux.drawer.bound-projects') || '[]');
        if(Array.isArray(saved)) projects=saved.filter((id):id is string=>typeof id==='string'); } catch { /* device storage unavailable */ }
      if(projectAgent.selection && !projects.includes(projectAgent.selection.projectId))projects.push(projectAgent.selection.projectId);
      return getStates(bound, projects);
    },
    apply: (s) => {
      const next = s || {};
      setStates(next);
      setLoaded(true);
    },
    intervalMs: 5_000,
    burstKey: activityTick,
    burstDelaysMs: [2_000, 3_000],
    burstEnabled: !chatLens,
    enabled: !needToken,
    deps: [bound, projectAgent.selection],
  });
}
