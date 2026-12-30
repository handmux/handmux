import { useToast } from '../../overlays/Toast.js';
import { t } from '../../i18n';
import { terminalWindowEditableName } from '../../terminalSessions.js';
import OrphanTakeoverSheet from '../../components/OrphanTakeoverSheet.jsx';
import BindSession from '../../components/BindSession.jsx';
import NewWindowModal from '../../components/NewWindowModal.jsx';
import RenameModal from '../../components/RenameModal.jsx';
import type { useSettings } from '../../app/useSettings.js';
import type { useBoundSessions } from './useBoundSessions.js';
import type { useBindings } from './useBindings.js';
import type { useAuthentication } from '../../app/useAuthentication.js';
import type { useViewport } from '../../app/useViewport.js';
import type { useWindowDialogs } from './useWindowDialogs.js';
import type { useProjectForms } from '../project/useProjectForms.js';
import type { useWindowCommands } from './useWindowCommands.js';
import type { useTakeover } from './useTakeover.js';

interface Inputs {
  desktop: boolean;
  settings: Pick<ReturnType<typeof useSettings>, 'bindOpen' | 'serverConfig' | 'setBindOpen'>;
  boundSessions: Pick<ReturnType<typeof useBoundSessions>, 'bound'>;
  bindings: Pick<ReturnType<typeof useBindings>, 'bindSession' | 'bindExistingSession'>;
  authentication: Pick<ReturnType<typeof useAuthentication>, 'onAuthFail'>;
  viewport: Pick<ReturnType<typeof useViewport>, 'inset'>;
  windowDialogs: Pick<ReturnType<typeof useWindowDialogs>,
    'newWinOpen' | 'closeNewWindow' | 'newWindowTarget' | 'renameTarget' | 'setRenameTarget'
  >;
  forms: Pick<ReturnType<typeof useProjectForms>, 'projectNewTerminal'>;
  windowCommands: Pick<ReturnType<typeof useWindowCommands>, 'createNewWindow' | 'submitRename'>;
  takeover: Pick<ReturnType<typeof useTakeover>, 'takeoverTarget' | 'doTakeover' | 'setTakeoverTarget'>;
}

export function SessionDialogs({ desktop, settings, boundSessions, bindings, authentication, viewport, windowDialogs, forms, windowCommands,
  takeover }: Inputs) {
  const { bindOpen, serverConfig, setBindOpen } = settings;
  const { bound } = boundSessions;
  const { bindSession, bindExistingSession } = bindings;
  const { onAuthFail } = authentication;
  const toast = useToast();
  const { newWinOpen, closeNewWindow, newWindowTarget, renameTarget, setRenameTarget } = windowDialogs;
  const { projectNewTerminal } = forms;
  const { createNewWindow, submitRename } = windowCommands;
  const { takeoverTarget, doTakeover, setTakeoverTarget } = takeover;

  return (<>
      <BindSession
        open={bindOpen}
        desktop={desktop}
        bound={bound}
        onBound={bindSession}
        onStartupUnconfirmed={() => toast.warning(t('app.sessionStartupUnconfirmed'))}
        canCreateRex={serverConfig?.sessionCreateBackends?.includes('rex') === true}
        onExistingBound={bindExistingSession}
        onClose={() => setBindOpen(false)}
        onAuthFail={onAuthFail}
      />
      <NewWindowModal
        open={newWinOpen && !projectNewTerminal}
        onClose={closeNewWindow}
        onCreate={createNewWindow}
        session={newWindowTarget?.session ?? null}
        paneId={newWindowTarget?.cwdPaneId ?? null}
        useHomeDirectory={newWindowTarget?.session.backend === 'rex' && !newWindowTarget.cwdPaneId}
      />
      <RenameModal
        open={!!renameTarget}
        title={renameTarget?.kind === 'session' ? t('app.renameSession') : t('app.renameWindow')}
        currentName={renameTarget?.kind === 'window' ? terminalWindowEditableName(renameTarget) : renameTarget?.name || ''}
        onClose={() => setRenameTarget(null)}
        onSubmit={submitRename}
      />
      <OrphanTakeoverSheet
        open={!!takeoverTarget}
        orphan={takeoverTarget}
        onConfirm={doTakeover}
        onClose={() => setTakeoverTarget(null)}
      />
    </>);
}
