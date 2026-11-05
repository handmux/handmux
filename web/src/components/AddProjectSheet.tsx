import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';
import DirPicker from './DirPicker.jsx';
import type { Project } from '../projectTask/contracts.js';
import { ChevronRightIcon, FolderIcon, PlusIcon, XIcon } from './icons.jsx';

export interface ProjectDraft { name: string; rootPath: string; description: string }
interface Props {
  open: boolean;
  onClose: () => void;
  projects?: readonly Project[];
  boundIds?: readonly string[];
  loading?: boolean;
  catalogError?: string | null;
  onRetry?: () => void;
  onBind?: (project: Project) => void;
  onSubmit: (draft: ProjectDraft) => Promise<void> | void;
}

const EMPTY_PROJECTS: readonly Project[] = [];
const EMPTY_IDS: readonly string[] = [];

export default function AddProjectSheet({ open, onClose, onSubmit, projects = EMPTY_PROJECTS, boundIds = EMPTY_IDS, loading = false, catalogError = null, onRetry = () => {}, onBind = () => {} }: Props) {
  const [view, setView] = useState<'pick' | 'new'>('pick');
  const [name, setName] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [description, setDescription] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editedName = useRef(false);
  const busyRef = useRef(false);
  const restoringHistory = useRef(false);
  useEffect(() => {
    if (!open) return;
    setView('pick'); setBusy(false); busyRef.current = false; restoringHistory.current = false;
    setName(''); setRootPath(''); setDescription(''); setError(''); setPickerOpen(false);
    editedName.current = false;
  }, [open]);
  const close = (): void => { if (!busyRef.current) onClose(); };
  useBackButton(open, () => {
    if (restoringHistory.current) { restoringHistory.current = false; return; }
    if (busyRef.current) { restoringHistory.current = true; window.history.forward(); return; }
    if (view === 'new') { setView('pick'); setError(''); restoringHistory.current = true; window.history.forward(); } else onClose();
  });
  if (!open) return null;
  const submit = async (): Promise<void> => {
    if (busyRef.current || !name.trim() || name.trim().length > 120 || !rootPath) return;
    busyRef.current = true; setBusy(true); setError('');
    try { await onSubmit({name: name.trim(), rootPath, description}); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const available = projects.filter(project => !boundIds.includes(project.id) && !project.archivedAt);
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={close} />
    <div className="settings-card bind-session-sheet project-management-dialog" role="dialog" aria-label={t('project.add')} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>
      <div className="settings-head">
        <button type="button" className={`bind-sheet-back${view === 'pick' ? ' is-hidden' : ''}`} aria-label={t('common.back')} tabIndex={view === 'pick' ? -1 : 0}
          disabled={busy} onClick={() => { setView('pick'); setError(''); }}><ChevronRightIcon /></button>
        <span className="settings-title">{t('project.add')}</span>
        <button type="button" className="settings-close" disabled={busy} onClick={close} aria-label={t('common.close')}><XIcon /></button>
      </div>
      {view === 'pick' ? <div className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
        <div className="bind-sheet-section">
          <div className="settings-label">{t('project.bindExisting')}</div>
          {loading ? <div className="bind-session-skeleton" role="status" aria-label={t('common.loading')} aria-busy="true">
            {[0,1,2].map(row => <div key={row} className="bind-session-skeleton-row"><i/><i/><i/></div>)}
          </div> : catalogError ? <div className="workspace-load-error" role="alert"><span>{catalogError}</span><button type="button" onClick={onRetry}>{t('common.retry')}</button></div>
          : available.length ? <ul className="bind-session-list">{available.map(project => <li key={project.id}>
            <button type="button" className="bind-session-row" disabled={busy} onClick={() => {
              if (busyRef.current) return;
              busyRef.current = true; setBusy(true);
              try { onBind(project); } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause)); busyRef.current = false; setBusy(false);
              }
            }}><FolderIcon/><span>{project.name}{available.some(other => other.id !== project.id && other.name === project.name) ? ` · ${project.rootPath}` : ''}</span><ChevronRightIcon/></button>
          </li>)}</ul> : <div className="bind-session-empty" role="status">
            <FolderIcon />
            <div><strong>{t('project.noAvailable')}</strong><span>{t('project.noAvailableHint')}</span></div>
          </div>}
        </div>
        <div className="bind-sheet-section bind-sheet-create-section">
          <div className="settings-label">{t('bind.newHeading')}</div>
          <button type="button" disabled={busy} className="bind-session-row bind-session-create" onClick={() => setView('new')}><PlusIcon/><span>{t('project.new')}</span><ChevronRightIcon/></button>
        </div>
        {error && <div className="bind-error" role="alert">{error}</div>}
      </div> : <div className="bind-sheet-body bind-sheet-page bind-sheet-page-new bind-sheet-form-body">
        <div className="opt"><label className="settings-label" htmlFor="project-name">{t('project.name')}</label>
          <input id="project-name" className="bind-input" value={name} maxLength={120} disabled={busy}
            onChange={event => { editedName.current = true; setName(event.target.value); setError(''); }} />
        </div>
        <div className="opt"><div className="settings-label">{t('project.directory')}</div>
          <button type="button" className="field cwd-field" disabled={busy} aria-label={t('project.directory')} onClick={() => setPickerOpen(true)}>
            <span className="cwd-path">{rootPath || t('bind.choose')}</span><span className="cwd-action">{t('bind.choose')}</span>
          </button>
        </div>
        <div className="opt"><label className="settings-label" htmlFor="project-description">{t('project.description')}</label>
          <textarea id="project-description" className="bind-input" value={description} disabled={busy} rows={3}
            onChange={event => { setDescription(event.target.value); setError(''); }} />
        </div>
        {error && <div className="bind-error" role="alert">{error}</div>}
        <div className="settings-btns bind-actions">
          <button type="button" className="fontbtn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
          <button type="button" className="fontbtn bind-confirm" disabled={busy || !name.trim() || name.trim().length > 120 || !rootPath} onClick={() => { void submit(); }}>
            {busy ? t('bind.creating') : t('project.submit')}
          </button>
        </div>
      </div>}
    </div>
    <DirPicker className="project-management-dialog" closeIcon={<XIcon/>} open={pickerOpen} seedCwd={rootPath || null} onClose={() => setPickerOpen(false)} onPick={path => {
      setRootPath(path); setPickerOpen(false); setError('');
      if (!editedName.current) setName(path.replace(/\/+$/, '').split('/').pop() || '/');
    }} />
  </>;
}
