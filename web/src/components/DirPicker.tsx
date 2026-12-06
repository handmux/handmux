import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import FileBrowser from './FileBrowser.jsx';
import { fetchPaneCwd } from '../api.js';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';

export interface DirPickerProps {
  open: boolean;
  seedCwd?: string | null;
  projectRoot?: string | null;
  hint?: ReactNode;
  pane?: string | null;
  allowMkdir?: boolean;
  onPick: (dir: string) => void | Promise<void>;
  onClose: () => void;
  inset?: number;
  busy?: boolean;
  className?: string;
  closeIcon?: ReactNode;
}

const noop = (): void => {};

function cwdOf(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const cwd = (value as Record<string, unknown>).cwd;
  return typeof cwd === 'string' && cwd ? cwd : null;
}

// Directory-only picker overlay. FileBrowser owns path validation and the $HOME fallback.
export default function DirPicker({
  open,
  seedCwd = null,
  projectRoot = null,
  hint = null,
  pane = null,
  allowMkdir = false,
  onPick,
  onClose,
  inset = 0,
  busy = false,
  className = '',
  closeIcon = '✕',
}: DirPickerProps) {
  const defaultPath = projectRoot ?? seedCwd;
  const [path, setPath] = useState<string | null>();
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setPath(undefined);
  }
  const jumpRequest = useRef(0);
  useEffect(() => () => { ++jumpRequest.current; }, [open, pane]);
  const restoringHistory = useRef(false);
  useBackButton(open, () => {
    if (restoringHistory.current) {
      restoringHistory.current = false;
      return;
    }
    if (busy) {
      restoringHistory.current = true;
      window.history.forward();
      return;
    }
    onClose();
  });
  // Follow the default until the user starts browsing, including while their folder is loading.
  const keepCurrentPath = (): void => {
    ++jumpRequest.current;
    setPath(current => current === undefined ? defaultPath : current);
  };
  const jumpToCwd = pane ? async (): Promise<void> => {
    keepCurrentPath();
    const request = jumpRequest.current;
    try {
      const cwd = cwdOf(await fetchPaneCwd(pane));
      if (cwd && request === jumpRequest.current) setPath(cwd);
    } catch { /* ignore */ }
  } : null;
  if (!open) return null;
  const style: CSSProperties & { '--kb-inset': string } = {
    transform: `translate(-50%, calc(-50% + ${inset / 2}px))`,
    '--kb-inset': `${inset}px`,
  };
  return (
    <>
      <div className="settings-backdrop dirpick-backdrop" onClick={busy ? undefined : onClose} />
      <div className={`settings-card dirpick-card${className ? ` ${className}` : ''}`} style={style}
        role="dialog" aria-label={t('dirpicker.title')} aria-modal="true" aria-busy={busy || undefined}>
        <div className="settings-head">
          <span className="settings-title">{t('dirpicker.title')}</span>
          <button className="settings-close" disabled={busy} onClick={onClose}
            aria-label={t('common.close')}>{closeIcon}</button>
        </div>
        {hint && <div className="dirpick-hint">{hint}</div>}
        <FileBrowser
          path={path === undefined ? defaultPath : path} projectRoot={projectRoot}
          onNavigate={setPath} onNavigateStart={keepCurrentPath} onOpenDoc={noop}
          onJumpToCwd={jumpToCwd}
          pickMode allowMkdir={allowMkdir} onPick={onPick} pickDisabled={busy} overlayActive={open}
        />
      </div>
    </>
  );
}
