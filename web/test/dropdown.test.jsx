import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import Dropdown from '../src/components/Dropdown.jsx';

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const OPTS = [{ value: 'a', label: 'Apple' }, { value: 'b', label: 'Banana' }];
const render = (props) => act(() => root.render(<Dropdown options={OPTS} {...props} />));
const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const trigger = () => container.querySelector('.dd-trigger');
const options = () => [...container.querySelectorAll('.dd-option')];

describe('Dropdown', () => {
  it('shows the selected label and toggles the menu open/closed', () => {
    render({ value: 'a', onChange: vi.fn() });
    expect(trigger().textContent).toContain('Apple');
    expect(options()).toHaveLength(0);
    click(trigger());
    expect(options()).toHaveLength(2);
    click(trigger());
    expect(options()).toHaveLength(0);
  });

  it('fits inline menus above or below the field without scrolling the creation form', () => {
    container.className = 'bind-sheet-form-body';
    container.getBoundingClientRect = () => ({ top: 100, bottom: 400 });
    render({ inlineLabel: true, value: 'a' });
    const field = container.querySelector('.dd');
    field.scrollIntoView = vi.fn();
    field.getBoundingClientRect = () => ({ top: 310, bottom: 358 });
    click(trigger());
    const menu = container.querySelector('[role=listbox]');
    Object.defineProperty(menu, 'scrollHeight', { value: 186 });
    container.dispatchEvent(new Event('scroll'));
    expect(menu.style.top).toBe('auto');
    expect(menu.style.maxHeight).toBe('204px');
    field.getBoundingClientRect = () => ({ top: 200, bottom: 248 });
    container.dispatchEvent(new Event('scroll'));
    expect(menu.style.top).toBe('');
    expect(menu.style.maxHeight).toBe('146px');
    expect(field.scrollIntoView).not.toHaveBeenCalled();
    expect(container.scrollTop).toBe(0);
  });

  it('reveals a clipped selection on open without overriding later menu scrolling', () => {
    container.className = 'bind-sheet-form-body';
    render({ inlineLabel: true, value: 'b' });
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(136);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44);
    const visible = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(132);
    try {
      click(trigger());
      const menu = container.querySelector('[role=listbox]');
      expect(menu.scrollTop).toBe(92);
      expect(container.scrollTop).toBe(0);
      menu.scrollTop = 10;
      container.dispatchEvent(new Event('scroll'));
      expect(menu.scrollTop).toBe(10);
    } finally {
      top.mockRestore();
      height.mockRestore();
      visible.mockRestore();
    }
  });

  it('selecting an option fires onChange and closes', () => {
    const onChange = vi.fn();
    render({ value: 'a', onChange });
    click(trigger());
    click(options().find((o) => o.textContent === 'Banana'));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(options()).toHaveLength(0);
  });

  it('marks the current value as selected', () => {
    render({ value: 'b', onChange: vi.fn() });
    click(trigger());
    const sel = options().find((o) => o.getAttribute('aria-selected') === 'true');
    expect(sel.textContent).toContain('Banana');
  });

  it('closes when a pointerdown lands outside', () => {
    render({ value: 'a', onChange: vi.fn() });
    click(trigger());
    expect(options()).toHaveLength(2);
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(options()).toHaveLength(0);
  });
});
