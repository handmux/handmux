import { useToast } from '../../overlays/Toast.js';
import { t } from '../../i18n';
import IdeaPanel from '../../components/IdeaPanel.jsx';
import type { useWindowIdeas } from './useWindowIdeas.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useSettings } from '../../app/useSettings.js';
import type { useSurface } from '../../workspace/useSurface.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';

interface Inputs {
  windowIdeas: Pick<ReturnType<typeof useWindowIdeas>, 'ideaOpen' | 'ideaWin' | 'ideaSession' | 'label' | 'setIdeaOpen' | 'setIdeaCount'>;
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
  settings: Pick<ReturnType<typeof useSettings>, 'micAvailable' | 'serverConfig'>;
  surface: Pick<ReturnType<typeof useSurface>, 'currentPaneIsPlaceholder'>;
  handles: Pick<ReturnType<typeof useWorkspaceRefs>, 'dockRef' | 'agentComposerRef'>;
}

export function WindowIdeas({ windowIdeas, workspace, settings, surface, handles }: Inputs) {
  const { ideaOpen, ideaWin, setIdeaOpen, setIdeaCount } = windowIdeas;
  const { current } = workspace;
  const { micAvailable, serverConfig } = settings;
  const { currentPaneIsPlaceholder } = surface;
  const toast = useToast();

  return (<>
      <IdeaPanel
        open={ideaOpen}
        key={JSON.stringify([windowIdeas.ideaSession,ideaWin])}
        session={windowIdeas.ideaSession}
        label={windowIdeas.label}
        window={ideaWin}
        micAvailable={!!micAvailable}
        voiceMode={serverConfig?.asrMode ?? 'streaming'}
        onClose={() => setIdeaOpen(false)}
        {...(!current?.paneId || currentPaneIsPlaceholder ? {} : { onSend: (text: string) => {
          const editor = handles.agentComposerRef.current ?? handles.dockRef.current;
          if (editor?.insert?.(text)) setIdeaOpen(false);
          else toast.warning(t('app.workspaceTargetUnavailable'));
        } })}
        onCountChange={setIdeaCount}
      />
    </>);
}
