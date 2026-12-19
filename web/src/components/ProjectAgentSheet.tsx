import {useEffect, useRef, useState} from 'react';
import {historyError, type AgentHistoryRef} from '../agentHistory.js';
import {createRequestId} from '../requestId.js';
import AgentHistoryPicker, {type HistoryChoice} from './AgentHistoryPicker.js';
import {getAgentCatalog} from '../api.js';
import type {AgentCatalogDescriptor} from '../agentCatalog.js';
import {createProjectAgent, getProjectAgent, updateProjectAgent} from '../projectTask/api.js';
import type {Project, ProjectAgentRole} from '../projectTask/contracts.js';
import {useBackButton} from '../hooks/useBackButton.js';
import {t} from '../i18n';
import Dropdown from './Dropdown.js';
import {XIcon} from './icons.jsx';

interface Props {
  project: Project;
  role: ProjectAgentRole | null;
  onClose: () => void;
  onSaved: (role: ProjectAgentRole, restore?: AgentHistoryRef) => void;
  responsibilitiesLabel?: string;
  confirmAdoption?: boolean;
}
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
export default function ProjectAgentSheet({project, role, onClose, onSaved, responsibilitiesLabel=t('project.agent.responsibilities'),confirmAdoption=false}: Props) {
  const [name, setName] = useState(role?.name ?? '');
  const [agentId, setAgentId] = useState(role?.agentId ?? '');
  const [responsibilities, setResponsibilities] = useState(role?.responsibilities ?? '');
  const [history, setHistory] = useState<HistoryChoice>();
  const requestId = useRef('');
  const selectedHistory = history && history !== 'choosing' ? history : undefined;
  const [historyName, setHistoryName] = useState('');
  const shownName = selectedHistory ? historyName : name;
  const version = useRef(role?.version ?? 0);
  const [catalog, setCatalog] = useState<AgentCatalogDescriptor[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(!confirmAdoption);
  const [catalogError, setCatalogError] = useState('');
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const restoringHistory = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // The parent keys the Sheet by project/role identity. Late requests cannot write into another draft.
  useEffect(() => {
    if(confirmAdoption)return;
    let current = true;
    setCatalogLoading(true); setCatalogError('');
    void getAgentCatalog().then(rows => {
      if (!current) return;
      setCatalog(rows);
      if (!role && !rows.some(row => row.capabilities.cliLaunch)) setCatalogError(t('project.agent.noTypes'));
    })
      .catch(cause => { if (current) setCatalogError(message(cause)); })
      .finally(() => { if (current) setCatalogLoading(false); });
    return () => { current = false; };
  }, [retry,confirmAdoption,role?.id]);
  const close = () => { if (!busyRef.current) onClose(); };
  useBackButton(true, () => {
    if (restoringHistory.current) { restoringHistory.current = false; return; }
    if (busyRef.current) { restoringHistory.current = true; window.history.forward(); return; }
    onClose();
  });
  // A saved or adopted role can remain editable even without a launch binding.
  const selected = catalog.find(row => row.id === agentId);
  const unavailable = !!agentId && !selected;
  const canChooseHistory = !role && selected?.capabilities.sessionHistory === true;
  const valid = !!shownName.trim() && shownName.trim().length <= 120 && !!agentId
    && (!history || (canChooseHistory && selectedHistory?.ref.agentId === agentId))
    && (selected?.capabilities.cliLaunch === true || agentId === role?.agentId);
  const submit = async () => {
    if (busyRef.current || !valid) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const draft = {name: shownName.trim(), responsibilities: selectedHistory ? '' : responsibilities};
      const saved = role ? await updateProjectAgent(project.id, role.id, {
        ...draft, ...(!confirmAdoption ? {agentId} : {}), expectedVersion: version.current,
      }) : await createProjectAgent(project.id, {...draft, agentId,
        ...(selectedHistory ? {history:selectedHistory.ref, requestId:requestId.current} : {})});
      if (!alive.current) return;
      if (selectedHistory) onSaved(saved, selectedHistory.ref);
      else onSaved(saved);
    } catch (cause) {
      if (!alive.current) return;
      if (role && cause && typeof cause === 'object' && 'status' in cause && cause.status === 409) {
        try {
          const latest = await getProjectAgent(project.id, role.id);
          if (alive.current) { version.current = latest.version; setError(t('project.agent.conflict')); }
        } catch (refreshError) {
          // Keep the stale version: retry must refresh successfully before any overwrite can occur.
          if (alive.current) setError(`${t('project.agent.conflictRefresh')} ${message(refreshError)}`);
        }
      } else setError(selectedHistory ? historyError(cause, message(cause)) : message(cause));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const options = [
    {value:'', label:t('project.agent.chooseType')},
    ...catalog.filter(row => row.capabilities.cliLaunch || row.id === role?.agentId)
      .map(row => ({value:row.id, label:row.label})),
    ...(unavailable ? [{value:agentId, label:`${agentId} · ${t('project.agent.unavailableType')}`}] : []),
  ];
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={close}/>
    <div className="settings-card bind-session-sheet project-management-dialog" role="dialog" aria-label={t(role ? 'project.agent.edit' : 'project.agent.add')} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>
      <div className="settings-head">
        <span className="bind-sheet-back is-hidden" aria-hidden="true"/>
        <span className="settings-title">{t(role ? 'project.agent.edit' : 'project.agent.add')}</span>
        <button type="button" className="settings-close" disabled={busy} onClick={close} aria-label={t('common.close')}><XIcon/></button>
      </div>
      <div className="bind-sheet-body bind-sheet-page bind-sheet-form-body">
        <div className="opt"><label className="settings-label" htmlFor="project-agent-name">{t('project.name')}</label>
          <input id="project-agent-name" className="bind-input" maxLength={120} value={shownName} disabled={busy} onChange={event=>(selectedHistory ? setHistoryName : setName)(event.target.value)}/></div>
        {!confirmAdoption&&<div className="opt"><div className="settings-label">{t('project.agent.type')}</div>
          {catalogLoading ? <div className="settings-hint" role="status">{t('common.loading')}</div> : <>
            {catalogError && <div className="workspace-load-error" role="alert"><span>{catalogError}</span><button type="button" disabled={busy} onClick={()=>setRetry(value=>value+1)}>{t('common.retry')}</button></div>}
            {(!catalogError || role) && <Dropdown disabled={busy} value={agentId} options={options} onChange={value => {if (value !== agentId) {setAgentId(value); setHistory(undefined); setError('');}}} ariaLabel={t('project.agent.type')}/>}
            {selected && !selected.capabilities.cliLaunch && <div className="settings-hint">{t('project.agent.unsupported')}</div>}
            {unavailable && <div className="settings-hint">{t('project.agent.unavailableHint')}</div>}
          </>}
        </div>}
        {canChooseHistory && <AgentHistoryPicker agentId={agentId} source={{projectId:project.id}}
          disabled={busy} choice={history} onChange={choice => {
            setHistory(choice); setError('');
            if (choice && choice !== 'choosing') {
              requestId.current = createRequestId('role');
              setHistoryName(name.trim() || (choice.row.title || t('agentHistory.untitled')).slice(0, 120));
            }
          }}/>}
        {!history && <div className="opt"><label className="settings-label" htmlFor="project-agent-responsibilities">{responsibilitiesLabel}</label>
          <textarea id="project-agent-responsibilities" className="bind-input" rows={3} value={responsibilities} disabled={busy} onChange={event=>setResponsibilities(event.target.value)}/></div>}
        {!confirmAdoption&&<div className="settings-hint sheet-meta"><div>{t('project.directory')}</div><div>{project.rootPath}</div></div>}
        {error && <div className="bind-error" role="alert">{error}</div>}
        <div className="settings-btns bind-actions">
          <button type="button" className="fontbtn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
          <button type="button" className="fontbtn bind-confirm" disabled={busy || !valid || catalogLoading || (!!catalogError && !role)} onClick={()=>void submit()}>{busy ? t('project.agent.saving') : t(history ? 'agentHistory.open' : 'common.save')}</button>
        </div>
      </div>
    </div>
  </>;
}
