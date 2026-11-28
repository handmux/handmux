export function openDocInlineInput(
  node: HTMLElement,
  mount: HTMLElement,
  offset: number,
  onChange: (value: string, stream: boolean) => void,
  onClose: () => void,
  label: string,
  getScale?: () => number,
) {
  const document = node.ownerDocument;
  const input = document.createElement('input');
  const measure = document.createElement('span');
  const style = getComputedStyle(node);
  const singleLine = (text: string) => text.replace(/[\r\n\t]+/g, ' ');
  const original = node.textContent ?? '';
  const visibility = node.style.visibility;
  input.type = 'text';
  input.value = singleLine(original);
  input.enterKeyHint = 'done';
  input.setAttribute('data-doc-inline-input', '');
  input.setAttribute('aria-label', label);
  measure.setAttribute('aria-hidden', 'true');
  input.style.cssText = 'position:fixed;z-index:1;box-sizing:border-box;min-width:0;max-width:none;' +
    'margin:0;padding:0;border:0;border-radius:2px;outline:1px solid #68a9ff;appearance:none;' +
    'background:var(--doc-inline-background, Canvas);';
  measure.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;white-space:pre;';
  for (const property of ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
    'line-height', 'letter-spacing', 'word-spacing', 'text-transform', 'direction', 'color']) {
    const value = style.getPropertyValue(property);
    input.style.setProperty(property, value);
    measure.style.setProperty(property, value);
  }
  mount.append(measure, input);
  node.style.visibility = 'hidden';

  const position = () => {
    const rect = node.getClientRects()[0] ?? node.getBoundingClientRect();
    if (getScale) {
      const scale = getScale() || 1;
      for (const property of ['font-size', 'line-height', 'letter-spacing', 'word-spacing']) {
        const value = style.getPropertyValue(property);
        if (!value.endsWith('px')) continue;
        const scaled = `${parseFloat(value) * scale}px`;
        input.style.setProperty(property, scaled);
        measure.style.setProperty(property, scaled);
      }
    }
    input.style.left = input.style.top = '0px';
    const origin = input.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const width = mount === document.body ? document.documentElement.clientWidth : mount.getBoundingClientRect().right;
    input.style.left = `${left - origin.left}px`;
    input.style.top = `${rect.top - origin.top}px`;
    input.style.height = `${rect.height || parseFloat(style.lineHeight) || parseFloat(style.fontSize) || 16}px`;
    measure.textContent = input.value;
    input.style.width = `${Math.max(1, Math.min(width - left, Math.ceil(measure.getBoundingClientRect().width) + 3))}px`;
    const clip = mount === document.body ? null : mount.getBoundingClientRect();
    input.style.visibility = clip && (rect.bottom < clip.top || rect.top > clip.bottom) ? 'hidden' : 'visible';
  };
  let lastValue = input.value;
  let closed = false;
  const capture = (stream = true) => {
    if (closed || lastValue === input.value) return;
    lastValue = input.value;
    onChange(lastValue, stream);
  };
  const close = () => {
    if (closed) return;
    capture();
    closed = true;
    node.style.visibility = visibility;
    window.removeEventListener('scroll', position, true);
    window.removeEventListener('resize', position);
    input.remove();
    measure.remove();
    onClose();
  };
  input.addEventListener('blur', close);
  input.addEventListener('input', (event) => {
    position();
    if (!event.isComposing) capture();
  });
  input.addEventListener('compositionend', () => { position(); capture(); });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    close();
    (node.closest('button') ?? node).focus({ preventScroll: true });
  });
  input.addEventListener('beforeinput', (event) => {
    if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') event.preventDefault();
  });
  input.addEventListener('drop', (event) => event.preventDefault());
  window.addEventListener('scroll', position, true);
  window.addEventListener('resize', position);
  position();
  input.focus({ preventScroll: true });
  const caret = singleLine(original.slice(0, offset)).length;
  input.setSelectionRange(caret, caret);
  return { node, capture, close };
}
