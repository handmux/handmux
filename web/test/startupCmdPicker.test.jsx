import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import {AgentCatalogProvider} from '../src/agentCatalog.js';
import StartupCmdPicker from '../src/components/StartupCmdPicker.jsx';

let container, root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const descriptors = [
  ['claude','Claude Code','claude'], ['pi','Pi','pi'], ['codex','Codex','handmux codex'], ['codebuddy','CodeBuddy','codebuddy'],
].map(([id,label,command]) => ({ id, label, capabilities:{}, capabilityMetadata:{terminalLaunch:{command}} }));
const render = (props) => act(() => root.render(
  <AgentCatalogProvider loaded descriptors={descriptors}><StartupCmdPicker {...props} /></AgentCatalogProvider>
));
const click = (el) => act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const trigger = () => container.querySelector('.dd-trigger');
const options = () => [...container.querySelectorAll('.dd-option')];
const optByText = (t) => options().find((o) => o.textContent.includes(t));

describe('StartupCmdPicker', () => {
  it('shows the current preset on the trigger and emits the chosen preset', () => {
    const onChange = vi.fn();
    render({ kind: 'agent', value: 'handmux codex', onChange });
    expect(trigger().textContent).toContain('Codex');
    expect(options()).toHaveLength(0);          // 关闭态:无菜单
    click(trigger());                            // 打开
    expect(options().map(o=>o.querySelector('.dd-option-label').textContent))
      .toEqual(['Claude Code','Pi','Codex','CodeBuddy']);
    click(optByText('Claude Code'));             // 选 claude
    expect(onChange).toHaveBeenLastCalledWith('claude');
    expect(options()).toHaveLength(0);           // 选完收起
  });

  it('exposes the directory and launcher in one group and reveals the menu without clipping', () => {
    const choose=vi.fn(), reset=vi.fn(), onChange=vi.fn();
    const value='/Users/example/Projects/handmux';
    render({kind:'agent',value:'handmux codex',directory:{value,choose,reset,resetLabel:'重置'},onChange});
    const group=container.querySelector('.creation-launch');
    expect(group.querySelector('.cwd-path').textContent).toBe('…/Projects/handmux');
    expect(group.querySelector('.cwd-path').title).toBe(value);
    expect(group.querySelector('.cwd-field').getAttribute('aria-label')).toContain(value);
    click(group.querySelector('.cwd-field'));
    expect(choose).toHaveBeenCalledOnce();
    click(group.querySelector('.cwd-reset'));
    expect(reset).toHaveBeenCalledOnce();
    expect(trigger().getAttribute('aria-label')).toBe('Agent 类型');
    expect(trigger().textContent).toBe('Agent 类型Codex');
    const scroll=vi.fn();
    group.querySelector('.dd').scrollIntoView=scroll;
    click(trigger());
    expect(scroll).not.toHaveBeenCalled();
    click(optByText('CodeBuddy'));
    expect(onChange).toHaveBeenCalledWith('codebuddy');
  });

  it('keeps the terminal command editable without a launcher menu or a Rex shell probe', () => {
    const onChange = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      render({ kind: 'terminal', backend: 'rex', value: 'npm run dev', onChange });
      expect(trigger()).toBeNull();
      expect(container.textContent).toContain('默认 Shell');
      expect(fetch).not.toHaveBeenCalled();
      const input = container.querySelector('.startup-command input');
      expect(input.value).toBe('npm run dev');
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'claude "fix it"');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onChange).toHaveBeenLastCalledWith('claude "fix it"');
    } finally { vi.unstubAllGlobals(); }
  });
});
