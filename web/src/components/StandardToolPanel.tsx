import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { wrapModalTab } from '../hooks/useModalFocusTrap.js';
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

function usePanelFocus<T extends HTMLElement>() {
  const panel = useRef<T>(null);
  const opener = useRef(document.activeElement);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    // Desktop menus already focus a safe action on open.
    if (!node.contains(document.activeElement)) {
      node.querySelector<HTMLButtonElement>('.cmd-close, .settings-close, .settings-confirm-actions button')?.focus({ preventScroll: true });
    }
    const trigger = opener.current;
    return () => {
      // Do not steal focus back from a draft that received an inserted idea.
      if (trigger instanceof HTMLButtonElement && trigger.isConnected && node.contains(document.activeElement)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);
  return panel;
}

function containTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key === 'Tab' && !event.defaultPrevented) wrapModalTab(event.currentTarget, event);
}

export function StandardToolLayer({ className, onClick, children }: {
  className: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const layer = usePanelFocus<HTMLDivElement>();
  return <div ref={layer} className={className} onKeyDown={containTab} onClick={onClick}>{children}</div>;
}

// Each owner keeps its backdrop, history stack and close guards. Only the sheet
// frame is shared, so nested pickers and confirmations remain above it.
export function StandardToolPanel({
  kind, label, title, leading, actions, subtitle, onClose, children,
}: StandardToolPanelProps) {
  const panel = usePanelFocus<HTMLElement>();
  const scheduled = kind === 'scheduled';
  return <section ref={panel} role="dialog" aria-modal="true" aria-label={label}
    className={`standard-tool-panel ${scheduled ? 'tool-sheet scheduled-sheet' : 'idea-panel'}`}
    onKeyDown={containTab}>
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
