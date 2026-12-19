import { useEffect, useState } from 'react';
import { historyError, listAgentHistory } from '../agentHistory.js';
import type { AgentHistoryRef, HistoryRow, HistorySource } from '../agentHistory.js';
import { getLangCode, t } from '../i18n';
import { ChevronRightIcon, RefreshIcon } from './icons.js';

// While the list is open, Enter and the main action must never fall through to a new session.
export type HistoryChoice = undefined | 'choosing' | {ref: AgentHistoryRef; row: HistoryRow};

interface Props {
  agentId: string;
  source: HistorySource;
  choice: HistoryChoice;
  onChange: (value: HistoryChoice) => void;
  disabled: boolean;
}

const date = new Intl.DateTimeFormat(getLangCode(), {dateStyle: 'short', timeStyle: 'short'});
function Summary({row}: {row: HistoryRow}) {
  return <span>
    <strong>{row.title || t('agentHistory.untitled')}</strong>
    <small>{date.format(row.updatedAt)} · {row.cwd}</small>
  </span>;
}

function HistoryList({agentId, source, onChange, disabled}: Props) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  // The parent keys this list by agent and directory. Only an explicit retry refreshes it.
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setRows(null); setError('');
    void listAgentHistory(agentId, source, signal).then(result => {
      if (!signal.aborted) setRows(result);
    }).catch(cause => {
      if (!signal.aborted) setError(historyError(cause, cause instanceof Error ? cause.message : undefined));
    });
    return () => controller.abort();
  }, [revision]);
  const refresh = () => setRevision(n => n + 1);
  if (error) return <div className="workspace-load-error" role="alert">
    <span>{error}</span><button type="button" onClick={refresh}>{t('common.retry')}</button>
  </div>;
  if (!rows) return <div className="settings-hint" role="status">{t('common.loading')}</div>;
  const search = query.trim().toLocaleLowerCase();
  const visible = rows.filter(row => row.title.toLocaleLowerCase().includes(search));
  return <>
    <div className="settings-hint">{t('agentHistory.scope')}</div>
    <div className="history-search">
      <input type="search" className="bind-input" aria-label={t('agentHistory.search')} placeholder={t('agentHistory.search')}
        value={query} onChange={event => setQuery(event.target.value)} />
      <button className="fontbtn" type="button" onClick={refresh} aria-label={t('browser.refresh')}><RefreshIcon/></button>
    </div>
    {visible.length === 0 ? <div className="settings-hint" role="status">
      {t(rows.length ? 'agentHistory.noMatch' : 'agentHistory.empty')}
    </div> : <ul className="bind-session-list history-list">
      {visible.map(row => <li key={row.sessionId}>
        <button className="bind-session-row" type="button" disabled={disabled || row.state !== 'available'}
          onClick={() => onChange({ref: {agentId, sessionId: row.sessionId}, row})}>
          <Summary row={row}/>
          {row.state === 'available' ? <ChevronRightIcon/> : <small>{t('agentHistory.' + row.state)}</small>}
        </button>
      </li>)}
    </ul>}
  </>;
}

export default function AgentHistoryPicker(props: Props) {
  const {agentId, source, choice, onChange, disabled} = props;
  return <div className="agent-history">
    <div className="settings-btns" role="group" aria-label={t('agentHistory.mode')}>
      <button type="button" className="fontbtn" disabled={disabled} aria-pressed={!choice}
        onClick={() => onChange(undefined)}>{t('bind.modeNew')}</button>
      <button type="button" className="fontbtn" disabled={disabled} aria-pressed={!!choice}
        onClick={() => { if (!choice) onChange('choosing'); }}>{t('agentHistory.resume')}</button>
    </div>
    {choice === 'choosing' ? <HistoryList key={JSON.stringify([agentId,source])} {...props}/> : choice &&
      <button type="button" className="bind-session-row" disabled={disabled} onClick={() => onChange('choosing')}>
        <Summary row={choice.row}/><ChevronRightIcon/>
      </button>}
  </div>;
}
