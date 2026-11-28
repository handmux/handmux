import {useEffect, useRef, useState} from 'react';
import {useAgentCatalogDescriptor} from '../agentCatalog.js';
import {useBackButton} from '../hooks/useBackButton.js';
import {t} from '../i18n';
import {adoptProjectAgent, listProjectAgentCandidates} from '../projectTask/api.js';
import type {Project, ProjectAgentCandidate, ProjectAgentRole} from '../projectTask/contracts.js';
import {AgentMark, ChevronRightIcon, XIcon} from './icons.jsx';

interface Props {
  project: Project;
  onClose: () => void;
  onAdopted: (role: ProjectAgentRole) => void;
  onRecorded?: (role: ProjectAgentRole) => void;
}
function message(cause: unknown, reading: boolean): string {
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
  if (code === 'PROJECT_AGENT_IDENTITY_MISMATCH' || code === 'PROJECT_AGENT_VALIDATION') return t('project.agent.adoptChanged');
  if (code === 'PROJECT_NOT_FOUND') return t('project.agent.adoptProjectMissing');
  if (typeof code === 'string' && code.startsWith('PROJECT_STORE_')) return t('project.storeUnavailable');
  return t(reading ? 'project.agent.adoptUnavailable' : 'project.agent.adoptUnconfirmed');
}
function CandidateRow({candidate, busy, onSelect}: {candidate: ProjectAgentCandidate; busy: boolean; onSelect: () => void}) {
  const {descriptor} = useAgentCatalogDescriptor(candidate.agentId);
  return <button type="button" className="bind-session-row project-agent-candidate-row" disabled={busy} onClick={onSelect}>
    <AgentMark agent={candidate.agentId}/>
    <span className="project-agent-candidate-copy"><strong>{descriptor?.label ?? candidate.agentId}</strong>
      <small><span className="project-agent-candidate-location">{candidate.sessionName} / {candidate.windowIndex}: {candidate.windowName}</span>
        <span className="project-agent-candidate-pane">· {t('project.agent.adoptPane', {index: candidate.paneIndex})}</span></small></span>
    <ChevronRightIcon/>
  </button>;
}
export default function AdoptProjectAgentSheet({project, onClose, onAdopted, onRecorded}: Props) {
  // A close or a different project retires this owner immediately, before any pending response.
  const owner = useRef({projectId: project.id, live: true, busy: false, requests: new Map<string, string>()});
  if (owner.current.projectId !== project.id) owner.current = {projectId: project.id, live: true, busy: false, requests: new Map()};
  const [list, setList] = useState<{projectId: string; rows: ProjectAgentCandidate[]} | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{candidate: ProjectAgentCandidate; message: string; refresh: boolean} | null>(null);
  useEffect(() => {
    const current = owner.current;
    current.live = true;
    return () => { current.live = false; };
  }, [project.id]);
  useEffect(() => {
    const current = owner.current;
    let active = true;
    const owns = () => active && current.live && owner.current === current;
    setLoading(true); setLoadError(''); setFailure(null); setBusy(false);
    void listProjectAgentCandidates(project.id).then(rows => { if (owns()) setList({projectId: project.id, rows}); })
      .catch(cause => { if (owns()) setLoadError(message(cause, true)); })
      .finally(() => { if (owns()) setLoading(false); });
    return () => { active = false; };
  }, [project.id, retry]);
  const close = () => { owner.current.live = false; onClose(); };
  useBackButton(true, close);
  const adopt = async (candidate: ProjectAgentCandidate) => {
    const current = owner.current;
    if (!current.live || current.busy) return;
    const owns = () => current.live && current === owner.current;
    const key = JSON.stringify([candidate.paneId, candidate.runId, candidate.sourceToken]);
    const requestId = current.requests.get(key) ?? (globalThis.crypto?.randomUUID?.() ?? `adopt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    current.requests.set(key, requestId);
    current.busy = true; setBusy(true); setFailure(null);
    try {
      const role = await adoptProjectAgent(project.id, {paneId: candidate.paneId, runId: candidate.runId, sourceToken: candidate.sourceToken, requestId});
      // The server may finish the move after dismissal. The App guards the durable list update
      // separately; only this still-open picker may request navigation.
      onRecorded?.(role);
      if (owns()) onAdopted(role);
    } catch (cause) {
      if (owns()) setFailure({candidate, message: message(cause, false), refresh: !!cause && typeof cause === 'object' && 'status' in cause && cause.status === 409});
    } finally {
      current.busy = false;
      if (owns()) setBusy(false);
    }
  };
  const rows = list?.projectId === project.id ? list.rows : [];
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={close}/>
    <div className="settings-card bind-session-sheet project-management-dialog" role="dialog" aria-label={t('project.agent.adopt')} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div className="settings-head">
        <span className="bind-sheet-back is-hidden" aria-hidden="true"/>
        <span className="settings-title">{t('project.agent.adopt')}</span>
        <button type="button" className="settings-close" onClick={close} aria-label={t('common.close')}><XIcon/></button>
      </div>
      <div className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
        <div className="bind-sheet-section">
          <div className="settings-label">{project.name}</div>
          {loading ? <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
            {[0,1,2].map(row => <div className="bind-session-skeleton-row" key={row}><i/><i/><i/></div>)}
          </div> : loadError ? <div className="workspace-load-error" role="alert"><span>{loadError}</span>
            <button type="button" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</button></div>
          : rows.length ? <ul className="bind-session-list">{rows.map(candidate => <li key={`${candidate.paneId}:${candidate.runId}`}>
            <CandidateRow candidate={candidate} busy={busy || failure?.refresh === true} onSelect={() => void adopt(candidate)}/>
          </li>)}</ul> : <div className="bind-session-empty" role="status"><AgentMark agent={null}/>
            <div><strong>{t('project.agent.adoptEmpty')}</strong><span>{t('project.agent.adoptEmptyHint')}</span></div></div>}
          {!loading && !loadError && rows.length > 0 && <div className="settings-hint">{t('project.agent.adoptHint')}</div>}
        </div>
        {busy && <div className="settings-hint" role="status">{t('project.agent.adopting')}</div>}
        {failure && <div className="workspace-load-error" role="alert"><span>{failure.message}</span>
          <button type="button" onClick={() => { if (failure.refresh) setRetry(value => value + 1); else void adopt(failure.candidate); }}>{t(failure.refresh ? 'project.agent.adoptRefresh' : 'common.retry')}</button></div>}
      </div>
    </div>
  </>;
}
