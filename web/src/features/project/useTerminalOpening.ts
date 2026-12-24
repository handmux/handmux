import { useEffect, useState, useRef } from 'react';
import { t } from '../../i18n';
import { workspaceNavigationMessage } from '../../workspace/navigationMessage.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useSessionLoader } from '../session/useSessionLoader.js';
import type { useDiscoveryState } from '../../workspace/useDiscoveryState.js';
import type { useAuthentication } from '../../app/useAuthentication.js';

interface Inputs {
  projects: Pick<ReturnType<typeof useProjectSelection>,
    'projectTerminal' | 'projectTerminals' | 'projectSelectionRef'
  >;
  workspace: Pick<ReturnType<typeof useNavigationState>,
    'current' | 'sessionSelectionRef' | 'windowSwitchRef' | 'setProjectOpeningError'
  >;
  surface: Pick<ReturnType<typeof useSurface>, 'projectOpeningOwnerRef' | 'setLensSelection'>;
  sessionLoader: Pick<ReturnType<typeof useSessionLoader>, 'prepareSession' | 'publishSession'>;
  discoveryState: Pick<ReturnType<typeof useDiscoveryState>, 'setProjectTopologyHealthy'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'handledAuth'>;
}

export function useTerminalOpening({ projects, workspace, surface, sessionLoader, discoveryState, authentication }: Inputs) {
  const { projectTerminal, projectTerminals, projectSelectionRef } = projects;
  const { current, sessionSelectionRef, windowSwitchRef, setProjectOpeningError } = workspace;
  const { projectOpeningOwnerRef, setLensSelection } = surface;
  const { prepareSession, publishSession } = sessionLoader;
  const { setProjectTopologyHealthy } = discoveryState;
  const { handledAuth } = authentication;

  const terminalOpenedRef = useRef<string | null>(null);
  const [terminalOpenRetry, setTerminalOpenRetry] = useState(0);
  useEffect(() => {
    const selected = projectTerminal.selection;
    const target = projectTerminal.snapshot?.runtime.target;
    if (!selected || !target || !projectTerminal.verified || projectTerminals.isRemoved(selected.terminalId)
      || !['running', 'dead'].includes(projectTerminal.snapshot?.runtime.status ?? '')) {
      if (!selected) terminalOpenedRef.current = null;
      return;
    }
    const key = JSON.stringify([selected, projectTerminal.snapshot?.runtime.operationId, target]);
    if (current?.session.id === target.sessionId && current.session.name === target.sessionName
      && current.window.id === target.windowId && current.paneId === target.paneId) {
      terminalOpenedRef.current = key;
      return;
    }
    if (terminalOpenedRef.current === key) return;
    let cancelled = false;
    const epoch = sessionSelectionRef.current;
    const openingOwner = projectOpeningOwnerRef.current;
    const stale = () => cancelled || epoch !== sessionSelectionRef.current
      || projectSelectionRef.current?.terminalId !== selected.terminalId || projectTerminals.isRemoved(selected.terminalId);
    void prepareSession({id: target.sessionId, name: target.sessionName},
      {window: target.windowId, pane: target.paneId}, {privateTarget: true, isCancelled: stale}).then(prepared => {
      if (stale() || !prepared || prepared.switchEpoch !== windowSwitchRef.current) return;
      terminalOpenedRef.current = key;
      setProjectTopologyHealthy(true);
      setProjectOpeningError(previous => previous?.key === openingOwner ? null : previous);
      const saved = localStorage.getItem('tw_lens_' + target.paneId);
      setLensSelection({paneId: target.paneId, value: saved === 'chat' ? 'chat' : 'terminal'});
      publishSession(prepared.workspace, true);
    }).catch(error => {
      if (stale() || handledAuth(error)) return;
      setProjectOpeningError({
        key: openingOwner,
        message: workspaceNavigationMessage(error, t('project.terminal.unavailable')),
        retry: () => {
          if (epoch !== sessionSelectionRef.current || projectOpeningOwnerRef.current !== openingOwner
            || projectTerminals.isRemoved(selected.terminalId)) return;
          setProjectOpeningError(null);setTerminalOpenRetry(value=>value+1);
        },
      });
    });
    return () => { cancelled = true; };
  }, [projectTerminal.selection, projectTerminal.snapshot?.runtime.target, projectTerminal.snapshot?.runtime.operationId,
    projectTerminal.verified, current?.session.id, current?.window.id, current?.paneId, prepareSession, publishSession,
    handledAuth, projectTerminals.isRemoved, terminalOpenRetry]);
}
