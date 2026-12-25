import { isRexWindowAddress } from '../../terminalSessions.js';
import type { TmuxSession } from '../../api.js';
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
  // The in-memory editor belongs to the native window. A confirmed transfer
  // changes its storage address without discarding an unfinished note.
  const session: TmuxSession | undefined = current?.session;
  const id = current?.window.id;
  const editor = windowIdeas.ideaSession === '\0project' || !id ? [windowIdeas.ideaSession, ideaWin]
    : isRexWindowAddress(id) ? ['rex', id.split(':')[2], id.split(':').at(-1)]
    : ['tmux', session?.epoch ?? session?.id, id];

  return (<>
      <IdeaPanel
        open={ideaOpen}
        key={JSON.stringify(editor)}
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
