import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../i18n';
import { WrapTextIcon } from './icons.js';

const key = 'tw_doc_wrap';
const readers = new Set<(enabled: boolean) => void>();
let sessionValue: boolean | undefined;

function readWrap(): boolean {
  if (sessionValue !== undefined) return sessionValue;
  try { return localStorage.getItem(key) !== '0'; } catch { return true; }
}

function setWrap(enabled: boolean) {
  try { localStorage.setItem(key, enabled ? '1' : '0'); sessionValue = undefined; }
  catch { sessionValue = enabled; }
  // The Git diff stays mounted when the user opens its current file.
  for (const update of readers) update(enabled);
}

// Capture before *any* subscriber reflows. Keep a visible diff row in place,
// falling back to the same reading fraction used by document scroll memory.
function rememberPosition(view: HTMLElement) {
  const top = view.getBoundingClientRect().top;
  const row = Array.from(view.querySelectorAll('.git-diff-line')).find(line =>
    line.getBoundingClientRect().bottom > top);
  const offset = row?.getBoundingClientRect().top;
  const ratio = view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight);
  return () => {
    if (row?.isConnected && offset !== undefined) {
      // A previously clipped line can shrink to one row after disabling wrapping.
      const current = row.getBoundingClientRect();
      view.scrollTop += current.top - (offset + current.height <= top ? top : offset);
    } else view.scrollTop = ratio * (view.scrollHeight - view.clientHeight);
  };
}

export function useReaderWrap(view: RefObject<HTMLElement | null> | null) {
  const [enabled, setEnabled] = useState(readWrap);
  const restore = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    if (!view) return;
    setEnabled(readWrap());
    const update = (value: boolean) => {
      if (view.current) restore.current = rememberPosition(view.current);
      setEnabled(value);
    };
    readers.add(update);
    return () => { readers.delete(update); };
  }, [view]);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [enabled]);
  return enabled;
}

export function ReaderWrapButton({ enabled }: { enabled: boolean }) {
  const label = t('doc.wordWrap');
  return <button className="doc-zoom-btn doc-zoom-icon doc-wrap-toggle" title={label}
    aria-label={label} aria-pressed={enabled} onClick={() => setWrap(!enabled)}><WrapTextIcon /></button>;
}
