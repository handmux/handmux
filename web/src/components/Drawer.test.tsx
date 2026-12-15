import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

// These tests exercise the drawer shell, not the asynchronous topology loader. Keep the loader
// pending so it cannot publish state after a test has already unmounted the component.
vi.mock('../api.js', () => ({
  getSessionTopology: vi.fn(() => new Promise(() => {})),
}));

import Drawer from './Drawer.jsx';

const base = {
  open: true,
  currentSessionName: 'main',
  bound: ['main'],
  onSelectSession: () => {},
  onUnbind: () => {},
  onBind: () => {},
  onClose: () => {},
  onLogout: () => {},
};

afterEach(cleanup);

describe('Drawer workspace recovery card', () => {
  it('places the lightweight card at the end of the scrolling list, before the fixed footer', () => {
    const { container } = render(<Drawer {...base} recoveryPending onOpenRecovery={() => {}} />);
    const list = container.querySelector('.drawer-scroll');
    const content = container.querySelector('.drawer-scroll-content');
    const card = container.querySelector('.workspace-recovery-card');
    const footer = container.querySelector('.drawer-footer');
    if (!list || !content || !card || !footer) throw new Error('expected drawer recovery elements');
    expect(card.parentElement).toBe(content);
    expect(content.lastElementChild).toBe(card);
    expect(footer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('always offers recovery and only shows a prompt for pending sessions', () => {
    const onOpenRecovery = vi.fn();
    const { container, rerender } = render(<Drawer {...base} recoveryPending onOpenRecovery={onOpenRecovery} />);
    const card = container.querySelector('.workspace-recovery-card');
    if (!card) throw new Error('expected drawer recovery card');
    fireEvent.click(card);
    expect(onOpenRecovery).toHaveBeenCalledTimes(1);

    rerender(<Drawer {...base} recoveryPending={false} onOpenRecovery={onOpenRecovery} />);
    expect(container.querySelector('.workspace-recovery-card')?.textContent).toBe('工作区恢复');
  });
});
