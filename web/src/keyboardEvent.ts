export function isImeKey(event: KeyboardEvent): boolean {
  // Safari can report the key that commits a candidate after compositionend, with isComposing false.
  return event.isComposing || event.keyCode === 229;
}
