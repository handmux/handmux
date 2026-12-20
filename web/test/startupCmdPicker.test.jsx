import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import StartupCmdPicker from '../src/components/StartupCmdPicker.jsx';

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const render = (props) => act(() => root.render(<StartupCmdPicker {...props} />));
const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const trigger = () => container.querySelector('.dd-trigger');
const options = () => [...container.querySelectorAll('.dd-option')];
const optByText = (t) => options().find((o) => o.textContent.includes(t));

describe('StartupCmdPicker', () => {
  it('shows the current preset on the trigger and emits the chosen preset', () => {
    const onChange = vi.fn();
    render({ value: '', onChange });
    expect(trigger().textContent).toContain('Shell');
    expect(options()).toHaveLength(0);          // 关闭态:无菜单
    click(trigger());                            // 打开
    expect(options().map(o=>o.querySelector('.dd-option-label').textContent))
      .toEqual(['Shell','Claude Code','Pi','Codex','CodeBuddy','自定义…']);
    click(optByText('Claude Code'));             // 选 claude
    expect(onChange).toHaveBeenLastCalledWith('claude');
    expect(options()).toHaveLength(0);           // 选完收起
  });

  it('exposes the directory and launcher in one group and reveals the menu without clipping', () => {
    const choose=vi.fn(), reset=vi.fn(), onChange=vi.fn();
    const value='/Users/example/Projects/handmux';
    render({value:'handmux codex',directory:{value,choose,reset,resetLabel:'重置'},onChange});
    const group=container.querySelector('.creation-launch');
    expect(group.querySelector('.cwd-path').textContent).toBe('…/Projects/handmux');
    expect(group.querySelector('.cwd-path').title).toBe(value);
    expect(group.querySelector('.cwd-field').getAttribute('aria-label')).toContain(value);
    click(group.querySelector('.cwd-field'));
    expect(choose).toHaveBeenCalledOnce();
    click(group.querySelector('.cwd-reset'));
    expect(reset).toHaveBeenCalledOnce();
    expect(trigger().getAttribute('aria-label')).toBe('启动程序');
    expect(trigger().textContent).toBe('启动程序Codex');
    const scroll=vi.fn();
    group.querySelector('.dd').scrollIntoView=scroll;
    click(trigger());
    expect(scroll).toHaveBeenCalledWith({block:'nearest'});
    click(optByText('CodeBuddy'));
    expect(onChange).toHaveBeenCalledWith('codebuddy');
  });

  it('custom mode reveals a text input and emits the typed command', () => {
    const onChange = vi.fn();
    render({ value: '', onChange });
    click(trigger());
    click(optByText('自定义'));
    const input = container.querySelector('.startup-custom');
    expect(input).not.toBe(null);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'claude "fix it"');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith('claude "fix it"');
  });

  it('a non-preset value opens in custom mode pre-filled', () => {
    render({ value: 'npm run dev', onChange: vi.fn() });
    expect(container.querySelector('.startup-custom').value).toBe('npm run dev');
    expect(trigger().textContent).toContain('自定义');
  });
});
