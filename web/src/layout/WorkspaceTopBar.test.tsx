import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { WorkspaceTopBar } from './WorkspaceTopBar.js';

afterEach(cleanup);

describe('workspace toolbar', () => {
  it.each([
    { wide: false, tools: false, order: ['inbox', 'usage', 'browser', 'git', 'files'] },
    { wide: false, tools: true, order: ['inbox', 'usage', 'git', 'files', 'browser'] },
    { wide: true, tools: true, order: ['usage', 'inbox', 'git', 'files', 'browser'] },
  ])('keeps one accessible entry per tool for wide=$wide split=$tools', ({wide, tools, order}) => {
    const onTool = vi.fn();
    const { container } = render(<WorkspaceTopBar
      layout={{device: wide ? "desktop" : "mobile", wide, tools, mode: wide ? 'closed' : undefined, enter: vi.fn(), leave: vi.fn(), toggle: vi.fn(),
        drawerMenuRef: {current:null}, drawerVisible:false, openDrawer:vi.fn()}}
      title="demo" ideas={null}
      inbox={<button className="inbox-btn" />} openUsage={vi.fn()} activeTool="browser"
      browserStatus="proxy" onTool={onTool} />);
    const entries = [...container.querySelectorAll<HTMLButtonElement>('.topbar-icon, .inbox-btn')];
    expect(entries.map(button => {
      if (button.matches('.inbox-btn')) return 'inbox';
      expect(button.title).toBe(button.getAttribute('aria-label'));
      if (button.matches('.usage-entry')) return 'usage';
      fireEvent.click(button);
      if (button.matches('.browser-entry.proxy')) {
        expect(button.getAttribute('aria-pressed')).toBe(tools ? 'true' : null);
        return 'browser';
      }
      return button.title === 'Git' ? 'git' : 'files';
    })).toEqual(order);
    expect(onTool.mock.calls.flat()).toEqual(order.filter(key => key !== 'inbox' && key !== 'usage'));
  });
});
