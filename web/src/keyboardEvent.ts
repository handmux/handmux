export function isImeKey(event: KeyboardEvent): boolean {
  // Safari can report the key that commits a candidate after compositionend, with isComposing false.
  return event.isComposing || event.keyCode === 229;
}

// Tablets keep Return for native multiline editing, including with a hardware keyboard.
export function isDraftSendKey(event: KeyboardEvent, desktop: boolean, commandEnter: boolean): boolean {
  if (event.key !== 'Enter' || event.shiftKey || isImeKey(event)) return false;
  return desktop || (commandEnter && event.metaKey && !event.ctrlKey && !event.altKey);
}
