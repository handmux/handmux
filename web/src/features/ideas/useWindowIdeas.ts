import { useEffect, useState } from 'react';
import { getIdeas } from '../../storage.js';
import { isRexWindowAddress } from '../../terminalSessions.js';
import { tmuxIdeaKey, windowIdeaKey, legacyRexWindowIdeaName, migrateRexWindowIdeas } from './windowIdentity.js';
import type { useNavigationState } from '../../workspace/useNavigationState.js';
import type { useProjectSelection } from '../../workspace/useProjectSelection.js';
import { useToast } from '../../overlays/Toast.js';
import { t } from '../../i18n';

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current' | 'rootView'>;
  projects: Pick<ReturnType<typeof useProjectSelection>, 'selectedProject' | 'selectedProjectId'>;
}

export function useWindowIdeas({ workspace, projects }: Inputs) {
  const { current, rootView } = workspace;
  const project = rootView === 'project';
  // NUL cannot be a session name. Keep project entries outside session rename/migration.
  const ideaSession = project ? '\0project' : current?.session.name ?? '';
  const ideaWin = project ? projects.selectedProjectId ?? ''
    : current && !isRexWindowAddress(current.window.id)
      ? tmuxIdeaKey(ideaSession,current.window,current.windows) : windowIdeaKey(current?.window);
  const label = project ? projects.selectedProject?.name : current?.window.name;
  const key = JSON.stringify([ideaSession, ideaWin, current?.session.id, current?.window.id, current?.paneId]);
  const [owner, setOwner] = useState<string | null>(null);
  const [ideaCount, setIdeaCount] = useState(0);
  const toast = useToast();
  const ideaOpen = owner === key;
  const setIdeaOpen = (open: boolean) => setOwner(open && ideaWin ? key : null);
  useEffect(() => { if (owner && owner !== key) setOwner(null); }, [owner, key]);
  const legacy = !project && current && isRexWindowAddress(current.window.id) ? legacyRexWindowIdeaName(current.window) : undefined;
  const windows = legacy ? current?.windows : undefined;
  useEffect(() => {
    if (ideaSession && legacy && windows) {
      try { migrateRexWindowIdeas(ideaSession, windows, legacy); }
      catch { toast.warning(t('app.windowIdeasNotMoved')); }
    }
    setIdeaCount(ideaSession && ideaWin ? getIdeas(ideaSession, ideaWin).length : 0);
  }, [ideaSession, ideaWin, legacy, windows, toast]);
  return { ideaOpen, setIdeaOpen, ideaCount, ideaSession, ideaWin, label: label ?? '', setIdeaCount };
}
