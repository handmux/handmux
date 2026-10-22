import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';
import DirPicker from './DirPicker.jsx';
import { XIcon } from './icons.jsx';

export interface ProjectDraft { name: string; rootPath: string; description: string }
interface Props {
  open: boolean;
  onClose: () => void;
  onSubmit: (draft: ProjectDraft) => Promise<void> | void;
}

export default function AddProjectSheet({ open, onClose, onSubmit }: Props) {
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
    setName(''); setRootPath(''); setDescription(''); setError(''); setPickerOpen(false);
    editedName.current = false;
  }, [open]);
  const close = (): void => { if (!busyRef.current) onClose(); };
  useBackButton(open, () => {
    if (restoringHistory.current) { restoringHistory.current = false; return; }
    if (busyRef.current) { restoringHistory.current = true; window.history.forward(); return; }
    onClose();
  });
  if (!open) return null;
  const submit = async (): Promise<void> => {
    if (busyRef.current || !name.trim() || name.trim().length > 120 || !rootPath) return;
    busyRef.current = true; setBusy(true); setError('');
    try { await onSubmit({name: name.trim(), rootPath, description}); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return <>
    <div className="settings-backdrop bind-session-backdrop" onClick={close} />
    <div className="settings-card bind-session-sheet" role="dialog" aria-label={t('project.add')} aria-modal="true" aria-busy={busy || undefined}>
      <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>
      <div className="settings-head">
        <span className="bind-sheet-back is-hidden" aria-hidden="true" />
        <span className="settings-title">{t('project.add')}</span>
        <button type="button" className="settings-close" disabled={busy} onClick={close} aria-label={t('common.close')}><XIcon /></button>
      </div>
      <div className="bind-sheet-body bind-sheet-page bind-sheet-page-new bind-sheet-form-body">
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
      </div>
    </div>
    <DirPicker open={pickerOpen} seedCwd={rootPath || null} onClose={() => setPickerOpen(false)} onPick={path => {
      setRootPath(path); setPickerOpen(false); setError('');
      if (!editedName.current) setName(path.replace(/\/+$/, '').split('/').pop() || '/');
    }} />
  </>;
}
