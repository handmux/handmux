import { useRef } from 'react';
import { overlayStackActive } from '../overlays/overlayStack.js';

// Updating a controlled textarea moves its selection to the end. Remember the
// insertion point between queued shares without touching the unfocused field:
// on iOS even setSelectionRange can take focus away from the next dialog.
export function useDraftInsertion() {
  const pending = useRef<{ owner: object; value: string; position: number }>();
  const reset = () => { pending.current = undefined; };
  const insert = (field: HTMLTextAreaElement, text: string, owner: object, isCurrent: () => boolean) => {
    // FormData may use CRLF. Textarea values and selection offsets use LF.
    const normalized = text.replace(/\r\n?/g, '\n');
    const previous = pending.current;
    const cursor = previous?.owner === owner && previous.value === field.value ? previous.position : undefined;
    const start = cursor ?? field.selectionStart;
    const end = cursor ?? field.selectionEnd;
    const value = field.value.slice(0, start) + normalized + field.value.slice(end);
    const position = start + normalized.length;
    const entry = { owner, value, position };
    pending.current = entry;
    requestAnimationFrame(() => {
      if (pending.current !== entry || !isCurrent() || overlayStackActive()) return;
      field.focus({ preventScroll: true });
      if (document.activeElement !== field) return;
      reset();
      field.setSelectionRange(position, position);
    });
    return value;
  };
  return { insert, reset };
}
