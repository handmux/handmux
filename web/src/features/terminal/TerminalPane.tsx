import Terminal from '../../components/Terminal.jsx';
import { terminalSessionCapabilities } from '../../terminalSessions.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { usePreferences } from '../../app/usePreferences.js';
import type { useInput } from '../../app/useInput.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import type { useViewport } from '../../app/useViewport.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useResources } from '../../app/useResources.js';
import type { useTerminalInputQueue } from './useTerminalInputQueue.js';

interface Inputs {
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'termRef' | 'dockRef'>;
  surface: Pick<ReturnType<typeof useSurface>,
    'displayWorkspace' | 'projectCarrierReady' | 'projectCarrierWritable' | 'projectStoppedAction'
  >;
  preferences: Pick<ReturnType<typeof usePreferences>, 'terminalStream' | 'snapshotInterval' | 'desktopInput'>;
  input: Pick<ReturnType<typeof useInput>,
    'terminalOverlayOpen' | 'focusDraft' | 'focusTerminal'
  > & {setTerminalFocused:(focused:boolean)=>void};
  projects: Pick<ReturnType<typeof useProjectSelection>, 'projectAgent'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'inset'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  toolsHost: Pick<ReturnType<typeof useResources>, 'onDocLinkTap'>;
  terminalInputQueue: Pick<ReturnType<typeof useTerminalInputQueue>,
    'enqueueTerminalInput' | 'enqueueTerminalKeys'
  >;
}

export function TerminalPane({ handles, surface, preferences, input, projects, viewport, authentication, toolsHost,
  terminalInputQueue }: Inputs) {
  const { termRef, dockRef } = handles;
  const { displayWorkspace, projectCarrierReady, projectCarrierWritable, projectStoppedAction } = surface;
  const { terminalStream, snapshotInterval, desktopInput } = preferences;
  const { terminalOverlayOpen, setTerminalFocused, focusDraft, focusTerminal } = input;
  const { projectAgent } = projects;
  const { inset } = viewport;
  const { onAuthFail } = authentication;
  const { onDocLinkTap } = toolsHost;
  const { enqueueTerminalInput, enqueueTerminalKeys } = terminalInputQueue;

  if (!displayWorkspace) return null;
  return (
      <Terminal
        ref={termRef}
        key={displayWorkspace.paneId}
        pane={displayWorkspace.paneId}
        readEnabled={projectCarrierReady && terminalSessionCapabilities(displayWorkspace.session).snapshot}
        writeEnabled={projectCarrierWritable}
        {...(projectStoppedAction ? {statusAction:projectStoppedAction} : {})}
        stream={terminalStream && terminalSessionCapabilities(displayWorkspace.session).live}
        snapshotIntervalMs={snapshotInterval}
        desktop={desktopInput}
        autoFocusInput={!terminalOverlayOpen && !(projectAgent.selection && dockRef.current?.composerFocused())}
        inset={inset}
        onAuthFail={onAuthFail}
        {...(projectCarrierReady ? {onDocLinkTap} : {})}
        onInputFocusChange={setTerminalFocused}
        onInputData={enqueueTerminalInput}
        onInputKeys={enqueueTerminalKeys}
        onRequestDraft={focusDraft}
        onKeepKeyboard={() => dockRef.current?.keepKeyboardForGesture?.() ?? false}
        onTap={() => {
          if (desktopInput) focusTerminal();
          else dockRef.current?.hideKeyboard();
        }}
      />
  );
}
