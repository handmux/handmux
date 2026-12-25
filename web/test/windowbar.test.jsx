import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TerminalMark } from '../src/components/icons.jsx';
import WindowBar from '../src/components/WindowBar.jsx';
import { useOverlayActivity } from '../src/hooks/useOverlayActivity.js';
import { useWorkspaceInput } from '../src/interaction/useWorkspaceInput.js';
import { navigationAgentMaps } from '../src/paneAgents.js';

const styles = readFileSync(path.resolve(process.cwd(), 'src/styles.css'), 'utf8');

let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const render = (props) => act(() => root.render(<WindowBar {...props} />));
const fire = (node, type, EventCtor = MouseEvent) =>
  act(() => node.dispatchEvent(new EventCtor(type, { bubbles: true })));

const windows = [
  { id: '@1', name: 'main', active: true, panes: 2 },
  { id: '@2', name: 'server', active: false, panes: 1 },
];
const panes = [
  { id: '%1', active: true, command: 'zsh' },
  { id: '%2', active: false, command: 'node' },
];
const base = {
  windows, currentWindowId: '@1', panes, currentPaneId: '%1',
  onSelectWindow: vi.fn(), onSelectPane: vi.fn(), onNewWindow: vi.fn(), onManageWindow: vi.fn(),
};

describe('WindowBar', () => {
  it.each(['terminal', 'chat'])('uses aspect-sized marks for session and project tabs in %s lens', lens => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = styles;
    document.head.appendChild(stylesheet);
    try {
      for (const currentWindowId of ['@1', '@2']) {
        for (const paneCount of [1, 2]) {
          render({...base, lens, chatLensEnabled: true, panes: panes.slice(0, paneCount), currentWindowId,
            windows: [{id:'@1',name:'shell',panes:2}, {id:'@2',name:'debug',panes:2},
              {id:'@3',name:'Builder',panes:1}, {id:'@4',name:'Unknown',panes:1}],
            windowIcons: {'@2': <TerminalMark/>}, windowAgents: {'@1':null, '@3':'codex', '@4':'third-party'}});
          for (const id of ['@1', '@2', '@3', '@4']) {
            const tab = container.querySelector(`[data-win="${id}"]`);
            const mark = tab.querySelector('.win-title > [role="img"]');
            expect(mark).not.toBeNull();
            expect(tab.classList.contains('active')).toBe(id === currentWindowId);
            // jsdom cannot resolve the shared min()/custom-property width; the CSS contract below
            // covers its formula. A fixed navigation slot must not override it in window titles.
            expect(getComputedStyle(mark).width).not.toBe('20px');
            expect(getComputedStyle(mark).height).toBe('15px');
            expect(getComputedStyle(mark).flexShrink).toBe('0');
            expect(getComputedStyle(mark).display).toBe('inline-block');
            const svg = mark.querySelector('svg');
            expect(getComputedStyle(svg).width).toBe('100%');
            expect(getComputedStyle(svg).height).toBe('100%');
            expect(svg.hasAttribute('viewBox')).toBe(true);
            const [, , width, height] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
            if (id === '@1' || id === '@2' || id === '@3') expect(width).toBeGreaterThan(height);
            else expect(width).toBe(height);
            expect(svg.getAttribute('preserveAspectRatio')).not.toBe('none');
            expect(mark.classList.contains('terminal-mark')).toBe(id === '@1' || id === '@2');
          }
          expect(container.querySelector('[data-win="@3"] .agent-mark').getAttribute('aria-label')).toBe('codex');
          expect(container.querySelector('[data-win="@4"] .agent-mark').getAttribute('data-agent-icon')).toBe('generic');
        }
      }
      render({...base});
      const caret = container.querySelector('.wt-caret svg');
      expect(getComputedStyle(caret).width).toBe('12px');
      expect(getComputedStyle(caret).height).toBe('12px');
    } finally { stylesheet.remove(); }
  });

  it.each(['terminal','chat'])('leaves startup identities empty then shows the confirmed identity in %s lens', lens => {
    for (const count of [1,2]) {
      for (const phase of ['missing','pending','agent','shell']) {
        const identity = phase === 'agent' ? 'future-agent' : phase === 'shell' ? null : undefined;
        const pane = {...panes[0], ...(phase === 'pending' ? {agentIdentityPending:true,agent:null} : phase === 'missing' ? {} : {agent:identity})};
        render({...base,lens,panes:[pane,...(count === 2 ? [panes[1]] : [])],
          windowAgents:phase === 'pending' ? {'@1':'codex'} : phase === 'missing' ? {} : {'@1':identity}});
        const title = container.querySelector('[data-win="@1"] .win-title');
        if (phase === 'missing' || phase === 'pending') {
          expect(title.querySelector('svg, [role="img"], [aria-label], [aria-hidden]')).toBeNull();
          expect(title.children).toHaveLength(1);
        } else if (phase === 'agent') {
          expect(title.querySelector('.agent-mark')?.getAttribute('data-agent-icon')).toBe('generic');
        } else {
          expect(title.querySelector('.terminal-mark')).not.toBeNull();
        }
        expect(title.lastElementChild.textContent).toBe('main');
      }
    }
  });

  it('uses one title wrapper so plain and expanded tabs keep the same Agent logo spacing', () => {
    expect(styles).toMatch(/\.win-tab\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center/);
    expect(styles).toMatch(/\.win-title\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*4px/);
    expect(styles).toMatch(/\.win-tab \.agent-mark\s*\{\s*margin:\s*0/);
    // A mark wider than it is tall may use the height, but only up to the cap — beyond that it would
    // dominate the tab. The width is explicit px from the mark's own aspect, never the inline SVG's
    // intrinsic size (iOS WebKit does not resolve that reliably).
    expect(styles).toMatch(/\.agent-mark, \.terminal-mark\s*\{[^}]*height:\s*15px[^}]*min\(calc\(15px \* var\(--agent-aspect, 1\)\), 20px\)/);

    render({
      ...base,
      windows: [
        { id: '@1', name: 'plain', panes: 1 },
        { id: '@2', name: 'expanded', panes: 2 },
      ],
      currentWindowId: '@2',
      currentAgent: 'codex',
      windowAgents: { '@1': 'codex', '@2': 'codex' },
      panes: [
        { id: '%1', command: 'zsh' },
        { id: '%2', command: 'codex' },
      ],
      onSelectWindow: vi.fn(),
      onSelectPane: vi.fn(),
    });
    const titles = [...container.querySelectorAll('.win-title')];
    expect(titles).toHaveLength(2);
    expect(titles.every((title) => title.querySelector('.agent-mark'))).toBe(true);
  });

  it('stretches the selected multi-pane trigger to the same row height as plain tabs', () => {
    // The selected multi-pane button sits inside .wt-dd, while plain tabs are direct flex children.
    // Making the wrapper a flex container passes the windowbar row's stretched height to its trigger.
    expect(styles).toMatch(/\.wt-dd\s*\{[^}]*display:\s*flex/);
  });

  it('renders a tab per window and highlights the current one', () => {
    render({ ...base, onSelectWindow: vi.fn(), onSelectPane: vi.fn() });
    const tabs = container.querySelectorAll('[data-win]');
    expect(tabs.length).toBe(2);
    expect(container.querySelector('[data-win="@1"]').className).toContain('active');
    expect(container.querySelector('[data-win="@2"]').className).not.toContain('active');
  });

  it('clicking a window tab calls onSelectWindow with that window', () => {
    const onSelectWindow = vi.fn();
    render({ ...base, onSelectWindow, onSelectPane: vi.fn() });
    fire(container.querySelector('[data-win="@2"]'), 'click');
    expect(onSelectWindow).toHaveBeenCalledWith(windows[1]);
  });

  it('retains the window name, separator and current pane command inline', () => {
    render({ ...base });
    const tab = container.querySelector('[data-win="@1"]');
    expect(container.querySelector('select')).toBeNull(); // the old native <select> is gone
    expect(tab.querySelector('.wt-name').textContent).toContain('main');
    expect(tab.querySelector('.wt-pane').textContent).toBe('① zsh');
    expect(tab.querySelector('.wt-sep').textContent).toBe('│');
    expect(tab.textContent).not.toContain('1/2');
    expect(container.querySelector('.wt-menu')).toBeNull(); // menu closed until tapped
  });

  it('updates the original command and ordinal and retains pane-ID and missing-pane fallbacks', () => {
    const manyPanes = Array.from({length:12}, (_, i) => ({id:`%${i + 1}`,command:i === 11 ? '' : `command-${i + 1}`}));
    const props = {...base, windows:[{...windows[0],panes:99}],panes:manyPanes};
    for (const [currentPaneId, label] of [['%1','① command-1'],['%2','② command-2'],['%12','12 %12'],['%missing','① command-1']]) {
      render({...props,currentPaneId});
      expect(container.querySelector('.wt-pane').textContent).toBe(label);
    }
  });

  it('caps only the multi-pane trigger including padding and allows both name and command to ellipsize', () => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = styles;
    document.head.appendChild(stylesheet);
    try {
      const name = '很长的窗口名称 long window '.repeat(8);
      render({...base, windows:[{...windows[0],name},windows[1]],windowAgents:{'@1':null}});
      const trigger = container.querySelector('.wt-trigger');
      const computed = getComputedStyle(trigger);
      expect(computed.maxWidth).toBe('200px');
      expect(computed.boxSizing).toBe('border-box');
      expect(computed.paddingLeft).toBe('6px');
      expect(computed.paddingRight).toBe('6px');
      expect(computed.gap).toBe('2px');
      expect(['200px']).not.toContain(computed.width);
      expect(['200px']).not.toContain(computed.minWidth);
      const title = getComputedStyle(trigger.querySelector('.win-title'));
      expect(title.minWidth).toBe('0');
      expect(title.flexShrink).toBe('1');
      expect(title.gap).toBe('4px');
      const label = trigger.querySelector('.wt-name');
      expect(label.textContent).toBe(name);
      expect(getComputedStyle(label).minWidth).toBe('0');
      for (const content of [label,trigger.querySelector('.wt-pane')]) {
        expect(getComputedStyle(content).overflow).toBe('hidden');
        expect(getComputedStyle(content).textOverflow).toBe('ellipsis');
        expect(getComputedStyle(content).whiteSpace).toBe('nowrap');
      }
      expect(getComputedStyle(trigger.querySelector('.wt-pane')).flexShrink).toBe('1');
      expect(getComputedStyle(trigger.querySelector('.wt-pane')).minWidth).toBe('4ch');
      for (const selector of ['.terminal-mark','.wt-caret']) {
        expect(getComputedStyle(trigger.querySelector(selector)).flexShrink).toBe('0');
      }
      const plain = container.querySelector('[data-win="@2"]');
      expect(getComputedStyle(plain).paddingLeft).toBe('10px');
      expect(getComputedStyle(plain.querySelector('.win-title')).gap).toBe('4px');
    } finally { stylesheet.remove(); }
  });

  it.each([false,true])('keeps complete commands in the existing pane picker (geometry=%s)', geometry => {
    const command = 'very-long-complete-command --with-all-arguments';
    render({...base,panes:panes.map((pane,i) => ({...pane,command,...(geometry ? {left:i*40,top:0,width:40,height:24} : {})}))});
    expect(container.querySelector('.wt-trigger').textContent).toContain(command);
    fire(container.querySelector('.wt-trigger'),'click');
    const labels = document.querySelectorAll(geometry ? '.pmc-cmd-label' : '.dd-pane-cmd');
    expect(labels).toHaveLength(2);
    for (const label of labels) expect(label.textContent).toBe(command);
  });

  it('long-pressing the active multi-pane trigger manages its window without opening the picker', () => {
    vi.useFakeTimers();
    const onManageWindow = vi.fn();
    const onSelectPane = vi.fn();
    render({...base,onManageWindow,onSelectPane});
    const trigger = container.querySelector('.wt-trigger');
    fire(trigger,'pointerdown');
    act(() => vi.advanceTimersByTime(500));
    fire(trigger,'pointerup');
    fire(trigger,'click');
    expect(onManageWindow).toHaveBeenCalledWith(windows[0]);
    expect(onSelectPane).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('tapping the expanded tab opens a pane menu with the current pane pre-selected', () => {
    render({ ...base });
    fire(container.querySelector('.wt-trigger'), 'click');
    const opts = container.querySelectorAll('.wt-menu [role="option"]');
    expect(opts.length).toBe(2);
    expect(opts[0].textContent).toContain('zsh');
    expect(opts[1].textContent).toContain('node');
    expect(opts[0].getAttribute('aria-selected')).toBe('true'); // %1 is current
    expect(opts[0].className).toContain('is-selected');
  });

  it('picking a pane from the menu calls onSelectPane and closes the menu', () => {
    const onSelectPane = vi.fn();
    render({ ...base, onSelectPane });
    fire(container.querySelector('.wt-trigger'), 'click');
    fire(container.querySelectorAll('.wt-menu [role="option"]')[1], 'click');
    expect(onSelectPane).toHaveBeenCalledWith('%2');
    expect(container.querySelector('.wt-menu')).toBeNull(); // closed after a pick
  });

  it('each Agent pane in the menu carries its own distinct logo', () => {
    render({ ...base, paneAgents: { '%1': 'claude', '%2': 'codex' } });
    fire(container.querySelector('.wt-trigger'), 'click');
    const opts = container.querySelectorAll('.wt-menu [role="option"]');
    expect(opts[0].querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('claude');
    expect(opts[1].querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('codex');
  });

  it('shows the same compact terminal mark in the geometry fallback menu and keeps Agent priority', () => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = styles;
    document.head.appendChild(stylesheet);
    try {
      const onSelectPane = vi.fn();
      render({...base, onSelectPane, paneAgents:{'%1':'third-party','%2':null}, paneInboxViews:{'%2':'needs'}});
      fire(container.querySelector('.wt-trigger'), 'click');
      const opts = container.querySelectorAll('.wt-menu [role="option"]');
      expect(opts[0].querySelector('.agent-mark')?.getAttribute('data-agent-icon')).toBe('generic');
      expect(opts[0].querySelector('.terminal-mark')).toBeNull();
      expect(opts[1].querySelector('.agent-mark')).toBeNull();
      const terminal = opts[1].querySelector('.terminal-mark');
      expect(terminal).not.toBeNull();
      expect(terminal.querySelector('svg').getAttribute('viewBox')).toBe('1.5 2.25 21 19.5');
      for (const mark of [opts[0].querySelector('.agent-mark'), terminal]) {
        expect(getComputedStyle(mark).width).toBe('20px');
        expect(getComputedStyle(mark).height).toBe('15px');
        expect(getComputedStyle(mark.querySelector('svg')).width).toBe('100%');
      }
      expect(opts[0].getAttribute('aria-selected')).toBe('true');
      expect(opts[1].querySelector('.dd-pane-seq').textContent).toBe('②');
      expect(opts[1].querySelector('.pane-menu-inbox-dot.needs')).not.toBeNull();
      fire(opts[1], 'click');
      expect(onSelectPane).toHaveBeenCalledWith('%2');
      expect(container.querySelector('.wt-menu')).toBeNull();
    } finally { stylesheet.remove(); }
  });

  it("a multi-pane window's logo is its ACTIVE pane's, whether or not the window is selected", () => {
    // Both tabs read windowAgents, which is the window's active pane. The selected tab used to read the
    // client's current pane instead, so the logo changed the moment you selected the window — and could
    // flash while the two disagreed.
    render({ ...base, currentAgent: 'codex', windowAgents: { '@1': 'claude', '@2': 'codex' } });
    expect(container.querySelector('.wt-trigger .agent-mark')?.getAttribute('aria-label')).toBe('claude');
  });

  it('an active pane with no Agent uses a terminal mark despite a stale current Agent', () => {
    // An explicit null is the window's answer, not a missing value to fall back from.
    render({ ...base, currentAgent: 'claude', windowAgents: { '@1': null } });
    expect(container.querySelector('.wt-trigger .agent-mark')).toBeNull();
    expect(container.querySelector('.wt-trigger .terminal-mark')).not.toBeNull();
  });

  it("the active multi-pane tab shows the current pane's own agent logo when it has one", () => {
    render({ ...base, currentAgent: 'claude' });
    expect(container.querySelector('.wt-trigger .agent-mark')?.getAttribute('aria-label')).toBe('claude');
  });

  it('the lens switch only renders when the experimental 对话 lens is enabled (and the pane has an agent)', () => {
    render({ ...base, currentAgent: 'claude' }); // no chatLensEnabled → hidden
    expect(container.querySelector('.lens-toggle')).toBeNull();
    render({ ...base, currentAgent: 'claude', chatLensEnabled: true });
    expect(container.querySelector('.lens-toggle')).toBeTruthy();
  });

  it('gives both edge controls the same footprint without increasing the tab row height', () => {
    expect(styles).toMatch(/\.windowbar\s*\{[^}]*--win-row-h:\s*23px/);
    expect(styles).toMatch(/\.windowbar-leading,\s*\.windowbar > \.lens-toggle\s*\{[^}]*align-self:\s*stretch[^}]*margin-inline:\s*calc\(-1 \* var\(--win-row-spacing\)\)/);
    expect(styles).toMatch(/\.win-tab\s*\{[^}]*min-height:\s*var\(--win-row-h\)/);
    expect(styles).toMatch(/\.win-tab\.project-home-tab\s*\{[^}]*\bwidth:\s*var\(--win-edge-width\)/);
    expect(styles).toMatch(/\.lens-toggle\s*\{[^}]*\bwidth:\s*var\(--win-edge-width\)[^}]*min-height:\s*var\(--win-row-h\)/);
  });

  it('offers the enabled chat lens on a Codex pane', () => {
    render({ ...base, currentAgent: 'codex', chatLensEnabled: true });
    expect(container.querySelector('.lens-toggle')).toBeTruthy();
  });

  it('a single-pane active window shows no pane control — just the plain window tab', () => {
    render({
      ...base,
      windows: [{ id: '@1', name: 'main', active: true, panes: 1 }],
      panes: [{ id: '%1', active: true, command: 'zsh' }],
      currentPaneId: '%1',
    });
    expect(container.querySelector('select')).toBeNull();
    expect(container.querySelector('.wt-trigger')).toBeNull(); // not expanded into a pane control
    const tab = container.querySelector('[data-win="@1"]');
    expect(tab.querySelector('.wt-caret')).toBeNull();
    expect(tab.textContent).toContain('main');
  });

  it('renders a "+" new-window button that is not counted as a window tab', () => {
    render({ ...base });
    expect(container.querySelector('.win-new')).not.toBeNull();
    expect(container.querySelectorAll('[data-win]').length).toBe(2); // the "+" has no data-win
  });

  it('clicking "+" calls onNewWindow', () => {
    const onNewWindow = vi.fn();
    render({ ...base, onNewWindow });
    fire(container.querySelector('.win-new'), 'click');
    expect(onNewWindow).toHaveBeenCalled();
  });

  it('shows a multi-pane count badge on an INACTIVE tab, but not for single-pane windows', () => {
    render({
      ...base,
      currentWindowId: '@2',
      windows: [
        { id: '@1', name: 'main', active: false, panes: 2 }, // inactive multi-pane → count badge
        { id: '@2', name: 'server', active: true, panes: 1 }, // active single-pane → no control
      ],
      panes: [{ id: '%9', active: true, command: 'zsh' }],
      currentPaneId: '%9',
    });
    const t1 = container.querySelector('[data-win="@1"]'); // inactive, panes: 2
    const t2 = container.querySelector('[data-win="@2"]'); // active, panes: 1
    expect(t1.textContent).toContain('main');
    expect(t1.querySelector('.win-panes').textContent).toBe('2');
    expect(t2.querySelector('.win-panes')).toBeNull();
  });

  it('long-pressing a window tab calls onManageWindow with that window (not onSelectWindow)', () => {
    vi.useFakeTimers();
    const onManageWindow = vi.fn();
    const onSelectWindow = vi.fn();
    render({ ...base, onManageWindow, onSelectWindow });
    const tab = container.querySelector('[data-win="@2"]');
    fire(tab, 'pointerdown');
    act(() => vi.advanceTimersByTime(500));
    fire(tab, 'pointerup');
    fire(tab, 'click'); // post-longpress click is suppressed → no select
    expect(onManageWindow).toHaveBeenCalledWith(windows[1]);
    expect(onSelectWindow).not.toHaveBeenCalled();
  });

  it('closes the pane map when long-pressing any window for management', () => {
    vi.useFakeTimers();
    const onManageWindow = vi.fn();
    render({ ...base, panes: geomPanes, onManageWindow });
    openPaneMenu();
    expect(paneMap()).not.toBeNull();

    const inactiveTab = container.querySelector('[data-win="@2"]');
    fire(inactiveTab, 'pointerdown');
    act(() => vi.advanceTimersByTime(500));
    fire(inactiveTab, 'pointerup');
    fire(inactiveTab, 'click');

    expect(onManageWindow).toHaveBeenCalledWith(windows[1]);
    expect(paneMap()).toBeNull();
  });

  it('scrolls the tracked window tab into view on mount and when the order changes', () => {
    const orig = Element.prototype.scrollIntoView;
    let scrolledEl = null;
    Element.prototype.scrollIntoView = vi.fn(function () { scrolledEl = this; });
    try {
      render({ ...base, trackWindowId: '@2' });
      expect(scrolledEl).toBe(container.querySelector('[data-win="@2"]')); // managed tab pulled into view

      scrolledEl = null;
      render({ ...base, windows: [windows[1], windows[0]], trackWindowId: '@2' }); // reordered
      expect(scrolledEl).toBe(container.querySelector('[data-win="@2"]')); // still tracked after the move
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it('reveals the initial window once without hijacking later manual scrolling', () => {
    const orig = Element.prototype.scrollIntoView;
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    try {
      render({ ...base }); // trackWindowId undefined
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      expect(spy.mock.contexts[0]).toBe(container.querySelector('[data-win="@1"]'));
      spy.mockClear();
      render({ ...base, windows: [...windows] });
      expect(spy).not.toHaveBeenCalled();
      render({ ...base, currentWindowId: '@2' });
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it('reveals the initial window when its tab arrives after selection restoration', () => {
    const orig = Element.prototype.scrollIntoView;
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    try {
      render({ ...base, windows: [] });
      expect(spy).not.toHaveBeenCalled();
      render({ ...base });
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
      expect(spy.mock.contexts[0]).toBe(container.querySelector('[data-win="@1"]'));
    } finally { Element.prototype.scrollIntoView = orig; }
  });

  const geomPanes = [
    { id: '%1', active: true,  command: 'zsh',  left: 0,  top: 0, width: 40, height: 24 },
    { id: '%2', active: false, command: 'node', left: 40, top: 0, width: 40, height: 24 },
  ];

  const openPaneMenu = () => {
    fire(container.querySelector('.wt-trigger'), 'click');
  };
  const paneMap = () => document.querySelector('.pane-map');
  const paneMapCells = () => document.querySelectorAll('.pane-map-cell');

  it.each([['codex', '%1'], ['third-party', '%2']])('maps terminal and %s marks with one slot (selected=%s)', (agent, currentPaneId) => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = styles;
    document.head.appendChild(stylesheet);
    try {
      render({...base, panes:geomPanes, currentPaneId, paneAgents:{'%1':null,'%2':agent}, paneInboxViews:{'%1':'needs'}});
      openPaneMenu();
      const cells = paneMapCells();
      const terminal = cells[0].querySelector('.pmc-row .terminal-mark');
      const branded = cells[1].querySelector('.pmc-row .agent-mark');
      expect(terminal).not.toBeNull();
      expect(branded).not.toBeNull();
      expect(cells[1].querySelector('.terminal-mark')).toBeNull();
      expect(branded.getAttribute('data-agent-icon')).toBe(agent === 'codex' ? 'codex' : 'generic');
      expect(terminal.querySelector('svg').getAttribute('viewBox')).toBe('1.5 2.25 21 19.5');
      for (const mark of [terminal, branded]) {
        expect(getComputedStyle(mark).width).toBe('17px');
        expect(getComputedStyle(mark).height).toBe('13px');
        expect(getComputedStyle(mark).flexShrink).toBe('0');
        expect(getComputedStyle(mark).alignItems).toBe('center');
        expect(getComputedStyle(mark.querySelector('svg')).width).toBe('100%');
        expect(getComputedStyle(mark.querySelector('svg')).height).toBe('100%');
        expect(mark.querySelector('svg').getAttribute('preserveAspectRatio')).not.toBe('none');
      }
      expect(cells[0].getAttribute('aria-selected')).toBe(currentPaneId === '%1' ? 'true' : 'false');
      expect(cells[1].getAttribute('aria-selected')).toBe(currentPaneId === '%2' ? 'true' : 'false');
      expect(cells[0].querySelector('.pmc-seq').textContent).toBe('①');
      expect(cells[0].querySelector('.pmc-dims').textContent).toBe('40×24');
      expect(cells[0].querySelector('.pane-map-inbox-dot.needs')).not.toBeNull();
    } finally { stylesheet.remove(); }
  });

  it.each([true,false])('keeps unknown and pending pane identities empty in picker (geometry=%s)', geometry => {
    render({...base,panes:(geometry ? geomPanes : panes).map((pane,i)=>({...pane,...(i === 1 ? {agentIdentityPending:true,agent:null} : {})})),
      paneAgents:{'%2':'codex'}});
    openPaneMenu();
    const rows = geometry ? paneMapCells() : container.querySelectorAll('.wt-menu [role="option"]');
    for (const row of rows) {
      expect(row.querySelector('.terminal-mark, .agent-mark')).toBeNull();
      const identityRow = row.querySelector(geometry ? '.pmc-row' : '.dd-option-label');
      expect(identityRow.querySelector('svg, [role="img"], [aria-hidden="true"]:not(.dd-pane-seq):not(.pmc-seq):not(.pmc-dims)')).toBeNull();
    }
    expect(rows[0].getAttribute('aria-selected')).toBe('true');
  });

  it('opens a proportional pane map: one cell per pane with seq + command', () => {
    render({ ...base, panes: geomPanes, paneInboxViews: { '%2': 'needs' } });
    openPaneMenu();
    const cells = paneMapCells();
    expect(cells.length).toBe(2);
    // two equal side-by-side panes → each 118px wide ((248-12)/2); cells are offset by the 6px gutter,
    // so the left one sits at 6px and the right one at 6+118=124px (no blank at the edges).
    expect(cells[0].style.left).toBe('6px');
    expect(cells[0].style.top).toBe('6px');
    expect(cells[1].style.left).toBe('124px');
    expect(cells[1].style.width).toBe('118px');
    expect(cells[0].textContent).toContain('zsh');
    expect(cells[1].textContent).toContain('node');
    expect(cells[0].querySelector('.pmc-dims').textContent).toBe('40×24');
    expect(cells[1].querySelector('.pmc-dims').textContent).toBe('40×24');
    expect(cells[1].querySelector('.pane-map-inbox-dot.needs')?.getAttribute('aria-label')).toBe('需要你');
    expect(cells[1].querySelector('.pmc-cmd .pane-map-inbox-dot')).not.toBeNull();
    expect(cells[0].querySelector('.pane-map-inbox-dot')).toBeNull();
  });

  it('falls back to the flat pane list when finite geometry has no drawable area', () => {
    render({
      ...base,
      panes: panes.map((pane) => ({ ...pane, left: 0, top: 0, width: 0, height: 0 })),
    });
    openPaneMenu();
    expect(paneMap()).toBeNull();
    expect(container.querySelectorAll('.wt-menu [role="option"]')).toHaveLength(2);
  });

  it('opens from cached panes immediately and refreshes in the background without reopening', async () => {
    let finishRefresh;
    const onBeforePaneMapOpen = vi.fn(() => new Promise((resolve) => { finishRefresh = resolve; }));
    render({ ...base, panes: geomPanes, onBeforePaneMapOpen });

    openPaneMenu();
    expect(onBeforePaneMapOpen).toHaveBeenCalledWith('@1');
    expect(paneMap()).not.toBeNull();

    openPaneMenu();
    expect(paneMap()).toBeNull();

    await act(async () => { finishRefresh(); });
    expect(paneMap()).toBeNull();
  });

  it('portals the pane map outside the horizontally scrolling window strip', () => {
    render({ ...base, panes: geomPanes });
    openPaneMenu();
    const map = paneMap();
    expect(map).not.toBeNull();
    expect(map.parentElement?.classList.contains('overlay-layer')).toBe(true);
    expect(map.parentElement?.parentElement).toBe(document.body);
  });

  it('disables iOS native selection and callout on long-pressable map cells', () => {
    const rule = styles.match(/\.pane-map-cell\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/(?:^|;)\s*-webkit-user-select:\s*none\s*;/);
    expect(rule).toMatch(/(?:^|;)\s*user-select:\s*none\s*;/);
    expect(rule).toMatch(/(?:^|;)\s*-webkit-touch-callout:\s*none\s*;/);
  });

  it('map cell tap flashes the chosen tile, then commits the switch and keeps the map open', () => {
    vi.useFakeTimers();
    const onSelectPane = vi.fn();
    render({ ...base, panes: geomPanes, onSelectPane });
    openPaneMenu();
    const cells = paneMapCells();
    fire(cells[1], 'click');
    // brief selection feedback first: the tile flashes and the switch is NOT yet committed
    const flashing = paneMapCells();
    expect(flashing[1].className).toContain('is-picking');      // B lights up
    expect(flashing[0].className).toContain('is-releasing');    // A (the outgoing current) hands off its blue
    expect(onSelectPane).not.toHaveBeenCalled();
    expect(paneMap()).not.toBeNull(); // still open during the flash
    // after the flash the switch lands, but the map dwells open (only an outside tap closes it)
    act(() => vi.advanceTimersByTime(250));
    expect(onSelectPane).toHaveBeenCalledWith('%2');
    expect(paneMap()).not.toBeNull();
  });

  it('long-pressing a map tile calls onManagePane and does NOT switch', () => {
    vi.useFakeTimers();
    const onSelectPane = vi.fn();
    const onManagePane = vi.fn();
    render({ ...base, panes: geomPanes, onSelectPane, onManagePane });
    openPaneMenu();
    const cells = paneMapCells();
    fire(cells[1], 'pointerdown');
    act(() => vi.advanceTimersByTime(600));
    fire(cells[1], 'pointerup');
    fire(cells[1], 'click'); // the browser click that follows — must be swallowed
    expect(onManagePane).toHaveBeenCalledWith(geomPanes[1].id);
    expect(onSelectPane).not.toHaveBeenCalled();
  });

  it('tapping a map tile switches AND leaves the map open', () => {
    vi.useFakeTimers();
    const onSelectPane = vi.fn();
    render({ ...base, panes: geomPanes, onSelectPane });
    openPaneMenu();
    const cells = paneMapCells();
    fire(cells[1], 'pointerdown');
    fire(cells[1], 'pointerup');
    fire(cells[1], 'click');
    act(() => vi.advanceTimersByTime(250));
    expect(onSelectPane).toHaveBeenCalledWith('%2');
    expect(paneMap()).not.toBeNull(); // map still open after the switch
  });

  it('reports the pane map as open across a pane switch and reports its outside close', () => {
    vi.useFakeTimers();
    const onPaneMapOpenChange = vi.fn();
    const onSelectPane = vi.fn();
    render({ ...base, panes: geomPanes, onSelectPane, onPaneMapOpenChange });

    openPaneMenu();
    expect(onPaneMapOpenChange).toHaveBeenLastCalledWith(true);
    fire(paneMapCells()[1], 'click');
    act(() => vi.advanceTimersByTime(250));
    render({
      ...base,
      panes: geomPanes,
      currentPaneId: '%2',
      onSelectPane,
      onPaneMapOpenChange,
    });
    expect(paneMap()).not.toBeNull();
    expect(onPaneMapOpenChange).toHaveBeenLastCalledWith(true);

    fire(document.body, 'pointerdown');
    expect(paneMap()).toBeNull();
    expect(onPaneMapOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('with the pane-manage sheet open, tapping another tile re-points the sheet at it (and still switches)', () => {
    vi.useFakeTimers();
    const onSelectPane = vi.fn();
    const onManagePane = vi.fn();
    // sheet is open (paneSheetOpen) targeting the current pane; tap the OTHER tile
    render({ ...base, panes: geomPanes, paneSheetOpen: true, onSelectPane, onManagePane });
    openPaneMenu();
    const cells = paneMapCells();
    fire(cells[1], 'click');
    // the sheet re-targets to the tapped pane IMMEDIATELY (no flash delay)
    expect(onManagePane).toHaveBeenCalledWith('%2');
    // and the view still switches after the flash, as a normal tap does
    act(() => vi.advanceTimersByTime(250));
    expect(onSelectPane).toHaveBeenCalledWith('%2');
  });

  it('with no sheet open, tapping a tile does NOT re-target any sheet (only switches)', () => {
    vi.useFakeTimers();
    const onManagePane = vi.fn();
    render({ ...base, panes: geomPanes, onManagePane });
    openPaneMenu();
    const cells = paneMapCells();
    fire(cells[1], 'click');
    act(() => vi.advanceTimersByTime(250));
    expect(onManagePane).not.toHaveBeenCalled();
  });

  it('opens the map (no tap) when the window sheet requests it via openMapFor, then clears the request', () => {
    const onMapOpened = vi.fn();
    render({ ...base, panes: geomPanes, openMapFor: '@1', onMapOpened }); // @1 is the active window
    expect(paneMap()).not.toBeNull();
    expect(onMapOpened).toHaveBeenCalled();
  });

  it('an outside tap closes the pane map', () => {
    render({ ...base, panes: geomPanes });
    openPaneMenu();
    expect(paneMap()).not.toBeNull();
    fire(document.body, 'pointerdown');
    expect(paneMap()).toBeNull();
  });

  it('keeps the map open on an outside tap while a pane-manage sheet is open (so split/close can live-refresh it)', () => {
    // The split/close sheet renders on <body>; tapping its actions is "outside" the tab. With the sheet
    // flagged open the map must NOT self-close, so after the operation it re-renders to the new layout.
    render({ ...base, panes: geomPanes, paneSheetOpen: true });
    openPaneMenu();
    expect(paneMap()).not.toBeNull();
    fire(document.body, 'pointerdown'); // e.g. tapping 左右分屏 / 关闭此分屏 on the body-rendered sheet
    expect(paneMap()).not.toBeNull();
  });

  it('falls back to the flat list when panes lack geometry', () => {
    render({ ...base, panes }); // fixture panes have no left/top
    openPaneMenu();
    expect(container.querySelector('.pane-map')).toBe(null);
    expect(container.querySelectorAll('.dd-option').length).toBe(2);
  });

  it('degrades a very narrow tile to seq-only so its command is not squished in unreadably', () => {
    // Equal division never makes a tile thin from real ratios — only MANY columns do. Five side-by-side
    // panes → each ~46px wide → narrow, so the command is dropped and only the seq badge remains.
    const fiveCols = [
      { id: '%1', active: true,  command: 'vim',  left: 0,  top: 0, width: 15, height: 24 },
      { id: '%2', active: false, command: 'htop', left: 16, top: 0, width: 15, height: 24 },
      { id: '%3', active: false, command: 'node', left: 32, top: 0, width: 15, height: 24 },
      { id: '%4', active: false, command: 'less', left: 48, top: 0, width: 15, height: 24 },
      { id: '%5', active: false, command: 'tail', left: 64, top: 0, width: 16, height: 24 },
    ];
    render({ ...base, panes: fiveCols, paneAgents:{'%1':'codex'}, currentPaneId: '%1' });
    openPaneMenu();
    const cells = paneMapCells();
    expect(cells.length).toBe(5);
    expect(cells[1].className).toContain('is-narrow');
    expect([...cells].every(cell => !cell.querySelector('.terminal-mark, .agent-mark'))).toBe(true);
    expect(cells[1].textContent).not.toContain('htop'); // command dropped in the cramped cell
    expect(cells[1].textContent).toContain('②');        // but the seq badge keeps it identifiable
    expect(cells[1].querySelector('.pmc-dims')).toBe(null);
  });

  it('hides dimensions when a short tile uses the flat one-row layout', () => {
    const fiveRows = Array.from({ length: 5 }, (_, i) => ({
      id: `%${i + 1}`, active: i === 0, command: 'zsh',
      left: 0, top: i * 5, width: 80, height: 4,
    }));
    render({ ...base, panes: fiveRows, paneAgents:{'%1':'codex'}, currentPaneId: '%1' });
    openPaneMenu();
    const cells = paneMapCells();
    expect(cells[0].className).toContain('is-flat');
    expect([...cells].every(cell => !cell.querySelector('.terminal-mark, .agent-mark'))).toBe(true);
    expect(cells[0].querySelector('.pmc-dims')).toBe(null);
  });

  it('keeps both terminal and Agent marks out of tiny map tiles', () => {
    const grid = Array.from({length:25}, (_,i) => ({id:`%${i+1}`, command:'zsh',
      left:(i%5)*16, top:Math.floor(i/5)*5, width:15, height:4}));
    render({...base, panes:grid, paneAgents:{'%1':'codex'}});
    openPaneMenu();
    const cells = paneMapCells();
    expect(cells).toHaveLength(25);
    expect(cells[0].className).toContain('is-tiny');
    expect([...cells].every(cell => !cell.querySelector('.terminal-mark, .agent-mark'))).toBe(true);
    expect(cells[0].querySelector('.pmc-seq').textContent).toBe('①');
  });

  it('hides dimensions in a medium tile before they can crowd primary content', () => {
    const threeCols = [
      { id: '%1', active: true, command: 'vim', left: 0, top: 0, width: 26, height: 24 },
      { id: '%2', active: false, command: 'node', left: 27, top: 0, width: 26, height: 24 },
      { id: '%3', active: false, command: 'zsh', left: 54, top: 0, width: 26, height: 24 },
    ];
    render({ ...base, panes: threeCols, currentPaneId: '%1' });
    openPaneMenu();
    const cells = paneMapCells();
    expect(cells[0].className).not.toContain('is-narrow');
    expect(cells[0].querySelector('.pmc-dims')).toBe(null);
  });

  it('clamps the map inside the viewport when the tab sits near the right edge', () => {
    render({ ...base, panes: geomPanes });
    // pin the trigger's anchor rect to the right edge; jsdom innerWidth is 1024, MAP_W 248, MARGIN 8.
    const rootEl = container.querySelector('.wt-dd');
    rootEl.getBoundingClientRect = () => ({ left: 1000, right: 1080, top: 40, bottom: 64, width: 80, height: 24 });
    openPaneMenu();
    const map = paneMap();
    // left is pulled back so the whole 248px box stays on-screen (not left: 1000px → off the right).
    expect(parseFloat(map.style.left)).toBe(window.innerWidth - 248 - 8);
    expect(parseFloat(map.style.left) + 248).toBeLessThanOrEqual(window.innerWidth - 8);
  });

  it('a short tap on a tab still selects (no long-press)', () => {
    vi.useFakeTimers();
    const onManageWindow = vi.fn();
    const onSelectWindow = vi.fn();
    render({ ...base, onManageWindow, onSelectWindow });
    const tab = container.querySelector('[data-win="@2"]');
    fire(tab, 'pointerdown');
    fire(tab, 'pointerup');
    fire(tab, 'click');
    expect(onSelectWindow).toHaveBeenCalledWith(windows[1]);
    expect(onManageWindow).not.toHaveBeenCalled();
  });
});


it('uses equal Rex pane-map tracks, shows terminal dimensions and keeps placeholders marked', () => {
  const rexPanes = [
    { id: 'rex:p:left', name: 'Shell', renderable: true, width: 106, height: 29, layout: { x: 0, y: 0, width: .65, height: 1, layer: 0 },
      splitRatios: { width: { id: 'left-right', ratio: .65, beforeRatio: .65 } } },
    { id: 'rex:p:right-top', name: 'Files', renderable: false, agent: null, layout: { x: .65, y: 0, width: .35, height: .1 + .2, layer: 0 } },
    { id: 'rex:p:right-bottom', name: 'Shell 2', renderable: true, width: 37, height: 18, layout: { x: .65, y: .3, width: .35, height: .7, layer: 0 },
      splitRatios: { width: { id: 'left-right', ratio: .35, beforeRatio: .65 },
        height: { id: 'top-bottom', ratio: .7, beforeRatio: .3 } } },
  ];
  render({ ...base, windows: [{ ...windows[0], panes: 3 }], panes: rexPanes, currentPaneId: rexPanes[0].id });
  expect(container.querySelector('.wt-trigger .terminal-mark')).not.toBeNull();
  fire(container.querySelector('.wt-trigger'), 'click');
  const options = [...document.querySelectorAll('.pane-map [role="option"]')];
  expect(options.map(node => [node.style.left, node.style.top, node.style.width, node.style.height])).toEqual([
    ['6px', '6px', '117px', '146px'], ['125px', '6px', '117px', '72px'], ['125px', '80px', '117px', '72px'],
  ]);
  expect(options[1].getAttribute('aria-label')).toMatch(/Files.+暂不可显示/);
  expect(options.map(option => !!option.querySelector('.terminal-mark'))).toEqual([true, false, true]);
  expect(options.map(option => option.querySelector('.pmc-dims')?.textContent)).toEqual(['106×29', undefined, '37×18']);
});

it('shows Rex terminal icons in single-pane tabs and prefers an Agent mark when reported', () => {
  const address = 'fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const rexWindows = ['ab39f690-43db-4cbe-a0a4-f8a7472b6fbe', 'ab39f690-43db-4cbe-a0a4-f8a7472b6fba'].map((windowId, index) => {
    const pane = { id: `rex:p:${address}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e${index}`, renderable: true };
    return { id: `rex:w:${address}:${windowId}`, name: `shell ${index + 1}`, panes: 1, activePaneId: pane.id, paneList: [pane] };
  });
  const [current, other] = rexWindows;
  const workspace = { window: current, paneId: current.activePaneId, windows: rexWindows, panes: current.paneList };
  const props = { ...base, windows: rexWindows, panes: workspace.panes, currentWindowId: current.id, currentPaneId: workspace.paneId };
  render({ ...props, ...navigationAgentMaps(workspace) });
  const active = container.querySelector(`[data-win="${current.id}"]`);
  const inactive = container.querySelector(`[data-win="${other.id}"]`);
  expect(active.querySelector('.terminal-mark')).not.toBeNull();
  expect(inactive.querySelector('.terminal-mark')).not.toBeNull();

  render({ ...props, ...navigationAgentMaps(workspace, { [other.activePaneId]: { agent: 'codex', window: other.id } }) });
  expect(inactive.querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('codex');
  expect(inactive.querySelector('.terminal-mark')).toBeNull();

  const placeholders = [current, other].map(win => ({ ...win, paneList: [{ ...win.paneList[0], renderable: false, agent: null }] }));
  const placeholderPanes = placeholders[0].paneList;
  render({ ...props, windows: placeholders, panes: placeholderPanes,
    ...navigationAgentMaps({ ...workspace, windows: placeholders, panes: placeholderPanes }) });
  expect(active.querySelector('.terminal-mark')).toBeNull();
  expect(inactive.querySelector('.terminal-mark')).toBeNull();
});


it('labels unnamed Rex windows and pane metadata without rendering native IDs', () => {
  const address = 'fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const windowUuid = 'ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
  const windowId = `rex:w:${address}:${windowUuid}`;
  const rawPaneId = `rex:p:${address}:${windowUuid}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`;
  const namedWindow = { id: `rex:w:${address}:ab39f690-43db-4cbe-a0a4-f8a7472b6fba`, name: 'Window notes', panes: 1 };
  const rawWindowId = `rex:w:${address}:ab39f690-43db-4cbe-a0a4-f8a7472b6fbc`;
  const rexWindows = [
    { id: windowId, name: 'Window 472b6fbe', autoName: 'node', panes: 2 },
    { id: rawWindowId, name: rawWindowId, panes: 1 },
    namedWindow,
  ];
  const rexPanes = [{ id: rawPaneId }, { id: `rex:p:${address}:${windowUuid}:975efde3-0fa4-45df-bea1-364dc6d4b0e1`, name: 'Files', renderable: false }];
  const onSelectWindow = vi.fn();
  render({ ...base, windows: rexWindows, panes: rexPanes, currentWindowId: windowId, currentPaneId: rawPaneId, onSelectWindow });
  const active = container.querySelector(`[data-win="${windowId}"]`);
  expect(active.querySelector('.wt-name').textContent).toBe('node');
  expect(active.querySelector('.wt-pane').textContent).toBe('① 终端');
  fire(active.querySelector('.wt-trigger'), 'click');
  expect(document.querySelector('.wt-menu .dd-option[aria-selected="true"]').textContent).toContain('终端');
  expect(document.querySelector('.wt-menu').textContent).not.toContain(rawPaneId);
  expect(container.querySelector(`[data-win="${rawWindowId}"]`).textContent).toBe('终端');
  const named = container.querySelector(`[data-win="${namedWindow.id}"]`);
  expect(named.textContent).toBe('Window notes');
  fire(named, 'click');
  expect(onSelectWindow).toHaveBeenCalledWith(namedWindow);
});

describe('desktop WindowBar', () => {
  let slot;
  beforeEach(() => {
    slot = document.createElement('div');
    slot.id = 'desktop-window-slot';
    document.body.prepend(slot);
  });

  afterEach(() => {
    slot.remove();
    vi.useRealTimers();
  });

  it('keeps the same desktop picker in a narrow window and defers pane actions to the workspace', () => {
    render({ ...base, desktop: true, leading: <button>Home</button>, chatLensEnabled: true });
    expect(slot.querySelector('.window-picker-trigger').textContent).toContain('main');
    expect(container.querySelector('.windowbar')).toBeNull();
    expect(slot.querySelector('.window-lenses,.wt-trigger,.win-new')).toBeNull();
    render({ ...base, desktop: false });
    expect(slot.childElementCount).toBe(0);
    expect(container.querySelectorAll('[data-win]')).toHaveLength(2);
  });

  it('only opens on click and stays open when the pointer leaves', () => {
    vi.useFakeTimers();
    render({ ...base, desktop: true });
    const anchor=slot.querySelector('.window-picker');
    const input=document.createElement('input');
    document.body.append(input); input.focus();
    const hover = type => act(() => anchor.dispatchEvent(Object.assign(new MouseEvent(type,{bubbles:true}), {pointerType:'mouse'})));
    hover('pointerover');
    act(()=>vi.advanceTimersByTime(300));
    expect(slot.querySelector('.dd-menu')).toBeNull();
    expect(document.activeElement).toBe(input);
    fire(slot.querySelector('.window-picker-trigger'), 'click');
    hover('pointerout');
    act(()=>vi.advanceTimersByTime(320));
    expect(slot.querySelectorAll('[data-win]')).toHaveLength(2);
    fire(slot.querySelector('.window-picker-trigger'), 'click');
    expect(slot.querySelector('.dd-menu')).toBeNull();
    input.remove();
  });

  it('keeps the workspace keyboard live until explicit opening', () => {
    vi.useFakeTimers();
    const termRef = {current: {blurInput: vi.fn(), forwardPageKey: vi.fn(() => true)}};
    const dockRef = {current: {hideKeyboard: vi.fn()}};
    function Workspace() {
      const overlayOpen = useOverlayActivity();
      useWorkspaceInput({device:'desktop',lens:'terminal',paneId:'%1',overlayOpen,previewingSidebar:false,termRef,dockRef});
      return <WindowBar {...base} desktop />;
    }
    act(() => root.render(<Workspace />));
    const picker = slot.querySelector('.window-picker');
    act(() => picker.dispatchEvent(Object.assign(new MouseEvent('pointerover',{bubbles:true}), {pointerType:'mouse'})));
    act(() => vi.advanceTimersByTime(200));
    expect(slot.querySelector('.dd-menu')).toBeNull();
    expect(termRef.current.blurInput).not.toHaveBeenCalled();
    expect(dockRef.current.hideKeyboard).not.toHaveBeenCalled();
    const key = key => act(() => window.dispatchEvent(new KeyboardEvent('keydown', {key,bubbles:true,cancelable:true})));
    key('x');
    expect(termRef.current.forwardPageKey).toHaveBeenCalledOnce();
    fire(slot.querySelector('.window-picker-trigger'), 'click');
    key('x');
    expect(termRef.current.forwardPageKey).toHaveBeenCalledOnce();
    key('Escape');
    expect(slot.querySelector('.dd-menu')).toBeNull();
    expect(termRef.current.blurInput).toHaveBeenCalledOnce();
    expect(dockRef.current.hideKeyboard).toHaveBeenCalledOnce();
  });

  it.each([true,false])('keeps home available with no members (loading=%s)', windowsLoading => {
    const select = vi.fn();
    render({...base, desktop:true, windows:[], windowsLoading, currentWindowId:'', projectHome:{active:true,select}});
    const trigger = slot.querySelector('.window-picker-trigger');
    expect(trigger.textContent).toContain('项目首页');
    fire(trigger,'click');
    const home = slot.querySelector('[data-project-home]');
    expect(home.getAttribute('aria-current')).toBe('true');
    expect(slot.querySelector('hr, .window-picker-manage')).toBeNull();
    fire(home,'click');
    expect(select).not.toHaveBeenCalled();
    expect(slot.querySelector('.dd-menu')).toBeNull();
  });

  it('lets the keyboard move from title to sibling and close back to its trigger', () => {
    render({ ...base, desktop: true });
    const trigger=slot.querySelector('.window-picker-trigger');
    trigger.focus();
    const key=key=>act(()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})));
    key('ArrowDown');
    expect(document.activeElement.dataset.win).toBe('@1');
    key('ArrowDown');
    expect(document.activeElement.dataset.win).toBe('@2');
    key('Escape');
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('distinguishes duplicate labels by sibling position while selecting the original identity', () => {
    const onSelectWindow = vi.fn();
    const siblings = windows.map(win => ({...win, name: 'Shell'}));
    render({ ...base, windows: siblings, desktop: true, onSelectWindow });
    const trigger = slot.querySelector('.window-picker-trigger');
    expect(trigger.textContent).toContain('Shell · 1');
    fire(trigger, 'click');
    const second = slot.querySelector('[data-win="@2"]');
    expect(second.textContent).toContain('Shell · 2');
    fire(second, 'click');
    expect(onSelectWindow).toHaveBeenCalledWith(siblings[1]);
  });

  it('selects only the clicked sibling', () => {
    const onSelectWindow = vi.fn();
    render({ ...base, desktop: true, onSelectWindow });
    fire(slot.querySelector('.window-picker-trigger'), 'click');
    fire(slot.querySelector('[data-win="@2"]'), 'click');
    expect(onSelectWindow).toHaveBeenCalledWith(windows[1]);
    expect(slot.querySelector('.dd-menu')).toBeNull();
  });

  it('keeps read-only and chat eligibility boundaries in the title bar', () => {
    render({ ...base, desktop: true, managementEnabled: false, panes: [], chatLensEnabled: false });
    fire(slot.querySelector('.window-picker-trigger'), 'click');
    expect(slot.querySelectorAll('[data-win]')).toHaveLength(2);
    expect(slot.querySelector('.win-new, .window-picker-manage, .window-lenses, .wt-trigger')).toBeNull();
    fire(document.body, 'pointerdown');
    expect(slot.querySelector('.dd-menu')).toBeNull();
  });
});
