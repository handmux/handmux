import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import { isImeKey } from '../keyboardEvent.js';
import { t } from '../i18n';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';

const NAME_RE = /^[A-Za-z0-9-]{1,16}$/; // mirrors the server; rename requires a non-blank valid name

// Rename a session or a window. Prefilled with the current name; the new name must match the same
// rule as creation (≤16, letters/digits/hyphens). onSubmit(name) does the work in App and may
// throw — its message is shown inline and the button re-enables for a retry. On success App closes
// the modal (open → false).
interface RenameModalProps {
  open: boolean;
  title: string;
  currentName?: string;
  onClose: () => void;
  onSubmit: (name: string, description?: string) => Promise<void> | void;
  currentDescription?: string;
  nameLabel?: string;
  footer?: ReactNode;
  validateName?: (name: string) => boolean;
  nameRule?: string;
  lockWhileBusy?: boolean;
  className?: string;
  closeIcon?: ReactNode;
}

export default function RenameModal({
  open, title, currentName = '', currentDescription, nameLabel = t('rename.new_name'), footer, onClose, onSubmit, validateName = name => NAME_RE.test(name), nameRule = t('rename.name_rule'), lockWhileBusy = false, className = '', closeIcon = '✕',
}: RenameModalProps) {
  const id=useId();
  const panel = useDesktopPanelFocus<HTMLDivElement>(open);
  const [name, setName] = useState(currentName);
  const [description, setDescription] = useState(currentDescription??'');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    setName(currentName); setDescription(currentDescription??''); setError(''); setBusy(false); busyRef.current = false;
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(focusTimer);
  }, [open, currentName, currentDescription]);

  if (!open) return null;
  const descriptionMode = currentDescription !== undefined;

  const submit = async (): Promise<void> => {
    if (busyRef.current) return;
    const n = name.trim();
    if (!validateName(n)) { setError(nameRule); return; }
    busyRef.current = true; setBusy(true); setError('');
    try { if(currentDescription===undefined)await onSubmit(n);else await onSubmit(n,description); }
    catch (error: unknown) {
      setError(error instanceof Error && error.message ? error.message : t('rename.failed'));
      busyRef.current = false; setBusy(false);
    }
  };

  const close = (): void => { if (!lockWhileBusy || !busyRef.current) onClose(); };
  return (
    <>
      <div className={`settings-backdrop${descriptionMode ? ' bind-session-backdrop' : ''}`} onClick={close} />
      <div
        {...panel}
        className={`settings-card${descriptionMode ? ' bind-session-sheet' : ' form-dialog'}${className ? ` ${className}` : ''}`}
        role="dialog" aria-label={title} aria-modal="true"
      >
        {descriptionMode && <div className="bind-sheet-grabber" aria-hidden="true"><i/></div>}
        <div className="settings-head">
          {descriptionMode && <span className="bind-sheet-back is-hidden" aria-hidden="true"/>}
          <span className="settings-title">{title}</span>
          <button className="settings-close" disabled={lockWhileBusy && busy} onClick={close} aria-label={t('common.close')}>{closeIcon}</button>
        </div>
        <div className={descriptionMode ? 'bind-sheet-body bind-sheet-form-body' : 'settings-section'}>
          <div className={descriptionMode ? 'opt' : undefined}>
          <label className="settings-label" htmlFor={`${id}-name`}>{nameLabel}</label>
          <input
            id={`${id}-name`}
            ref={inputRef}
            className="bind-input"
            value={name}
            placeholder={nameRule}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setName(event.target.value); setError('');
            }}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter' && !isImeKey(event.nativeEvent)) void submit();
            }}
          />
          </div>
          {currentDescription!==undefined&&<div className="opt">
            <label className="settings-label" htmlFor={`${id}-description`}>{t('project.description')}</label>
            <textarea id={`${id}-description`} className="bind-input" rows={3} value={description} disabled={busy}
              onChange={event=>{setDescription(event.target.value);setError('');}}/>
          </div>}
          {footer}
          {error && <div className="bind-error">{error}</div>}
          <div className="settings-btns bind-actions">
            <button className="fontbtn" disabled={lockWhileBusy && busy} onClick={close}>{t('common.cancel')}</button>
            <button className="fontbtn bind-confirm" onClick={() => void submit()} disabled={busy}>
              {busy ? t('rename.saving') : t('common.save')}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
