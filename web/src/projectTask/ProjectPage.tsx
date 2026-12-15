import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import {t} from '../i18n';
import {AgentMark, ChevronRightIcon, GearIcon, GitIcon, MoreHorizontalIcon, PlusIcon, TerminalMark} from '../components/icons.jsx';
import {gitBranches, gitLog} from '../api.js';
import {formatRelativeTime} from '../format.js';
import {parseGitBranches, parseGitLog, type GitBranch, type GitCommitSummary} from '../gitContracts.js';
import {usePollingLoop} from '../hooks/usePollingLoop.js';
import {VIEW_LABEL, type InboxView, type ProjectInboxStatus} from '../inbox.js';
import {getProjectResourceStatus} from './api.js';
import type {ProjectResourceStatus, ProjectResourceStatuses} from './contracts.js';
import type {ProjectItem} from './projectItems.js';

interface ResourceListState {
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface ProjectPageProps {
  projectId: string;
  description: string;
  repositoryRoot: string | null;
  onOpenGit: () => void;
  descriptionExpanded?: boolean;
  onDescriptionExpandedChange?: (expanded: boolean) => void;
  statusRefresh?: number;
  inboxStatus?: ProjectInboxStatus | undefined;
  scrollTop: number;
  onScrollChange: (scrollTop: number) => void;
  settingsButtonRef?: RefObject<HTMLButtonElement>;
  onOpenSettings: () => void;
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
  stopped: 'project.resource.stopped',
} as const;

function statusLabel(status: ProjectResourceStatus['status'], inboxView: InboxView | undefined) {
  const shown = inboxView === 'needs' || inboxView === 'error' ? inboxView : status;
  if (shown === 'running' || shown === 'done' || shown === 'needs' || shown === 'error') {
    const view = shown === 'running' ? 'working' : shown;
    return <span className={`project-resource-status inbox-chip ${view}`}>{VIEW_LABEL[view]}</span>;
  }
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
      <h2 id={id}>{title}</h2>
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

function ProjectGitSummary({repositoryRoot, onOpenGit}: {repositoryRoot: string; onOpenGit: () => void}) {
  const [branch, setBranch] = useState<GitBranch | null>(null);
  const [latest, setLatest] = useState<GitCommitSummary | 'loading' | 'unavailable' | null>('loading');
  useEffect(() => {
    let active = true;
    void gitBranches(repositoryRoot).then(response => {
      if (active) setBranch(parseGitBranches(response).find(branch => branch.current) ?? null);
    }).catch(() => {
      if (active) setBranch(null);
    });
    void gitLog(repositoryRoot, {limit: 1}).then(response => {
      if (active) setLatest(parseGitLog(response)[0] ?? null);
    }).catch(() => {
      if (active) setLatest('unavailable');
    });
    return () => { active = false; };
  }, [repositoryRoot]);

  const tracking = branch?.upstream && !branch.upstreamGone ? branch : null;
  const comparison = tracking ? [tracking.upstream,
    t('project.page.gitAhead', {count: tracking.ahead}),
    t('project.page.gitBehind', {count: tracking.behind}),
  ].join(' · ') : undefined;
  const commit = typeof latest === 'object' ? latest : null;
  const subject = commit ? commit.subject || commit.short
    : t(latest === 'loading' ? 'common.loading' : latest === 'unavailable' ? 'git.errReadRepo' : 'git.noCommits');

  return <button type="button" className="project-overview-git" onClick={onOpenGit}>
    <GitIcon />
    <span className="project-overview-git-copy">
      <span className="project-overview-git-line">
        <span className="project-overview-branch" title={branch?.name}>{branch?.name ?? 'Git'}</span>
        {tracking && <span className="project-overview-difference" role="img" aria-label={comparison} title={comparison}>
          <span aria-hidden="true" className={tracking.ahead ? 'git-ahead' : undefined}>↑{tracking.ahead}</span>
          <span aria-hidden="true" className={tracking.behind ? 'git-behind' : undefined}>↓{tracking.behind}</span>
        </span>}
      </span>
      <span className="project-overview-git-line">
        <span className="project-overview-subject" title={commit ? subject : undefined}>{subject}</span>
        {commit?.relDate && <span className="project-overview-date">{commit.relDate}</span>}
      </span>
    </span>
    <ChevronRightIcon />
  </button>;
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

export default function ProjectPage({projectId, description, repositoryRoot, onOpenGit, descriptionExpanded = false, onDescriptionExpandedChange,
  statusRefresh, inboxStatus, scrollTop, onScrollChange, settingsButtonRef, onOpenSettings, items,
  agentsState, terminalsState, resourceRecovery, onSelectItem, onManageItem, onAddAgent, onAddTerminal}: ProjectPageProps) {
  const id = useId();
  const descriptionRef = useRef<HTMLParagraphElement>(null);
  const [measurement, setMeasurement] = useState<{content: string; overflowing: boolean} | null>(null);
  const [expanded, setExpanded] = useState(descriptionExpanded);
  const content = description?.trim() ?? '';
  const descriptionReady = !content || measurement?.content === content;
  const overflowing = descriptionReady && measurement?.overflowing;
  useLayoutEffect(() => {
    const node = descriptionRef.current;
    if (!node) return;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
      const next = node.scrollHeight > lineHeight * 3 + 1;
      setMeasurement(previous => previous?.content === content && previous.overflowing === next
        ? previous : {content, overflowing: next});
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [content]);

  const [status, setStatus] = useState<ProjectResourceStatuses | null>(null);
  const hasResources = items.length > 0;
  useLayoutEffect(() => { setStatus(null); }, [projectId, hasResources]);
  usePollingLoop({
    fetch: () => getProjectResourceStatus(projectId, 'fresh'),
    fetchInterval: () => getProjectResourceStatus(projectId),
    apply: setStatus,
    intervalMs: 5_000,
    enabled: hasResources,
    deps: [projectId, statusRefresh],
  });
  const scroller = useRef<HTMLElement>(null);
  const restoring = useRef<{top: number; applied: number} | null>(null);
  // Measure the description and render its disclosure before restoring. Then wait for the initial
  // resource lists before accepting a clamped position. Background updates never reset a settled scroll.
  useLayoutEffect(() => {
    restoring.current = {top: scrollTop, applied: 0};
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps -- capture once per project entry
  useLayoutEffect(() => {
    const pending = restoring.current;
    const node = scroller.current;
    if (!pending || !node || !descriptionReady) return;
    node.scrollTop = pending.top;
    pending.applied = node.scrollTop;
    if (Math.abs(node.scrollTop - pending.top) < 1 || (agentsState?.loaded && terminalsState?.loaded)) {
      restoring.current = null;
    }
  }, [projectId, descriptionReady, items, agentsState?.loaded, terminalsState?.loaded]);
  const agents = items.filter(item => item.kind === 'agent');
  const terminals = items.filter(item => item.kind === 'terminal');
  const rememberScroll = (top: number) => {
    if (restoring.current && Math.abs(top - restoring.current.applied) < 1) return;
    restoring.current = null;
    onScrollChange(top);
  };
  const openItem = (item: ProjectItem) => {
    rememberScroll(scroller.current?.scrollTop ?? scrollTop);
    onSelectItem(item);
  };

  return (
    <div className="pane-surface-page project-content">
      <section className="project-content-scroll" ref={scroller} aria-label={t('project.page.title')} tabIndex={0}
        onScroll={event => rememberScroll(event.currentTarget.scrollTop)}>
        {content && <div className="project-description">
          <p id={`${id}-description`} ref={descriptionRef} className={expanded ? undefined : 'is-clamped'}>{content}</p>
          {overflowing && <button type="button" aria-expanded={expanded} aria-controls={`${id}-description`} onClick={() => {
            setExpanded(!expanded);
            onDescriptionExpandedChange?.(!expanded);
          }}>{t(expanded ? 'project.page.collapseDescription' : 'project.page.expandDescription')}</button>}
        </div>}
        <section className="project-overview" aria-label={t('project.page.overview')}>
          <dl className="project-overview-counts">
            <div><dt>{t('project.page.agents')}</dt><dd>{agentsState?.loaded ? agents.length : '—'}</dd></div>
            <div><dt>{t('project.page.terminals')}</dt><dd>{terminalsState?.loaded ? terminals.length : '—'}</dd></div>
          </dl>
          {repositoryRoot && <ProjectGitSummary key={repositoryRoot} repositoryRoot={repositoryRoot} onOpenGit={onOpenGit} />}
        </section>
        {resourceRecovery && <div className="agent-conversation-state" role="status">
          <p>{resourceRecovery.message}</p>
          <button type="button" className="fontbtn" onClick={resourceRecovery.retry}>{t('common.retry')}</button>
        </div>}
        <ResourceSection id={`${id}-agents`} title={t('project.page.agents')} count={agents.length}
          state={agentsState} emptyLabel={t('project.agent.empty')} addLabel={t('project.agent.add')} onAdd={onAddAgent}>
          {agents.map(resource => <AgentCard key={resource.id} item={resource}
            presentation={status?.agents[resource.id]} inboxView={inboxStatus?.agents[resource.id]}
            onOpen={() => openItem(resource)} onManage={() => onManageItem(resource)} />)}
        </ResourceSection>
        <ResourceSection id={`${id}-terminals`} title={t('project.page.terminals')} count={terminals.length}
          state={terminalsState} emptyLabel={t('project.page.noTerminals')} addLabel={t('project.terminal.add')} onAdd={onAddTerminal}>
          {terminals.map(resource => <TerminalCard key={resource.id} item={resource}
            presentation={status?.terminals[resource.id]} inboxView={inboxStatus?.terminals[resource.id]}
            onOpen={() => openItem(resource)} onManage={() => onManageItem(resource)} />)}
        </ResourceSection>
      </section>
      <button type="button" className="project-content-footer" ref={settingsButtonRef} aria-haspopup="dialog" onClick={onOpenSettings}>
        <GearIcon />{t('project.page.settings')}
      </button>
    </div>
  );
}
