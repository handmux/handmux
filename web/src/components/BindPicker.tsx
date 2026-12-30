import type { ReactNode } from 'react';
import { t } from '../i18n';
import { ChevronRightIcon, PlusIcon } from './icons.jsx';

interface Props {
  existingLabel: string;
  children: ReactNode;
  actions: readonly { label: string; onClick: () => void }[];
  quickActions?: boolean;
  busy: boolean;
  error: string;
}

export default function BindPicker({ existingLabel, children, actions, quickActions, busy, error }: Props) {
  const create = (
    <div className={`bind-sheet-section bind-sheet-create-section${quickActions ? ' bind-session-kinds' : ''}`}>
      {!quickActions && <div className="settings-label">{t('bind.newHeading')}</div>}
      {actions.map(({ label, onClick }) => (
        <button key={label} type="button" className="bind-session-row bind-session-create" disabled={busy} onClick={onClick}>
          <PlusIcon />
          <span>{label}</span>
          {!quickActions && <ChevronRightIcon />}
        </button>
      ))}
    </div>
  );
  return (
    <div className="bind-sheet-body bind-sheet-page bind-sheet-page-picker">
      {quickActions && create}
      <div className="bind-sheet-section">
        <div className="settings-label">{existingLabel}</div>
        {children}
      </div>
      {!quickActions && create}
      {error && <div className="bind-error" role="alert">{error}</div>}
    </div>
  );
}
