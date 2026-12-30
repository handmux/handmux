import { DeleteConfirmation } from './DeleteConfirmation.js';
import { DesktopOverlayPortal } from '../overlays/OverlayHost.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';
import { useToast } from '../overlays/Toast.js';
import { useCopyFeedback } from '../hooks/useCopyFeedback.js';
import { useEffect, useRef, useState } from 'react';
import { loadFavs, addFav, removeFav } from '../favStore.js';
import { isImeKey } from '../keyboardEvent.js';
import { XIcon, CopyIcon, CheckIcon } from './icons.jsx';
import { t } from '../i18n';

export interface FavDrawerProps {
  open: boolean;
  mode: 'command' | 'agent';
  recent?: string[];
  onSend: (text: string) => void;
  onFill: (text: string) => void;
  onClose: () => void;
  onDelete?: (text: string) => void;
  historyOnly?: boolean;
}

// Bottom drawer. Two shapes:
//  • default — the 常用 editor for the current mode (reply chips + command rows + add/delete).
//  • historyOnly — REAL history: just the list of things sent through the composer (recent), tap to
//    insert, or execute explicitly. No 常用 (those live in the chat page's quick-command strip now).
export default function FavDrawer({
  open,
  mode,
  recent = [],
  onSend,
  onFill,
  onClose,
  onDelete,
  historyOnly = false,
}: FavDrawerProps) {
  const toast = useToast();
  const panel = useDesktopPanelFocus<HTMLDivElement>(open);
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => { if (!open) setDeleting(null); }, [open]);
  const { copied, copy } = useCopyFeedback(open ? mode : '');
  const [items, setItems] = useState(() => loadFavs(mode));
  // Uncontrolled adder: read the field via a ref so the value survives a raw programmatic set (React's
  // controlled value-tracker would otherwise swallow synthetic input events).
  const inputRef = useRef<HTMLInputElement>(null);
  // Reload when the mode changes (drawer is remounted per open in BottomDock, but guard anyway).
  const [seenMode, setSeenMode] = useState(mode);
  if (seenMode !== mode) { setSeenMode(mode); setItems(loadFavs(mode)); }
  if (!open) return null;

  const replies = historyOnly ? [] : items.filter((f) => f.kind === 'reply');
  const cmds = historyOnly ? [] : items.filter((f) => f.kind === 'cmd');
  const add = () => {
    const text = (inputRef.current?.value || '').trim();
    if (!text) return;
    const kind = mode === 'agent' && !text.startsWith('/') ? 'reply' : 'cmd';
    try { setItems(addFav(mode, { kind, text })); }
    catch { toast.error(t('common.localSaveFailed')); return; }
    if (inputRef.current) inputRef.current.value = '';
  };
  const del = (text: string): void => {
    try { setItems(removeFav(mode, text)); }
    catch { toast.error(t('common.localSaveFailed')); }
  };

  return (
    <DesktopOverlayPortal>
      {deleting && recent.includes(deleting) && onDelete && <DeleteConfirmation kind="history" subject={deleting}
        onClose={() => setDeleting(null)} onConfirm={() => onDelete(deleting)} />}
      <div className="cmd-backdrop" onClick={onClose} />
      <div {...panel} className={`cmd-panel${historyOnly ? ' history' : ''}`} role="dialog" aria-modal="true"
        aria-label={t(historyOnly ? 'dock.history' : 'fav.title')}>
        <div className="cmd-head">
          <span className="cmd-title">{historyOnly ? t('dock.history') : t('fav.title')}</span>
          <button className="cmd-close" onClick={onClose} aria-label={t('common.close')}><XIcon /></button>
        </div>
        <div className="cmd-list">
          {historyOnly && <div className="cmd-hint">{t('history.scope')}</div>}
          {replies.length > 0 && (
            <div className="fav-chips">
              {replies.map((f) => (
                <span key={f.text} className="fav-chip"
                  onClick={() => onSend(f.text)} onContextMenu={(e) => { e.preventDefault(); del(f.text); }}>{f.text}</span>
              ))}
            </div>
          )}
          {cmds.map((f) => (
            <div key={f.text} className="cmd-row">
              <span className="cmd-text" onClick={() => onSend(f.text)} onDoubleClick={() => onFill(f.text)}>{f.text}</span>
              <button className="cmd-del" onClick={() => del(f.text)} aria-label={t('common.delete')}><XIcon /></button>
            </div>
          ))}
          {recent.map((cmd) => (
            <div key={`r:${cmd}`} className="cmd-row">
              <button type="button" className="cmd-text" onClick={() => onFill(cmd)}>{cmd}</button>
              <button type="button" className="cmd-execute" onClick={() => onSend(cmd)}>{t('history.run')}</button>
              <button className="cmd-copy" onClick={() => void copy(cmd, cmd)} aria-label={t(copied === cmd ? 'common.copied' : 'common.copy')}>{copied === cmd ? <CheckIcon /> : <CopyIcon />}</button>
              {onDelete && (
                <button className="cmd-del" onClick={() => setDeleting(cmd)} aria-label={t('common.delete')}><XIcon /></button>
              )}
            </div>
          ))}
          {historyOnly && recent.length === 0 && <div className="cmd-empty">{t('history.empty')}</div>}
          {!historyOnly && (
            <div className="fav-add">
              <input ref={inputRef} className="fav-add-input" placeholder={t('fav.addPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e.nativeEvent)) add(); }} />
              <button className="fav-add-btn" onClick={add}>{t('fav.add')}</button>
            </div>
          )}
        </div>
      </div>
    </DesktopOverlayPortal>
  );
}
