import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { historyError, listAgentHistory } from '../agentHistory.js';
import type { AgentHistoryRef, HistoryRow, HistorySource } from '../agentHistory.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { getLangCode, t } from '../i18n';
import { CheckIcon, ChevronRightIcon, ClockIcon, RefreshIcon, XIcon } from './icons.js';

export type HistoryChoice = {ref: AgentHistoryRef; row: HistoryRow} | undefined;

interface Props {
  agentId: string;
  label: string;
  source: HistorySource;
  projectDirectory?: string;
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
}

// Keep the form mounted so returning from the list preserves fields, launcher drafts and scroll.
export function AgentHistorySheet({title, onClose, className, busy, children}: SheetProps) {
  const [page, setPage] = useState<Props>();
  const back = () => setPage(undefined);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!page) opener.current?.focus({preventScroll:true});
  }, [page]);
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={page ? back : onClose}/>
    <div className={['settings-card bind-session-sheet',className,page && 'agent-history-sheet'].filter(Boolean).join(' ')}
      role="dialog" aria-label={page ? t('agentHistory.title',{agent:page.label}) : title} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div style={{display:page ? 'none' : 'contents'}}>
        <OpenHistory.Provider value={(next,trigger) => {opener.current = trigger; setPage(next);}}>{children}</OpenHistory.Provider>
      </div>
      {page && <HistoryPage {...page} onBack={back}/>}
    </div>
  </>;
}

const clock = new Intl.DateTimeFormat(getLangCode(), {hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const shortDate = new Intl.DateTimeFormat(getLangCode(), {month:'numeric',day:'numeric'});
const fullDate = new Intl.DateTimeFormat(getLangCode(), {dateStyle:'short'});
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

function Time({row, group}: {row: HistoryRow; group?: DayGroup}) {
  const date = new Date(row.updatedAt);
  const day = group ?? groupByLocalDay()(row.updatedAt);
  const compact = day !== 'earlier' ? clock : date.getFullYear() === new Date().getFullYear() ? shortDate : fullDate;
  return <time title={fullTime.format(date)} dateTime={date.toISOString()}>
    {!group && day === 'yesterday' ? t('agentHistory.yesterday') + ' ' : ''}{compact.format(date)}
  </time>;
}

function HistoryPage({agentId, label, source, projectDirectory, choice, onChange, onBack}: Props & {onBack:()=>void}) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  useBackButton(true, onBack);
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
  const refresh = () => setRevision(n => n + 1);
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
      <div className="agent-history-directory" title={directory}><bdi>{directory}</bdi></div>
      <input type="search" className="bind-input" aria-label={t('agentHistory.search')} placeholder={t('agentHistory.search')}
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="agent-history-results" key={revision + ':' + query}>
        {error ? <div className="workspace-load-error" role="alert">
          <span>{error}</span><button type="button" onClick={refresh}>{t('common.retry')}</button>
        </div> : !rows ? <div className="settings-hint" role="status">{t('common.loading')}</div>
          : !grouped.size ? <div className="settings-hint" role="status">{t(rows.length ? 'agentHistory.noMatch' : 'agentHistory.empty')}</div>
          : Array.from(grouped, ([group,entries]) => <section key={group}>
            <h3 className="settings-label">{t('agentHistory.' + group)}</h3>
            <ul className="bind-session-list">
              {entries.map(row => {
                const checked = choice?.ref.sessionId === row.sessionId;
                return <li key={row.sessionId}>
                  <button className="bind-session-row" type="button" disabled={row.state !== 'available'} aria-pressed={checked}
                    onClick={() => {onChange({ref:{agentId,sessionId:row.sessionId},row}); onBack();}}>
                    <strong>{row.title || t('agentHistory.untitled')}</strong>
                    <small>
                      <Time row={row} group={group}/>
                      {row.state !== 'available' && <span>{t('agentHistory.' + row.state)}</span>}
                    </small>
                    {checked && <CheckIcon/>}
                  </button>
                </li>;
              })}
            </ul>
          </section>)}
      </div>
    </div>
  </>;
}

export default function AgentHistoryPicker(props: Props) {
  const {choice, onChange, disabled} = props;
  const open = useContext(OpenHistory);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!open) return null;
  return <div className="opt agent-history">
    <div className="settings-label">{t('agentHistory.mode')}</div>
    <div className="field" role="group" aria-label={t('agentHistory.mode')}>
      <button ref={trigger} className="agent-history-trigger" type="button" disabled={disabled} onClick={event => open(props,event.currentTarget)}>
        {choice ? <>
          <span>{choice.row.title || t('agentHistory.untitled')}</span>
          <Time row={choice.row}/>
        </> : <>
          <span>{t('bind.modeNew')}</span>
          <ClockIcon/>{t('agentHistory.choose')}
        </>}
        <ChevronRightIcon/>
      </button>
      {choice && <button type="button" className="agent-history-clear" aria-label={t('agentHistory.clear')}
        disabled={disabled} onClick={() => {onChange(undefined); trigger.current?.focus({preventScroll:true});}}><XIcon/></button>}
    </div>
  </div>;
}
