import { useCallback, useEffect, useRef } from 'react';

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
);

interface ProjectPagePreference {
  tab: string;
  scrollPositions: {tasks: number; resources: number; settings: number};
  descriptionExpanded?: boolean;
}
const PROJECT_PAGE_UI_KEY = 'handmux.project-page-ui.v1';
const DEFAULT_PROJECT_PAGE_UI: ProjectPagePreference = {
  tab: 'resources', scrollPositions: {tasks: 0, resources: 0, settings: 0},
};
function readProjectPagePreferences(): Record<string, ProjectPagePreference> {
  try {
    const stored = recordOf(JSON.parse(localStorage.getItem(PROJECT_PAGE_UI_KEY) || '{}'));
    const result: Record<string, ProjectPagePreference> = {};
    for (const [id, value] of Object.entries(stored ?? {})) {
      const entry = recordOf(value);
      if (!entry) continue;
      const positions = recordOf(entry.scrollPositions);
      const top = (tab: keyof ProjectPagePreference['scrollPositions']): number => typeof positions?.[tab] === 'number'
        && Number.isFinite(positions[tab]) ? Math.max(0, positions[tab]) : 0;
      // Preserve the legacy slots. Home restores the resources position and optional expansion.
      result[id] = {tab: typeof entry.tab === 'string' ? entry.tab : DEFAULT_PROJECT_PAGE_UI.tab,
        scrollPositions: {tasks: top('tasks'), resources: top('resources'), settings: top('settings')},
        ...(entry.descriptionExpanded === true ? {descriptionExpanded: true} : {})};
    }
    return result;
  } catch { return {}; }
}

export function useProjectPagePreferences(visibleProjectPageId: string | null) {
  const projectPagePreferencesRef = useRef<Record<string, ProjectPagePreference> | null>(null);
  const projectPagePreferences = projectPagePreferencesRef.current ??= readProjectPagePreferences();
  const projectPagePreferencesDirty = useRef(false);
  const persistProjectPagePreferences = useCallback((): void => {
    if (!projectPagePreferencesDirty.current) return;
    try {
      localStorage.setItem(PROJECT_PAGE_UI_KEY, JSON.stringify(projectPagePreferences));
      projectPagePreferencesDirty.current = false;
    } catch { /* UI preferences remain available for this visit when device storage is unavailable. */ }
  }, [projectPagePreferences]);
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') persistProjectPagePreferences();
    };
    window.addEventListener('pagehide', persistProjectPagePreferences);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', persistProjectPagePreferences);
      document.removeEventListener('visibilitychange', onHide);
      persistProjectPagePreferences();
    };
  }, [persistProjectPagePreferences]);
  // Scroll events only update the ref. Persist the latest positions when leaving this project page.
  useEffect(() => () => persistProjectPagePreferences(), [visibleProjectPageId, persistProjectPagePreferences]);
  const rememberProjectScroll = (projectId: string, scrollTop: number): void => {
    const before = projectPagePreferences[projectId] ?? DEFAULT_PROJECT_PAGE_UI;
    if (before.scrollPositions.resources === scrollTop) return;
    projectPagePreferences[projectId] = {...before, scrollPositions: {...before.scrollPositions, resources: scrollTop}};
    projectPagePreferencesDirty.current = true;
  };
  const rememberProjectDescriptionExpansion = (projectId: string, descriptionExpanded: boolean): void => {
    const before = projectPagePreferences[projectId] ?? DEFAULT_PROJECT_PAGE_UI;
    if (!!before.descriptionExpanded === descriptionExpanded) return;
    projectPagePreferences[projectId] = {...before, descriptionExpanded};
    projectPagePreferencesDirty.current = true;
  };

  return { projectPagePreferences, rememberProjectScroll, rememberProjectDescriptionExpansion };
}
