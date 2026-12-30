import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { historyError, listAgentHistory } from '../agentHistory.js';
import type { AgentHistoryRef, HistoryRow, HistorySource } from '../agentHistory.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';
import { formatRelativeTime } from '../format.js';
import { getLangCode, t } from '../i18n';
import { CheckIcon, ChevronRightIcon, ClockIcon, InfoIcon, PlusIcon, RefreshIcon } from './icons.js';

export type HistoryChoice = {ref: AgentHistoryRef; row: HistoryRow} | undefined;

interface Props {
  agentId: string;
  label: string;
  source: HistorySource;
  projectDirectory?: string;
  hint?: string;
  choice: HistoryChoice;
  onChange: (value: HistoryChoice) => void;
  disabled: boolean;
}

const OpenHistory = createContext<((page: Props, trigger: HTMLButtonElement) => void) | null>(null);

interface SheetProps {
  title: string;
  onClose: () => void;
  className?: string;
  busy?: boolean;
  children: ReactNode;
  initialPage?: Props;
}

// Keep the form mounted so returning from the list preserves fields, launcher drafts and scroll.
export function AgentHistorySheet({title, onClose, className, busy, children, initialPage}: SheetProps) {
  const panel = useDesktopPanelFocus<HTMLDivElement>(true, title);
  const [page, setPage] = useState<Props | undefined>(initialPage);
  const back = () => setPage(undefined);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!page) opener.current?.focus({preventScroll:true});
  }, [page]);
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={page ? back : onClose}/>
    <div {...panel} className={['settings-card bind-session-sheet',className,page && 'agent-history-sheet'].filter(Boolean).join(' ')}
      role="dialog" aria-label={page ? t('agentHistory.title',{agent:page.label}) : title} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div style={{display:page ? 'none' : 'contents'}}>
        <OpenHistory.Provider value={(next,trigger) => {opener.current = trigger; setPage(next);}}>{children}</OpenHistory.Provider>
      </div>
      {page && <HistoryPage {...page} onBack={back}/>}
    </div>
  </>;
}

const fullTime = new Intl.DateTimeFormat(getLangCode(), {dateStyle:'medium',timeStyle:'short'});

type DayGroup = 'today' | 'yesterday' | 'earlier';

function groupByLocalDay() {
  const today = new Date();
  today.setHours(0,0,0,0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate()-1);
  return (timestamp:number): DayGroup =>
    timestamp >= today.getTime() ? 'today' : timestamp >= yesterday.getTime() ? 'yesterday' : 'earlier';
}

function Time({row}: {row: HistoryRow}) {
  const now = Date.now();
  const date = new Date(row.updatedAt);
  const exact = fullTime.format(date);
  const ago = now - row.updatedAt < 60_000 ? t('pushInbox.justNow') : formatRelativeTime(row.updatedAt,now);
  return <time title={exact} dateTime={date.toISOString()}>{ago || exact}</time>;
}

function HistoryPage({agentId, label, source, projectDirectory, hint, choice, onChange, onBack}: Props & {onBack:()=>void}) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const reasonId = useId();
  const reason = useRef<HTMLParagraphElement>(null);
  useBackButton(true, onBack);
  useLayoutEffect(() => {
    reason.current?.scrollIntoView?.({block:'nearest'});
  }, [expanded]);
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setRows(null); setError('');
    void listAgentHistory(agentId, source, signal).then(result => {
      if (!signal.aborted) setRows(result);
    }).catch(cause => {
      if (!signal.aborted) setError(historyError(cause));
    });
    return () => controller.abort();
  }, [revision,agentId,source]);
  const refresh = () => { setExpanded(null); setRevision(n => n + 1); };
  const search = query.trim().toLocaleLowerCase();
  const grouped = new Map<DayGroup, HistoryRow[]>();
  const dayOf = groupByLocalDay();
  for (const row of rows ?? []) {
    if (!row.title.toLocaleLowerCase().includes(search)) continue;
    const group = dayOf(row.updatedAt);
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group)!.push(row);
  }
  const directory = rows?.[0]?.cwd || projectDirectory || ('cwd' in source && source.cwd) || t('bind.homeDirDefault');
  return <>
    <div className="settings-head">
      <button type="button" autoFocus className="bind-sheet-back" onClick={onBack} aria-label={t('common.back')}><ChevronRightIcon/></button>
      <span className="settings-title">{t('agentHistory.title',{agent:label})}</span>
      <button type="button" className="settings-close" onClick={refresh} aria-label={t('browser.refresh')} disabled={!rows && !error}><RefreshIcon/></button>
    </div>
    <div className="agent-history-page bind-sheet-page bind-sheet-page-new">
      <div className="agent-history-directory" title={directory}>
        <span>{t('agentHistory.source',{agent:label})}</span>
        <span><bdi>{directory}</bdi></span>
      </div>
      {hint && <div className="settings-hint">{hint}</div>}
      <input type="search" className="bind-input" aria-label={t('agentHistory.search')} placeholder={t('agentHistory.search')}
        value={query} onChange={event => {setExpanded(null); setQuery(event.target.value);}} />
      <div className="agent-history-results" key={revision + ':' + query}>
        {error ? <div className="workspace-load-error" role="alert">
          <span>{error}</span><button type="button" onClick={refresh}>{t('common.retry')}</button>
        </div> : !rows ? <div className="settings-hint" role="status">{t('common.loading')}</div>
          : !grouped.size ? <div className="settings-hint" role="status">{t(rows.length ? 'agentHistory.noMatch' : 'agentHistory.empty')}</div>
          : Array.from(grouped, ([group,entries]) => <section key={group}>
            <h3 className="settings-label">{t('agentHistory.' + group)}</h3>
            <ul className="bind-session-list">
              {entries.map(row => {
                const available = row.state === 'available';
                const checked = available && choice?.ref.sessionId === row.sessionId;
                const showReason = !available && expanded === row.sessionId;
                return <li key={row.sessionId}>
                  <button className="bind-session-row" type="button"
                    aria-pressed={available ? checked : undefined} aria-expanded={available ? undefined : showReason}
                    aria-controls={showReason ? reasonId : undefined}
                    onClick={() => {
                      if (!available) { setExpanded(showReason ? null : row.sessionId); return; }
                      onChange({ref:{agentId,sessionId:row.sessionId},row});
                      onBack();
                    }}>
                    <strong>{row.title || t('agentHistory.untitled')}</strong>
                    <small>
                      <Time row={row}/>
                      {!available && <span className={'agent-history-badge ' + row.state}>{t('agentHistory.' + row.state)}</span>}
                    </small>
                    {!available ? <InfoIcon/> : checked && <CheckIcon/>}
                  </button>
                  {showReason && <p className="agent-history-reason" id={reasonId} ref={reason} role="status">
                    {t('agentHistory.' + row.state + 'Reason')}
                  </p>}
                </li>;
              })}
            </ul>
          </section>)}
      </div>
    </div>
  </>;
}

export default function AgentHistoryPicker(props: Props & {historyOnly?: boolean}) {
  const {choice, onChange, disabled} = props;
  const open = useContext(OpenHistory);
  if (!open) return null;
  return <div className="opt agent-history">
    {!props.historyOnly && <>
      <div className="settings-label">{t('agentHistory.mode')}</div>
      <div className="creation-segments agent-history-modes" role="group" aria-label={t('agentHistory.mode')}>
        <button type="button" disabled={disabled} aria-pressed={!choice} onClick={() => {if (choice) onChange(undefined);}}>
          <PlusIcon/>{t('project.agent.new')}
        </button>
        <button type="button" className="agent-history-trigger" disabled={disabled} aria-pressed={!!choice}
          onClick={event => open(props,event.currentTarget)}>
          <ClockIcon/>{t('agentHistory.choose')}<ChevronRightIcon/>
        </button>
      </div>
    </>}
    {(choice || props.historyOnly) && <button type="button" className="agent-history-summary" disabled={disabled}
      onClick={event => open(props,event.currentTarget)}>
      <span>{choice ? choice.row.title || t('agentHistory.untitled') : t('agentHistory.choose')}</span>
      {choice && <Time row={choice.row}/>}
      <ChevronRightIcon/>
    </button>}
  </div>;
}
