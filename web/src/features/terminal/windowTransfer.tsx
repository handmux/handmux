import { useId, useRef } from 'react';
import type { TmuxSession, TmuxWindow } from '../../api.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap.js';
import { t } from '../../i18n';
import { OverlayPortal } from '../../overlays/OverlayHost.js';
import { terminalSessionBackend, terminalSessionCapabilities, terminalSessionLabel, terminalWindowLabel } from '../../terminalSessions.js';
import './windowTransfer.css';

export interface WindowTransfer {
  source: TmuxSession;
  target: TmuxSession;
  window: Pick<TmuxWindow, 'id' | 'panes' | 'name'>;
  before: string | undefined;
}

export function acceptsWindow(source: TmuxSession, target: TmuxSession): boolean {
  if (source.id === target.id || source.name === target.name || source.projectOwned || target.projectOwned
    || !terminalSessionCapabilities(source).manage || !terminalSessionCapabilities(target).manage
    || terminalSessionBackend(source) !== terminalSessionBackend(target)) return false;
  if (terminalSessionBackend(source) === 'tmux') return source.epoch === target.epoch;
  const instance = (id: string) => /^rex:s:([^:]+):/.exec(id)?.[1];
  return !!instance(source.id) && instance(source.id) === instance(target.id);
}

export function LastWindowConfirmation({ move, onCancel, onMove }: {
  move: WindowTransfer;
  onCancel: () => void;
  onMove: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useBackButton(true, onCancel);
  useModalFocusTrap({active:true, dialogRef:dialog, initialFocusRef:cancel, returnFocusRef:trigger, preventFocusScroll:true});
  return <OverlayPortal>
    <div className="settings-confirm-backdrop window-transfer-confirm" onClick={event => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <section className="settings-confirm" role="alertdialog" aria-modal="true" ref={dialog}
        aria-labelledby={id} aria-describedby={id + '-detail'}>
        <h2 id={id}>{t('app.transferTitle', { window:terminalWindowLabel(move.window), target:terminalSessionLabel(move.target) })}</h2>
        <p id={id + '-detail'}>{t(terminalSessionBackend(move.source) === 'rex' ? 'app.transferLastRex' : 'app.transferLastTmux',
          { source:terminalSessionLabel(move.source) })}</p>
        <div className="settings-confirm-actions">
          <button type="button" ref={cancel} autoFocus onClick={onCancel}>{t('common.cancel')}</button>
          <button type="button" onClick={onMove}>{t('app.transferMove')}</button>
        </div>
      </section>
    </div>
  </OverlayPortal>;
}
