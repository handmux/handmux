import { useEffect, type RefObject } from 'react';
import { useEscapeLayer } from './useEscapeLayer.js';

const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisibleControl(element: HTMLElement): boolean {
  if (element.closest('[hidden], [inert]')) return false;
  const {visibility} = getComputedStyle(element);
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  // Markdown folding hides entire blocks via CSS, including links inside those blocks.
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

export function wrapModalTab(dialog: HTMLElement, event: Pick<KeyboardEvent, 'shiftKey' | 'preventDefault'>): void {
  const candidates = [...(dialog.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  const first = candidates.find(isVisibleControl);
  if (!first) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const last = candidates.reverse().find(isVisibleControl) ?? first;
  const current = document.activeElement;
  if (event.shiftKey && (!dialog.contains(current) || current === first)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (!dialog.contains(current) || current === last)) {
    event.preventDefault();
    first.focus();
  }
}

interface ModalFocusTrapOptions {
  active: boolean;
  dialogRef: RefObject<HTMLElement>;
  initialFocusRef: RefObject<HTMLElement>;
  returnFocusRef?: RefObject<HTMLElement>;
  onClose?: () => void;
  preventFocusScroll?: boolean;
}

export function useModalFocusTrap({
  active,
  dialogRef,
  initialFocusRef,
  returnFocusRef,
  onClose,
  preventFocusScroll = false,
}: ModalFocusTrapOptions): void {
  // History-backed overlays already register their Escape action alongside Back.
  useEscapeLayer(active && !!onClose, () => onClose?.());

  useEffect(() => {
    if (!active) return undefined;
    const returnTarget = returnFocusRef?.current;
    const focusOptions = preventFocusScroll ? { preventScroll: true } : undefined;
    const frame = requestAnimationFrame(() => initialFocusRef.current?.focus(focusOptions));
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (dialog) wrapModalTab(dialog, event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown);
      returnTarget?.focus(focusOptions);
    };
  }, [active, dialogRef, initialFocusRef, returnFocusRef, preventFocusScroll]);
}
