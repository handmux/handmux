import { wrapModalTab } from '../hooks/useModalFocusTrap.js';
import { useMenuPanel } from '../overlays/desktopMenu.js';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '../i18n';
import { ChevronRightIcon, XIcon } from './icons.jsx';

export interface ActionSheetAction {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  danger?: boolean;
  confirm?: boolean;
  confirmLabel?: ReactNode;
  disabled?: boolean;
  submenuOpen?: boolean;
  onClick?: () => void | Promise<void>;
}

export type ActionSheetItem = ActionSheetAction | readonly ActionSheetAction[];

export interface ActionSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  actions?: readonly ActionSheetItem[];
  onClose: () => void;
  onBack?: () => void;
  children?: ReactNode;
  className?: string;
  management?: boolean;
  centered?: boolean;
}

const isActionRow = (item: ActionSheetItem): item is readonly ActionSheetAction[] => Array.isArray(item);

// A shared action menu in the standard bottom-sheet shell. Each action is
// { key, label, icon?, danger?, confirm?, confirmLabel?, onClick }. `icon` (an inline <svg> node)
// renders left of the label for pane/split actions, matching the app's line-icon set. A `confirm` action needs two taps:
// the first arms it (its label switches to confirmLabel), a second fires onClick. Tapping a
// different action or 取消 disarms. (Two-tap confirm mirrors BindSession — no separate dialog.)
export default function ActionSheet({
  open,
  title,
  subtitle = '',
  actions = [],
  onClose,
  onBack,
  children = null,
  className = '',
  management = false,
  centered = false,
}: ActionSheetProps) {
  const panel = useMenuPanel(open, management || centered);
  const [armed, setArmed] = useState<string | null>(null); // key of the confirm action currently armed
  useEffect(() => { if (!open) setArmed(null); }, [open]);
  if (!open) return null;

  const pick = (action: ActionSheetAction): void => {
    if (action.disabled) return;
    if (action.confirm && armed !== action.key) { setArmed(action.key); return; }
    setArmed(null);
    void action.onClick?.();
  };

  // An action renders as a full-width button; an ARRAY of actions renders as one row of equal-width
  // buttons (used for the ◀/▶ reorder pair so they share a line instead of stacking).
  const renderAction = (action: ActionSheetAction) => (
    <button
      key={action.key}
      className={`sheet-action ${action.danger ? 'danger' : ''} ${armed === action.key ? 'armed' : ''}`}
      disabled={action.disabled}
      aria-haspopup={action.submenuOpen === undefined ? undefined : 'dialog'}
      aria-expanded={action.submenuOpen}
      onKeyDown={event => {
        if (event.key !== 'ArrowRight' || action.submenuOpen !== false) return;
        event.preventDefault();
        event.stopPropagation();
        pick(action);
      }}
      onClick={() => pick(action)}
    >
      {action.icon && armed !== action.key && <span className="sheet-action-icon" aria-hidden="true">{action.icon}</span>}
      {action.confirm && armed === action.key ? (action.confirmLabel || t('actionsheet.confirmAgain')) : action.label}
    </button>
  );

  return (
    <>
      <div className="settings-backdrop bind-session-backdrop" onClick={onClose} />
      <div ref={panel} onKeyDown={event => {
        if (event.key === 'Tab' && !event.defaultPrevented
          && event.currentTarget.contains(event.target as Node) && document.querySelector('.app[data-device="desktop"]')) {
          event.stopPropagation();
          wrapModalTab(event.currentTarget, event, { navigateWithin: true });
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        if (!(event.target instanceof HTMLButtonElement)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.sheet-action:not(:disabled)'));
        if (!buttons.length) return;
        event.preventDefault();
        event.stopPropagation();
        const next = buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }} className={`settings-card bind-session-sheet action-sheet${management ? ' management-sheet' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-label={subtitle ? `${title}，${subtitle}` : title} aria-modal="true">
        <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>
        <div className="settings-head">
          {onBack
            ? <button type="button" className="bind-sheet-back" onClick={onBack} aria-label={t('common.back')}><ChevronRightIcon /></button>
            : <span className="bind-sheet-back is-hidden" aria-hidden="true" />}
          <span className="settings-heading">
            <span className="settings-title">{title}</span>
            {subtitle && <span className="settings-subtitle">{subtitle}</span>}
          </span>
          <button className="settings-close" onClick={onClose} aria-label={t('common.close')}><XIcon /></button>
        </div>
        <div className="bind-sheet-body settings-section sheet-actions">
          {children}
          {actions.map((action, index) => (isActionRow(action)
            ? <div key={`row-${index}`} className="sheet-row">{action.map(renderAction)}</div>
            : renderAction(action)))}
          <button className="fontbtn sheet-cancel" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </div>
    </>
  );
}
