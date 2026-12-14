import { afterEach, expect, it, vi } from 'vitest';
import { copyText } from './clipboard.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('still tries the legacy copy path when accessing navigator.clipboard is blocked', async () => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', {
    get clipboard() { throw new DOMException('Blocked', 'SecurityError'); },
  });
  const execCommand = vi.fn(() => true);
  const previous = Object.getOwnPropertyDescriptor(document, 'execCommand');
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  try {
    await expect(copyText('diagnostics')).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledOnce();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  } finally {
    if (previous) Object.defineProperty(document, 'execCommand', previous);
    else Reflect.deleteProperty(document, 'execCommand');
  }
});
