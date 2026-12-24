import type { ReactNode } from 'react';

interface ToolbarButtonProps {
  label: string;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  pressed?: boolean | undefined;
  onClick: () => void;
}

export function ToolbarButton({ label, children, className, disabled, pressed, onClick }: ToolbarButtonProps) {
  return (
    <button type="button" className={className ? `topbar-icon ${className}` : 'topbar-icon'}
      title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}
