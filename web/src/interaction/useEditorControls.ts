import { useRef, type MouseEvent, type PointerEvent } from 'react';

function buttonAt(event: MouseEvent<HTMLElement>) {
  if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return undefined;
  return event.target.closest('button');
}

export function useEditorControls(keepFocus?: () => boolean) {
  const touchStart = useRef<HTMLButtonElement | null>();
  const onDown = (event: MouseEvent<HTMLElement>) => {
    const button = buttonAt(event);
    if (button === undefined) return; // A portalled dialog owns its own focus.
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;
    if (keepFocus && !keepFocus()) return;
    // WebKit drops a button's click if touch pointerdown is cancelled. Prevent
    // focus transfer on the following mousedown without dispatching any action.
    if ('pointerType' in event && event.pointerType === 'touch' && button) return;
    if (event.cancelable) event.preventDefault();
  };
  return {
    onPointerDown: onDown, onMouseDown: onDown,
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      touchStart.current = event.pointerType === 'touch' ? buttonAt(event) : undefined;
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      // A captured pointerup can press Right, then Chromium delivers click to
      // the adjacent Enter key at lift-off. Ignore only cross-button touches.
      if (!event.detail || touchStart.current === undefined) return;
      const origin = touchStart.current;
      touchStart.current = undefined;
      const target = buttonAt(event);
      if (!target || target === origin) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
