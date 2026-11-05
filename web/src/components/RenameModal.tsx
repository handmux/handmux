import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import { t } from '../i18n';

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
  onSubmit: (name: string) => Promise<void> | void;
  inset?: number;
  validateName?: (name: string) => boolean;
  nameRule?: string;
  lockWhileBusy?: boolean;
  className?: string;
  closeIcon?: ReactNode;
}

export default function RenameModal({
  open, title, currentName = '', onClose, onSubmit, inset = 0, validateName = name => NAME_RE.test(name), nameRule = t('rename.name_rule'), lockWhileBusy = false, className = '', closeIcon = '✕',
}: RenameModalProps) {
  const [name, setName] = useState(currentName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    setName(currentName); setError(''); setBusy(false); busyRef.current = false;
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(focusTimer);
  }, [open, currentName]);

  if (!open) return null;

  const submit = async (): Promise<void> => {
    if (busyRef.current) return;
    const n = name.trim();
    if (!validateName(n)) { setError(nameRule); return; }
    busyRef.current = true; setBusy(true); setError('');
    try { await onSubmit(n); }
    catch (error: unknown) {
      setError(error instanceof Error && error.message ? error.message : t('rename.failed'));
      busyRef.current = false; setBusy(false);
    }
  };

  const close = (): void => { if (!lockWhileBusy || !busyRef.current) onClose(); };
  return (
    <>
      <div className="settings-backdrop" onClick={close} />
      <div
        className={`settings-card${className ? ` ${className}` : ''}`}
        style={{ transform: `translate(-50%, calc(-50% + ${inset / 2}px))` }}
        role="dialog" aria-label={title} aria-modal="true"
      >
        <div className="settings-head">
          <span className="settings-title">{title}</span>
          <button className="settings-close" disabled={lockWhileBusy && busy} onClick={close} aria-label={t('common.close')}>{closeIcon}</button>
        </div>
        <div className="settings-section">
          <div className="settings-label">{t('rename.new_name')}</div>
          <input
            ref={inputRef}
            className="bind-input"
            value={name}
            placeholder={nameRule}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setName(event.target.value); setError('');
            }}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter') void submit();
            }}
          />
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
