import { useEffect, type RefObject } from 'react';
import { useEscapeLayer } from './useEscapeLayer.js';
import { useDesktopOverlay } from '../overlays/OverlayHost.js';
import { getDesktopMenuTrigger } from '../overlays/desktopMenu.js';

const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  'details > summary',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisibleControl(element: HTMLElement): boolean {
  if (element.closest('[hidden], [inert], details:not([open]) > :not(summary)')) return false;
  const {visibility} = getComputedStyle(element);
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  // Markdown folding hides entire blocks via CSS, including links inside those blocks.
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

export function wrapModalTab(
  dialog: HTMLElement,
  event: Pick<KeyboardEvent, 'shiftKey' | 'preventDefault'>,
  { navigateWithin = false }: { navigateWithin?: boolean } = {},
): void {
  const candidates = [...(dialog.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  // WebKit can skip all buttons on Tab, escaping a desktop dialog from a
  // text field in the middle. Opt in only where the panel owns navigation.
  if (navigateWithin) {
    event.preventDefault();
    if (event.shiftKey) candidates.reverse();
    const start = candidates.findIndex(control => control === document.activeElement) + 1;
    const next = [...candidates.slice(start), ...candidates.slice(0, start)].find(control =>
      control.tabIndex >= 0 && !control.matches(':disabled, input[type=hidden]')
      && !control.closest('[aria-hidden="true"]') && isVisibleControl(control));
    (next ?? dialog).focus();
    return;
  }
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
  const desktop = useDesktopOverlay();
  // History-backed overlays already register their Escape action alongside Back.
  useEscapeLayer(active && !!onClose, () => onClose?.());

  useEffect(() => {
    if (!active) return undefined;
    const opener = returnFocusRef?.current;
    const returnTarget = desktop && opener ? getDesktopMenuTrigger(opener) : opener;
    const focusOptions = preventFocusScroll ? { preventScroll: true } : undefined;
    const frame = requestAnimationFrame(() => initialFocusRef.current?.focus(focusOptions));
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      // Nested dialogs can be portals outside their parent dialog's DOM.
      if (desktop && event.target instanceof Element && !dialog.contains(event.target)
        && event.target.closest('[aria-modal="true"]')) return;
      wrapModalTab(dialog, event, { navigateWithin: desktop });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown);
      if (returnTarget instanceof HTMLElement) returnTarget.focus(focusOptions);
    };
  }, [active, dialogRef, initialFocusRef, returnFocusRef, preventFocusScroll, desktop]);
}
