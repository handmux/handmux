import { useNavigationDensity } from './desktopNavigationDensity.js';
import { LastWindowConfirmation, type WindowTransfer } from '../features/terminal/windowTransfer.js';
import { useDesktopNavigation } from './useDesktopNavigation.js';
import { insertAt, siblingLabels } from './desktopNavigationOrder.js';
import { useToast } from '../overlays/Toast.js';
import './drawerNavigation.css';
import { isRexSessionBinding, terminalPaneNavigationLabel, terminalSessionCapabilities, terminalSessionLabel, terminalWindowLabel } from '../terminalSessions.js';
import {useProjectTerminals} from '../projectTask/useProjectTerminals.js';
import {projectItems,type ProjectItem} from '../projectTask/projectItems.js';
import type {ProjectTerminalSnapshot} from '../projectTask/contracts.js';
import {reportBound} from '../push.js';
// Both lists use device-local bindings. The main workspace determines the current row,
// never which section is visible. Browsing and management do not change the workspace.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listProjects, createProject, renameProject, archiveProject, getProject } from '../projectTask/api.js';
import { subscribeProjectAgents, useProjectAgents, reorderProjectItems } from '../projectTask/useProjectAgents.js';
import ProjectAgentSheet from './ProjectAgentSheet.js';
import type { Project, ProjectAgentRole } from '../projectTask/contracts.js';
import AddProjectSheet from './AddProjectSheet.js';
import type { ProjectDraft } from './AddProjectSheet.js';
import type { ReactNode } from 'react';
import type { SyntheticEvent } from 'react';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';
import { claimTouchGesture } from '../touchGestureClaim.js';
import { relTime, VIEW_LABEL } from '../inbox.js';
import type { InboxView, ProjectInboxStatus } from '../inbox.js';
import { getPanes, getSessions, getSessionTopology } from '../api.js';
import { ApiError } from '../apiErrors.js';
import {useNavigationIdentityRefresh, navigationStructure, mergeNavigationIdentity, type NavigationIdentityConfirmation} from '../hooks/useNavigationIdentityRefresh.js';
import { mergePaneAgents, navigationPaneAgent } from '../paneAgents.js';
import { getLastPane } from '../storage.js';
import type { TmuxPane, TmuxSession, TmuxSessionTopology, TmuxWindow } from '../api.js';
import type { AgentRunRef } from '../agentCatalog.js';
import type { MouseEvent } from 'react';
import RenameModal from './RenameModal.jsx';
import ActionSheet from './ActionSheet.jsx';
import TerminalSessionName from './TerminalSessionName.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { NavigationMark, TerminalMark, AgentMark, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, SessionIcon, FolderIcon, HomeIcon, GearIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, RefreshIcon, XIcon } from './icons.jsx';

const EXPANDED_SESSIONS_KEY = 'handmux.drawer.expanded-sessions';
const EMPTY_WINDOW_AGENTS: Readonly<Record<string, string | null | undefined>> = {};
const EMPTY_SESSION_INBOX: Readonly<Record<string, InboxView | null | undefined>> = {};
const EMPTY_PROJECT_INBOX: Readonly<Record<string, ProjectInboxStatus | undefined>> = {};
const DRAWER_FRESH_MS = 5_000;
type PaneRows = { panes: TmuxPane[]; detailsAt?: number };
const EMPTY_PANES: readonly TmuxPane[] = [];
const CIRCLED_PANES = '①②③④⑤⑥⑦⑧⑨';
const paneSeq = (index: number): string => CIRCLED_PANES[index] ?? String(index + 1);
const paneShape = (pane: TmuxPane): string => [
  pane.id, pane.name, pane.index, pane.active, pane.command,
  pane.left, pane.top, pane.width, pane.height,
].map((value) => String(value ?? '')).join('\0');
const hasPaneDetails = (panes: readonly TmuxPane[]): boolean => panes.length > 0
  && panes.every(pane => !pane.agentIdentityPending && (pane.agent === null || !!pane.agent));
const samePaneShape = (left: TmuxPane[], right: readonly TmuxPane[]): boolean =>
  left.length === right.length && left.every((pane, index) => paneShape(pane) === paneShape(right[index]!));
const INBOX_VIEW_RANK: Record<InboxView, number> = { working: 1, done: 2, needs: 3, error: 4 };

function nonDefaultPaneInboxView(
  panes: readonly TmuxPane[],
  defaultPaneId: string | null | undefined,
  paneInboxViews: Readonly<Record<string, InboxView | null | undefined>>,
): InboxView | null {
  let best: InboxView | null = null;
  for (const pane of panes) {
    if (pane.id === defaultPaneId) continue;
    const view = paneInboxViews[pane.id];
    if (view && (!best || INBOX_VIEW_RANK[view] > INBOX_VIEW_RANK[best])) best = view;
  }
  return best;
}

function hasHorizontalScrollAhead(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  for (let element: Element | null = target; element; element = element.parentElement) {
    const style = window.getComputedStyle(element);
    const horizontalOverflow = style.overflowX === 'auto' || style.overflowX === 'scroll';
    // scrollLeft is fractional on mobile. Even a subpixel remainder belongs to this scroller;
    // Drawer must not seize the next return gesture before it has actually reached zero.
    if (horizontalOverflow && element.scrollWidth > element.clientWidth + 1 && element.scrollLeft > 0) return true;
  }
  return false;
}

function startsInTabStrip(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    '.windowbar, .windowbar-scroll, .file-tabs, .file-tabs-scroll, .git-tabs, .git-tabs-scroll, .browser-tabs, .browser-tabs-scroll, [role="tablist"]',
  ));
}

function isOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    'dialog[open], [role="dialog"], .settings-backdrop, .file-sheet, .cmd-backdrop, .upload-overlay, .drawer-backdrop',
  ));
}

function isCopyGestureTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    '.chat-copy-active, .chat-copy-handle, .chat-copy-callout, .terminal-copy-active',
  ));
}

function hasActiveCopySurface(): boolean {
  return Boolean(document.querySelector('.chat-copy-active, .terminal-copy-active'));
}

function hasExpandedTextSelection(): boolean {
  const selection = window.getSelection?.();
  return !!selection && !selection.isCollapsed;
}

function readExpandedSessions(bound: string[]): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(EXPANDED_SESSIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
      }
    }
  } catch { /* use the default below */ }
  return Object.fromEntries(bound.map((name) => [name, true]));
}

function WindowSkeleton() {
  return <div className="session-window-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
    {[0, 1].map((row) => <div className="session-window-skeleton-row" key={row} aria-hidden="true"><i /><i /></div>)}
  </div>;
}

function DrawerInboxDot({view, className}: {view: InboxView | null | undefined; className: string}) {
  return view ? <span className={`${className} ${view}`} role="img" aria-label={VIEW_LABEL[view]}/> : null;
}

function useDrawerGroup(group: 'projects' | 'sessions') {
  const key = 'handmux.drawer.group.' + group;
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem(key) !== 'collapsed'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem(key, expanded ? 'expanded' : 'collapsed'); } catch { /* device preference unavailable */ }
  }, [key, expanded]);
  return [expanded, setExpanded] as const;
}

function GroupHeading({ label, count, expanded, onToggle, add }: {
  label: string; count: number; expanded: boolean; onToggle: () => void; add?: ReactNode;
}) {
  return <h2 className="drawer-section-heading">
    <button type="button" disabled={!count} aria-expanded={count ? expanded : undefined} onClick={onToggle}>
      {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
      <span>{label}</span>
      <span className="drawer-section-count">{count}</span>
    </button>
    {add}
  </h2>;
}

type RowDrag = ReturnType<ReturnType<typeof useDesktopNavigation>['bind']>;

function SectionHeader({drag, name, label = name, expanded, current, icon, onToggle, children}: {
  drag?: RowDrag; name: string; label?: ReactNode; expanded: boolean; current?: boolean; icon: ReactNode; onToggle: () => void; children?: ReactNode;
}) {
  return <div {...drag} className={`session-section-header${expanded ? ' is-open' : ''}`} role="treeitem" aria-expanded={expanded} onClick={onToggle}>
    <button type="button" aria-expanded={expanded} aria-label={name} title={name} aria-current={current ? 'page' : undefined} className="session-section-title">
      <span className="session-section-icon">{icon}</span><span className="session-section-label">{label}</span>
      <span className={`session-section-toggle${expanded ? ' is-open' : ''}`} aria-hidden="true"><ChevronDownIcon /></span>
    </button>
    {children && <div className="session-window-actions" onClick={event => event.stopPropagation()}>{children}</div>}
  </div>;
}

export interface DrawerOrphan {
  pid: number;
  cwd: string;
  cwdLabel?: string;
  sessionId?: string | null;
  state?: string;
  snippet?: string;
  agentLabel?: string;
  startedAt?: number | null;
  lastActivity?: number | null;
}

interface DrawerProps {
  savedProject?:Project|null;
  open: boolean;
  desktopNavigation?: boolean;
  onTransferWindow?: (source: TmuxSession, target: TmuxSession, window: WindowTransfer['window'], before: string | undefined, last: boolean) => Promise<boolean>;
  transferredTo?: { name: string } | null;
  onReorderSession?: (visible: string[], name: string, destination: number) => void;
  onReorderWindow?: (session: TmuxSession, order: string[], id: string, destination: number) => void;
  desktopMode?: 'pinned' | 'peek' | 'closed' | undefined;
  onDesktopPointerEnter?: (() => void) | undefined;
  onDesktopPointerLeave?: (() => void) | undefined;
  onOpen?: () => void;
  currentSessionName?: string | null;
  currentSessionId?: string | null;
  currentProjectId?: string | null;
  currentProjectRoleId?: string | null;
  currentProjectTerminalId?:string|null;
  onAddProjectItem?: (project: Project) => void;
  onCreateProjectAgent?: (project: Project) => void;
  onCreateProjectTerminal?: (project: Project) => void;
  onAdoptProjectItem?: (project: Project, kind: 'agent' | 'terminal') => void;
  onSelectProjectTerminal?:(project:Project,snapshot:ProjectTerminalSnapshot)=>void;
  onManageProjectTerminal?:(project:Project,snapshot:ProjectTerminalSnapshot,items:ProjectItem[])=>void;
  currentWindows?: TmuxWindow[] | undefined;
  currentWindowId?: string | null;
  currentPaneId?: string | null;
  currentPanes?: readonly TmuxPane[];
  bound: string[];
  onSelectSession: (selection: DrawerSelection) => void | Promise<boolean>;
  onSelectProject?: (project: Project) => void;
  onSelectProjectAgent?: (project: Project, role: ProjectAgentRole) => void;
  onManageProjectAgent?: (project: Project, role: ProjectAgentRole, roles: ProjectAgentRole[],terminals?:ProjectTerminalSnapshot[]) => void;
  onProjectAgentSaved?: (role: ProjectAgentRole) => void;
  onUnbind: (name: string) => void;
  onUnbindProject?: (projectId:string) => void;
  onBind: () => void;
  onClose: () => void;
  orphans?: DrawerOrphan[];
  onTakeoverRequest?: (orphan: DrawerOrphan) => void;
  onOpenSettings?: () => void;
  reloadRequired?: boolean;
  onReloadApp?: () => void;
  onNewWindow?: (sessionName: string) => void;
  onManageWindow?: (sessionName: string, window: TmuxWindow, session?: TmuxSession, windows?: TmuxWindow[], transferSessions?: TmuxSession[]) => void;
  onRenameSession?: (session: TmuxSession) => void;
  onDeleteSession?: (session: TmuxSession) => void;
  onMoveSession?: (sessionName: string, direction: 'up' | 'down', neighbor?: string) => void;
  windowOrderVersion?: number;
  revealRevision?: number;
  boundRevealRevision?: number;
  rootView?: 'session' | 'project';
  sessionInboxViews?: Readonly<Record<string, InboxView | null | undefined>>;
  projectInboxViews?: Readonly<Record<string, ProjectInboxStatus | undefined>>;
  paneInboxViews?: Readonly<Record<string, InboxView | null | undefined>>;
  windowAgents?: Readonly<Record<string, string | null | undefined>>;
  navigationRuns?: readonly AgentRunRef[];
  navigationRunsLoaded?: boolean;
  navigationConfirmationScope?: string;
  navigationIdentityReady?: boolean;
  currentIdentityConfirmation?: NavigationIdentityConfirmation | undefined;
}

/**
 * The drawer already fetched this topology before it rendered the row. Pass it
 * through on selection so App can move the visible workspace immediately and
 * only fetch the pane details that are not part of the drawer outline.
 */
export interface DrawerSelection {
  session: TmuxSession;
  windows: TmuxWindow[];
  window: TmuxWindow;
  /** Optional pane target supplied by Inbox deep-links. Drawer rows do not need this. */
  paneId?: string | null;
  /** Structural pane data already included in the Drawer topology snapshot. */
  panes?: TmuxPane[];
  /** True when panes came from the identity-enriched /panes route. */
  panesAreEnriched?: boolean;
}

export default function Drawer({
  desktopNavigation = false, onTransferWindow, transferredTo, onReorderSession, onReorderWindow, desktopMode, onDesktopPointerEnter, onDesktopPointerLeave,
  savedProject, open, onOpen = () => {}, currentSessionName: selectedSessionName, currentSessionId, currentWindows, currentWindowId = null, currentPaneId = null, currentPanes = EMPTY_PANES, bound, onSelectSession, onUnbind, onBind, onClose,
  orphans = [], onTakeoverRequest,
  onUnbindProject = () => {}, onSelectProjectAgent = () => {}, onOpenSettings = () => {}, reloadRequired = false, onReloadApp = () => window.location.reload(), onNewWindow = () => {}, onManageWindow = () => {}, onRenameSession = () => {}, onDeleteSession = () => {}, onMoveSession = () => {}, windowOrderVersion = 0, rootView = 'session',
  revealRevision = 0, boundRevealRevision = 0, sessionInboxViews = EMPTY_SESSION_INBOX, projectInboxViews = EMPTY_PROJECT_INBOX,
  windowAgents = EMPTY_WINDOW_AGENTS, paneInboxViews = EMPTY_SESSION_INBOX,
  navigationRuns = [], navigationRunsLoaded = false, navigationConfirmationScope = '', navigationIdentityReady = true, currentIdentityConfirmation,
  onProjectAgentSaved, onManageProjectAgent, currentProjectId = null, currentProjectRoleId = null,currentProjectTerminalId=null,onSelectProject,onAddProjectItem,onCreateProjectAgent,onCreateProjectTerminal,onAdoptProjectItem,onSelectProjectTerminal,onManageProjectTerminal,
}: DrawerProps) {
  const [pendingTransfer, setPendingTransfer] = useState<WindowTransfer | null>(null);
  const navigation = useDesktopNavigation(desktopNavigation && open, onTransferWindow && ((move, last) => {
    if (last) setPendingTransfer(move);
    else void onTransferWindow(move.source, move.target, move.window, move.before, false);
  }));
  const density = useNavigationDensity();
  const [projectsExpanded, setProjectsExpanded] = useDrawerGroup('projects');
  const [sessionsExpanded, setSessionsExpanded] = useDrawerGroup('sessions');
  useLayoutEffect(() => {
    if (boundRevealRevision) setSessionsExpanded(true);
  }, [boundRevealRevision, setSessionsExpanded]);
  const [boundProjectIds, setBoundProjectIds] = useState<string[]>(() => {
    try { const value: unknown = JSON.parse(localStorage.getItem('handmux.drawer.bound-projects') || '[]');
      return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : [];
    } catch { return []; }
  });
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [sessionDirectory, setSessionDirectory] = useState<Record<string, TmuxSession>>({});
  const currentSessionName = rootView === 'session' && selectedSessionName
    && (currentSessionId === undefined || currentSessionId === sessionDirectory[selectedSessionName]?.id)
    ? selectedSessionName : null;
  const visibleBound = bound.filter((name) => !sessionDirectory[name]?.projectOwned
    && (!isRexSessionBinding(name) || Boolean(sessionDirectory[name])));
  const [agentTarget, setAgentTarget] = useState<{projectId: string; role: ProjectAgentRole | null} | null>(null);
  const [renameTarget, setRenameTarget] = useState<Project | null>(null);
  const projectActionBusyRef = useRef(false);
  const [projectDeleteBusy, setProjectDeleteBusy] = useState(false);
  const [projectDeleteError, setProjectDeleteError] = useState<{id: string; message: string; archiveOnlyVersion?: number} | null>(null);
  const restoringProjectHistory = useRef(false);
  useBackButton(!!menuProjectId || !!renameTarget, () => {
    if (restoringProjectHistory.current) { restoringProjectHistory.current = false; return; }
    if (projectActionBusyRef.current) { restoringProjectHistory.current = true; window.history.forward(); return; }
    setMenuProjectId(null); setRenameTarget(null); setProjectDeleteError(null);
  });
  const projectMutations = useRef<Map<string, Project | null> | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsReady, setProjectsReady] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectRetry, setProjectRetry] = useState(0);
  const [addingProject, setAddingProject] = useState(false);
  const creatingProjectRef = useRef(false);
  const [revealedProject, setRevealedProject] = useState<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>(() => {
    try { const value: unknown = JSON.parse(localStorage.getItem('handmux.drawer.expanded-projects') || '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).filter(([, expanded]) => typeof expanded === 'boolean')) : {};
    } catch { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem('handmux.drawer.expanded-projects', JSON.stringify(expandedProjects)); } catch { /* storage unavailable */ }
  }, [expandedProjects]);
  const projectById = new Map(projects.filter(project => !project.archivedAt).map(project => [project.id, project]));
  const orderedProjects = boundProjectIds.flatMap(id => projectById.has(id) ? [projectById.get(id)!] : []);
  // Project inbox dots come from the aggregate. A collapsed group only needs
  // its member lists when the user opens management or creates an Agent.
  const memberIds = orderedProjects.flatMap(({id}) =>
    (projectsExpanded && expandedProjects[id] !== false) || id === menuProjectId || id === agentTarget?.projectId ? [id] : []);
  const projectAgents = useProjectAgents(memberIds, open);
  const terminals = useProjectTerminals(memberIds, open);
  const agentProject = agentTarget ? projectById.get(agentTarget.projectId) : undefined;
  const projectToast = useToast();
  const deletionToast = useToast();
  const localRemoval = useRef<string | null>(null);
  const previousBindings = useRef(boundProjectIds);
  useEffect(() => {
    const changed = previousBindings.current !== boundProjectIds;
    previousBindings.current = boundProjectIds;
    if (changed) projectToast.dismiss();
    const removed = localRemoval.current;
    localRemoval.current = null;
    try { localStorage.setItem('handmux.drawer.bound-projects', JSON.stringify(boundProjectIds)); }
    catch { if (changed) projectToast.warning(t('project.bindingTemporary')); return; }
    if (removed && !boundProjectIds.includes(removed)) projectToast.success(t('project.unbound'));
    void reportBound();
  }, [boundProjectIds]);
  const bindProject = (project: Project): void => {
    if (projectAgents.isProjectRemoved(project.id)) return;
    setBoundProjectIds(ids => ids.includes(project.id) ? ids : [...ids, project.id]);
    setProjectsExpanded(true);
    setRevealedProject(project.id);
    setExpandedProjects(rows => ({...rows, [project.id]: true}));
    setAddingProject(false);
  };
  const recordProjectMutation = (id: string, project: Project | null): void => {
    if (project && projectAgents.isProjectRemoved(id)) return;
    const previous = projectMutations.current?.get(id);
    if (project && (previous === null || (previous && previous.version > project.version))) return;
    projectMutations.current?.set(id, project);
    setProjects(rows => project ? rows.some(row => row.id === id)
      ? rows.map(row => row.id === id && row.version<=project.version ? project : row) : [...rows, project] : rows.filter(row => row.id !== id));
  };
  useEffect(()=>{if(savedProject)recordProjectMutation(savedProject.id,savedProject);},[savedProject]);
  const refreshConflict = async (project: Project, error: unknown): Promise<void> => {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'VERSION_CONFLICT') return;
    try {
      const latest = await getProject(project.id);
      recordProjectMutation(latest.id, latest.archivedAt ? null : latest);
      setRenameTarget(target => target?.id === latest.id ? {...target, version: latest.version} : target);
    } catch { /* retain the original actionable conflict and draft */ }
  };
  const saveProjectName = async (name: string): Promise<void> => {
    if (!renameTarget || projectActionBusyRef.current) return;
    const target = renameTarget;
    projectActionBusyRef.current = true;
    try {
      const renamed = await renameProject(target.id, name, target.version);
      recordProjectMutation(renamed.id, renamed);
      setRenameTarget(current => current?.id === target.id ? null : current);
    } catch (error) { await refreshConflict(target, error); throw error; }
    finally { projectActionBusyRef.current = false; }
  };
  const unbindProject = (id: string): void => {
    onUnbindProject(id);
    setBoundProjectIds(ids => ids.includes(id) ? ids.filter(projectId => projectId !== id) : ids);
    setMenuProjectId(current => current === id ? null : current);
  };
  useEffect(() => subscribeProjectAgents(change => {
    if (change.kind !== 'projectRemoved') return;
    const id = change.projectId;
    recordProjectMutation(id, null);
    unbindProject(id);
    setRenameTarget(current => current?.id === id ? null : current);
    setAgentTarget(current => current?.projectId === id ? null : current);
    setProjectDeleteError(current => current?.id === id ? null : current);
  }), [onUnbindProject]);
  const canArchiveOnly = (project: Project) => projectDeleteError?.id === project.id && projectDeleteError.archiveOnlyVersion === project.version;
  const deleteProject = async (project: Project, mode: 'delete' | 'archiveOnly'): Promise<void> => {
    if (projectActionBusyRef.current || (mode === 'archiveOnly' && !canArchiveOnly(project))) return;
    projectActionBusyRef.current = true; setProjectDeleteBusy(true); setProjectDeleteError(null);
    try {
      if (mode === 'archiveOnly') await archiveProject(project.id, project.version);
      else await archiveProject(project.id, project.version, { closeSessions: true });
      projectAgents.removeProject(project.id);
      deletionToast.success(t(mode === 'archiveOnly' ? 'project.archived' : 'project.deleted'));
    } catch (error) {
      await refreshConflict(project, error);
      const detail = error instanceof Error ? error.message : String(error);
      if (mode === 'delete' && error instanceof ApiError && error.status === 409 && error.code === 'PROJECT_TERMINAL_CREATE_UNCONFIRMED') {
        setProjectDeleteError({id: project.id, message: t('project.terminalCreateUnknown'), archiveOnlyVersion: project.version});
      } else {
        setProjectDeleteError({id: project.id, message: mode === 'delete' ? detail + ' ' + t('project.deleteRetry') : detail});
      }
    } finally { projectActionBusyRef.current = false; setProjectDeleteBusy(false); }
  };
  const projectIds = orderedProjects.map(project => project.id);
  const reorderProject = (id: string, destination: number): void => {
    const next = insertAt(boundProjectIds, projectIds, id, destination);
    if (next) setBoundProjectIds(next);
  };
  const moveProject = (id: string, direction: 'up' | 'down'): void => {
    reorderProject(id, projectIds.indexOf(id) + (direction === 'up' ? -1 : 1));
  };
  // Devices with only independent sessions need the shared catalog only when adding a project.
  const needsCatalog = open && (boundProjectIds.length > 0 || addingProject);
  useEffect(() => {
    if (!needsCatalog) return;
    // Only changes concurrent with this list can supersede its rows.
    const changes = new Map<string, Project | null>();
    projectMutations.current = changes;
    setProjectError(null); setCatalogLoading(true);
    void listProjects().then(rows => {
      if (projectMutations.current !== changes) return;
      const merged = new Map(rows.filter(project => !projectAgents.isProjectRemoved(project.id))
        .map(project => [project.id, project]));
      for (const [id, project] of changes) {
        if (!project) merged.delete(id);
        else if ((merged.get(id)?.version ?? 0) <= project.version) merged.set(id, project);
      }
      setProjects(current => {
        // Preserve a newer version only for a project still present in the authoritative list.
        const known = new Map(current.map(project => [project.id, project]));
        return [...merged.values()].map(project => {
          const previous = known.get(project.id);
          return previous && previous.version > project.version ? previous : project;
        });
      });
      setProjectsReady(true);
    }).catch(error => {
      if (projectMutations.current === changes) setProjectError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (projectMutations.current !== changes) return;
      projectMutations.current = null;
      setCatalogLoading(false);
    });
    return () => { projectMutations.current = null; };
  }, [needsCatalog, projectRetry]);
  const addProject = async ({name, rootPath, description}: ProjectDraft): Promise<void> => {
    if (creatingProjectRef.current) return;
    creatingProjectRef.current = true;
    try {
      const project = await createProject(name, rootPath, {reuseExisting: true, description});
      recordProjectMutation(project.id, project);
      setProjectError(null);
      setProjectsReady(true);
      bindProject(project);
    } finally { creatingProjectRef.current = false; }
  };
  useLayoutEffect(() => {
    if (!revealedProject) return;
    const row = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>('[data-project-id]') || []).find(row => row.dataset.projectId === revealedProject);
    row?.scrollIntoView?.({block: 'nearest'});
    setRevealedProject(null);
  }, [revealedProject]);
  const [orphOpen, setOrphOpen] = useState(false);
  const [sessionWindows, setSessionWindows] = useState<Record<string, TmuxWindow[]>>({});
  const [windowPanes, setWindowPanes] = useState<Record<string, PaneRows>>({});
  const paneRequestRef = useRef<(TmuxWindow & { incomplete: boolean }) | null>(null);
  const [openPaneWindow, setOpenPaneWindow] = useState<string | null>(null);
  const [paneLoadingWindow, setPaneLoadingWindow] = useState<string | null>(null);
  const [paneErrorWindow, setPaneErrorWindow] = useState<string | null>(null);
  const paneTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const paneMenuRef = useRef<HTMLDivElement | null>(null);
  const [paneMenuPosition, setPaneMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [sessionsReady, setSessionsReady] = useState(false);
  const [topologyError, setTopologyError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [identitySourceRevision, setIdentitySourceRevision] = useState(0);
  const topologyInFlightRef = useRef(new Map<string, { id: string; version: number; result: Promise<TmuxSessionTopology | undefined> }>());
  const topologyCache = useRef<{
    ids: Record<string, string>; sessions: Record<string, TmuxSession>; sessionsAt: number;
    windows: Record<string, TmuxWindow[]>; fetchedAt: Record<string, number>; orderVersion: number;
  }>({ ids: {}, sessions: {}, sessionsAt: 0, windows: {}, fetchedAt: {}, orderVersion: -1 });
  const hasCurrentRexTopology = (name: string): boolean => {
    if (!isRexSessionBinding(name)) return true;
    const id = sessionDirectory[name]?.id;
    return Boolean(id && id === topologyCache.current.ids[name]);
  };
  const [expandedPreferences, setExpandedPreferences] = useState<Record<string, boolean>>(() => readExpandedSessions(bound));
  useLayoutEffect(() => {
    if (transferredTo) setExpandedPreferences(current => ({ ...current, [transferredTo.name]: true }));
  }, [transferredTo]);
  const expandedSessions = new Set(sessionsExpanded ? bound.filter((name) => expandedPreferences[name] !== false) : []);
  const [pendingWindow, setPendingWindow] = useState<{ sessionName: string; windowId: string } | null>(null);
  // Keep the identity shown when the menu opened through the confirmation tap.
  const [menuTarget, setMenuSession] = useState<{ name: string; session?: TmuxSession } | null>(null);
  const menuSession = menuTarget?.name;
  const menuIdentity = menuTarget?.session;
  useBackButton(!!menuSession, () => setMenuSession(null));
  useEffect(() => { if(!open)setMenuSession(null); }, [open]);
  const pendingSelectionRef = useRef<object | null>(null);
  const selectDrawerWindow = (selection: DrawerSelection): void => {
    const owner={};pendingSelectionRef.current=owner;
    setPendingWindow({sessionName:selection.session.name,windowId:selection.window.id});
    void Promise.resolve(onSelectSession(selection)).finally(()=>{
      if(pendingSelectionRef.current===owner){pendingSelectionRef.current=null;setPendingWindow(null);}
    });
  };
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerScrollRef = useRef<HTMLDivElement>(null);
  const drawerScrollContentRef = useRef<HTMLDivElement>(null);
  const drawerRevealKeyRef = useRef<string | null>(null);
  const boundRevealKeyRef = useRef<number | null>(null);
  // The pane picker and management dialogs are siblings of the drawer (some are portals).
  // Defer hover dismissal while a user moves off the list to interact with one.
  const desktop = desktopMode !== undefined;
  const menuOpen = !!(pendingTransfer || openPaneWindow || menuSession || menuProjectId || renameTarget || addingProject || agentTarget);
  const leavePending = useRef(false);
  const leaveDesktopNavigation = (): void => {
    if (menuOpen) leavePending.current = true;
    else onDesktopPointerLeave?.();
  };
  const desktopHover = desktop && open ? {
    onPointerEnter: () => {
      leavePending.current = false;
      onDesktopPointerEnter?.();
    },
    onPointerLeave: leaveDesktopNavigation,
    onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
      // A keyboard user can outlast the hover close timer while focus stays inside.
      if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) {
        leaveDesktopNavigation();
      }
    },
  } : {};
  useEffect(() => {
    if (!desktop || !open) leavePending.current = false;
    if (leavePending.current && !menuOpen) {
      leavePending.current = false;
      onDesktopPointerLeave?.();
    }
  }, [desktop, open, menuOpen, onDesktopPointerLeave]);

  const swipeRef = useRef<{ startX: number | null; startY: number; active: boolean; baseOpen: boolean; touchId: number | null }>({ startX: null, startY: 0, active: false, baseOpen: open, touchId: null });
  const swipeOffsetRef = useRef(0);
  const [swipeOffset, setSwipeOffset] = useState<number | null>(null);

  useEffect(() => {
    const cancelSwipe = (): void => {
      swipeRef.current.startX = null;
      swipeRef.current.touchId = null;
      swipeRef.current.active = false;
      swipeOffsetRef.current = 0;
      setSwipeOffset(null);
    };
    if (desktop) {
      cancelSwipe();
      return;
    }
    const onTouchStart = (event: TouchEvent): void => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      const target = event.target;
      if (isCopyGestureTarget(target) || hasActiveCopySurface() || hasExpandedTextSelection()) {
        cancelSwipe();
        return;
      }
      const insideDrawer = target instanceof Node && drawerRef.current?.contains(target) === true;
      const onDrawerBackdrop = target instanceof Element && Boolean(target.closest('.drawer-backdrop'));
      const startsInChatDock = target instanceof Element
        && Boolean(target.closest('.bottom-dock[data-dock-mode="agent"]'));
      const startsInConversationQuickReplies = target instanceof Element
        && Boolean(target.closest('.agent-conversation-composer .cc-quick .quick-scroll'));
      if (!open && startsInTabStrip(target)) return;
      // Chat controls keep their horizontal gestures even at the left edge. The rest of the Agent
      // conversation page can still reveal the drawer.
      if (!open && (startsInChatDock || startsInConversationQuickReplies)) return;
      // Closing starts inside the drawer so a swipe on the backdrop remains its normal tap-to-dismiss
      // interaction. Opening is available across the normal page, unless a horizontal scroller still
      // has content to reveal on its left side.
      if ((!open && isOverlayTarget(target)) || (open && isOverlayTarget(target) && !insideDrawer && !onDrawerBackdrop)
        || (!open && hasHorizontalScrollAhead(target))) return;
      swipeOffsetRef.current = 0;
      swipeRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        active: false,
        baseOpen: open,
        touchId: touch.identifier,
      };
    };
    const onTouchMove = (event: TouchEvent): void => {
      const gesture = swipeRef.current;
      if (gesture.startX === null || event.touches.length !== 1) return;
      if (isCopyGestureTarget(event.target) || hasActiveCopySurface() || hasExpandedTextSelection()) {
        cancelSwipe();
        return;
      }
      const touch = Array.from(event.touches).find((candidate) => candidate.identifier === gesture.touchId);
      if (!touch) return;
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (!gesture.active) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { swipeRef.current.startX = null; return; }
        if (Math.abs(dx) < 12) return;
        if ((!gesture.baseOpen && dx < 0) || (gesture.baseOpen && dx > 0)) { swipeRef.current.startX = null; return; }
        gesture.active = true;
      }
      claimTouchGesture(event);
      const width = drawerRef.current?.getBoundingClientRect().width || 360;
      const offset = gesture.baseOpen ? Math.max(-width, Math.min(0, dx)) : Math.min(width, Math.max(0, dx));
      swipeOffsetRef.current = offset;
      setSwipeOffset(offset);
    };
    const onTouchEnd = (event: TouchEvent, cancelled = false): void => {
      const gesture = swipeRef.current;
      if (!gesture.active) { swipeRef.current.startX = null; swipeRef.current.touchId = null; return; }
      const changedTouches = event.changedTouches ? Array.from(event.changedTouches) : [];
      if (!cancelled && changedTouches.length > 0 && !changedTouches.some((touch) => touch.identifier === gesture.touchId)) return;
      const width = drawerRef.current?.getBoundingClientRect().width || 360;
      const offset = swipeOffsetRef.current;
      swipeOffsetRef.current = 0;
      setSwipeOffset(null);
      swipeRef.current.startX = null;
      swipeRef.current.touchId = null;
      if (cancelled) return;
      if (gesture.baseOpen && offset < -width * .28) onClose();
      else if (!gesture.baseOpen && offset > width * .22) onOpen();
    };
    const onTouchCancel = (event: TouchEvent): void => onTouchEnd(event, true);
    const onSelectionChange = (): void => {
      if (swipeRef.current.startX !== null && hasExpandedTextSelection()) cancelSwipe();
    };
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      window.removeEventListener('touchstart', onTouchStart, true);
      window.removeEventListener('touchmove', onTouchMove, true);
      window.removeEventListener('touchend', onTouchEnd, true);
      window.removeEventListener('touchcancel', onTouchCancel, true);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [desktop, open, onClose, onOpen]);

  // Browsers other than iOS do not expose Safari's rubber-band affordance. Keep the
  // native scroll path for regular movement, but add a small damped translation when
  // the list is pulled past either edge. This is deliberately local to the scroll
  // region so it cannot move the fixed header/footer or steal the drawer swipe.
  useEffect(() => {
    if (desktop) return;
    const scroll = drawerScrollRef.current;
    const content = drawerScrollContentRef.current;
    if (!scroll || !content) return;

    type Edge = 'top' | 'bottom';
    const MAX_OFFSET = 88;
    const RESISTANCE = 0.35;
    let edge: Edge | null = null;
    let touchId: number | null = null;
    let lastY = 0;
    let overscrollStartY = 0;
    let active = false;
    let rawOffset = 0;
    let visualOffset = 0;
    let wheelTimer: number | null = null;

    // Match the iOS rubber-band curve: the first pixels track the finger, then
    // the response gradually eases toward its limit instead of stopping at a
    // hard clamp halfway through a long pull.
    const rubberBand = (value: number): number => {
      const distance = Math.abs(value);
      return Math.sign(value) * MAX_OFFSET * (1 - Math.exp(-(distance * RESISTANCE) / MAX_OFFSET));
    };
    const clearWheelTimer = (): void => {
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      wheelTimer = null;
    };
    const setOffset = (value: number): void => {
      rawOffset = value;
      visualOffset = rubberBand(value);
      content.style.transition = 'none';
      content.style.transform = `translate3d(0, ${visualOffset}px, 0)`;
    };
    const release = (): void => {
      clearWheelTimer();
      if (visualOffset !== 0) {
        content.style.transition = 'transform 220ms cubic-bezier(.22,.8,.25,1)';
        content.style.transform = 'translate3d(0, 0, 0)';
        visualOffset = 0;
      }
      rawOffset = 0;
      edge = null;
      touchId = null;
      active = false;
    };
    const cancel = (): void => {
      clearWheelTimer();
      content.style.transition = 'none';
      content.style.transform = 'translate3d(0, 0, 0)';
      rawOffset = 0;
      visualOffset = 0;
      edge = null;
      touchId = null;
      active = false;
    };
    const atTop = (): boolean => scroll.scrollTop <= 1;
    const atBottom = (): boolean => scroll.scrollTop >= Math.max(0, scroll.scrollHeight - scroll.clientHeight - 1);
    const findTouch = (event: TouchEvent): Touch | undefined => Array.from(event.touches).find((touch) => touch.identifier === touchId);

    const onTouchStart = (event: TouchEvent): void => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      cancel();
      touchId = touch.identifier;
      lastY = touch.clientY;
      overscrollStartY = touch.clientY;
      edge = atTop() ? 'top' : atBottom() ? 'bottom' : null;
    };
    const onTouchMove = (event: TouchEvent): void => {
      const touch = findTouch(event);
      if (!touch) return;
      const deltaY = touch.clientY - lastY;
      lastY = touch.clientY;

      // A gesture that began in the middle of the list can still reach an edge.
      // Start the visual feedback from the first movement that hits that edge.
      if (!edge) {
        if (atTop() && deltaY > 0) {
          edge = 'top';
          overscrollStartY = touch.clientY - deltaY;
        } else if (atBottom() && deltaY < 0) {
          edge = 'bottom';
          overscrollStartY = touch.clientY - deltaY;
        } else {
          return;
        }
      }

      const totalDelta = touch.clientY - overscrollStartY;
      const pullingTowardEdge = edge === 'top' ? totalDelta > 0 : totalDelta < 0;
      if (!pullingTowardEdge) {
        if (active) cancel();
        else edge = null;
        return;
      }
      if (!active) {
        // The browser may advance scrollTop by a fractional pixel before this
        // listener runs. The edge was captured at touchstart, so do not recheck
        // it here or the bottom pull can disappear on the first move.
        active = true;
      }
      event.preventDefault();
      setOffset(totalDelta * RESISTANCE);
    };
    const onTouchEnd = (event: TouchEvent): void => {
      if (touchId === null || !Array.from(event.changedTouches).some((touch) => touch.identifier === touchId)) return;
      release();
    };
    const onWheel = (event: WheelEvent): void => {
      if ((event.deltaY < 0 && !atTop()) || (event.deltaY > 0 && !atBottom()) || event.deltaY === 0) return;
      event.preventDefault();
      setOffset(rawOffset - event.deltaY);
      clearWheelTimer();
      wheelTimer = window.setTimeout(release, 110);
    };

    scroll.addEventListener('touchstart', onTouchStart, { passive: true });
    scroll.addEventListener('touchmove', onTouchMove, { passive: false });
    scroll.addEventListener('touchend', onTouchEnd, { passive: true });
    scroll.addEventListener('touchcancel', release, { passive: true });
    scroll.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      scroll.removeEventListener('touchstart', onTouchStart);
      scroll.removeEventListener('touchmove', onTouchMove);
      scroll.removeEventListener('touchend', onTouchEnd);
      scroll.removeEventListener('touchcancel', release);
      scroll.removeEventListener('wheel', onWheel);
      cancel();
    };
  }, [desktop]);

  useEffect(() => {
    try { localStorage.setItem(EXPANDED_SESSIONS_KEY, JSON.stringify(expandedPreferences)); } catch { /* best effort */ }
  }, [expandedPreferences]);

  useEffect(() => {
    if(pendingWindow && !bound.includes(pendingWindow.sessionName)){
      pendingSelectionRef.current=null;setPendingWindow(null);
    }
  }, [bound,pendingWindow]);

  const currentWindowKnown = !!currentSessionName && !!currentWindowId
    && sessionWindows[currentSessionName]?.some(window => window.id === currentWindowId);
  useEffect(() => {
    if (!currentWindowKnown || !currentWindowId || !currentPanes.length) return;
    const detailsAt = hasPaneDetails(currentPanes) ? Date.now() : undefined;
    setWindowPanes(current => {
      const previous = current[currentWindowId];
      const keep = previous && samePaneShape(previous.panes, currentPanes) ? previous : {};
      return { ...current, [currentWindowId]: {
        ...keep, panes: [...currentPanes], ...(detailsAt === undefined ? {} : { detailsAt }),
      } };
    });
  }, [currentWindowKnown, currentSessionName, currentWindowId, currentPanes]);

  // The active workspace is authoritative even while the Drawer is closed. If navigation comes
  // from a WindowBar or Inbox row, make the target session expandable for the next open. It runs
  // when the active Session/Window changes, so a user can still collapse the current session by hand.
  useEffect(() => {
    if (rootView !== 'session' || !selectedSessionName || expandedPreferences[selectedSessionName] !== false) return;
    setExpandedPreferences((current) => current[selectedSessionName] === false
      ? { ...current, [selectedSessionName]: true }
      : current);
  }, [selectedSessionName, currentWindowId, revealRevision, rootView]); // eslint-disable-line react-hooks/exhaustive-deps -- preference map is intentionally read at the event edge

  // Reveal once per opening or selection. Later refreshes must leave manual scrolling alone.
  useLayoutEffect(() => {
    if (!open) {
      drawerRevealKeyRef.current = null;
      return;
    }
    const scroll = drawerScrollRef.current;
    if (!scroll) return;
    const project = rootView === 'project';
    const key = JSON.stringify(project
      ? [rootView, currentProjectId, currentProjectRoleId, currentProjectTerminalId]
      : [rootView, revealRevision, currentSessionName, currentWindowId]);
    if (drawerRevealKeyRef.current === key) return;

    if (project) {
      if (!projectsReady || !currentProjectId) return;
      // Rows above the selection can shift while the two member lists arrive independently.
      for (const { id } of orderedProjects) {
        if (expandedProjects[id] !== false && (!projectAgents.states[id]?.initialReadSettled
          || !terminals.states[id]?.initialReadSettled)) return;
        if (id === currentProjectId) break;
      }
    } else if (!sessionsReady || !currentSessionName) return;

    const title = scroll.querySelector<HTMLElement>('.session-section.is-current .session-section-title');
    const memberSelected = project ? currentProjectRoleId || currentProjectTerminalId : currentWindowId;
    const target = memberSelected && title?.getAttribute('aria-expanded') === 'true'
      ? scroll.querySelector<HTMLElement>('.session-window-row.is-current')
      : title?.closest<HTMLElement>('.session-section-header');
    if (!target) return;
    drawerRevealKeyRef.current = key;
    const row = target.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    if (row.top < viewport.top) scroll.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) scroll.scrollTop += row.bottom - viewport.bottom;
  });

  // A newly pinned session is appended to the list. Keep the drawer open and move to its end only
  // when that new row (or its loaded window list) falls outside the visible scroll region.
  useLayoutEffect(() => {
    if (!open || !sessionsReady || boundRevealRevision === 0) return;
    const latestName = bound[bound.length - 1];
    if (!latestName) return;
    const scroll = drawerScrollRef.current;
    const section = Array.from(scroll?.querySelectorAll<HTMLElement>('.session-section[data-session-name]') || [])
      .find((node) => node.dataset.sessionName === latestName);
    if (!scroll || !section) return;
    if (boundRevealKeyRef.current === boundRevealRevision) return;
    const rect = section.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    const isVisible = rect.top >= scrollRect.top && rect.bottom <= scrollRect.bottom;
    if (!isVisible) scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });
    boundRevealKeyRef.current = boundRevealRevision;
  }, [open, rootView, sessionsReady, sessionsExpanded, boundRevealRevision, bound, sessionDirectory, sessionWindows[bound[bound.length - 1] || '']]);

  const boundKey = JSON.stringify(bound);
  const expandedKey = JSON.stringify([...expandedSessions]);
  const lastExpandedKeyRef = useRef<string | null>(null);
  const structureRefreshSessionsRef = useRef(new Set<string>());
  // Only prune against the combined outline, including retained collapsed and unrequested sessions.
  const prunePanes = (windows: Record<string, TmuxWindow[]>): void => {
    const live = new Map(Object.values(windows).flat().map(window => [window.id, window]));
    const requested = paneRequestRef.current;
    const target = requested && live.get(requested.id);
    if (requested && (!target || target.panes <= 1 || (target.paneList?.length === target.panes
      && navigationStructure(target) !== navigationStructure(requested)))) {
      paneRequestRef.current = null;
      setOpenPaneWindow(null);
      setPaneLoadingWindow(null);
      setPaneErrorWindow(null);
    }
    setWindowPanes(current => {
      const keys = Object.keys(current);
      if (keys.every(id => live.has(id))) return current;
      return Object.fromEntries(Object.entries(current).filter(([id]) => live.has(id)));
    });
  };

  const applyOutlinePanes = (windows: Record<string, TmuxWindow[]>, refreshed: TmuxWindow[]): void => {
    prunePanes(windows);
    setWindowPanes((current) => {
      let next = current;
      for (const window of refreshed) {
        // Parallel window and pane reads can straddle a split. Keep the last complete rows.
        if (!window.paneList || window.paneList.length < window.panes) continue;
        const snapshot = { id: window.id, panes: window.paneList };
        const previous = current[snapshot.id]?.panes || [];
        const previousById = new Map(previous.map((pane) => [pane.id, pane] as const));
        const sameCommand = previous.filter(old => snapshot.panes.some(pane => pane.id === old.id && pane.command === old.command));
        const merged = mergePaneAgents(sameCommand, snapshot.panes);
        const shapeChanged = !samePaneShape(previous, merged);
        const agentChanged = merged.some((pane) => {
          const old = previousById.get(pane.id);
          return old?.agent !== pane.agent || old?.agentIdentityPending !== pane.agentIdentityPending
            || Object.hasOwn(old ?? {}, 'agent') !== Object.hasOwn(pane, 'agent');
        });
        if (!shapeChanged && !agentChanged) continue;
        if (next === current) next = { ...current };
        next[snapshot.id] = { panes: merged };
      }
      return next;
    });
  };

  // Rex supplies its own pane list, so the drawer's tmux identity refresh cannot
  // detect structural changes. Accept new workspace snapshots for the same instance.
  const previousWindows = useRef(currentWindows);
  const mirroredSession = open && rootView === 'session' && currentWindows &&
    currentSessionName && (desktop || isRexSessionBinding(currentSessionName)) &&
    currentSessionId && topologyCache.current.ids[currentSessionName] === currentSessionId
    ? currentSessionName : null;
  useLayoutEffect(() => {
    // Opening a mobile drawer can fetch a newer outline than the last workspace poll.
    const changed = previousWindows.current !== currentWindows;
    previousWindows.current = currentWindows;
    if (!mirroredSession || !currentWindows || (!desktop && !changed)) return;
    const cached = topologyCache.current;
    if (cached.windows[mirroredSession] === currentWindows) return;
    const windows = { ...cached.windows, [mirroredSession]: currentWindows };
    topologyCache.current = { ...cached, windows };
    setSessionWindows(windows);
    applyOutlinePanes(windows, currentWindows.filter(window => window.id !== currentWindowId || !currentPanes.length));
  }, [desktop, mirroredSession, currentWindows, sessionWindows, currentWindowId, currentPanes]);

  const dropSessions = (names: string[]): void => {
    if (!names.length) return;
    const cached = topologyCache.current;
    const windows = { ...cached.windows };
    const fetchedAt = { ...cached.fetchedAt };
    const ids = { ...cached.ids };
    for (const name of names) {
      topologyInFlightRef.current.delete(name);
      structureRefreshSessionsRef.current.delete(name);
      delete ids[name];
      delete windows[name];
      delete fetchedAt[name];
    }
    topologyCache.current = { ...cached, ids, windows, fetchedAt };
    setSessionWindows(windows);
    prunePanes(windows);
  };

  // Unbinding can happen with the drawer closed, before the first topology has settled.
  const previousBound = useRef(bound);
  useLayoutEffect(() => {
    const removed = previousBound.current.filter(name => !bound.includes(name));
    previousBound.current = bound;
    dropSessions(removed);
  }, [boundKey]);

  const requestSessionWindows = (names: string[], ids: Record<string, string>): Promise<(TmuxSessionTopology | undefined)[]> => {
    const pending = topologyInFlightRef.current;
    // A read begun before a mutation must not supply the refreshed outline.
    const missing = names.filter(name => pending.get(name)?.id !== ids[name]
      || pending.get(name)?.version !== windowOrderVersion);
    if (missing.length) {
      const batch = getSessionTopology(missing.map(name => ids[name]!));
      for (const name of missing) {
        const id = ids[name]!;
        const result = batch.then(rows => rows.find(row => row.session.id === id && row.session.name === name));
        pending.set(name, { id, version: windowOrderVersion, result });
        const clear = (): void => {
          if (pending.get(name)?.result === result) pending.delete(name);
        };
        result.then(clear, clear);
      }
    }
    return Promise.all(names.map(name => pending.get(name)!.result));
  };
  useEffect(() => {
    if (!open || bound.length === 0) {
      structureRefreshSessionsRef.current.clear();
      if (!bound.length) setTopologyError(null);
      return;
    }
    const requested = new Set(structureRefreshSessionsRef.current);
    let alive = true;
    setTopologyError(null);
    void (async () => {
      try {
        const cached = topologyCache.current;
        const names: string[] = JSON.parse(boundKey);
        const expanded: string[] = JSON.parse(expandedKey);
        const previousExpanded = lastExpandedKeyRef.current
          ? new Set<string>(JSON.parse(lastExpandedKeyRef.current) as string[])
          : null;
        const expansionChanged = previousExpanded !== null && lastExpandedKeyRef.current !== expandedKey;
        const newlyExpanded = new Set(expanded.filter((name) => !previousExpanded?.has(name)));
        lastExpandedKeyRef.current = expandedKey;
        const now = Date.now();
        const orderChanged = cached.orderVersion !== windowOrderVersion;
        const sessionsStale = !cached.sessionsAt || now - cached.sessionsAt >= DRAWER_FRESH_MS
          || names.some((name) => !cached.ids[name]) || orderChanged;
        let ids = cached.ids;
        let sessionsByName = cached.sessions;
        if (sessionsStale) {
          const sessions = await getSessions();
          if (!alive) return;
          sessionsByName = Object.fromEntries(sessions.map(session => [session.name, session]));
          setSessionDirectory(sessionsByName);
          ids = Object.fromEntries(sessions.flatMap((session) => (
            !session.projectOwned && names.includes(session.name) ? [[session.name, session.id] as const] : []
          )));
          const removed = names.filter(name => cached.ids[name] && (ids[name] !== cached.ids[name]
            || cached.sessions[name]?.backend !== sessionsByName[name]?.backend
            || cached.sessions[name]?.epoch !== sessionsByName[name]?.epoch
            || cached.sessions[name]?.logicalId !== sessionsByName[name]?.logicalId));
          dropSessions(removed);
        }
        const beforeRead = topologyCache.current.windows;
        const fetchedAt = { ...topologyCache.current.fetchedAt };
        const targets = expanded.filter((name) => {
          if (!ids[name]) return false;
          // A transfer can expand the destination and change both lists in the same render.
          if (orderChanged) return true;
          const sessionIdentityChanged = ids[name] !== cached.ids[name];
          if (requested.size && !expansionChanged) return requested.has(name) || !beforeRead[name] || sessionIdentityChanged;
          if (expansionChanged) {
            // Toggling one Session must not refresh another already-visible
            // Session. A newly opened Session is the only active target; an
            // absent cache is still fetched so an interrupted first load can
            // recover without requiring a second toggle.
            return requested.has(name) || newlyExpanded.has(name) || !beforeRead[name] || sessionIdentityChanged;
          }
          return !beforeRead[name] || now - (fetchedAt[name] || 0) >= DRAWER_FRESH_MS || sessionIdentityChanged;
        });
        const rows = targets.length ? await requestSessionWindows(targets, ids) : [];
        if (!alive) return;
        // Workspace polling can publish a newer outline while this batch is in flight.
        const windows = { ...topologyCache.current.windows };
        if (targets.length) {
          const fetchedNow = Date.now();
          const refreshed: TmuxWindow[] = [];
          targets.forEach((name, index) => {
            const row = rows[index];
            // A missing response is not an authoritative empty list.
            if (!row || row.session.projectOwned || windows[name] !== beforeRead[name]) return;
            windows[name] = row.windows;
            fetchedAt[name] = fetchedNow;
            refreshed.push(...row.windows);
          });
          applyOutlinePanes(windows, refreshed);
        }
        // Publish one complete outline. Never reveal parent rows while the initial
        // expanded children are still in flight; retain the previous outline on refresh.
        topologyCache.current = { ids, sessions: sessionsByName, sessionsAt: sessionsStale ? Date.now() : cached.sessionsAt, windows, fetchedAt, orderVersion: windowOrderVersion };
        setSessionWindows(windows);
        setSessionsReady(true);
        for (const name of requested) structureRefreshSessionsRef.current.delete(name);
      } catch (error) {
        if (alive) {
          for (const name of requested) structureRefreshSessionsRef.current.delete(name);
          setIdentitySourceRevision(revision => revision + 1);
          setTopologyError(error instanceof Error ? error.message : String(error));
        }
      }
    })();
    return () => { alive = false; };
  }, [open, boundKey, expandedKey, retry, windowOrderVersion]);

  const identityWindows = Object.entries(sessionWindows).flatMap(([name, windows]) =>
    name !== mirroredSession && bound.includes(name) && !isRexSessionBinding(name) ? windows.map(window => ({...window,
      paneList: name === currentSessionName && window.id === currentWindowId && currentPanes.length
        ? [...currentPanes] : windowPanes[window.id]?.panes ?? window.paneList ?? []})) : []);
  const visibleWindowIds = new Set(Object.entries(sessionWindows).flatMap(([name, windows]) =>
    bound.includes(name) && expandedSessions.has(name) ? windows.map(window => window.id) : []));
  const visibleIdentityWindows = identityWindows.filter(window => visibleWindowIds.has(window.id));
  const windowSessions = Object.fromEntries(Object.entries(sessionWindows).flatMap(([name, windows]) =>
    windows.map(window => [window.id, JSON.stringify([name,topologyCache.current.ids[name]])])));
  const visibleIdentityWindowsRef = useRef(visibleIdentityWindows);
  visibleIdentityWindowsRef.current = visibleIdentityWindows;
  useNavigationIdentityRefresh({
    windows: identityWindows,
    targetWindowIds: [...visibleWindowIds],
    windowSessions,
    excludedWindowId: currentWindowKnown && currentPanes.length ? currentWindowId : null,
    confirmation: currentWindowKnown && !topologyError ? currentIdentityConfirmation : undefined,
    confirmationScope: JSON.stringify([navigationConfirmationScope,identitySourceRevision]),
    runs: navigationRuns,
    runsLoaded: navigationRunsLoaded,
    enabled: open && sessionsReady && navigationIdentityReady,
    scope: JSON.stringify([open, rootView, boundKey, expandedKey, windowOrderVersion, currentSessionName, currentWindowId]),
    onStructureMismatch: expected => {
      if (!open) return;
      const live = visibleIdentityWindowsRef.current.find(window => window.id === expected.id);
      if (!live || navigationStructure(live) !== navigationStructure(expected)) return;
      const name = Object.entries(sessionWindows).find(([session, windows]) => bound.includes(session)
        && expandedSessions.has(session) && windows.some(window => window.id === expected.id))?.[0];
      if (!name || structureRefreshSessionsRef.current.has(name)) return;
      structureRefreshSessionsRef.current.add(name);
      const cached = topologyCache.current;
      topologyCache.current = {...cached, fetchedAt: {...cached.fetchedAt, [name]: 0}};
      setRetry(value => value + 1);
    },
    onIdentity: (expected, fresh) => {
      const live = visibleIdentityWindowsRef.current.find(window => window.id === expected.id);
      if (!live || navigationStructure(live) !== navigationStructure(expected)) return;
      const detailsAt = hasPaneDetails(fresh) ? Date.now() : undefined;
      setWindowPanes(current => {
        const previous = current[expected.id]?.panes;
        if (!previous) return current;
        const panes = mergeNavigationIdentity(previous, expected.paneList ?? [], fresh);
        if (!panes && detailsAt === undefined) return current;
        return { ...current, [expected.id]: {
          panes: panes ?? previous, ...(detailsAt === undefined ? {} : { detailsAt }),
        } };
      });
    },
  });

  const toggleSession = (name: string): void => {
    setExpandedPreferences((current) => ({ ...current, [name]: !expandedSessions.has(name) }));
  };
  const loadWindowPanes = (window: TmuxWindow, retry = false): void => {
    if (retry && paneRequestRef.current?.incomplete) {
      const name = Object.keys(sessionWindows).find(key => sessionWindows[key]?.some(row => row.id === window.id));
      if (name) {
        structureRefreshSessionsRef.current.add(name);
        setRetry(value => value + 1);
      }
    }
    const request = { ...window, incomplete: false };
    paneRequestRef.current = request;
    setPaneErrorWindow(null);
    const cached = windowPanes[window.id];
    if (!retry && cached?.detailsAt !== undefined && Date.now() - cached.detailsAt < DRAWER_FRESH_MS
      && cached.panes.length === window.panes) {
      setPaneLoadingWindow(null);
      return;
    }
    setPaneLoadingWindow(window.id);
    void getPanes(window.id, { fresh: true }).then((panes) => {
      if (paneRequestRef.current !== request) return;
      if (panes.length < window.panes || new Set(panes.map(pane => pane.id)).size !== panes.length) {
        request.incomplete = true;
        throw new Error('Incomplete pane details');
      }
      const detailsAt = Date.now();
      setWindowPanes(current => ({ ...current, [window.id]: { panes, detailsAt } }));
      setPaneLoadingWindow(null);
    }).catch(() => {
      if (paneRequestRef.current !== request) return;
      setPaneLoadingWindow(null);
      setPaneErrorWindow(window.id);
    });
  };
  const togglePanePicker = (event: SyntheticEvent, window: TmuxWindow): void => {
    event.stopPropagation();
    if (window.panes <= 1) return;
    if (openPaneWindow === window.id) {
      paneRequestRef.current = null;
      setOpenPaneWindow(null);
      setPaneLoadingWindow(null);
      setPaneErrorWindow(null);
      return;
    }
    setOpenPaneWindow(window.id);
    loadWindowPanes(window);
  };
  useLayoutEffect(() => {
    if (!openPaneWindow) {
      setPaneMenuPosition(null);
      return undefined;
    }
    const place = (): void => {
      const trigger = paneTriggerRefs.current[openPaneWindow];
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const menu = paneMenuRef.current;
      const width = menu?.offsetWidth || 220;
      const paneCount = windowPanes[openPaneWindow]?.panes.length || 0;
      const height = menu?.offsetHeight || Math.min(360, 48 + paneCount * 44);
      const margin = 8;
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
      let top = rect.bottom + 6;
      if (top + height + margin > window.innerHeight) {
        top = Math.max(margin, rect.top - height - 6);
      }
      setPaneMenuPosition((current) => (
        current && current.top === top && current.left === left ? current : { top, left }
      ));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [openPaneWindow, paneErrorWindow, paneLoadingWindow, paneMenuPosition?.left, paneMenuPosition?.top, windowPanes]);

  useEffect(() => {
    if (!openPaneWindow) return undefined;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target;
      const trigger = paneTriggerRefs.current[openPaneWindow];
      if (target instanceof Node && (trigger?.contains(target) || paneMenuRef.current?.contains(target))) return;
      paneRequestRef.current = null;
      setOpenPaneWindow(null);
      setPaneLoadingWindow(null);
      setPaneErrorWindow(null);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer, true);
  }, [openPaneWindow]);

  useEffect(() => {
    if (open) return;
    paneRequestRef.current = null;
    setOpenPaneWindow(null);
    setPaneLoadingWindow(null);
    setPaneErrorWindow(null);
  }, [open]);
  const drawerWidth = drawerRef.current?.getBoundingClientRect().width || 360;
  const backdropOpacity = swipeOffset === null
    ? (open ? 1 : 0)
    : (open ? 1 + swipeOffset / drawerWidth : swipeOffset / drawerWidth);
  const menuSessionIndex = menuSession ? visibleBound.indexOf(menuSession) : -1;
  const previousSession = visibleBound[menuSessionIndex - 1];
  const nextSession = menuSessionIndex === -1 ? undefined : visibleBound[menuSessionIndex + 1];
  let paneMenuSessionName: string | null = null;
  let paneMenuWindow: TmuxWindow | null = null;
  if (openPaneWindow) {
    for (const [name, windows] of Object.entries(sessionWindows)) {
      if (!bound.includes(name) || !hasCurrentRexTopology(name)) continue;
      const target = windows.find((window) => window.id === openPaneWindow);
      if (target) {
        paneMenuSessionName = name;
        paneMenuWindow = target;
        break;
      }
    }
  }
  const paneMenuPanes = paneMenuWindow && paneMenuSessionName === currentSessionName
    && paneMenuWindow.id === currentWindowId && currentPanes.length
    ? currentPanes : paneMenuWindow ? windowPanes[paneMenuWindow.id]?.panes || EMPTY_PANES : EMPTY_PANES;
  const hasProjects = projectsReady && orderedProjects.length > 0;
  const hasSessions = sessionsReady && visibleBound.length > 0;
  const empty = !hasProjects && !hasSessions && !orphans.length && !topologyError && (!projectError || !boundProjectIds.length)
    && (projectsReady || !boundProjectIds.length) && (sessionsReady || !bound.length);
  const menuProject = orderedProjects.find(project => project.id === menuProjectId);
  // Touch navigation keeps creation in the + sheet. Desktop also offers it via right-click.
  const showCreationActions = desktopNavigation || !onAddProjectItem;
  const menuRoles = menuProject && projectAgents.states[menuProject.id];
  const menuTerminals = menuProject && terminals.states[menuProject.id];
  const memberError = (id: string) => {
    const agentError = projectAgents.states[id]?.error;
    const terminalError = terminals.states[id]?.error;
    if (!agentError && !terminalError) return null;
    return <div className="workspace-load-error" role="alert">
      <span>{[...new Set([agentError, terminalError].filter(Boolean))].join(' ')}</span>
      <button type="button" onClick={() => {
        if (agentError) void projectAgents.refresh(id);
        if (terminalError) void terminals.refresh(id);
      }}>{t('common.retry')}</button>
    </div>;
  };
  const addButton = (kind: 'project' | 'session', label: string, action: () => void) => (
    <button type="button" className={`${desktopNavigation ? 'drawer-group-add' : 'drawer-bind'} drawer-add-${kind}`}
      aria-label={label} title={desktopNavigation ? label : undefined} onClick={action}>
      <PlusIcon />{!desktopNavigation && <span>{label}</span>}
    </button>
  );
  const addProjectButton = addButton('project', t('project.add'), () => {
    setAddingProject(true);
    if (projectsReady && !catalogLoading && !projectError) setProjectRetry(value => value + 1);
  });
  const addSessionButton = addButton('session', t('drawer.bind'), onBind);
  const menuProjectIndex = menuProject ? orderedProjects.indexOf(menuProject) : -1;
  return (
    <>
      <div id="session-drawer" ref={drawerRef} data-desktop-mode={desktopMode} data-navigation={desktopNavigation ? "desktop" : undefined}
        role="navigation" aria-label={t('drawer.title')}
        {...(!open ? { inert: '' as const } : {})}
        {...desktopHover}
        className={`drawer ${open ? 'open' : ''}${swipeOffset !== null ? ' is-dragging' : ''}`} style={swipeOffset === null ? (desktopNavigation ? density.style : undefined) : { transform: `translateX(calc(${open ? '0px' : '-100%'} + ${swipeOffset}px))` }} onContextMenu={(event) => event.preventDefault()}>
        <div className="drawer-list">
        <div className="drawer-fixed-header">
        <div className="drawer-brand">
            <img src="/icons/logo.svg" alt="" aria-hidden="true" draggable={false} />
            <strong className="handmux-wordmark drawer-brand-wordmark">hand<span>mux</span></strong>
            {reloadRequired && <button type="button" className="drawer-reload" onClick={onReloadApp}
              aria-label={t('app.serverUpdatedReload')} title={t('app.serverUpdatedReload')}>
              <RefreshIcon />
              <span className="drawer-reload-dot" aria-hidden="true" />
            </button>}
            <button type="button" className="drawer-settings" onClick={onOpenSettings} aria-label={t('app.settings')} title={t('app.settings')}><GearIcon /></button>
          </div>
        </div>
        <div ref={drawerScrollRef} className="drawer-scroll">
        <div ref={drawerScrollContentRef} className="drawer-scroll-content" {...navigation.controls}>
          {empty && !desktopNavigation && <div className="drawer-empty">{t('drawer.empty')}</div>}
          {(desktopNavigation || hasProjects) && <GroupHeading add={desktopNavigation && addProjectButton} label={t('project.root.projects')} count={orderedProjects.length}
            expanded={projectsExpanded} onToggle={() => setProjectsExpanded(value => !value)} />}
          {boundProjectIds.length > 0 && <>
              {projectsExpanded && !projectsReady && !projectError && <div className="session-sections session-sections-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
                {[0, 1].map(row => <div className="session-section-skeleton" key={row} aria-hidden="true"><div className="session-section-skeleton-row"><i /><i /></div><WindowSkeleton /></div>)}
              </div>}
              {projectError && <div className="workspace-load-error" role="alert"><span>{projectError}</span><button type="button" onClick={() => setProjectRetry(value => value + 1)}>{t('common.retry')}</button></div>}
              {hasProjects && projectsExpanded && <div className="session-sections" role="tree" aria-label={t('project.root.projects')}>
                {orderedProjects.map(project => {
                  const expanded = expandedProjects[project.id] !== false;
                  const agents = projectAgents.states[project.id];
                  const listings = terminals.states[project.id];
                  const roles = agents?.roles ?? [];
                  const snapshots = listings?.snapshots ?? [];
                  const items = roles.length || snapshots.length ? projectItems(project.id, roles, snapshots) : [];
                  const itemIds = items.map(item => item.id);
                  const itemLabels = desktopNavigation ? siblingLabels(items, item => item.name) : undefined;
                  const settled = agents?.loaded && listings?.loaded;
                  const failed = agents?.error || listings?.error;
                  const addItem = onAddProjectItem && <button type="button" className="session-section-new drawer-add-item"
                        aria-label={`${project.name} ${t('project.item.add')}`} title={t('project.item.add')}
                        onClick={event => { event.stopPropagation(); onAddProjectItem(project); }}><PlusIcon /></button>;
                  return <section key={project.id} data-project-id={project.id} className={`session-section${rootView === 'project' && project.id === currentProjectId ? ' is-current' : ''}`}>
                    <SectionHeader drag={navigation.bind('projects', project.id, projectIds, reorderProject)} name={project.name} expanded={expanded} icon={<><FolderIcon />
                      <DrawerInboxDot view={projectInboxViews[project.id]?.view} className="session-inbox-dot"/></>}
                      current={rootView === 'project' && project.id === currentProjectId && (currentProjectRoleId || currentProjectTerminalId
                        ? !expanded : !onSelectProject)}
                      onToggle={() => setExpandedProjects(rows => ({...rows, [project.id]: rows[project.id] === false}))}>
                      {desktopNavigation && addItem}
                      {onSelectProject && <button type="button" className="session-section-new"
                        aria-current={rootView === 'project' && project.id === currentProjectId && !currentProjectRoleId && !currentProjectTerminalId ? 'page' : undefined}
                        aria-label={`${project.name} ${t('project.page.open')}`} title={t('project.page.open')}
                        onClick={event => { event.stopPropagation(); onSelectProject(project); }}><HomeIcon /></button>}
                      {!desktopNavigation && addItem}
                      <button type="button" className="session-section-menu" aria-label={`${project.name} ${t('common.more')}`} title={t('common.more')}
                        onClick={event => { event.stopPropagation(); setProjectDeleteError(null); setMenuProjectId(project.id); }}><MoreHorizontalIcon /></button>
                    </SectionHeader>
                    <div {...(!expanded ? {inert:'' as const} : {})} className={`session-section-body${expanded ? ' is-open' : ''}`} aria-hidden={!expanded}>
                      <div className="session-window-list">
                        {expanded && !settled && !failed && !items.length && <WindowSkeleton />}
                        {expanded && menuProjectId !== project.id && memberError(project.id)}
                        {items.map(item => <ProjectItemRow key={item.id} item={item} label={itemLabels?.get(item.id) ?? item.name}
                          inboxView={item.kind==='agent'?projectInboxViews[project.id]?.agents[item.id]:projectInboxViews[project.id]?.terminals[item.id]}
                          current={rootView==='project' && project.id===currentProjectId && (item.kind==='agent'?item.id===currentProjectRoleId:item.id===currentProjectTerminalId)}
                          drag={settled && !failed ? navigation.bind('items:'+project.id, item.id, itemIds, (id, destination) => {
                            if (!reorderProjectItems(project.id, itemIds, id, destination)) projectToast.warning(t('app.moveFailed'));
                          }) : {}}
                          hidden={!expanded}
                          onSelect={()=>item.kind==='agent'?onSelectProjectAgent(project,item.role):onSelectProjectTerminal?.(project,item.snapshot)}
                          onManage={()=>item.kind==='agent'?onManageProjectAgent?.(project,item.role,roles,snapshots):onManageProjectTerminal?.(project,item.snapshot,items)} />)}
                        {expanded && settled && !failed && !items.length &&
                          <div className="session-window-row session-window-empty"><span className="session-window-label">{t('project.noEntries')}</span></div>}
                      </div>
                    </div>
                  </section>;
                })}
              </div>}
          </>}
          {(desktopNavigation || hasSessions) && <GroupHeading add={desktopNavigation && addSessionButton} label={t('drawer.standaloneSessions')} count={visibleBound.length}
            expanded={sessionsExpanded} onToggle={() => setSessionsExpanded(value => !value)} />}
          {sessionsExpanded && !sessionsReady && !topologyError && bound.length > 0 && (
            <div className="session-sections session-sections-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
              {bound.slice(0, 6).map((name) => <div className="session-section-skeleton" key={name} aria-hidden="true">
                <div className="session-section-skeleton-row"><i /><i /></div>
                {expandedSessions.has(name) && <WindowSkeleton />}
              </div>)}
            </div>
          )}
          {topologyError && <div className="workspace-load-error" role="alert">
            <span>{topologyError}</span><button type="button" onClick={() => { topologyCache.current.sessionsAt = 0; setRetry((value) => value + 1); }}>{t('common.retry')}</button>
          </div>}
          {hasSessions && sessionsExpanded && <div className="session-sections" role="tree" aria-label={t('drawer.standaloneSessions')}>
          {visibleBound.map((name) => {
            const session = topologyCache.current.sessions[name];
            const menuEntry = sessionDirectory[name] ?? session;
            const identity = menuEntry ?? { name };
            const label = terminalSessionLabel(identity);
            const canManage = terminalSessionCapabilities(identity).manage;
            const outline = hasCurrentRexTopology(name) ? sessionWindows[name] : undefined;
            const windowIds = outline?.map(item => item.id) ?? [];
            const windowLabels = desktopNavigation && outline ? siblingLabels(outline, terminalWindowLabel) : undefined;
            const expanded = expandedSessions.has(name);
            const transferSession = session && canManage && onTransferWindow && !session.projectOwned ? session : undefined;
            const sessionActions = <>
              {canManage && <button
                type="button"
                className="session-section-new"
                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation(); onNewWindow(name);
                }}
                aria-label={`${label} ${t('windowbar.newWindow')}`}
                title={t('windowbar.newWindow')}
              ><PlusIcon /></button>}
              <button
                type="button"
                className="session-section-menu"
                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation(); setMenuSession({ name, ...(menuEntry ? { session: menuEntry } : {}) });
                }}
                aria-label={`${label} ${t('common.more')}`}
                title={t('common.more')}
              ><MoreHorizontalIcon /></button>
            </>;
            return <section key={name} data-session-name={name}
              className={`session-section${name === currentSessionName ? ' is-current' : ''}`}>
              <SectionHeader drag={navigation.bind('sessions', name, visibleBound,
                onReorderSession && ((id, destination) => onReorderSession(visibleBound, id, destination)),
                transferSession && {session:transferSession, ...(!expanded ? {expand:() => {
                  setExpandedPreferences(current => ({...current, [name]:true}));
                }} : {})})} name={label} label={<TerminalSessionName session={identity} />}
                expanded={expanded} current={name === currentSessionName && (!expanded || !currentWindowKnown)}
                onToggle={() => toggleSession(name)} icon={<><SessionIcon /><DrawerInboxDot view={sessionInboxViews[name]} className="session-inbox-dot"/></>}>
                {sessionActions}
              </SectionHeader>
              <div className={`session-section-body${expanded ? ' is-open' : ''}`} aria-hidden={!expanded}
                {...(!expanded ? {inert:'' as const} : {})}>
                <div className="session-window-list">
                  {expandedSessions.has(name) && (session || sessionDirectory[name]) && !outline && !topologyError && <WindowSkeleton />}
                  {(outline || []).map((window) => {
                    const windowIsCurrent = name === currentSessionName && window.id === currentWindowId;
                    const windowIsPending = pendingWindow?.sessionName === name && pendingWindow.windowId === window.id;
                    const panePickerOpen = openPaneWindow === window.id;
                    const windowLabel = windowLabels?.get(window.id) ?? terminalWindowLabel(window);
                    const panes = windowIsCurrent && currentPanes.length ? currentPanes : windowPanes[window.id]?.panes || [];
                    const rememberedPaneId = getLastPane(window.id);
                    const paneTargetId = windowIsCurrent ? currentPaneId
                      : (rememberedPaneId && panes.some((pane) => pane.id === rememberedPaneId)
                        ? rememberedPaneId : window.activePaneId);
                    const paneIndex = Math.max(0, panes.findIndex((pane) => pane.id === paneTargetId));
                    const paneValue = paneSeq(paneIndex);
                    const singletonPlaceholder = window.panes === 1 && panes[0]?.renderable === false;
                    const selectedPaneInboxView = paneTargetId ? paneInboxViews[paneTargetId] : null;
                    const paneInboxView = window.panes > 1
                      ? nonDefaultPaneInboxView(panes, paneTargetId, paneInboxViews) : null;
                    return (
                      <div key={window.id} className="session-window-entry">
                        <div
                          data-session-name={name}
                          data-window-id={window.id}
                          title={windowLabel}
                          {...(session && canManage && (onReorderWindow || transferSession) ? navigation.bind(
                            JSON.stringify(['windows', session.id, session.name, session.epoch, session.logicalId]),
                            window.id, windowIds, onReorderWindow && ((id, destination) => onReorderWindow(session, windowIds, id, destination)),
                            transferSession && { session:transferSession, window }) : {})}
                          role="button"
                          aria-label={windowLabel}
                          aria-current={windowIsCurrent ? 'page' : undefined}
                          aria-busy={windowIsPending || undefined}
                          tabIndex={expanded ? 0 : -1}
                          className={`session-window-row ${windowIsCurrent ? 'is-current' : ''}`}
                          onClick={() => {
                            const sessionId = topologyCache.current.ids[name];
                            const windows = sessionWindows[name] || [];
                            if (!sessionId) return;
                            selectDrawerWindow({ session: session ?? { id: sessionId, name }, windows, window,
                              ...(paneTargetId ? { paneId: paneTargetId } : {}),
                              ...(panes.length ? { panes: [...panes] } : {}) });
                          }}
                          onKeyDown={(event) => {
                            if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                              event.preventDefault();
                              const sessionId = topologyCache.current.ids[name];
                              const windows = sessionWindows[name] || [];
                              if (!sessionId) return;
                              selectDrawerWindow({ session: session ?? { id: sessionId, name }, windows, window,
                                ...(paneTargetId ? { paneId: paneTargetId } : {}),
                                ...(panes.length ? { panes: [...panes] } : {}) });
                            }
                          }}
                        >
                          <DrawerInboxDot view={selectedPaneInboxView ?? (desktopNavigation ? paneInboxView : null)} className="session-window-inbox-dot"/>
                          <NavigationMark agent={navigationPaneAgent(panes.find(pane => pane.id === paneTargetId), windowAgents[window.id])} />
                          <span className="session-window-label">{windowLabel}</span>
                          <span className="session-window-actions">
                            {singletonPlaceholder && <span className="session-window-pane-value">{t('pane.unavailable')}</span>}
                            {!desktopNavigation && window.panes > 1 && <button
                              type="button"
                              className={`session-window-pane-trigger${panePickerOpen ? ' is-open' : ''}`}
                              ref={(element) => {
                                if (element) paneTriggerRefs.current[window.id] = element;
                                else delete paneTriggerRefs.current[window.id];
                              }}
                              aria-expanded={panePickerOpen}
                              aria-label={`${windowLabel} ${t('drawer.paneSwitcher')}`}
                              onClick={(event) => togglePanePicker(event, window)}
                              onKeyDown={(event) => event.stopPropagation()}
                            >
                              {paneInboxView && <span
                                className={`session-window-pane-inbox-dot ${paneInboxView}`}
                                role="img"
                                aria-label={VIEW_LABEL[paneInboxView]}
                              />}
                              <span className="session-window-pane-value">{paneValue || paneSeq(0)}</span><ChevronDownIcon />
                            </button>}
                            {canManage && <button type="button" className="session-window-menu" aria-label={`${windowLabel} ${t('common.more')}`} onClick={(event) => {
                              event.stopPropagation();
                              if (onTransferWindow) {
                                const sessions = visibleBound.flatMap(key => sessionDirectory[key] ?? []);
                                onManageWindow(name, window, session, sessionWindows[name] || [], sessions);
                              } else onManageWindow(name, window, session, sessionWindows[name] || []);
                            }}><MoreHorizontalIcon /></button>}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>;
          })}
          </div>}
          {orphans.length > 0 && (
            <div className="drawer-orphans">
              <button className="drawer-orphans-head" onClick={() => setOrphOpen((o) => !o)}>
                <span>{t('drawer.orphans.title', { n: orphans.length })}</span>
                <span className="drawer-orphans-caret">{orphOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}</span>
              </button>
              {orphOpen && (
                <>
                  <div className="drawer-orphans-hint">{t('drawer.orphans.hint')}</div>
                  {orphans.map((o) => {
                    // Directory hints cannot distinguish two processes sharing a project.
                    const shared = orphans.some(other => other.pid !== o.pid && other.cwd === o.cwd && other.agentLabel === o.agentLabel);
                    const disabled = !o.cwd;
                    return (
                      <div key={o.pid} className="drawer-orphan-row">
                        <div className="drawer-orphan-head">
                          <span className="drawer-orphan-cwd" title={o.cwd}>{o.cwdLabel || o.cwd || t('inbox.orphans.noSession')}</span>
                          <button
                            className="drawer-orphan-btn"
                            disabled={disabled}
                            title={disabled ? t('inbox.orphans.noSession') : undefined}
                            onClick={() => onTakeoverRequest?.(o)}
                          >
                            {t('inbox.orphans.takeover')}
                          </button>
                        </div>
                        <div className="drawer-orphan-meta">
                          {o.agentLabel && <span className="drawer-orphan-agent">{o.agentLabel}</span>}
                          {shared && <span>PID {o.pid}</span>}
                          {!!o.startedAt && <span className="drawer-orphan-time">{relTime(o.startedAt, Date.now())}</span>}
                        </div>
                      </div>
                    );
                  })}
                </>
          )}
          </div>
          )}
        </div>
        </div>
        </div>
        {!desktopNavigation && <div className="drawer-footer drawer-bind-footer">
          {addProjectButton}
          {addSessionButton}
        </div>}
      </div>
      {agentTarget && agentProject && <ProjectAgentSheet key={`${agentProject.id}:${agentTarget.role?.id ?? 'new'}`} project={agentProject} role={agentTarget.role}
        onClose={() => setAgentTarget(null)} onSaved={role => {
          projectAgents.record(role); onProjectAgentSaved?.(role); setExpandedProjects(rows => ({...rows, [role.projectId]: true}));
          setRevealedProject(role.projectId); setAgentTarget(null);
        }}/>}
      <AddProjectSheet open={addingProject} projects={projects} boundIds={boundProjectIds} loading={catalogLoading} catalogError={projectError} onRetry={() => setProjectRetry(value => value + 1)} onBind={bindProject} onSubmit={addProject} onClose={() => { if (!creatingProjectRef.current) setAddingProject(false); }} />
      {pendingTransfer && <LastWindowConfirmation move={pendingTransfer} onCancel={() => setPendingTransfer(null)}
        onMove={() => {
          const { source, target, window, before } = pendingTransfer;
          setPendingTransfer(null);
          void onTransferWindow?.(source, target, window, before, true);
        }} />}
      {paneMenuWindow && paneMenuPosition && paneMenuSessionName && <OverlayPortal>
        <div
          ref={paneMenuRef}
          {...desktopHover}
          className="dd-menu wt-menu drawer-pane-menu"
          role="listbox"
          aria-label={`${terminalWindowLabel(paneMenuWindow)} panes`}
          style={{ top: paneMenuPosition.top, left: paneMenuPosition.left }}
        >
          {paneLoadingWindow === paneMenuWindow.id && !paneMenuPanes.length && (
            <div className="drawer-pane-menu-loading" aria-hidden="true"><i /><i /></div>
          )}
          {paneErrorWindow === paneMenuWindow.id && <div className="drawer-pane-menu-error" role="alert">
            <span>{t('api.loadFailed')}</span>
            <button type="button" onClick={(event) => { event.stopPropagation(); loadWindowPanes(paneMenuWindow!, true); }}>{t('common.retry')}</button>
          </div>}
          {paneLoadingWindow !== paneMenuWindow.id && paneErrorWindow !== paneMenuWindow.id
            && !paneMenuPanes.length && <div className="drawer-pane-menu-empty">{t('drawer.panesEmpty')}</div>}
          {paneMenuPanes.map((pane, index) => {
            const paneIsCurrent = paneMenuSessionName === currentSessionName
              && paneMenuWindow!.id === currentWindowId && pane.id === currentPaneId;
            const paneView = paneInboxViews[pane.id];
            return <button
              type="button"
              role="option"
              aria-selected={paneIsCurrent}
              className={`dd-option${paneIsCurrent ? ' is-selected' : ''}`}
              key={pane.id}
              onClick={(event) => {
                event.stopPropagation();
                const sessionId = topologyCache.current.ids[paneMenuSessionName!];
                const windows = sessionWindows[paneMenuSessionName!] || [];
                if (!sessionId) return;
                setPendingWindow({ sessionName: paneMenuSessionName!, windowId: paneMenuWindow!.id });
                setOpenPaneWindow(null);
                onSelectSession({ session: topologyCache.current.sessions[paneMenuSessionName!] ?? { id: sessionId, name: paneMenuSessionName! }, windows, window: paneMenuWindow!, paneId: pane.id,
                  panes: [...paneMenuPanes], panesAreEnriched: true });
              }}
            >
              <span className="dd-option-label">
                <span className="dd-pane-seq" aria-hidden="true">{paneSeq(index)}</span>
                <NavigationMark agent={navigationPaneAgent(pane)} />
                <span className="dd-pane-cmd">{terminalPaneNavigationLabel(pane)}{paneView && <span className={`pane-menu-inbox-dot ${paneView}`} role="img" aria-label={VIEW_LABEL[paneView]} />}</span>
              </span>
              {paneIsCurrent && <span className="dd-check" aria-hidden="true">✓</span>}
            </button>;
          })}
        </div>
      </OverlayPortal>}
      {!desktop && <div
        className={`drawer-backdrop${open ? ' open' : ''}${swipeOffset !== null ? ' is-dragging' : ''}`}
        style={swipeOffset === null ? undefined : { opacity: Math.max(0, Math.min(1, backdropOpacity)) }}
        onClick={open ? onClose : undefined}
        aria-hidden="true"
      />}
      {renameTarget && <RenameModal className="project-management-dialog" closeIcon={<XIcon/>} key={renameTarget.id} open title={t('common.rename')} currentName={renameTarget.name}
        validateName={name => name.length > 0 && name.length <= 120} nameRule={t('project.nameRule')} lockWhileBusy
        onClose={() => { if (!projectActionBusyRef.current) setRenameTarget(null); }} onSubmit={saveProjectName} />}
      <ActionSheet management className={showCreationActions ? 'project-management-dialog drawer-project-menu' : 'project-management-dialog'} key={menuProjectId || 'no-project'} open={!!menuProject} title={t('project.manage')} subtitle={menuProject?.name || ''}
        onClose={() => { if (!projectActionBusyRef.current) { setMenuProjectId(null); setProjectDeleteError(null); } }}
        actions={menuProject ? [
          ...(showCreationActions ? [{key:'new-agent',icon:<AgentMark agent={null}/>,label:t('project.agent.create'),disabled:projectDeleteBusy,onClick:()=>{
            setMenuProjectId(null);
            if (onCreateProjectAgent) onCreateProjectAgent(menuProject);
            else setAgentTarget({projectId:menuProject.id,role:null});
          }}] : []),
          ...(showCreationActions && onCreateProjectTerminal ? [{key:'new-terminal',icon:<TerminalMark/>,label:t('project.terminal.new'),disabled:projectDeleteBusy,
            onClick:()=>{setMenuProjectId(null);onCreateProjectTerminal(menuProject);}}] : []),
          ...(showCreationActions && onAdoptProjectItem ? [
            {key:'adopt-agent',icon:<AgentMark agent={null}/>,label:t('project.agent.adopt'),disabled:projectDeleteBusy,
              onClick:()=>{setMenuProjectId(null);onAdoptProjectItem(menuProject,'agent');}},
            {key:'adopt-terminal',icon:<TerminalMark/>,label:t('project.terminal.adopt'),disabled:projectDeleteBusy,
              onClick:()=>{setMenuProjectId(null);onAdoptProjectItem(menuProject,'terminal');}},
          ] : []),
          ...(orderedProjects.length > 1 ? [[
            {key:'move-project-up',icon:<ArrowUpIcon />,label:t('app.moveLeft'),disabled:projectDeleteBusy || menuProjectIndex <= 0,onClick:()=>moveProject(menuProject.id,'up')},
            {key:'move-project-down',icon:<span className="drawer-order-icon-down"><ArrowUpIcon /></span>,label:t('app.moveRight'),disabled:projectDeleteBusy || menuProjectIndex >= orderedProjects.length-1,onClick:()=>moveProject(menuProject.id,'down')},
          ]] : []),
          {key:'rename',icon:<PencilIcon />,label:t('common.rename'),disabled:projectDeleteBusy,onClick:()=>{setRenameTarget(menuProject);setMenuProjectId(null);}},
          {key:'unbind',icon:<XIcon />,label:t('project.unbind'),disabled:projectDeleteBusy,onClick:()=>{
            localRemoval.current = menuProject.id;
            unbindProject(menuProject.id);
          }},
          {key:'delete',icon:<XIcon />,label:t('project.delete'),danger:true,confirm:true,confirmLabel:t('project.deleteConfirm'),disabled:projectDeleteBusy,onClick:()=>deleteProject(menuProject,'delete')},
          ...(canArchiveOnly(menuProject) ? [{key:'archive-only',icon:<FolderIcon />,label:t('project.archiveOnly'),danger:true,confirm:true,
            confirmLabel:t('project.archiveOnlyConfirm'),disabled:projectDeleteBusy,onClick:()=>deleteProject(menuProject,'archiveOnly')}] : []),
        ] : []}>
        {menuProject && <div className="settings-hint sheet-meta">
          <div>{menuProject.rootPath}</div>
          <div>{t('project.memberCounts', {
            count: menuRoles?.loaded && !menuRoles.error && !menuRoles.loading ? menuRoles.roles.length : '—',
            terminals: menuTerminals?.loaded && !menuTerminals.error && !menuTerminals.loading ? menuTerminals.snapshots.length : '—',
          })}</div>
        </div>}
        {menuProject && memberError(menuProject.id)}
        {projectDeleteError?.id === menuProject?.id && <div className="bind-error" role="alert">{projectDeleteError?.message}</div>}
      </ActionSheet>
      <ActionSheet management
        open={!!menuSession}
        title={t('app.manageSession')}
        subtitle={menuSession
          ? (isRexSessionBinding(menuSession) ? terminalSessionLabel(menuIdentity ?? { name: menuSession })
            : [menuSession, menuIdentity?.id].filter(Boolean).join(' · '))
          : ''}
        onClose={() => setMenuSession(null)}
        actions={menuSession ? [
          ...(visibleBound.length > 1 ? [[
            {
              key: 'move-session-up', icon: <ArrowUpIcon />, label: t('app.moveLeft'),
              disabled: previousSession === undefined,
              onClick: () => { if (previousSession !== undefined) onMoveSession(menuSession, 'up', previousSession); },
            },
            {
              key: 'move-session-down', icon: <span className="drawer-order-icon-down"><ArrowUpIcon /></span>, label: t('app.moveRight'),
              disabled: nextSession === undefined,
              onClick: () => { if (nextSession !== undefined) onMoveSession(menuSession, 'down', nextSession); },
            },
          ]] : []),
          ...(!menuIdentity || !terminalSessionCapabilities(menuIdentity).manage ? [] : [{ key: 'rename', icon: <PencilIcon />, label: t('common.rename'), onClick: () => { onRenameSession(menuIdentity); setMenuSession(null); } }]),
          { key: 'unbind', icon: <XIcon />, label: t('drawer.unbind'), onClick: () => { onUnbind(menuSession); setMenuSession(null); } },
          ...(!menuIdentity || !terminalSessionCapabilities(menuIdentity).manage ? [] : [{ key: 'delete', icon: <XIcon />, label: t('app.deleteSession'), danger: true, confirm: true, confirmLabel: t('app.deleteSessionConfirm'), onClick: () => { onDeleteSession(menuIdentity); setMenuSession(null); } }]),
        ] : []}
      />
    </>
  );
}

function ProjectItemRow({drag,item,label,hidden,current,inboxView,onSelect,onManage}:{drag:RowDrag;item:ProjectItem;label:string;hidden:boolean;current:boolean;inboxView:InboxView|null|undefined;onSelect:()=>void;onManage:()=>void}) {
  return <div {...drag} title={label} data-project-agent-id={item.kind==='agent'?item.id:undefined} data-project-terminal-id={item.kind==='terminal'?item.id:undefined} className={`session-window-row${current?' is-current':''}`} aria-current={current?'page':undefined} role="button" tabIndex={hidden?-1:0}
    onClick={onSelect} onKeyDown={event=>{if(event.target===event.currentTarget && (event.key==='Enter'||event.key===' ')){event.preventDefault();onSelect();}}}>
    <DrawerInboxDot view={inboxView} className="session-window-inbox-dot"/>
    <>{item.kind==='agent'?<AgentMark agent={item.role.agentId}/>:<TerminalMark/>}</><span className="session-window-label">{label}</span>
    <div className="session-window-actions"><button type="button" className="session-window-menu" tabIndex={hidden?-1:0}
      aria-label={`${label} ${t('common.more')}`} title={t('common.more')}
      onClick={event=>{event.stopPropagation();onManage();}}><MoreHorizontalIcon /></button></div>
  </div>;
}
