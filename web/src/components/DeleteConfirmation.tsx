import { useRef } from 'react';
import { useBackButton } from '../hooks/useBackButton.js';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { t } from '../i18n';

export function DeleteConfirmation({kind,subject,onClose,onConfirm}: {
  kind:'idea'|'notification'|'history';
  subject:string;
  onClose():void;
  onConfirm():void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const submitted = useRef(false);
  useBackButton(true,onClose);
  useModalFocusTrap({active:true,dialogRef:dialog,initialFocusRef:cancel,returnFocusRef:trigger});
  const title = t(`delete.${kind}`);
  return <div className="settings-confirm-backdrop item-delete" onClick={onClose}>
    <div className="settings-confirm" ref={dialog} role="alertdialog" aria-modal="true" aria-label={title}
      onClick={event => event.stopPropagation()}>
      <h2>{title}</h2>
      <p>{subject}</p>
      <div className="settings-confirm-actions">
        <button type="button" autoFocus ref={cancel} onClick={onClose}>{t('common.cancel')}</button>
        <button type="button" className="danger" onClick={() => {
          if (submitted.current) return;
          submitted.current = true;
          onClose();
          onConfirm();
        }}>{t('common.delete')}</button>
      </div>
    </div>
  </div>;
}
