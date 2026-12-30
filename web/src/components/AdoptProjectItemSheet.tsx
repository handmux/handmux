import { createRequestId } from '../requestId.js';
import {useEffect, useId, useRef, useState} from 'react';
import {useAgentCatalogDescriptor} from '../agentCatalog.js';
import {useModalFocusTrap} from '../hooks/useModalFocusTrap.js';
import {useDesktopPanelFocus} from '../hooks/usePanelFocus.js';
import {useBackButton} from '../hooks/useBackButton.js';
import {t} from '../i18n';
import {adoptProjectAgent, listProjectAgentCandidates, adoptProjectTerminal, listProjectTerminalCandidates} from '../projectTask/api.js';
import type {Project, ProjectAgentCandidate, ProjectAgentRole, ProjectTerminalCandidate, ProjectTerminalSnapshot} from '../projectTask/contracts.js';
import {AgentMark, ChevronRightIcon, TerminalMark, XIcon} from './icons.jsx';

interface BaseProps {
  project: Project;
  onClose: () => void;
}
type Props = BaseProps & ({
  kind?: 'agent';
  onAdopted: (role: ProjectAgentRole) => void;
  onRecorded?: (role: ProjectAgentRole) => void;
} | {
  kind: 'terminal';
  onAdopted: (snapshot: ProjectTerminalSnapshot) => void;
  onRecorded?: (snapshot: ProjectTerminalSnapshot) => void;
});
type Candidate = ProjectAgentCandidate | ProjectTerminalCandidate;
interface CandidateList {
  scope: string;
  rows: Candidate[];
  selection: {candidate: Candidate; trigger: HTMLButtonElement} | null;
}
function groupCandidates(rows: readonly Candidate[]): {sessionName:string; rows:Candidate[]}[] {
  const sessions = new Map<string, Candidate[]>();
  for (const candidate of rows) {
    const session = sessions.get(candidate.sessionName);
    if (session) session.push(candidate);
    else sessions.set(candidate.sessionName, [candidate]);
  }
  return [...sessions].map(([sessionName, candidates]) => ({
    sessionName,
    rows: candidates.sort((a, b) => a.windowIndex - b.windowIndex || a.paneIndex - b.paneIndex),
  }));
}
function message(cause: unknown, reading: boolean, kind: 'agent'|'terminal'): string {
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
  if (code === 'PROJECT_AGENT_IDENTITY_MISMATCH' || code === 'PROJECT_AGENT_VALIDATION'
    || code === 'PROJECT_TERMINAL_IDENTITY_MISMATCH' || code === 'PROJECT_TERMINAL_VALIDATION'
    || code === 'PROJECT_AGENT_NOT_FOUND' || code === 'PROJECT_TERMINAL_NOT_FOUND') {
    return t(`project.${kind}.adoptChanged`);
  }
  if (code === 'PROJECT_NOT_FOUND') return t('project.agent.adoptProjectMissing');
  if (typeof code === 'string' && code.startsWith('PROJECT_STORE_')) return t('project.storeUnavailable');
  return t(reading ? `project.${kind}.adoptUnavailable` : 'project.agent.adoptUnconfirmed');
}
function CandidateRow({candidate, busy, onSelect}: {candidate: Candidate; busy: boolean; onSelect: (button: HTMLButtonElement) => void}) {
  const agentId = 'agentId' in candidate ? candidate.agentId : null;
  const {descriptor} = useAgentCatalogDescriptor(agentId ?? '');
  let label: string;
  if ('agentId' in candidate) label = descriptor?.label ?? candidate.agentId;
  else label = candidate.currentCommand || t('project.page.terminals');
  return <button type="button" className="bind-session-row project-agent-candidate-row" disabled={busy} aria-haspopup="dialog" onClick={event => onSelect(event.currentTarget)}>
    {agentId?<AgentMark agent={agentId}/>:<TerminalMark/>}
    <span className="project-agent-candidate-copy"><strong>{label}</strong>
      <small><span className="project-agent-candidate-location">{candidate.windowIndex}: {candidate.windowName}</span>
        <span className="project-agent-candidate-pane">· {t('project.agent.adoptPane', {index: candidate.paneIndex})}</span></small></span>
    <ChevronRightIcon/>
  </button>;
}
function MoveConfirmation({candidate, project, onCancel, onConfirm, trigger}: {
  candidate: Candidate; project: Project; onCancel: () => void; onConfirm: () => void; trigger: HTMLButtonElement;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef(trigger);
  useBackButton(true, onCancel);
  useModalFocusTrap({active:true, dialogRef, initialFocusRef:cancelRef, returnFocusRef:triggerRef, preventFocusScroll:true});
  return <div className="settings-confirm-backdrop" onClick={event => { if (event.target === event.currentTarget) onCancel(); }}>
    <section className="settings-confirm project-move-confirm" role="alertdialog" aria-modal="true"
      aria-labelledby={id} aria-describedby={`${id}-body`} ref={dialogRef} tabIndex={-1}>
      <h2 id={id}>{t('project.agent.adoptConfirmTitle', {project: project.name})}</h2>
      <div id={`${id}-body`}>
        <p><bdi>{candidate.sessionName}</bdi> · {candidate.windowIndex}: <bdi>{candidate.windowName}</bdi> · {t('project.agent.adoptPane', {index: candidate.paneIndex})}</p>
        <p>{t('project.agent.adoptHint')}</p>
      </div>
      <div className="settings-confirm-actions">
        <button type="button" ref={cancelRef} onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" onClick={onConfirm}>{t('project.agent.adoptConfirm')}</button>
      </div>
    </section>
  </div>;
}

export default function AdoptProjectItemSheet(props: Props) {
  const id = useId();
  const panel = useDesktopPanelFocus<HTMLDivElement>();
  const {project, onClose} = props;
  const kind = props.kind ?? 'agent';
  const scope = JSON.stringify([project.id, kind]);
  // A close or a different project retires this owner immediately, before any pending response.
  const owner = useRef({scope, live: true, busy: false, requests: new Map<string, string>()});
  if (owner.current.scope !== scope) owner.current = {scope, live: true, busy: false, requests: new Map()};
  const [list, setList] = useState<CandidateList | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{candidate: Candidate; message: string; refresh: boolean} | null>(null);
  useEffect(() => {
    const current = owner.current;
    current.live = true;
    return () => { current.live = false; };
  }, [scope]);
  useEffect(() => {
    const current = owner.current;
    let active = true;
    const owns = () => active && current.live && owner.current === current;
    setList(null); setLoading(true); setLoadError(''); setFailure(null); setBusy(false);
    const load = kind === 'terminal' ? listProjectTerminalCandidates(project.id) : listProjectAgentCandidates(project.id);
    void load.then(rows => { if (owns()) setList({scope, rows, selection:null}); })
      .catch(cause => { if (owns()) setLoadError(message(cause, true, kind)); })
      .finally(() => { if (owns()) setLoading(false); });
    return () => { active = false; };
  }, [scope, retry]);
  const close = () => { owner.current.live = false; onClose(); };
  useBackButton(true, close);
  const adopt = async (candidate: Candidate) => {
    const current = owner.current;
    if (!current.live || current.busy) return;
    const owns = () => current.live && current === owner.current;
    const key = JSON.stringify([candidate.paneId, 'runId' in candidate ? candidate.runId : null, candidate.sourceToken]);
    const requestId = current.requests.get(key) ?? createRequestId('adopt');
    current.requests.set(key, requestId);
    current.busy = true; setBusy(true); setFailure(null);
    try {
      // The server may finish the move after dismissal. The App guards the durable list update
      // separately; only this still-open picker may request navigation.
      if (props.kind === 'terminal') {
        const snapshot = await adoptProjectTerminal(project.id, {
          paneId: candidate.paneId, sourceToken: candidate.sourceToken, requestId,
        });
        props.onRecorded?.(snapshot);
        if (owns()) props.onAdopted(snapshot);
      } else if ('runId' in candidate) {
        const role = await adoptProjectAgent(project.id, {
          paneId: candidate.paneId, runId: candidate.runId, sourceToken: candidate.sourceToken, requestId,
        });
        props.onRecorded?.(role);
        if (owns()) props.onAdopted(role);
      }
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
      const conflict = !!cause && typeof cause === 'object' && 'status' in cause && cause.status === 409;
      const removed = code === 'PROJECT_AGENT_NOT_FOUND' || code === 'PROJECT_TERMINAL_NOT_FOUND';
      if (removed) current.requests.delete(key);
      if (owns()) setFailure({candidate, message: message(cause, false, kind), refresh: conflict || removed});
    } finally {
      current.busy = false;
      if (owns()) setBusy(false);
    }
  };
  const selection = list?.scope === scope ? list.selection : null;
  const cancelMove = () => setList(current => current && {...current, selection:null});
  const rows = list?.scope === scope ? list.rows : [];
  const sessions = groupCandidates(rows);
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={close}/>
    <div {...panel} className="settings-card bind-session-sheet project-management-dialog" role="dialog" aria-hidden={selection ? true : undefined} aria-label={t(`project.${kind}.adopt`)} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div className="settings-head">
        <span className="bind-sheet-back is-hidden" aria-hidden="true"/>
        <span className="settings-title">{t(`project.${kind}.adopt`)}</span>
        <button type="button" className="settings-close" onClick={close} aria-label={t('common.close')}><XIcon/></button>
      </div>
      <div className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
        <div className="bind-sheet-section">
          <div className="settings-label">{project.name}</div>
          {loading ? <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
            {[0,1,2].map(row => <div className="bind-session-skeleton-row" key={row}><i/><i/><i/></div>)}
          </div> : loadError ? <div className="workspace-load-error" role="alert"><span>{loadError}</span>
            <button type="button" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</button></div>
          : rows.length ? sessions.map((session, index) => <section key={session.sessionName} className="bind-sheet-section" aria-labelledby={`${id}-session-${index}`}>
            <h3 id={`${id}-session-${index}`} className="settings-label project-adoption-session-title" title={session.sessionName}>{session.sessionName}</h3>
            <ul className="bind-session-list">{session.rows.map(candidate => <li key={`${candidate.paneId}:${candidate.sourceToken}`}>
              <CandidateRow candidate={candidate} busy={busy || failure?.refresh === true} onSelect={trigger => {
                if (list && !selection) setList({...list, selection:{candidate, trigger}});
              }}/>
            </li>)}</ul>
          </section>) : <div className="bind-session-empty" role="status">{kind==='agent'?<AgentMark agent={null}/>:<TerminalMark/>}
            <div><strong>{t(`project.${kind}.adoptEmpty`)}</strong><span>{t(`project.${kind}.adoptEmptyHint`)}</span></div></div>}
        </div>
        {busy && <div className="settings-hint" role="status">{t('project.agent.adopting')}</div>}
        {failure && <div className="workspace-load-error" role="alert"><span>{failure.message}</span>
          <button type="button" onClick={() => { if (failure.refresh) setRetry(value => value + 1); else void adopt(failure.candidate); }}>{t(failure.refresh ? 'project.agent.adoptRefresh' : 'common.retry')}</button></div>}
      </div>
    </div>
    {selection && <MoveConfirmation {...selection} project={project} onCancel={cancelMove}
      onConfirm={() => { cancelMove(); void adopt(selection.candidate); }}/>}
  </>;
}
