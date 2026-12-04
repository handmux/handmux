import {useId, useLayoutEffect, useRef, useState, useCallback, type KeyboardEvent, type ReactNode} from 'react';
import {t} from '../i18n';
import {AgentMark, MoreHorizontalIcon, PlusIcon, TerminalMark} from '../components/icons.jsx';
import {formatRelativeTime} from '../format.js';
import {usePollingLoop} from '../hooks/usePollingLoop.js';
import type {InboxView, ProjectInboxStatus} from '../inbox.js';
import {getProjectResourceStatus} from './api.js';
import type {ProjectResourceStatus, ProjectResourceStatuses} from './contracts.js';
import type {ProjectItem} from './projectItems.js';

const TABS = [
  {id: 'tasks', label: 'project.tasks'},
  {id: 'resources', label: 'project.page.resources'},
  {id: 'settings', label: 'project.page.settings'},
] as const;
export type ProjectTab = typeof TABS[number]['id'];
export type ProjectScrollPositions = Record<ProjectTab, number>;

interface ResourceListState {
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface ProjectPageProps {
  projectId: string;
  statusRefresh?: number;
  inboxStatus?: ProjectInboxStatus | undefined;
  settingsContent?: (onLoaded:()=>void)=>ReactNode;
  tab: ProjectTab;
  scrollPositions: ProjectScrollPositions;
  onTabChange: (tab: ProjectTab) => void;
  onScrollChange: (tab: ProjectTab, scrollTop: number) => void;
  items: readonly ProjectItem[];
  agentsState: ResourceListState | undefined;
  terminalsState: ResourceListState | undefined;
  resourceRecovery?: {message: string; retry: () => void} | null;
  onSelectItem: (item: ProjectItem) => void;
  onManageItem: (item: ProjectItem) => void;
  onAddAgent: () => void;
  onAddTerminal: () => void;
}

const STATUS_LABELS = {
  unstarted: 'project.resource.unstarted',
  idle: 'chat.status.idle',
  running: 'project.resource.running',
  stopped: 'project.resource.stopped',
  done: 'inbox.done',
  needs: 'inbox.view.needs',
  error: 'inbox.view.error',
} as const;

function statusLabel(status: ProjectResourceStatus['status'], inboxView: InboxView | undefined) {
  const shown = inboxView === 'needs' || inboxView === 'error' ? inboxView : status;
  return shown && STATUS_LABELS[shown] && <span className={`project-resource-status ${shown}`}>{t(STATUS_LABELS[shown])}</span>;
}

function resourceDescription(description: string, activityAt?: number) {
  const now = Date.now();
  const date = typeof activityAt === 'number' && activityAt > 0 && activityAt <= 8.64e15 ? new Date(activityAt) : null;
  const relativeTime = date ? formatRelativeTime(date.getTime(), now) : '';
  return <span className={`project-resource-detail${description ? '' : ' is-empty'}`}>
    <span className="project-resource-description" title={description || undefined}>
      {description || t('project.resource.noDescription')}
    </span>
    {relativeTime && date && <time className="project-resource-time" dateTime={date.toISOString()}>
      {now - date.getTime() < 60_000 ? t('pushInbox.justNow') : relativeTime}
    </time>}
  </span>;
}

function ResourceSection({id, title, count, state, emptyLabel, addLabel, onAdd, children}: {
  id: string;
  title: string;
  count: number;
  state: ResourceListState | undefined;
  emptyLabel: string;
  addLabel: string;
  onAdd: () => void;
  children: ReactNode;
}) {
  const initialLoading = !state?.loaded && !state?.error && count === 0;
  return <section className="project-resource-section" aria-labelledby={id}>
    <div className="project-resource-section-head">
      <h2 id={id}>{title}{state?.loaded && <span className="project-resource-count">{count}</span>}</h2>
      <button type="button" className="project-resource-add" aria-label={addLabel} title={addLabel} onClick={onAdd}>
        <PlusIcon />
      </button>
    </div>
    <div className="project-resource-list">
      {children}
      {initialLoading && <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
        {[0, 1].map(row => <div key={row} className="bind-session-skeleton-row" aria-hidden="true"><i /><i /><i /></div>)}
      </div>}
      {state?.loaded && count === 0 && <p className="project-resource-empty">{emptyLabel}</p>}
    </div>
  </section>;
}

function AgentCard({item, presentation, inboxView, onOpen, onManage}: {
  item: Extract<ProjectItem, {kind: 'agent'}>;
  presentation: ProjectResourceStatus | undefined;
  inboxView: InboxView | undefined;
  onOpen: () => void;
  onManage: () => void;
}) {
  const responsibilities = item.role.responsibilities.trim();
  return <article className="project-resource-card project-agent-card">
    <button type="button" className="project-resource-open" onClick={onOpen}>
      <AgentMark agent={item.role.agentId} />
      <span className="project-resource-copy">
        <span className="project-resource-headline">
          <span className="project-resource-name" title={item.name}>{item.name}</span>
          {statusLabel(presentation?.status, inboxView)}
        </span>
        {resourceDescription(responsibilities, presentation?.activityAt)}
      </span>
    </button>
    <button type="button" className="project-resource-menu" aria-label={t('project.page.itemMenu', {name: item.name})}
      onClick={onManage}><MoreHorizontalIcon /></button>
  </article>;
}

function TerminalCard({item, presentation, inboxView, onOpen, onManage}: {
  item: Extract<ProjectItem, {kind: 'terminal'}>;
  presentation: ProjectResourceStatus | undefined;
  inboxView: InboxView | undefined;
  onOpen: () => void;
  onManage: () => void;
}) {
  const description=item.snapshot.terminal.description?.trim()??'';
  return <article className="project-resource-card project-terminal-card">
    <button type="button" className="project-resource-open" onClick={onOpen}>
      <TerminalMark />
      <span className="project-resource-copy">
        <span className="project-resource-headline">
          <span className="project-resource-name" title={item.name}>{item.name}</span>
          {statusLabel(presentation?.status, inboxView)}
        </span>
        {resourceDescription(description, presentation?.activityAt)}
      </span>
    </button>
    <button type="button" className="project-resource-menu" aria-label={t('project.page.itemMenu', {name: item.name})}
      onClick={onManage}><MoreHorizontalIcon /></button>
  </article>;
}

export default function ProjectPage({projectId, statusRefresh, inboxStatus, settingsContent, tab, scrollPositions, onTabChange, onScrollChange,
  items, agentsState, terminalsState, resourceRecovery, onSelectItem, onManageItem, onAddAgent, onAddTerminal}: ProjectPageProps) {
  const id = useId();
  const [status, setStatus] = useState<ProjectResourceStatuses | null>(null);
  const showResources = tab === 'resources' && items.length > 0;
  useLayoutEffect(() => { setStatus(null); }, [projectId, showResources]);
  usePollingLoop({
    fetch: () => getProjectResourceStatus(projectId),
    apply: setStatus,
    intervalMs: 5_000,
    enabled: showResources,
    deps: [projectId, statusRefresh],
  });
  const [settingsLoaded,setSettingsLoaded]=useState(false);
  const onSettingsLoaded=useCallback(()=>setSettingsLoaded(true),[]);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const panels = useRef<Partial<Record<ProjectTab, HTMLDivElement>>>({});
  const restoring = useRef<{tab: ProjectTab; top: number; applied: number} | null>(null);
  // Wait for initial resource lists before accepting a clamped position. Once restored, background
  // list updates must not move the reader back to the previously remembered position.
  useLayoutEffect(() => {
    restoring.current = {tab, top: scrollPositions[tab], applied: 0};
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps -- capture once per tab entry
  useLayoutEffect(() => {
    const pending = restoring.current;
    const panel = panels.current[tab];
    if (!pending || pending.tab !== tab || !panel) return;
    panel.scrollTop = pending.top;
    pending.applied = panel.scrollTop;
    if (Math.abs(panel.scrollTop - pending.top) < 1
      || (tab==='settings' ? (!settingsContent||settingsLoaded) : tab !== 'resources' || (agentsState?.loaded && terminalsState?.loaded))) restoring.current = null;
  }, [tab, items, agentsState?.loaded, terminalsState?.loaded, settingsContent, settingsLoaded]);
  const agents = items.filter(item => item.kind === 'agent');
  const terminals = items.filter(item => item.kind === 'terminal');
  const changeTab = (next: ProjectTab): void => {
    if (next === tab) return;
    if (!restoring.current) onScrollChange(tab, panels.current[tab]?.scrollTop ?? scrollPositions[tab]);
    onTabChange(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % TABS.length; break;
      case 'ArrowLeft': next = (index + TABS.length - 1) % TABS.length; break;
      case 'Home': next = 0; break;
      case 'End': next = TABS.length - 1; break;
      default: return;
    }
    event.preventDefault();
    changeTab(TABS[next]!.id);
    buttons.current[next]?.focus();
  };

  return (
    <div className="pane-surface-page project-content">
      <div className="cmd-seg project-content-tabs" role="tablist" aria-label={t('project.page.title')}>
        {TABS.map((item, index) => <button key={item.id} type="button"
          ref={button => {buttons.current[index] = button;}}
          id={`${id}-tab-${item.id}`} role="tab" aria-selected={tab === item.id}
          aria-controls={`${id}-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
          className={`cmd-seg-btn${tab === item.id ? ' on' : ''}`}
          onClick={() => changeTab(item.id)} onKeyDown={event => onKeyDown(event, index)}>
          {t(item.label)}
        </button>)}
      </div>
      {TABS.map(item => <div key={item.id} id={`${id}-panel-${item.id}`}
        ref={panel => {if (panel) panels.current[item.id] = panel; else delete panels.current[item.id];}}
        onScroll={event => {
          if (tab !== item.id) return;
          const top = event.currentTarget.scrollTop;
          if (restoring.current && Math.abs(top - restoring.current.applied) < 1) return;
          restoring.current = null;
          onScrollChange(item.id, top);
        }}
        className="project-content-panel" role="tabpanel" aria-labelledby={`${id}-tab-${item.id}`}
        hidden={tab !== item.id} tabIndex={tab === item.id ? 0 : -1}>
        {item.id === 'resources' ? <div className="project-resources">
          {resourceRecovery && <div className="agent-conversation-state" role="status">
            <p>{resourceRecovery.message}</p>
            <button type="button" className="fontbtn" onClick={resourceRecovery.retry}>{t('common.retry')}</button>
          </div>}
          <ResourceSection id={`${id}-agents`} title={t('project.page.agents')} count={agents.length}
            state={agentsState} emptyLabel={t('project.agent.empty')} addLabel={t('project.agent.add')} onAdd={onAddAgent}>
            {agents.map(resource => <AgentCard key={resource.id} item={resource}
              presentation={status?.agents[resource.id]} inboxView={inboxStatus?.agents[resource.id]}
              onOpen={() => {
                onScrollChange(tab, panels.current[tab]?.scrollTop ?? scrollPositions[tab]);
                onSelectItem(resource);
              }} onManage={() => onManageItem(resource)} />)}
          </ResourceSection>
          <ResourceSection id={`${id}-terminals`} title={t('project.page.terminals')} count={terminals.length}
            state={terminalsState} emptyLabel={t('project.page.noTerminals')} addLabel={t('project.terminal.add')} onAdd={onAddTerminal}>
            {terminals.map(resource => <TerminalCard key={resource.id} item={resource}
              presentation={status?.terminals[resource.id]} inboxView={inboxStatus?.terminals[resource.id]}
              onOpen={() => {
                onScrollChange(tab, panels.current[tab]?.scrollTop ?? scrollPositions[tab]);
                onSelectItem(resource);
              }} onManage={() => onManageItem(resource)} />)}
          </ResourceSection>
        </div> : item.id === 'settings' && settingsContent ? settingsContent(onSettingsLoaded) : <div className="agent-conversation-state project-content-placeholder">{t('project.comingSoonHint')}</div>}
      </div>)}
    </div>
  );
}
