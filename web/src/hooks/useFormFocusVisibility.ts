import { useLayoutEffect } from 'react';

// The dialog already fits the keyboard-safe area. Only reveal the clipped part
// of the focused field, without panning the page or an underlying workspace.
function revealField(): void {
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement
    && /^(text|search|password|email|tel|url|number)$/.test(field.type))) || field.readOnly || field.disabled) return;
  const dialog = field.closest('dialog, [role="dialog"]');
  if (!dialog) return;
  for (let body = field.parentElement; body; body = body.parentElement) {
    if (body.clientHeight && body.scrollHeight > body.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(body).overflowY)) {
      const top = body.getBoundingClientRect().top + body.clientTop;
      const bottom = top + body.clientHeight;
      const box = field.getBoundingClientRect();
      // For tall textareas, leave the native caret position alone while any part is visible.
      if (box.height > body.clientHeight && box.top < bottom && box.bottom > top) return;
      if (box.top < top) body.scrollTop -= top - box.top;
      else if (box.bottom > bottom) body.scrollTop += Math.min(box.bottom - bottom, box.top - top);
      return;
    }
    if (body === dialog) return;
  }
}

export function useFormFocusVisibility(keyboardInset: number): void {
  useLayoutEffect(revealField, [keyboardInset]);
  useLayoutEffect(() => {
    document.addEventListener('focusin', revealField);
    // Android can shrink the layout with keyboardInset staying at zero.
    window.addEventListener('resize', revealField);
    return () => {
      document.removeEventListener('focusin', revealField);
      window.removeEventListener('resize', revealField);
    };
  }, []);
}
