import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFormFocusVisibility } from '../src/hooks/useFormFocusVisibility.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function setup() {
  const dialog = document.createElement('section');
  dialog.setAttribute('role', 'dialog');
  dialog.innerHTML = '<div style="overflow-y:auto"><input><textarea></textarea></div>';
  document.body.append(dialog);
  const body = dialog.querySelector('div')!;
  const input = dialog.querySelector('input')!;
  const textarea = dialog.querySelector('textarea')!;
  let height = 200;
  Object.defineProperties(body, { clientHeight: { get: () => height }, scrollHeight: { value: 600 } });
  body.getBoundingClientRect = () => new DOMRect(0, 100, 300, height);
  input.getBoundingClientRect = () => new DOMRect(0, 120 - body.scrollTop, 200, 44);
  textarea.getBoundingClientRect = () => new DOMRect(0, 230 - body.scrollTop, 200, 60);
  vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: 800, offsetTop: 0 }));
  const hook = renderHook((inset: number) => useFormFocusVisibility(inset), { initialProps: 0 });
  return { dialog, body, input, textarea, ...hook, shrink() { height = 120; } };
}

describe('dialog field visibility', () => {
  it('moves only the nearest scroll body by the clipped amount and leaves manual scrolling alone', () => {
    const { dialog, body, input, textarea, rerender, shrink } = setup();
    textarea.focus();
    expect(body.scrollTop).toBe(0);
    shrink();
    rerender(340);
    expect(body.scrollTop).toBe(70);
    expect(dialog.scrollTop).toBe(0);
    expect(document.activeElement).toBe(textarea);
    body.scrollTop = 100;
    fireEvent.scroll(body);
    rerender(340);
    expect(body.scrollTop).toBe(100);
    input.focus();
    expect(body.scrollTop).toBe(20);
  });

  it('handles layout resize with zero inset, ignoring viewport panning and unmounted listeners', () => {
    const { body, textarea, unmount, shrink } = setup();
    textarea.focus();
    shrink();
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(body.scrollTop).toBe(70);
    body.scrollTop = 0;
    Object.assign(window.visualViewport!, { offsetTop: 180 });
    window.visualViewport!.dispatchEvent(new Event('scroll'));
    unmount();
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(body.scrollTop).toBe(0);
  });

  it('leaves read-only and non-dialog fields to their own scroll owners', () => {
    const { body, dialog, textarea, rerender, shrink } = setup();
    shrink();
    textarea.readOnly = true;
    textarea.focus();
    rerender(300);
    expect(body.scrollTop).toBe(0);
    textarea.readOnly = false;
    dialog.removeAttribute('role');
    rerender(320);
    expect(body.scrollTop).toBe(0);
  });
});
