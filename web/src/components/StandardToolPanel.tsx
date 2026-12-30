import type { ReactNode } from 'react';
import { usePanelFocus } from '../hooks/usePanelFocus.js';
import { t } from '../i18n';
import { XIcon } from './icons.js';

interface StandardToolPanelProps {
  kind: 'ideas' | 'scheduled';
  label: string;
  title: string;
  leading: ReactNode;
  actions?: ReactNode;
  subtitle?: ReactNode;
  onClose(): void;
  children: ReactNode;
}

export function StandardToolLayer({ className, onClick, children }: {
  className: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const layer = usePanelFocus<HTMLDivElement>();
  return <div {...layer} className={className} onClick={onClick}>{children}</div>;
}

// Each owner keeps its backdrop, history stack and close guards. Only the sheet
// frame is shared, so nested pickers and confirmations remain above it.
export function StandardToolPanel({
  kind, label, title, leading, actions, subtitle, onClose, children,
}: StandardToolPanelProps) {
  const panel = usePanelFocus<HTMLElement>();
  const scheduled = kind === 'scheduled';
  return <section {...panel} role="dialog" aria-modal="true" aria-label={label}
    className={`standard-tool-panel ${scheduled ? 'tool-sheet scheduled-sheet' : 'idea-panel'}`}>
    <div className="tool-sheet-grip" aria-hidden="true" />
    <header className={`tool-sheet-head standard-tool-head ${scheduled ? 'scheduled-head' : 'idea-head'}`}>
      <div className={`standard-tool-header${scheduled ? ' scheduled-head-main' : ''}`}>
        {leading}
        <span className="tool-sheet-title">{title}</span>
        {actions}
        <button type="button" className={`cmd-close${scheduled ? ' scheduled-close' : ''}`}
          aria-label={t('common.close')} onClick={onClose}><XIcon /></button>
      </div>
      {subtitle && <p className={`standard-tool-subtitle ${scheduled ? 'scheduled-subtitle' : 'idea-context'}`}>{subtitle}</p>}
    </header>
    {children}
  </section>;
}
