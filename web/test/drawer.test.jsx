import { OverlayProvider } from '../src/overlays/OverlayHost.js';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useLayoutEffect } from 'react';
import { fireEvent } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FolderIcon, CommandIcon } from '../src/components/icons.jsx';
import { createRoot } from 'react-dom/client';

const pushBindings=vi.hoisted(()=>({reportBound:vi.fn(async()=>{})}));
vi.mock('../src/push.js',()=>pushBindings);
vi.mock('../src/projectTask/api.js', () => ({ listProjects: vi.fn(async () => []), createProject: vi.fn(), renameProject: vi.fn(), archiveProject: vi.fn(), getProject: vi.fn(), listProjectTerminals: vi.fn(async()=>[]), listProjectAgents: vi.fn(async()=>[]), createProjectAgent: vi.fn(), updateProjectAgent: vi.fn(), getProjectAgent: vi.fn() }));
vi.mock('../src/components/DirPicker.jsx', () => ({ default: ({open, onPick, busy, hint}) => open ? <div role="dialog"><span>{hint}</span><button disabled={busy} onClick={() => onPick('/repo/demo/')}>Pick demo</button></div> : null }));
vi.mock('../src/api.js', () => ({
  getSessions: vi.fn(async () => [
    { id: '$1', name: 'main' },
    { id: '$2', name: 'server' },
  ]),
  getSessionTopology: vi.fn(async () => [
    { session: { id: '$1', name: 'main' }, windows: [] },
    { session: { id: '$2', name: 'server' }, windows: [] },
  ]),
  getAgentCatalog: vi.fn(async () => [{id:'future',label:'Future',capabilities:{cliLaunch:true,inbox:false,conversation:false,interaction:false,subscriptionUsage:false}}]),
  getPanes: vi.fn(async () => []),
}));

import { listProjects, createProject, renameProject, archiveProject, getProject, listProjectAgents, createProjectAgent } from '../src/projectTask/api.js';
import Drawer from '../src/components/Drawer.jsx';
import { createTerminalTouchController } from '../src/terminalTouchController.js';
import { useBackButton } from '../src/hooks/useBackButton.js';
import { usePageScrollLock } from '../src/hooks/usePageScrollLock.js';
import { ApiError } from '../src/apiErrors.js';
import { getPanes, getSessions, getSessionTopology } from '../src/api.js';

let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  localStorage.removeItem('handmux.drawer.expanded-sessions');
  localStorage.removeItem('handmux.drawer.expanded-projects');
  localStorage.removeItem('handmux.drawer.group.projects');
  localStorage.removeItem('handmux.drawer.group.sessions');
  listProjects.mockReset().mockResolvedValue([]); createProject.mockReset(); renameProject.mockReset(); archiveProject.mockReset(); getProject.mockReset();
  listProjectAgents.mockReset().mockResolvedValue([]); createProjectAgent.mockReset();
  localStorage.removeItem('handmux.drawer.project-order');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(['p1','p2']));
  getSessions.mockReset();
  getSessions.mockResolvedValue([
    { id: '$1', name: 'main' },
    { id: '$2', name: 'server' },
  ]);
  getSessionTopology.mockReset();
  getSessionTopology.mockResolvedValue([
    { session: { id: '$1', name: 'main' }, windows: [] },
    { session: { id: '$2', name: 'server' }, windows: [] },
  ]);
  getPanes.mockReset();
  getPanes.mockResolvedValue([]);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  // Restore real traversal to finish cleanup calls deliberately stubbed by this test.
  await act(async () => {
    history.back();
    await new Promise(resolve => setTimeout(resolve, 30));
  });
});

const base = {
  open: true,
  bound: ['main', 'server'],
  onSelectSession: vi.fn(),
  onUnbind: vi.fn(),
  onBind: vi.fn(),
  onClose: vi.fn(),
  onLogout: vi.fn(),
};

function PageLockedDrawer(props) {
  usePageScrollLock();
  return <Drawer {...props} />;
}

const render = async (props, Component = Drawer) => {
  await act(async () => { root.render(<OverlayProvider><Component {...base} {...props} /></OverlayProvider>); });
};

const shellWindow=(id,name,paneId=`%${id.slice(1)}`)=>({id,name,panes:1,activePaneId:paneId,paneList:[{id:paneId,command:'zsh',agent:null,active:true}]});
// Topology and fresh pane reads describe the same persistent server, unless a case
// explicitly supplies a deferred/unknown transition below.
const persistentTopology=rows=>{
  getSessionTopology.mockImplementation(async ids=>rows.filter(row=>!ids||ids.includes(row.session.id)));
  getPanes.mockImplementation(async id=>rows.flatMap(row=>row.windows).find(window=>window.id===id)?.paneList??[]);
};

const waitForSessions = async () => {
  await vi.waitFor(() => expect(container.querySelectorAll('.session-section')).toHaveLength(2));
};

const dispatchTouch = (target, type, x, y, timeStamp) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touch = { identifier: 0, clientX: x, clientY: y };
  Object.defineProperty(event, 'touches', {
    value: type === 'touchend' || type === 'touchcancel' ? [] : [touch],
  });
  Object.defineProperty(event, 'changedTouches', { value: [touch] });
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  target.dispatchEvent(event);
};

function createTouchTerminal() {
  const host = document.createElement('div');
  host.className = 'terminal';
  host.style.overflowX = 'auto';
  Object.defineProperties(host, { clientWidth: { value: 200 }, scrollWidth: { value: 400 } });
  let left = 0;
  Object.defineProperty(host, 'scrollLeft', {
    get: () => left, set: value => { left = Math.max(0, Math.min(200, value)); },
  });
  const screen = document.createElement('div');
  screen.className = 'xterm-viewport';
  screen.style.overflowY = 'auto';
  Object.defineProperties(screen, { clientHeight: { value: 100 }, scrollHeight: { value: 300 } });
  host.appendChild(screen);
  document.body.appendChild(host);
  const selectionStart = vi.fn();
  const onTap = vi.fn();
  const downstreamMove = vi.fn();
  screen.addEventListener('touchmove', downstreamMove);
  const controller = createTerminalTouchController({
    host, desktop: false, pane: '%1', fontRef: { current: null },
    term: { options: { fontSize: 14 }, rows: 24,
      buffer: { active: { viewportY: 0, baseY: 0 } }, getSelection: () => '', scrollToLine: vi.fn() },
    selection: { start: selectionStart, extend: vi.fn(), refresh: vi.fn(), clear: vi.fn() },
    selectionActiveRef: { current: false }, stopFlingRef: { current: null },
    getStreamExact: () => false, getAltScreen: () => false, getMouseAware: () => false,
    onActivity: vi.fn(), onUserScroll: vi.fn(), showScrollPosition: vi.fn(),
    maybePullMore: vi.fn(), scheduleFit: vi.fn(), wake: vi.fn(), onTap,
  });
  return { host, screen, controller, selectionStart, onTap, downstreamMove };
}

describe('Drawer (bound sessions)', () => {
  it('lists locally bound tmux and Rex sessions with the same stacked-window icon', async () => {
    const tmux = { id: '$1', name: 'main' };
    const rex = { id: 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f',
      name: 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', backend: 'rex', displayName: 'shared' };
    getSessions.mockResolvedValue([tmux, rex]);
    persistentTopology([{ session: tmux, windows: [] }, { session: rex, windows: [] }]);
    await render({ currentSessionName: tmux.name, bound: [tmux.name, rex.name] });
    await waitForSessions();
    const names = [...container.querySelectorAll('.session-section-title')].map((n) => n.textContent);
    expect(names).toEqual(['main', 'shared Rex']);
    const icons = [...container.querySelectorAll('.session-section-icon svg')];
    expect(icons).toHaveLength(2);
    expect(icons[0].outerHTML).toBe(icons[1].outerHTML);
    expect(icons[0].outerHTML).not.toBe(renderToStaticMarkup(<CommandIcon />));
    const frontWindow = icons[0].querySelector('rect');
    expect(Number(frontWindow.getAttribute('width'))).toBeGreaterThan(Number(frontWindow.getAttribute('height')));
  });

  it('retains the last good Rex directory on failure and restores a hidden binding when Rex returns', async () => {
    const name = 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const first = { id: 'rex:s:first:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', name, backend: 'rex', displayName: 'shared' };
    const restarted = { ...first, id: 'rex:s:second:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f' };
    const onUnbind = vi.fn();
    const props = { bound: [name], onUnbind };
    getSessions.mockResolvedValue([first]);
    persistentTopology([{ session: first, windows: [shellWindow('first-window', 'first shell')] }]);
    await render(props);
    expect(container.querySelector('.session-section-title')?.textContent).toBe('shared Rex');
    expect(container.querySelector('[data-window-id="first-window"]')).not.toBeNull();

    getSessions.mockRejectedValueOnce(new Error('directory unavailable'));
    await render({ ...props, windowOrderVersion: 1 });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('directory unavailable');
    expect(container.querySelector('[data-window-id="first-window"]')).not.toBeNull();

    getSessions.mockResolvedValue([]);
    await render({ ...props, windowOrderVersion: 2 });
    expect(container.querySelector('.session-section-title')).toBeNull();
    expect(container.querySelector('.drawer-empty')).not.toBeNull();
    expect(onUnbind).not.toHaveBeenCalled();

    let resolveTopology;
    getSessions.mockResolvedValue([restarted]);
    getSessionTopology.mockImplementationOnce(() => new Promise((resolve) => { resolveTopology = resolve; }));
    await render({ ...props, windowOrderVersion: 3 });
    expect(getSessionTopology).toHaveBeenLastCalledWith([restarted.id]);
    expect(container.querySelector('[data-window-id="first-window"]')).toBeNull();
    await act(async () => resolveTopology([{ session: restarted, windows: [shellWindow('second-window', 'second shell')] }]));
    expect(container.querySelector('.session-section-title')?.textContent).toBe('shared Rex');
    expect(container.querySelector('[data-window-id="second-window"]')).not.toBeNull();
    expect(container.querySelector('.drawer-empty')).toBeNull();
  });

  it('reveals a newly bound Rex section by its full binding key', async () => {
    const name = 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const session = { id: 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', name, backend: 'rex', displayName: 'shared' };
    getSessions.mockResolvedValue([session]);
    persistentTopology([{ session, windows: [] }]);
    const props = { bound: [name] };
    await render(props);
    const scroll = container.querySelector('.drawer-scroll');
    scroll.scrollTo = vi.fn();
    vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 20 });
    vi.spyOn(container.querySelector('.session-section'), 'getBoundingClientRect').mockReturnValue({ top: 25, bottom: 50 });

    await render({ ...props, boundRevealRevision: 1 });
    expect(scroll.scrollTo).toHaveBeenCalledWith({ top: scroll.scrollHeight, behavior: 'smooth' });
  });

  it('passes the original terminal identity with a window opened from the Drawer', async () => {
    const session = { id: '$1', name: 'main', epoch: '21:111', logicalId: 'before' };
    const window = shellWindow('@1', 'work');
    getSessions.mockResolvedValue([session]);
    persistentTopology([{ session, windows: [window] }]);
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({main: true}));
    const onManageWindow = vi.fn();
    await render({bound: ['main'], onManageWindow});
    await vi.waitFor(() => expect(container.querySelector('.session-window-menu')).not.toBeNull());
    await act(async () => container.querySelector('.session-window-menu').click());
    expect(onManageWindow).toHaveBeenCalledWith('main', window, session, [window]);
  });

  it('requests topology only for expanded bound sessions', async () => {
    getSessionTopology.mockClear();
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({ main: true, server: false }));
    await render();
    await waitForSessions();
    expect(getSessionTopology).toHaveBeenCalledWith(['$1']);
  });

  it('keeps another expanded Session visible while a newly expanded one loads', async () => {
    getSessionTopology.mockClear();
    getSessionTopology.mockImplementation(async (ids) => ids.map((id) => ({
      session: { id, name: id === '$1' ? 'main' : 'server' },
      windows: [shellWindow(id === '$1' ? '@1' : '@2',id === '$1' ? 'main-window' : 'server-window')],
    })));
    getPanes.mockImplementation(async id=>shellWindow(id,'').paneList);
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({ main: false, server: true }));
    await render();
    await waitForSessions();
    expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();

    const main = [...container.querySelectorAll('.session-section-title')].find((node) => node.textContent === 'main');
    await act(async () => { main.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await vi.waitFor(() => expect(container.querySelector('[data-window-id="@1"]')).not.toBeNull());
    expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();
    expect(getSessionTopology).toHaveBeenLastCalledWith(['$1']);
  });

  it('does not refresh an older expanded Session when another Session opens after the cache interval', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let finishMain;
    persistentTopology([{session:{id:'$1',name:'main'},windows:[shellWindow('@1','main-window')]},{session:{id:'$2',name:'server'},windows:[shellWindow('@2','server-window')]}]);
    getSessionTopology.mockImplementationOnce(async () => [{
      session: { id: '$2', name: 'server' },
      windows: [shellWindow('@2','server-window')],
    }]);
    getSessionTopology.mockImplementationOnce(() => new Promise((resolve) => { finishMain = resolve; }));
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({ main: false, server: true }));
    await render();
    await waitForSessions();
    expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();

    now = 7_000;
    const main = [...container.querySelectorAll('.session-section-title')].find((node) => node.textContent === 'main');
    await act(async () => { main.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(getSessionTopology).toHaveBeenCalledTimes(2);
    expect(getSessionTopology).toHaveBeenLastCalledWith(['$1']);
    expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();

    await act(async () => finishMain([{
      session: { id: '$1', name: 'main' },
      windows: [shellWindow('@1','main-window')],
    }]));
    expect(container.querySelector('[data-window-id="@1"]')).not.toBeNull();
    expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();
  });

  it('shows the empty state when nothing is bound', async () => {
    await render({ bound: [], currentSessionName: null });
    expect(container.querySelector('.session-section-title')).toBeNull();
    expect(container.querySelector('.drawer-empty')).not.toBeNull();
  });

  it('highlights the current session', async () => {
    await render({ currentSessionName: 'server' });
    await waitForSessions();
    const rows = [...container.querySelectorAll('.session-section')];
    const server = rows.find((r) => r.textContent.includes('server'));
    const main = rows.find((r) => r.textContent.includes('main'));
    expect(server.className).toContain('is-current');
    expect(main.className).not.toContain('is-current');
  });

  it('shows the tmux session id in its management sheet, not in the session list', async () => {
    await render();
    await waitForSessions();
    expect(container.querySelector('.session-section-title').textContent).toBe('main');
    await act(async () => {
      container.querySelector('.session-section-menu').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('.settings-subtitle')?.textContent).toBe('main · $1');
  });

  it('shows a compact status dot on sessions with inbox activity', async () => {
    await render({ sessionInboxViews: { server: 'working' } });
    await waitForSessions();
    const server = [...container.querySelectorAll('.session-section')].find((r) => r.textContent.includes('server'));
    const main = [...container.querySelectorAll('.session-section')].find((r) => r.textContent.includes('main'));
    expect(server.querySelector('.session-inbox-dot.working')?.getAttribute('aria-label')).toBe('进行中');
    expect(main.querySelector('.session-inbox-dot')).toBeNull();
  });

  it.each(['@1', '@2'])('aligns ordinary session terminal and Agent Window rows (selected=%s)', async currentWindowId => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = readFileSync('src/styles.css', 'utf8');
    document.head.appendChild(stylesheet);
    try {
      persistentTopology([{session: {id:'$1',name:'main'}, windows: [
        shellWindow('@1','shell'),{...shellWindow('@2','Builder'),paneList:[{id:'%2',command:'codex',agent:'codex'}]},
        {...shellWindow('@3','Unknown'),paneList:[{id:'%3',command:'custom',agent:'third-party'}]},
      ]}]);
      await render({currentSessionName:'main', currentWindowId, windowAgents:{'@1':null,'@2':'codex','@3':'third-party'}});
      await waitForSessions();
      for (const id of ['@1','@2','@3']) {
        const row = container.querySelector(`[data-window-id="${id}"]`);
        expect(row.classList.contains('is-current')).toBe(id === currentWindowId);
        const mark = row.querySelector(':scope > [role="img"]');
        expect(mark).not.toBeNull();
        expect(getComputedStyle(mark).width).toBe('20px');
        expect(getComputedStyle(mark).height).toBe('15px');
        expect(getComputedStyle(mark).flexShrink).toBe('0');
        expect(getComputedStyle(mark).alignItems).toBe('center');
        expect(getComputedStyle(mark).justifyContent).toBe('center');
        expect(getComputedStyle(mark.querySelector('svg')).width).toBe('100%');
        expect(mark.querySelector('svg').getAttribute('preserveAspectRatio')).not.toBe('none');
      }
      expect(container.querySelector('[data-window-id="@1"] .terminal-mark')).not.toBeNull();
      expect(container.querySelector('[data-window-id="@2"] .terminal-mark')).toBeNull();
      expect(container.querySelector('[data-window-id="@2"] .agent-mark').getAttribute('aria-label')).toBe('codex');
      expect(container.querySelector('[data-window-id="@3"] .agent-mark').getAttribute('data-agent-icon')).toBe('generic');
    } finally { stylesheet.remove(); }
  });

  it('shows terminal marks for selected and background Rex windows with unreported Agent identity', async () => {
    const address = 'fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const session = { id: `rex:s:${address}`, name: 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', backend: 'rex', displayName: 'Work' };
    const rexWindows = ['ab39f690-43db-4cbe-a0a4-f8a7472b6fbe', 'ab39f690-43db-4cbe-a0a4-f8a7472b6fba'].map((windowId, index) => {
      const pane = { id: `rex:p:${address}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e${index}`, renderable: true };
      return { id: `rex:w:${address}:${windowId}`, name: `shell ${index + 1}`, panes: 1, activePaneId: pane.id, paneList: [pane] };
    });
    const [selected, background] = rexWindows;
    getSessions.mockResolvedValue([session]);
    persistentTopology([{ session, windows: rexWindows }]);
    const props = { bound: [session.name], currentSessionName: session.name, currentWindowId: selected.id,
      currentPaneId: selected.activePaneId, currentPanes: selected.paneList };
    await render(props);
    const selectedRow = container.querySelector(`[data-window-id="${selected.id}"]`);
    const backgroundRow = container.querySelector(`[data-window-id="${background.id}"]`);
    expect(selectedRow.querySelector('.terminal-mark')).not.toBeNull();
    expect(backgroundRow.querySelector('.terminal-mark')).not.toBeNull();

    await render({ ...props, windowAgents: { [background.id]: 'codex' } });
    expect(backgroundRow.querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('codex');
    expect(backgroundRow.querySelector('.terminal-mark')).toBeNull();
  });

  it('keeps unknown/pending rows empty and uses local canonical identity over stale window logos', async () => {
    getSessionTopology.mockResolvedValue([{session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1'}]},
      {session:{id:'$2',name:'server'},windows:[{id:'@2',name:'other',panes:1,activePaneId:'%2',paneList:[{id:'%2',agentIdentityPending:true}]}]}]);
    for (const phase of ['missing','pending','agent','shell']) {
      const pane = {id:'%1',...(phase === 'pending' ? {agentIdentityPending:true,agent:null} : phase === 'agent' ? {agent:'future-agent'} : phase === 'shell' ? {agent:null} : {})};
      await render({currentSessionName:'main',currentWindowId:'@1',currentPaneId:'%1',currentPanes:[pane],
        windowAgents:phase === 'missing' ? {} : {'@1':'codex','@2':'codex'}});
      await waitForSessions();
      const row = container.querySelector('[data-window-id="@1"]');
      if (phase === 'missing' || phase === 'pending') expect(row.querySelector('.terminal-mark, .agent-mark')).toBeNull();
      else if (phase === 'agent') expect(row.querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('future-agent');
      else expect(row.querySelector('.terminal-mark')).not.toBeNull();
      expect(container.querySelector('[data-window-id="@2"] .terminal-mark, [data-window-id="@2"] .agent-mark')).toBeNull();
      expect(row.querySelector('.session-window-label').textContent).toBe('main');
    }
  });

  it('publishes a pending topology identity change instead of retaining the old confirmed logo', async () => {
    const topology = agent => [{session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1',
      paneList:[{id:'%1',...(agent === undefined ? {agentIdentityPending:true} : {agent})}]}]},
      {session:{id:'$2',name:'server'},windows:[]}];
    getSessionTopology.mockResolvedValue(topology('codex'));
    await render({windowAgents:{'@1':'codex'}});
    await waitForSessions();
    expect(container.querySelector('[data-window-id="@1"] .agent-mark')).not.toBeNull();
    const calls = getSessionTopology.mock.calls.length;
    getSessionTopology.mockResolvedValue(topology(undefined));
    await render({windowAgents:{'@1':'codex'},windowOrderVersion:1});
    await vi.waitFor(() => expect(getSessionTopology.mock.calls.length).toBeGreaterThan(calls));
    await act(async()=>{});
    expect(container.querySelector('[data-window-id="@1"] .agent-mark, [data-window-id="@1"] .terminal-mark')).toBeNull();
  });

  it('shows the Agent mark and puts non-default pane Inbox activity on the switcher', async () => {
    persistentTopology([
      { session: { id: '$1', name: 'main' }, windows: [{ id: '@1', name: 'main', panes: 2, activePaneId: '%10', paneList: [
        { id: '%10', index: 0, active: true, command: 'zsh',agent:'codex' },
        { id: '%11', index: 1, command: 'node',agent:null },
      ] }, shellWindow('@2','shell')] },
      { session: { id: '$2', name: 'server' }, windows: [] },
    ]);
    await render({
      windowAgents: { '@1': 'codex' },
      paneInboxViews: { '%11': 'needs', '%12': 'working' },
    });
    await waitForSessions();
    const row = container.querySelector('[data-window-id="@1"]');
    expect(row.querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('codex');
    expect(row.querySelector('.session-window-pane-value')?.textContent).toBe('①');
    const dot = row.querySelector('.session-window-pane-inbox-dot.needs');
    expect(dot?.getAttribute('aria-label')).toBe('需要你');
    expect(row.querySelector('.session-window-inbox-dot')).toBeNull();
    expect(row.querySelector('.inbox-chip')).toBeNull();
    expect(dot?.parentElement).toBe(row.querySelector('.session-window-pane-trigger'));
    expect(row.querySelector('.agent-mark')?.nextElementSibling).toBe(row.querySelector('.session-window-label'));
    const singlePane = container.querySelector('[data-window-id="@2"]');
    expect(singlePane.querySelector('.session-window-pane-value')).toBeNull();
    expect(singlePane.querySelector('.session-window-pane-inbox-dot')).toBeNull();
  });

  it('keeps the selected pane Inbox activity on the Window row', async () => {
    getSessions.mockResolvedValueOnce([{ id: '$1', name: 'handmux' }]);
    persistentTopology([
      { session: { id: '$1', name: 'handmux' }, windows: [{ id: '@1', name: 'main', panes: 2, activePaneId: '%1', paneList: [
        { id: '%1', command: 'zsh',agent:null },
        { id: '%2', command: 'node',agent:null },
      ] }] },
    ]);
    await render({
      bound: ['handmux'],
      paneInboxViews: { '%1': 'working', '%2': 'needs' },
    });
    await vi.waitFor(() => expect(container.querySelectorAll('.session-section')).toHaveLength(1));
    const row = container.querySelector('[data-window-id="@1"]');
    expect(row.querySelector('.session-window-inbox-dot.working')?.getAttribute('aria-label')).toBe('进行中');
    expect(row.querySelector('.session-window-pane-inbox-dot.needs')?.getAttribute('aria-label')).toBe('需要你');
  });

  describe('pane detail lifetime', () => {
    const session = { id: '$1', name: 'main' };
    const panes = [{ id: '%1', command: 'zsh' }, { id: '%2', command: 'node' }];
    const details = panes.map(pane => ({ ...pane, agent: null }));
    const split = { id: '@1', name: 'split', panes: 2, paneList: panes };
    const props = { bound: ['main'], navigationIdentityReady: false };
    const toggle = async () => {
      await act(async () => { fireEvent.click(container.querySelector('[data-window-id="@1"] .session-window-pane-trigger')); });
    };
    const options = () => document.querySelectorAll('.drawer-pane-menu .dd-option');
    beforeEach(() => {
      getSessionTopology.mockResolvedValue([{ session, windows: [split] }]);
      getPanes.mockResolvedValue(details);
    });

    it.each(['picker', 'current', 'identity'])('reuses %s details for five seconds and only refreshes on reopen', async source => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
      await render({ ...props, navigationIdentityReady: source === 'identity',
        ...(source === 'current' ? { currentSessionName: 'main', currentWindowId: '@1', currentPanes: details } : {}) });
      await toggle();
      expect(getPanes).toHaveBeenCalledTimes(source === 'current' ? 0 : 1);
      expect(options()).toHaveLength(2);
      getPanes.mockClear();
      await toggle();
      clock.mockReturnValue(5999);
      await toggle();
      expect(getPanes).not.toHaveBeenCalled();
      clock.mockReturnValue(6000);
      await toggle();
      expect(getPanes).not.toHaveBeenCalled();
      await toggle();
      expect(getPanes.mock.calls).toEqual([['@1', { fresh: true }]]);
      expect(getSessionTopology).toHaveBeenCalledOnce();
    });

    it.each(['empty', 'partial', 'error'])('keeps complete rows and allows retry after an %s result', async failure => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
      await render(props);
      await toggle();
      await toggle();
      clock.mockReturnValue(6000);
      if (failure === 'error') getPanes.mockRejectedValueOnce(new Error('offline'));
      else getPanes.mockResolvedValueOnce(failure === 'empty' ? [] : details.slice(0, 1));
      await toggle();
      expect(options()).toHaveLength(2);
      expect(document.querySelectorAll('.drawer-pane-menu .terminal-mark')).toHaveLength(2);
      await act(async () => { fireEvent.click(document.querySelector('.drawer-pane-menu-error button')); });
      expect(getPanes).toHaveBeenCalledTimes(3);
      expect(document.querySelector('.drawer-pane-menu-error')).toBeNull();
    });

    it('retains details across collapse, incomplete responses and topology errors', async () => {
      getSessionTopology.mockResolvedValue([{session, windows:[split,shellWindow('@2','other')]}]);
      await render(props);
      await toggle();
      await toggle();
      const title = container.querySelector('.session-section-title');
      await act(async () => { fireEvent.click(title); });
      getSessionTopology.mockResolvedValueOnce([]);
      await act(async () => { fireEvent.click(title); });
      getSessionTopology.mockResolvedValueOnce([{ session, windows: [{ ...split, paneList: panes.slice(0, 1) }] }]);
      await render({ ...props, windowOrderVersion: 1 });
      getSessionTopology.mockRejectedValueOnce(new Error('offline'));
      await render({ ...props, windowOrderVersion: 2 });
      await toggle();
      expect(options()).toHaveLength(2);
      expect(getPanes).toHaveBeenCalledOnce();
    });

    it.each(['window', 'session', 'replacement', 'unbind'])('drops details on confirmed %s removal even when ids are reused', async change => {
      await render(props);
      await toggle();
      expect(document.querySelectorAll('.drawer-pane-menu .terminal-mark')).toHaveLength(2);
      if (change === 'window') getSessionTopology.mockResolvedValueOnce([{ session, windows: [] }]);
      if (change === 'session') getSessions.mockResolvedValueOnce([]);
      if (change === 'replacement') {
        const next = { ...session, id: '$3' };
        getSessions.mockResolvedValueOnce([next]);
        getSessionTopology.mockResolvedValueOnce([{ session: next, windows: [split] }]);
      }
      await render({ ...props, windowOrderVersion: 1, ...(change === 'unbind' ? { bound: [], open: false } : {}) });
      expect(document.querySelector('.drawer-pane-menu')).toBeNull();
      if (change !== 'replacement') await render({ ...props, windowOrderVersion: 2 });
      getPanes.mockReturnValueOnce(new Promise(() => {}));
      await toggle();
      expect(getPanes).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.drawer-pane-menu .terminal-mark')).toBeNull();
    });

    it('refreshes the outline on manual retry when another client closed a pane', async () => {
      getPanes.mockResolvedValue(details.slice(0, 1));
      await render(props);
      await toggle();
      expect(getSessionTopology).toHaveBeenCalledOnce();
      getSessionTopology.mockResolvedValue([{ session, windows: [shellWindow('@1', 'split')] }]);
      await act(async () => { fireEvent.click(document.querySelector('.drawer-pane-menu-error button')); });
      expect(getSessionTopology).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.drawer-pane-menu')).toBeNull();
      expect(container.querySelector('.session-window-pane-trigger')).toBeNull();
    });

    it('never imports canonical panes from an older same-name session with a reused window id', async () => {
      const active = { ...props, currentSessionName: 'main', currentSessionId: '$1', currentWindowId: '@1',
        currentPanes: details, currentPaneId: '%1' };
      await render(active);
      await toggle();
      expect(getPanes).not.toHaveBeenCalled();
      const replacement = { ...session, id: '$3' };
      getSessions.mockResolvedValue([replacement]);
      getSessionTopology.mockResolvedValue([{ session: replacement, windows: [split] }]);
      await render({ ...active, windowOrderVersion: 1 });
      getPanes.mockReturnValueOnce(new Promise(() => {}));
      await toggle();
      expect(getPanes).toHaveBeenCalledOnce();
      expect(document.querySelector('.drawer-pane-menu .terminal-mark')).toBeNull();
      expect(container.querySelector('.session-window-row.is-current')).toBeNull();
    });

    it('keeps unrelated requests shared but cannot rejoin an unbound session’s old topology', async () => {
      let finish;
      getSessionTopology.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await render({ navigationIdentityReady: false });
      await render({ navigationIdentityReady: false, bound: ['server'] });
      expect(getSessionTopology).toHaveBeenCalledOnce();
      await render({ navigationIdentityReady: false });
      expect(getSessionTopology).toHaveBeenLastCalledWith(['$1']);
      await act(async () => finish([{ session, windows: [shellWindow('@old', 'stale')] },
        { session: { id: '$2', name: 'server' }, windows: [shellWindow('@2', 'other')] }]));
      expect(container.querySelector('[data-window-id="@old"]')).toBeNull();
      expect(container.querySelector('[data-window-id="@1"]')).not.toBeNull();
      expect(container.querySelector('[data-window-id="@2"]')).not.toBeNull();
    });

    it('ignores a delayed detail response after removing and recreating a window', async () => {
      let finish;
      getPanes.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await render(props);
      await toggle();
      getSessionTopology.mockResolvedValueOnce([{ session, windows: [] }]);
      await render({ ...props, windowOrderVersion: 1 });
      await render({ ...props, windowOrderVersion: 2 });
      await act(async () => finish(details));
      await toggle();
      expect(getPanes).toHaveBeenCalledTimes(2);
    });
  });

  it('reads the selected pane picker live on open and manual retry', async () => {
    const panes = [{ id: '%1', command: 'node' }, { id: '%2', command: 'zsh' }];
    persistentTopology([
      {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:2,activePaneId:'%1',paneList:panes}]},
      {session:{id:'$2',name:'server'},windows:[]},
    ]);
    await render({currentSessionName:'main',currentWindowId:'@1',currentPaneId:'%1',currentPanes:panes});
    await waitForSessions();
    getPanes.mockClear().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(panes);
    await act(async () => { fireEvent.click(container.querySelector('[data-window-id="@1"] .session-window-pane-trigger')); });
    await act(async () => { fireEvent.click(document.querySelector('.drawer-pane-menu-error button')); });
    expect(getPanes.mock.calls).toEqual([['@1', {fresh:true}], ['@1', {fresh:true}]]);
    expect(document.querySelector('.drawer-pane-menu-error')).toBeNull();
  });

  it('updates an open picker from canonical Agent to pending before passive cache synchronization', async () => {
    const initial = [{id:'%1',command:'node',agent:'codex'}, {id:'%2',command:'zsh',agent:null}];
    getSessionTopology.mockResolvedValueOnce([
      {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:2,activePaneId:'%1',paneList:initial}]},
      {session:{id:'$2',name:'server'},windows:[]},
    ]);
    const commits = [];
    function ObservedDrawer({onCommit, ...props}) {
      useLayoutEffect(() => { onCommit(); });
      return <Drawer {...props} />;
    }
    const props = {currentSessionName:'main',currentWindowId:'@1',currentPaneId:'%1',currentPanes:initial,
      onCommit:() => { const row = document.querySelector('.drawer-pane-menu .dd-option');
        if (row) commits.push(row.querySelector('.agent-mark')?.getAttribute('aria-label') ?? (row.querySelector('.terminal-mark') ? 'terminal' : 'empty')); }};
    await render(props, ObservedDrawer);
    await waitForSessions();
    await act(async () => { fireEvent.click(container.querySelector('[data-window-id="@1"] .session-window-pane-trigger')); });
    expect(document.querySelector('.drawer-pane-menu .agent-mark')?.getAttribute('aria-label')).toBe('codex');
    for (const hint of [{agentIdentityPending:true}, {agentIdentityPending:true,agent:'codex'}, {}]) {
      commits.length = 0;
      await render({...props,currentPanes:[{id:'%1',command:'node',...hint},initial[1]]}, ObservedDrawer);
      expect(commits[0]).toBe('empty');
      const label = document.querySelector('.drawer-pane-menu .dd-option-label');
      expect(label.children).toHaveLength(2); // seq + command, no identity or placeholder node
      expect(label.querySelector('svg, [role="img"], [aria-label]')).toBeNull();
      expect(document.querySelector('.drawer-pane-menu .dd-option').getAttribute('aria-selected')).toBe('true');
    }
  });

  it.each([true,false])('renders confirmed shell and unknown provider in the picker while preserving selection (current=%s)', async current => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = readFileSync('src/styles.css', 'utf8');
    document.head.appendChild(stylesheet);
    try {
      const panes = [{id:'%1',command:'zsh',agent:null}, {id:'%2',command:'custom',agent:'future-agent'}];
      persistentTopology([
        {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:2,activePaneId:'%1',paneList:panes}]},
        {session:{id:'$2',name:'server'},windows:[]},
      ]);
      const onSelectSession = vi.fn();
      await render({onSelectSession,currentSessionName:current?'main':'server',currentWindowId:current?'@1':'@other',
        currentPaneId:'%1',currentPanes:current?panes:[],paneInboxViews:{'%2':'needs'}});
      await waitForSessions();
      await act(async () => { fireEvent.click(container.querySelector('[data-window-id="@1"] .session-window-pane-trigger')); });
      const options = document.querySelectorAll('.drawer-pane-menu .dd-option');
      expect(options).toHaveLength(2);
      const shell = options[0].querySelector('.terminal-mark');
      const agent = options[1].querySelector('.agent-mark');
      expect(shell).not.toBeNull();
      expect(options[0].querySelector('.agent-mark')).toBeNull();
      expect(agent?.getAttribute('data-agent-icon')).toBe('generic');
      expect(agent?.getAttribute('aria-label')).toBe('future-agent');
      for (const mark of [shell,agent]) {
        expect(getComputedStyle(mark).width).toBe('20px');
        expect(getComputedStyle(mark).height).toBe('15px');
        expect(getComputedStyle(mark.querySelector('svg')).width).toBe('100%');
        expect(mark.querySelector('svg').getAttribute('preserveAspectRatio')).not.toBe('none');
      }
      expect(options[0].getAttribute('aria-selected')).toBe(String(current));
      expect(options[1].querySelector('.dd-pane-seq').textContent).toBe('②');
      expect(options[1].querySelector('.pane-menu-inbox-dot.needs')?.getAttribute('aria-label')).toBe('需要你');
      await act(async () => { fireEvent.click(options[0]); });
      expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({paneId:'%1',panes,panesAreEnriched:true}));
      expect(document.querySelector('.drawer-pane-menu')).toBeNull();
    } finally { stylesheet.remove(); }
  });

  it.each(['click','Enter'])('copies readonly current panes at the %s selection boundary', async action => {
    const panes = Object.freeze([{id:'%1',command:'zsh',agent:null}]);
    getSessionTopology.mockResolvedValueOnce([
      {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1'}]},
      {session:{id:'$2',name:'server'},windows:[]},
    ]);
    const onSelectSession = vi.fn();
    await render({onSelectSession,currentSessionName:'main',currentWindowId:'@1',currentPaneId:'%1',currentPanes:panes});
    await waitForSessions();
    const row = container.querySelector('[data-window-id="@1"]');
    await act(async () => {
      if (action === 'click') fireEvent.click(row);
      else fireEvent.keyDown(row,{key:'Enter'});
    });
    const selection = onSelectSession.mock.calls[0][0];
    expect(selection.paneId).toBeUndefined();
    expect(selection.panes).toEqual(panes);
    expect(selection.panes).not.toBe(panes);
    expect(Object.isFrozen(selection.panes)).toBe(false);
  });

  it('automatically fills visible unclicked Window and picker identity after publishing structure', async () => {
    let resolveIdentity;
    const pending = new Promise(resolve => {resolveIdentity = resolve;});
    const pane = {id:'%1',command:'zsh',active:true};
    getSessionTopology.mockResolvedValueOnce([
      {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1',paneList:[pane]}]},
      {session:{id:'$2',name:'server'},windows:[]},
    ]);
    getPanes.mockReturnValue(pending);
    const onSelectSession = vi.fn();
    await render({onSelectSession});
    await waitForSessions();
    expect(container.querySelector('[data-window-id="@1"]')).not.toBeNull();
    expect(container.querySelector('[data-window-id="@1"] .terminal-mark')).toBeNull();
    expect(getPanes).toHaveBeenCalledWith('@1');
    await act(async () => {resolveIdentity([{...pane,agent:null}]);});
    expect(container.querySelector('[data-window-id="@1"] .terminal-mark')).not.toBeNull();
    expect(onSelectSession).not.toHaveBeenCalled();
  });

  it('drops a background Drawer identity when closed and retries when reopened', async () => {
    let resolveIdentity;
    const pending = new Promise(resolve => {resolveIdentity = resolve;});
    const pane = {id:'%1',command:'zsh'};
    getSessionTopology.mockResolvedValue([
      {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1',paneList:[pane]}]},
      {session:{id:'$2',name:'server'},windows:[]},
    ]);
    getPanes.mockReturnValueOnce(pending).mockResolvedValue([{...pane,agent:null}]);
    await render({});await waitForSessions();
    expect(getPanes).toHaveBeenCalledWith('@1');
    await render({open:false});
    await act(async () => {resolveIdentity([{...pane,agent:'codex'}]);});
    expect(container.querySelector('[data-window-id="@1"] .agent-mark')).toBeNull();
    await render({open:true});await waitForSessions();
    await act(async()=>{});
    expect(container.querySelector('[data-window-id="@1"] .terminal-mark')).not.toBeNull();
  });

  it('bounds automatic identity reads to two visible windows at a time', async () => {
    localStorage.setItem('handmux.drawer.expanded-sessions',JSON.stringify({main:true,server:false}));
    const windows = Array.from({length:5},(_,i)=>({id:`@${i+1}`,name:`w${i+1}`,panes:1,activePaneId:`%${i+1}`,
      paneList:[{id:`%${i+1}`,command:'zsh'}]}));
    getSessionTopology.mockResolvedValueOnce([
      {session:{id:'$1',name:'main'},windows},
      {session:{id:'$2',name:'server'},windows:[{id:'@hidden',name:'hidden',panes:1,paneList:[{id:'%hidden',command:'zsh'}]}]},
    ]);
    const finish = new Map();let active=0,maxActive=0;
    getPanes.mockImplementation(id => {active++;maxActive=Math.max(maxActive,active);
      return new Promise(resolve => {finish.set(id, value => {active--;resolve(value);});});});
    await render({});await waitForSessions();
    expect(getPanes.mock.calls.map(args=>args[0])).toEqual(['@1','@2']);
    for (const window of windows) {
      await act(async () => {finish.get(window.id)([{...window.paneList[0],agent:null}]);});
    }
    expect(maxActive).toBe(2);
    expect(getPanes.mock.calls.map(args=>args[0])).toEqual(['@1','@2','@3','@4','@5']);
    expect(container.querySelectorAll('.session-window-row > .terminal-mark')).toHaveLength(5);
  });

  it('automatically retries unknown/failed identities and updates confirmed Agent/shell while open', async () => {
    vi.useFakeTimers();
    try {
      const pane={id:'%1',command:'zsh'};
      persistentTopology([
        {session:{id:'$1',name:'main'},windows:[{id:'@1',name:'main',panes:1,activePaneId:'%1',paneList:[pane]}]},
        {session:{id:'$2',name:'server'},windows:[]},
      ]);
      let finishAgent;const pendingAgent=new Promise(resolve=>{finishAgent=resolve});
      getPanes.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([pane])
        .mockResolvedValueOnce([{...pane,agent:null}]).mockReturnValueOnce(pendingAgent)
        .mockResolvedValue([{...pane,agent:null}]);
      await render({});await waitForSessions();
      expect(container.querySelector('.session-window-row > .terminal-mark')).toBeNull();
      await act(async () => {await vi.advanceTimersByTimeAsync(5_000);});
      expect(container.querySelector('.session-window-row > .terminal-mark')).toBeNull();
      await act(async () => {await vi.advanceTimersByTimeAsync(5_000);});
      expect(container.querySelector('.session-window-row > .terminal-mark')).not.toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5_000);});expect(getPanes).toHaveBeenCalledTimes(3);
      await act(async()=>{window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'));await vi.advanceTimersByTimeAsync(0);});expect(getPanes).toHaveBeenCalledTimes(4);
      expect(container.querySelector('.session-window-row > .terminal-mark')).not.toBeNull();
      await act(async()=>{finishAgent([{...pane,agent:'future-agent'}]);});
      expect(container.querySelector('.session-window-row > .agent-mark')?.getAttribute('aria-label')).toBe('future-agent');
      await act(async()=>{await vi.advanceTimersByTimeAsync(5_000);});expect(getPanes).toHaveBeenCalledTimes(4);
      await act(async()=>{window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'));await vi.advanceTimersByTimeAsync(0);});
      expect(container.querySelector('.session-window-row > .terminal-mark')).not.toBeNull();
    } finally {vi.useRealTimers();}
  });

  it('hides the single-pane count and opens a switcher for multi-pane Windows', async () => {
    const onSelectSession = vi.fn();
    persistentTopology([
      { session: { id: '$1', name: 'main' }, windows: [{ id: '@1', name: 'main', panes: 2, paneList: [
        { id: '%1', command: 'zsh', agent: null },
        { id: '%2', command: 'node', agent: 'codex' },
      ] }, shellWindow('@2','shell','%3')] },
      { session: { id: '$2', name: 'server' }, windows: [] },
    ]);
    await render({ onSelectSession, currentSessionName: 'main', currentWindowId: '@1', currentPaneId: '%2', currentPanes: [
      { id: '%1', command: 'zsh', agent: null },
      { id: '%2', command: 'node', agent: 'codex' },
    ] });
    await waitForSessions();
    const multi = container.querySelector('[data-window-id="@1"]');
    const single = container.querySelector('[data-window-id="@2"]');
    expect(multi.querySelector('.session-window-pane-value')?.textContent).toBe('②');
    expect(single.querySelector('.session-window-pane-value')).toBeNull();
    await act(async () => {
      multi.querySelector('.session-window-pane-trigger').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const options = document.querySelectorAll('.drawer-pane-menu .dd-option');
    expect(options).toHaveLength(2);
    expect(options[1].className).toContain('is-selected');
    expect(options[1].textContent).toContain('node');
    expect(options[1].querySelector('.agent-mark')?.getAttribute('aria-label')).toBe('codex');
    expect(multi.querySelector('.session-window-pane-value')?.textContent).toBe('②');
    await act(async () => {
      options[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({ paneId: '%1' }));
  });

  it('keeps the active pane as a hint when selecting a Window row', async () => {
    const onSelectSession = vi.fn();
    persistentTopology([
      { session: { id: '$1', name: 'main' }, windows: [{ id: '@1', name: 'main', panes: 2, activePaneId: '%1',paneList:[{id:'%1',command:'zsh',agent:null,active:true},{id:'%2',command:'sh',agent:null}] }] },
      { session: { id: '$2', name: 'server' }, windows: [] },
    ]);
    await render({ onSelectSession });
    await waitForSessions();
    await act(async () => {
      container.querySelector('[data-window-id="@1"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({
      window: expect.objectContaining({ id: '@1', activePaneId: '%1' }),
    }));
    expect(onSelectSession.mock.calls[0][0].paneId).toBeUndefined();
  });

  it('clicking a name toggles its Window list', async () => {
    await render();
    await waitForSessions();
    const server = [...container.querySelectorAll('.session-section-title')].find((n) => n.textContent === 'server');
    const before = container.querySelectorAll('.session-section-body.is-open').length;
    await act(async () => { server.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(container.querySelectorAll('.session-section-body.is-open')).toHaveLength(before - 1);
  });

  it('keeps the newer mobile Rex hierarchy when an earlier drawer refresh resolves late', async () => {
    const id = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const session = { id: `rex:s:fixture:${id}`, name: `rex:session:${id}`, backend: 'rex', displayName: 'Work' };
    const windows = [shellWindow('rex:w:first', 'shell')];
    getSessions.mockResolvedValue([session]);
    persistentTopology([{ session, windows }]);
    const props = { bound: [session.name], currentSessionName: session.name, currentSessionId: session.id,
      currentWindowId: windows[0].id, currentWindows: windows };
    await render(props);
    let finish;
    getSessionTopology.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render({ ...props, windowOrderVersion: 1 });
    const updated = [...windows, shellWindow('rex:w:second', 'logs')];
    await render({ ...props, windowOrderVersion: 1, currentWindows: updated });
    expect(container.querySelectorAll('.session-window-row')).toHaveLength(2);
    await act(async () => finish([{ session, windows }]));
    expect(container.querySelectorAll('.session-window-row')).toHaveLength(2);
  });

  it('uses the displayed sibling order to distinguish same-name desktop windows', async () => {
    persistentTopology([{ session: {id:'$1', name:'main'}, windows: [shellWindow('@1','shell'), shellWindow('@2','shell')] }]);
    await render({desktopNavigation:true, bound:['main'], currentSessionId:'$1',currentSessionName:'main',currentWindowId:'@1'});
    await vi.waitFor(() => expect(container.querySelectorAll('[data-window-id]')).toHaveLength(2));
    expect(container.querySelector('[data-window-id="@1"] .session-window-label').textContent).toBe('shell · 1');
    expect(container.querySelector('[data-window-id="@2"] .session-window-label').textContent).toBe('shell · 2');
  });

  it('mirrors verified desktop windows without reloading or leaking stale pane targets', async () => {
    persistentTopology([
      { session: {id:'$1', name:'main'}, windows: [shellWindow('@1','old'), shellWindow('@2','deleted')] },
      { session: {id:'$2', name:'server'}, windows: [shellWindow('@4','separate')] },
    ]);
    const onSelectSession = vi.fn();
    const props = {desktopMode:'pinned', currentSessionId:'$1', currentSessionName:'main', currentWindowId:'@1', onSelectSession};
    await render(props);
    await waitForSessions();
    const currentWindows = [shellWindow('@3','added'), shellWindow('@1','renamed')];
    getSessionTopology.mockClear();
    getPanes.mockClear();
    await render({...props,currentWindows});
    const labels = () => [...container.querySelectorAll('.session-window-label')].map(node => node.textContent);
    expect(labels()).toEqual(['added','renamed','separate']);
    expect(getSessionTopology).not.toHaveBeenCalled();
    expect(getPanes).not.toHaveBeenCalled();
    await render({...props,currentWindows:[shellWindow('@1','renamed'), shellWindow('@3','split replaced','%99')]});
    await act(async () => container.querySelector('[data-window-id="@3"]').click());
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({
      window: expect.objectContaining({id:'@3', name:'split replaced'}),
      windows: [expect.objectContaining({id:'@1'}), expect.objectContaining({id:'@3'})],
      panes:[expect.objectContaining({id:'%99'})],
    }));
    // Non-current rows resume normal background pane confirmation on switching away.
    getPanes.mockImplementation(async id => shellWindow(id,'',id === '@3' ? '%99' : undefined).paneList);
    await render({...props,currentSessionId:'$3',currentWindows:[shellWindow('@8','wrong session')]});
    expect(labels()).toEqual(['renamed','split replaced','separate']);
  });

  it('keeps desktop navigation nonmodal and leaves horizontal gestures to the workspace', async () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const workspace = document.createElement('textarea');
    document.body.appendChild(workspace);
    try {
      workspace.focus();
      await render({ desktopMode: 'pinned', onOpen, onClose });
      await waitForSessions();
      const nav = container.querySelector('#session-drawer');
      expect(nav.getAttribute('role')).toBe('navigation');
      expect(document.activeElement).toBe(workspace);
      expect(container.querySelector('.drawer-backdrop')).toBeNull();
      await act(async () => {
        dispatchTouch(nav, 'touchstart', 300, 180);
        dispatchTouch(window, 'touchmove', 120, 182);
        dispatchTouch(window, 'touchend');
      });
      expect(onClose).not.toHaveBeenCalled();
      await render({ desktopMode: 'closed', open: false, onOpen, onClose });
      expect(nav.hasAttribute('inert')).toBe(true);
      await act(async () => {
        dispatchTouch(window, 'touchstart', 12, 180);
        dispatchTouch(window, 'touchmove', 150, 182);
        dispatchTouch(window, 'touchend');
      });
      expect(onOpen).not.toHaveBeenCalled();
      await render({ onOpen, onClose });
      expect(nav.hasAttribute('inert')).toBe(false);
      expect(container.querySelector('.drawer-backdrop.open')).toBeTruthy();
    } finally { workspace.remove(); }
  });

  it('rechecks hover dismissal when keyboard focus leaves the navigation', async () => {
    const onDesktopPointerLeave = vi.fn();
    await render({ desktopMode: 'peek', onDesktopPointerLeave });
    await waitForSessions();
    const [first, second] = container.querySelectorAll('#session-drawer button');
    first.focus();
    second.focus();
    expect(onDesktopPointerLeave).not.toHaveBeenCalled();
    second.blur();
    expect(onDesktopPointerLeave).toHaveBeenCalledTimes(1);
  });

  it('keeps a desktop peek available until its management sheet is dismissed', async () => {
    const onDesktopPointerEnter = vi.fn();
    const onDesktopPointerLeave = vi.fn();
    await render({ desktopMode: 'peek', onDesktopPointerEnter, onDesktopPointerLeave });
    await waitForSessions();
    const nav = container.querySelector('#session-drawer');
    fireEvent.pointerOver(nav);
    expect(onDesktopPointerEnter).toHaveBeenCalledTimes(1);
    await act(async () => nav.querySelector('.session-section-menu').click());
    fireEvent.pointerOut(nav);
    expect(onDesktopPointerLeave).not.toHaveBeenCalled();
    expect(document.querySelector('.settings-subtitle')?.textContent).toBe('main · $1');
    await act(async () => document.querySelector('.sheet-cancel').click());
    expect(onDesktopPointerLeave).toHaveBeenCalledTimes(1);
  });

  it('opens from an edge right swipe and closes from an in-drawer left swipe', async () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    await render({ open: false, onOpen, onClose });
    await act(async () => {
      dispatchTouch(window, 'touchstart', 12, 180);
      dispatchTouch(window, 'touchmove', 150, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).toHaveBeenCalledTimes(1);

    await render({ open: true, onOpen, onClose });
    const drawer = container.querySelector('.drawer-backdrop');
    await act(async () => {
      dispatchTouch(drawer, 'touchstart', 300, 180);
      dispatchTouch(window, 'touchmove', 120, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens from the center of the page when no horizontal scroller can consume the swipe', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    await act(async () => {
      dispatchTouch(window, 'touchstart', 180, 180);
      dispatchTouch(window, 'touchmove', 300, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each(['touchend', 'touchcancel'].flatMap(endEvent => [false, true].map(preclaimMove => (
    { endEvent, preclaimMove }
  ))))('keeps a reversing drawer drag terminal-free through $endEvent (preclaim move: $preclaimMove)', async ({ endEvent, preclaimMove }) => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen }, PageLockedDrawer);
    const { host, screen, controller, selectionStart, onTap, downstreamMove } = createTouchTerminal();
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const fling = vi.spyOn(window, 'requestAnimationFrame');
      await act(async () => {
        dispatchTouch(screen, 'touchstart', 100, 180, 0);
        if (preclaimMove) dispatchTouch(screen, 'touchmove', 108, 180, 10);
        dispatchTouch(screen, 'touchmove', 220, 180, 20);
        dispatchTouch(screen, 'touchmove', 60, 180, 30);
        vi.advanceTimersByTime(600);
      });
      expect(host.scrollLeft).toBe(0);
      expect(downstreamMove).not.toHaveBeenCalled();
      expect(selectionStart).not.toHaveBeenCalled();
      await act(async () => { dispatchTouch(screen, endEvent, 60, 180, 40); });
      expect(onOpen).not.toHaveBeenCalled();
      expect(onTap).not.toHaveBeenCalled();
      expect(fling).not.toHaveBeenCalled();
      // A fresh leftward gesture is terminal-owned, not a continuation of the drawer drag.
      await act(async () => {
        dispatchTouch(screen, 'touchstart', 100, 180, 100);
        dispatchTouch(screen, 'touchmove', 60, 180, 110);
        dispatchTouch(screen, 'touchend', 60, 180, 120);
      });
      expect(host.scrollLeft).toBe(40);
      expect(selectionStart).not.toHaveBeenCalled();
    } finally { controller.dispose(); host.remove(); vi.useRealTimers(); }
  });

  it('returns normal terminal pans to zero on repeated roundtrips with page-scroll cancellation', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen }, PageLockedDrawer);
    const { host, screen, controller } = createTouchTerminal();
    const returnedOffsets = [];
    const outwardOffsets = [];
    const halfwayOffsets = [];
    try {
      // Six 40px excursions exceed this fixture's 200px viewport if return movement is lost.
      for (let cycle = 0; cycle < 6; cycle++) {
        await act(async () => {
          dispatchTouch(screen, 'touchstart', 100, 180, 100);
          dispatchTouch(screen, 'touchmove', 60, 180, 110);
          dispatchTouch(screen, 'touchend', 60, 180, 180);
        });
        outwardOffsets.push(host.scrollLeft);
        // Tiny downward noise is cancelled by the production page guard, not owned by Drawer.
        await act(async () => {
          dispatchTouch(screen, 'touchstart', 100, 180, 200);
          dispatchTouch(screen, 'touchmove', 100, 182, 210);
          dispatchTouch(screen, 'touchmove', 120, 182, 220);
          halfwayOffsets.push(host.scrollLeft);
          dispatchTouch(screen, 'touchmove', 140, 182, 230);
          dispatchTouch(screen, 'touchend', 140, 182, 300);
        });
        returnedOffsets.push(host.scrollLeft);
      }
      expect(returnedOffsets).toEqual([0, 0, 0, 0, 0, 0]);
      expect(outwardOffsets).toEqual([40, 40, 40, 40, 40, 40]);
      expect(halfwayOffsets).toEqual([20, 20, 20, 20, 20, 20]);
      expect(onOpen).not.toHaveBeenCalled();
    } finally { controller.dispose(); host.remove(); }
  });

  it('returns a fractional terminal offset to zero before a fresh gesture may open Drawer', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen }, PageLockedDrawer);
    const { host, screen, controller } = createTouchTerminal();
    host.scrollLeft = 0.5;
    try {
      await act(async () => {
        dispatchTouch(screen, 'touchstart', 100, 180, 100);
        dispatchTouch(screen, 'touchmove', 120, 180, 120);
        dispatchTouch(screen, 'touchend', 120, 180, 190);
      });
      expect(host.scrollLeft).toBe(0);
      expect(onOpen).not.toHaveBeenCalled();
      await act(async () => {
        dispatchTouch(screen, 'touchstart', 100, 180, 200);
        dispatchTouch(screen, 'touchmove', 220, 180, 220);
        dispatchTouch(screen, 'touchend', 220, 180, 300);
      });
      expect(host.scrollLeft).toBe(0);
      expect(onOpen).toHaveBeenCalledOnce();
    } finally { controller.dispose(); host.remove(); }
  });

  it('does not claim horizontal swipes from the BottomDock chat page', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const dock = document.createElement('div');
    dock.className = 'bottom-dock';
    dock.dataset.dockMode = 'agent';
    document.body.appendChild(dock);
    await act(async () => {
      dispatchTouch(dock, 'touchstart', 180, 180);
      dispatchTouch(window, 'touchmove', 300, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    dock.remove();
  });

  it.each([0, 40])('leaves conversation quick replies in charge of right swipes at scrollLeft=%s', async (scrollLeft) => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const composer = document.createElement('div');
    composer.className = 'agent-conversation-composer';
    composer.innerHTML = '<div class="cc-quick quick-bar"><div class="quick-scroll"><button class="quick-cmd"><span>ok</span></button></div></div>';
    const scroller = composer.querySelector('.quick-scroll');
    scroller.style.overflowX = 'auto';
    Object.defineProperties(scroller, {
      clientWidth: { value: 100 }, scrollWidth: { value: 300 }, scrollLeft: { value: scrollLeft, writable: true },
    });
    document.body.appendChild(composer);
    try {
      await act(async () => {
        dispatchTouch(composer.querySelector('span'), 'touchstart', 180, 180);
        dispatchTouch(window, 'touchmove', 300, 182);
        dispatchTouch(window, 'touchend');
      });
      expect(onOpen).not.toHaveBeenCalled();
    } finally { composer.remove(); }
  });

  it('does not open while dragging an active chat copy selection', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const copySurface = document.createElement('div');
    copySurface.className = 'chat-view chat-copy-active';
    document.body.appendChild(copySurface);
    await act(async () => {
      dispatchTouch(copySurface, 'touchstart', 40, 180);
      dispatchTouch(window, 'touchmove', 220, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    copySurface.remove();
  });

  it('does not open while dragging an active terminal copy selection', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const terminalSurface = document.createElement('div');
    terminalSurface.className = 'terminal-wrap terminal-copy-active';
    document.body.appendChild(terminalSurface);
    await act(async () => {
      dispatchTouch(terminalSurface, 'touchstart', 40, 180);
      dispatchTouch(window, 'touchmove', 220, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    terminalSurface.remove();
  });

  it('cancels a pending drawer swipe when text selection starts', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const text = document.createTextNode('select me');
    document.body.appendChild(text);
    await act(async () => {
      dispatchTouch(text.parentElement || document.body, 'touchstart', 40, 180);
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(text);
      selection?.removeAllRanges();
      selection?.addRange(range);
      dispatchTouch(window, 'touchmove', 220, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    window.getSelection()?.removeAllRanges();
    text.remove();
  });

  it('cancels a pending drawer swipe when chat copy mode activates after touchstart', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const copySurface = document.createElement('div');
    copySurface.className = 'chat-view';
    document.body.appendChild(copySurface);
    await act(async () => {
      dispatchTouch(copySurface, 'touchstart', 40, 180);
      copySurface.classList.add('chat-copy-active');
      dispatchTouch(window, 'touchmove', 220, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    copySurface.remove();
  });

  it('does not open while swiping a horizontal window tab strip', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const tabs = document.createElement('div');
    tabs.className = 'windowbar-scroll';
    document.body.appendChild(tabs);
    await act(async () => {
      dispatchTouch(tabs, 'touchstart', 40, 180);
      dispatchTouch(window, 'touchmove', 220, 182);
      dispatchTouch(window, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    tabs.remove();
  });

  it('leaves a horizontally scrolled control in charge until it reaches its left edge', async () => {
    const onOpen = vi.fn();
    await render({ open: false, onOpen });
    const scroller = document.createElement('div');
    scroller.style.overflowX = 'auto';
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, value: 100 },
      scrollWidth: { configurable: true, value: 300 },
      scrollLeft: { configurable: true, writable: true, value: 40 },
    });
    document.body.appendChild(scroller);
    await act(async () => {
      dispatchTouch(scroller, 'touchstart', 180, 180);
      dispatchTouch(scroller, 'touchmove', 300, 182);
      dispatchTouch(scroller, 'touchend');
    });
    expect(onOpen).not.toHaveBeenCalled();
    scroller.scrollLeft = 0;
    await act(async () => {
      dispatchTouch(scroller, 'touchstart', 180, 180);
      dispatchTouch(scroller, 'touchmove', 300, 182);
      dispatchTouch(scroller, 'touchend');
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    scroller.remove();
  });

  it('does not turn a vertical drawer scroll into a close gesture', async () => {
    const onClose = vi.fn();
    await render({ open: true, onClose });
    const drawer = container.querySelector('.drawer');
    await act(async () => {
      dispatchTouch(drawer, 'touchstart', 180, 180);
      dispatchTouch(window, 'touchmove', 184, 260);
      dispatchTouch(window, 'touchend');
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens Session actions from the overflow menu and unbinds without selecting', async () => {
    const onUnbind = vi.fn();
    const onSelectSession = vi.fn();
    await render({ onUnbind, onSelectSession });
    await waitForSessions();
    const row = [...container.querySelectorAll('.session-section')].find((r) => r.textContent.includes('main'));
    await act(async () => {
      row.querySelector('.session-section-menu').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const unbind = [...container.querySelectorAll('.sheet-action')].find((button) => button.textContent.includes('从本机移除'));
    await act(async () => { unbind.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onUnbind).toHaveBeenCalledWith('main');
    expect(onSelectSession).not.toHaveBeenCalled();
  });

  it('the bind button opens the bind flow', async () => {
    const onBind = vi.fn();
    await render({ onBind });
    await act(async () => {
      container.querySelector('.drawer-add-session').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onBind).toHaveBeenCalled();
  });

  it('opens Settings from the top-right drawer button', async () => {
    const onOpenSettings = vi.fn();
    await render({ onOpenSettings });
    await act(async () => {
      container.querySelector('.drawer-settings').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  describe('外部 Agent (orphans)', () => {
    const orphans = [
      { pid: 100, cwd: '/u/idle', cwdLabel: 'idle', sessionId: 's-idle', state: 'idle', snippet: 'resume me' },
      { pid: 200, cwd: '/u/busy', cwdLabel: 'busy', sessionId: 's-busy', state: 'busy', snippet: 'running' },
      { pid: 300, cwd: '/u/nohist', cwdLabel: 'nohist', sessionId: null, state: 'idle', snippet: '' },
    ];

    it('no section when there are no orphans', async () => {
      await render({ orphans: [] });
      expect(container.querySelector('.drawer-orphans')).toBeNull();
    });

    it('shows a collapsed count; expands to takeover rows', async () => {
      await render({ orphans });
      const head = container.querySelector('.drawer-orphans-head');
      expect(head.textContent).toContain('3');
      expect(container.querySelector('.drawer-orphan-btn')).toBeNull(); // collapsed
      await act(async () => { head.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect([...container.querySelectorAll('.drawer-orphan-btn')]).toHaveLength(3);
    });

    it('does not apply the same busy history hint to two processes in the same directory', async () => {
      await render({ orphans: [orphans[1], { ...orphans[1], pid: 201 }] });
      await act(async () => container.querySelector('.drawer-orphans-head').click());
      expect([...container.querySelectorAll('.drawer-orphan-btn')].every(button => !button.disabled)).toBe(true);
      expect(container.querySelector('.drawer-orphan-msg')).toBeNull();
      expect(container.textContent).toContain('PID 201');
    });

    it('opens an exact preview even for missing or busy directory hints and only disables missing cwd', async () => {
      const onTakeoverRequest = vi.fn();
      await render({ orphans: [...orphans, {pid: 400, cwd: ''}], onTakeoverRequest });
      await act(async () => { container.querySelector('.drawer-orphans-head').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      const btns = [...container.querySelectorAll('.drawer-orphan-btn')];
      expect(btns[0].disabled).toBe(false); // idle + session
      expect(btns[1].disabled).toBe(false);
      expect(btns[2].disabled).toBe(false);
      expect(btns[3].disabled).toBe(true);
      expect(container.querySelector('.drawer-orphan-msg')).toBeNull();
      expect(container.textContent).not.toContain('PID 100');
      expect(btns[3].getAttribute('title')).toBe('没有可继续的对话');
      await act(async () => { btns[0].dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(onTakeoverRequest).toHaveBeenCalledWith(orphans[0]);
    });
  });
});

const project = {id:'p1',name:'demo',rootPath:'/repo/demo',version:1};
describe('Unified navigation', () => {
  it.each([undefined, 'pinned'])('shows both groups without a switch, keeps selection and callbacks separate (%s)', async desktopMode => {
    listProjects.mockResolvedValue([project]);
    persistentTopology([{session:{id:'$1',name:'main'},windows:[shellWindow('@1','shell')]}]);
    const onSelectProject = vi.fn(), onSelectSession = vi.fn();
    const props = {desktopMode,bound:['main'],currentSessionName:'main',currentWindowId:'@1',
      currentProjectId:'p1',onSelectProject,onSelectSession};
    await render(props);
    expect(container.querySelector('.project-root-switch')).toBeNull();
    const headings = () => [...container.querySelectorAll('.drawer-section-heading')].map(node=>node.textContent);
    expect(headings()).toEqual(['项目1','终端会话1']);
    const home = container.querySelector('[data-project-id] .session-section-new');
    const row = container.querySelector('[data-window-id="@1"]');
    expect(home.getAttribute('aria-current')).toBeNull();
    expect(row.getAttribute('aria-current')).toBe('page');
    expect(container.querySelectorAll('[aria-current=page]')).toHaveLength(1);
    await act(async()=>home.click());
    expect(onSelectProject).toHaveBeenCalledWith(project);
    await render({...props,rootView:'project'});
    expect(row.getAttribute('aria-current')).toBeNull();
    expect(home.getAttribute('aria-current')).toBe('page');
    expect(container.querySelectorAll('[aria-current=page]')).toHaveLength(1);
    expect(getSessionTopology).toHaveBeenCalledTimes(1);
    expect(listProjects).toHaveBeenCalledTimes(1);
    await act(async()=>row.click());
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({window:expect.objectContaining({id:'@1'})}));
    await render({...props,bound:[]});
    expect(headings()).toEqual(['项目1']);
    expect(container.querySelector('.drawer-empty')).toBeNull();
    expect(container.querySelectorAll('.drawer-bind')).toHaveLength(2);
  });

  it('counts visible bindings and collapses each group without changing its child preferences', async () => {
    listProjects.mockResolvedValue([project]);
    localStorage.setItem('handmux.drawer.expanded-projects', JSON.stringify({p1:false}));
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({main:false}));
    persistentTopology([{session:{id:'$2',name:'server'},windows:[shellWindow('@2','shell')]}]);
    await render({});
    const [projects, sessions] = container.querySelectorAll('.drawer-section-heading button');
    expect(projects.textContent).toBe('项目1');
    expect(sessions.textContent).toBe('终端会话2');
    await act(async () => projects.click());
    expect(projects.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-project-id]')).toBeNull();
    expect(container.querySelector('[data-session-name]')).not.toBeNull();
    await act(async () => sessions.click());
    expect(container.querySelector('[role=tree]')).toBeNull();
    await act(async () => projects.click());
    expect(container.querySelector('[data-project-id] .session-section-title').getAttribute('aria-expanded')).toBe('false');
    expect(sessions.getAttribute('aria-expanded')).toBe('false');
    await act(async () => sessions.click());
    expect(container.querySelector('[data-session-name=main] .session-section-title').getAttribute('aria-expanded')).toBe('false');
    expect(listProjectAgents).not.toHaveBeenCalled();
  });

  it('loads counts without child requests when both groups were previously collapsed', async () => {
    listProjects.mockResolvedValue([project]);
    localStorage.setItem('handmux.drawer.group.projects', 'collapsed');
    localStorage.setItem('handmux.drawer.group.sessions', 'collapsed');
    await render({bound:['main']});
    expect(container.querySelectorAll('.drawer-section-heading [aria-expanded=false]')).toHaveLength(2);
    expect(container.querySelector('[role=tree]')).toBeNull();
    expect(listProjectAgents).not.toHaveBeenCalled();
    expect(getSessionTopology).not.toHaveBeenCalled();
    await render({bound:['main'], boundRevealRevision:1});
    expect(container.querySelector('[data-session-name=main]')).not.toBeNull();
    expect(container.querySelector('[data-project-id]')).toBeNull();
  });

  it('keeps desktop add actions on empty and collapsed headings without toggling them', async () => {
    localStorage.removeItem('handmux.drawer.bound-projects');
    const onBind = vi.fn();
    await render({desktopNavigation:true, bound:[], onBind});
    expect(container.querySelector('.drawer-bind-footer,.drawer-empty')).toBeNull();
    expect(container.querySelectorAll('.drawer-section-heading button:disabled')).toHaveLength(2);
    expect(container.querySelectorAll('.drawer-section-heading .drawer-group-add')).toHaveLength(2);
    expect(listProjects).not.toHaveBeenCalled();
    expect(getSessions).not.toHaveBeenCalled();
    await render({desktopNavigation:true, bound:['main'], onBind});
    const add = container.querySelector('.drawer-add-session');
    const toggle = add.previousElementSibling;
    await act(async()=>toggle.click());
    await act(async()=>add.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(onBind).toHaveBeenCalledOnce();
    await act(async()=>container.querySelector('.drawer-add-project').click());
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it('hides empty groups without reading their catalogs until needed', async () => {
    localStorage.removeItem('handmux.drawer.bound-projects');
    await render({bound:[]});
    expect(container.querySelector('.drawer-empty').textContent).toBe('还没有项目或会话');
    expect(container.querySelectorAll('.drawer-section-heading,[role=tree]')).toHaveLength(0);
    expect(getSessions).not.toHaveBeenCalled();
    expect(listProjects).not.toHaveBeenCalled();
    await render({bound:['main']});
    expect(container.querySelector('.drawer-section-heading').textContent).toBe('终端会话1');
    expect(container.querySelectorAll('[role=tree]')).toHaveLength(1);
    await act(async()=>container.querySelector('.drawer-add-project').click());
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it('keeps the other group usable while one fails, and preserves focus across width changes', async () => {
    listProjects.mockRejectedValueOnce(new Error('Project offline')).mockResolvedValue([project]);
    persistentTopology([{session:{id:'$1',name:'main'},windows:[shellWindow('@1','shell')]}]);
    const props = {bound:['main'],currentSessionName:'main',currentWindowId:'@1'};
    await render(props);
    const row = container.querySelector('[data-window-id="@1"]');
    row.focus();
    await render({...props,desktopMode:'pinned'});
    expect(document.activeElement).toBe(row);
    expect(container.querySelector('.workspace-load-error').textContent).toContain('Project offline');
    await act(async()=>container.querySelector('.workspace-load-error button').click());
    expect(document.activeElement).toBe(row);
    expect(container.querySelectorAll('.drawer-section-heading')).toHaveLength(2);
    expect(getSessionTopology).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'pinned'])('keeps a single window below its collapsible session (desktopMode=%s)', async (desktopMode) => {
    const onSelectSession = vi.fn(), onManageWindow = vi.fn(), onNewWindow = vi.fn();
    const single = shellWindow('@1','shell');
    persistentTopology([{session:{id:'$1',name:'main'},windows:[single]}]);
    await render({desktopMode,bound:['main'],rootView:'project',onSelectSession,onNewWindow,onManageWindow});
    const header = container.querySelector('.session-section-header');
    expect(header.querySelector('.session-section-title').textContent).toBe('main');
    const row = container.querySelector('[data-window-id="@1"]');
    expect(row.querySelector('.session-window-label').textContent).toBe('shell');
    await act(async()=>header.click());
    expect(row.tabIndex).toBe(-1);
    await act(async()=>header.click());
    expect(row.tabIndex).toBe(0);
    await act(async()=>header.querySelector('.session-section-new').click());
    expect(onNewWindow).toHaveBeenCalledWith('main');
    await act(async()=>row.querySelector('.session-window-menu').click());
    expect(onManageWindow).toHaveBeenCalledWith('main',single,{id:'$1',name:'main'},[single]);
    expect(onSelectSession).not.toHaveBeenCalled();
    await act(async()=>row.click());
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({window:single}));
  });
});

describe('Drawer projects', () => {
 it('shares section rows and persists whole-row expansion after reload', async () => {
  listProjects.mockResolvedValue([project]); await render({rootView:'project'});
  const header=container.querySelector('.session-section-header'); expect(header).not.toBeNull();
  expect(container.querySelector('.project-drawer')).toBeNull();
  expect(header.querySelector('.session-section-icon').innerHTML).toBe(renderToStaticMarkup(<FolderIcon />));
  await act(async()=>header.click()); expect(header.getAttribute('aria-expanded')).toBe('false');
  await act(async()=>root.unmount()); root=createRoot(container); await render({rootView:'project'});
  expect(container.querySelector('.session-section-header').getAttribute('aria-expanded')).toBe('false');
  expect(header.querySelector('.session-section-new')).toBeNull();
 });
 it('opens a three-field form and directory choice alone never creates',async()=>{
  await render({rootView:'project'});await act(async()=>container.querySelector('.drawer-add-project').click());
  await act(async()=>container.querySelector('.bind-session-create').click());
  expect(container.querySelector('#project-name')).not.toBeNull();expect(container.querySelector('#project-description')).not.toBeNull();
  await act(async()=>container.querySelector('[aria-label="目录"]').click());
  await act(async()=>[...container.querySelectorAll('button')].find(b=>b.textContent==='Pick demo').click());
  expect(createProject).not.toHaveBeenCalled();expect(container.querySelector('#project-name').value).toBe('demo');
  fireEvent.change(container.querySelector('#project-name'),{target:{value:'Custom project'}});
  fireEvent.change(container.querySelector('#project-description'),{target:{value:'Real description'}});
  createProject.mockResolvedValue(project);
  await act(async()=>container.querySelector('.bind-confirm').click());
  expect(createProject).toHaveBeenCalledWith('Custom project','/repo/demo/',{reuseExisting:true,description:'Real description'});
 });
 it('shows the existing skeleton then a retryable error',async()=>{
  let reject; listProjects.mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;}));
  await render({rootView:'project'}); expect(container.querySelector('.session-sections-skeleton')).not.toBeNull();
  await act(async()=>reject(new Error('Store locked'))); expect(container.textContent).toContain('Store locked');
  listProjects.mockResolvedValue([project]); await act(async()=>container.querySelector('.workspace-load-error button').click());
  expect(container.querySelector('.session-section-label').textContent).toBe('demo');
 });
 it('preserves both existing and newly created projects when the initial list arrives late', async()=>{
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(['p1','old']));
  let resolve; listProjects.mockImplementationOnce(()=>new Promise(r=>{resolve=r;})); createProject.mockResolvedValue(project);
  await render({rootView:'project'}); await act(async()=>container.querySelector('.drawer-add-project').click());
  await pickAndSubmit();
  await act(async()=>resolve([{...project,id:'old',name:'Existing'}]));
  expect(projectNames()).toEqual(['demo','Existing']);
  expect(container.querySelector('.session-window-list .drawer-empty')).toBeNull();
  const empty = container.querySelector('.session-window-list .session-window-row');
  expect(empty).not.toBeNull(); expect(empty.getAttribute('role')).toBeNull(); expect(empty.hasAttribute('tabindex')).toBe(false);
 });
 it.each(['resolve', 'reject'])('keeps a created project when an older list %ss afterwards', async(outcome)=>{
  let resolve, reject; listProjects.mockImplementationOnce(()=>new Promise((r,j)=>{resolve=r; reject=j;})); createProject.mockResolvedValue(project);
  await render({rootView:'project'}); await act(async()=>container.querySelector('.drawer-add-project').click());
  await pickAndSubmit();
  await act(async()=>outcome === 'resolve' ? resolve([]) : reject(new Error('Old list error'))); expect(container.querySelector('.session-section-label')?.textContent).toBe('demo');
 });
 it('creates with basename, retries failures, and selects returned duplicate without extra rows',async()=>{
  createProject.mockRejectedValueOnce(new Error('Disk full')).mockResolvedValue(project);
  await render({rootView:'project'}); await act(async()=>container.querySelector('.drawer-add-project').click());
  const pick=()=>pickAndSubmit();
  await pick(); expect(container.querySelector('[role="dialog"]').textContent).toContain('Disk full');
  await pick(); expect(createProject).toHaveBeenLastCalledWith('demo','/repo/demo/',{reuseExisting:true,description:''});
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await act(async()=>container.querySelector('.drawer-add-project').click()); await pick();
  expect(projectNames()).toEqual(['demo']);
  listProjects.mockRejectedValueOnce(new Error('Refresh failed'));
  await render({rootView:'project',open:false}); await render({rootView:'project'});
  expect(container.textContent).toContain('Refresh failed');
  expect(container.querySelector('.session-section-label').textContent).toBe('demo');
 });
});

async function pickAndSubmit() {
  const newProject = container.querySelector('.bind-session-create');
  if (newProject) await act(async()=>newProject.click());
  const choose = container.querySelector('[aria-label="目录"]');
  if (choose) await act(async()=>choose.click());
  const pick = [...container.querySelectorAll('button')].find(b=>b.textContent==='Pick demo');
  if (pick) await act(async()=>pick.click());
  await act(async()=>container.querySelector('.bind-confirm').click());
}

const secondProject={...project,id:'p2',name:'Other',rootPath:'/repo/other'};
const projectNames=()=>[...container.querySelectorAll('[data-project-id] .session-section-label')].map(row=>row.textContent);
async function projectMenu(id='p1') { await act(async()=>container.querySelector(`[data-project-id="${id}"] .session-section-menu`).click()); }
const actionButton=(text)=>[...container.querySelectorAll('.sheet-action')].find(button=>button.textContent===text);
async function clickAction(text) { await act(async()=>actionButton(text).click()); }
async function renameTo(name) {
 await clickAction('重命名');fireEvent.change(container.querySelector('.bind-input'),{target:{value:name}});
 await act(async()=>container.querySelector('.bind-confirm').click());
}
describe('project row menu',()=>{
 it('notifies the pending-navigation owner on local project unbind without selecting or stopping the open role',async()=>{
  const onUnbindProject=vi.fn(),onSelectProjectAgent=vi.fn();listProjects.mockResolvedValue([project,secondProject]);
  await render({rootView:'project',onUnbindProject,onSelectProjectAgent,currentProjectId:'p1'});
  await projectMenu();await clickAction('从本机移除');
  expect(onUnbindProject).toHaveBeenCalledTimes(1);expect(onUnbindProject).toHaveBeenCalledWith('p1');expect(onSelectProjectAgent).not.toHaveBeenCalled();
  expect(archiveProject).not.toHaveBeenCalled();expect(projectNames()).toEqual(['Other']);
 });

 it('uses the same overflow button without expanding and persists paired ordering across reload',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  const header=container.querySelector('[data-project-id="p1"] .session-section-header');const expanded=header.getAttribute('aria-expanded');
  await projectMenu();expect(header.getAttribute('aria-expanded')).toBe(expanded);
  expect(container.querySelector('.sheet-row')).not.toBeNull();expect(actionButton('前移').disabled).toBe(true);
  await clickAction('后移');expect(projectNames()).toEqual(['Other','demo']);
  await act(async()=>container.querySelector('.sheet-cancel').click());
  await act(async()=>root.unmount());root=createRoot(container);listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  expect(projectNames()).toEqual(['Other','demo']);await projectMenu();expect(actionButton('后移').disabled).toBe(true);
 });
 it('falls back safely for corrupt or unavailable local order and omits a move pair for one project',async()=>{
  localStorage.setItem('handmux.drawer.bound-projects','{broken');
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Storage unavailable');});
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});expect(projectNames()).toEqual([]);
  await act(async()=>container.querySelector('.drawer-add-project').click());await act(async()=>container.querySelector('.bind-session-list .bind-session-row').click());
  expect(projectNames()).toEqual(['demo']);await projectMenu();expect(container.querySelector('.sheet-row')).toBeNull();await act(async()=>container.querySelector('.sheet-cancel').click());
  await act(async()=>container.querySelector('.drawer-add-project').click());await act(async()=>container.querySelector('.bind-session-list .bind-session-row').click());
  await projectMenu();await clickAction('后移');expect(projectNames()).toEqual(['Other','demo']);
 });
 it('renames Chinese names and preserves ordering when stale GET finishes',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  let resolve;listProjects.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  await render({rootView:'project',open:false});await render({rootView:'project'});
  renameProject.mockResolvedValue({...project,name:'研发 项目',version:2});await projectMenu();await renameTo('研发 项目');
  expect(renameProject).toHaveBeenCalledWith('p1','研发 项目',1);
  await act(async()=>resolve([project,secondProject]));expect(projectNames()).toEqual(['研发 项目','Other']);
 });
 it('accepts a later authoritative omission after a rename',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);
  await render({rootView:'project'});
  renameProject.mockResolvedValue({...project,name:'Renamed',version:2});
  await projectMenu(); await renameTo('Renamed');
  expect(projectNames()).toEqual(['Renamed','Other']);
  await render({rootView:'project',open:false});
  listProjects.mockResolvedValue([secondProject]);
  await render({rootView:'project'});
  expect(projectNames()).toEqual(['Other']);
 });
 it('closes a remotely archived project and excludes it from a pending catalog response',async()=>{
  const onUnbindProject=vi.fn();
  const props={rootView:'project',onUnbindProject};
  listProjects.mockResolvedValue([project,secondProject]);
  await render(props);
  let resolve; listProjects.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  await render({...props,open:false}); await render(props);
  await projectMenu();
  await act(async()=>window.dispatchEvent(new StorageEvent('storage',{key:'handmux.project-agent-change',
    newValue:JSON.stringify({kind:'projectRemoved',projectId:project.id})})));
  expect(onUnbindProject).toHaveBeenCalledWith(project.id);
  expect(container.querySelector('.sheet-action')).toBeNull();
  expect(projectNames()).toEqual(['Other']);
  await act(async()=>resolve([project,secondProject]));
  expect(projectNames()).toEqual(['Other']);
  listProjects.mockReturnValueOnce(new Promise(()=>{}));
  await act(async()=>container.querySelector('.drawer-add-project').click());
  expect(container.querySelector('.bind-session-list .bind-session-row')).toBeNull();
 });
 it('ignores a late rename after archival in another tab, including the available-project sheet',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);
  let resolve;
  renameProject.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  await render({rootView:'project'});
  await projectMenu(); await renameTo('Renamed');
  await act(async()=>window.dispatchEvent(new StorageEvent('storage',{key:'handmux.project-agent-change',
    newValue:JSON.stringify({kind:'projectRemoved',projectId:project.id})})));
  await act(async()=>resolve({...project,name:'Renamed',version:2}));
  expect(projectNames()).toEqual(['Other']);
  listProjects.mockReturnValueOnce(new Promise(()=>{}));
  await act(async()=>container.querySelector('.drawer-add-project').click());
  expect(container.textContent).not.toContain('Renamed');
  expect(container.querySelector('.bind-session-list .bind-session-row')).toBeNull();
 });
 it('retains rename draft on conflict and refreshes its version for explicit retry',async()=>{
  listProjects.mockResolvedValue([project]);await render({rootView:'project'});
  renameProject.mockRejectedValueOnce(Object.assign(new Error('Project changed; retry'),{code:'VERSION_CONFLICT'})).mockResolvedValue({...project,name:'我的 项目',version:3});
  getProject.mockResolvedValue({...project,name:'Remote',version:2});await projectMenu();await renameTo('我的 项目');
  expect(container.querySelector('.bind-input').value).toBe('我的 项目');expect(container.textContent).toContain('Project changed');
  await act(async()=>container.querySelector('.bind-confirm').click());expect(renameProject).toHaveBeenLastCalledWith('p1','我的 项目',2);
  expect(projectNames()).toEqual(['我的 项目']);
 });
 it('local unbind cannot be resurrected by an older catalog response',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  let resolve;listProjects.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));await render({rootView:'project',open:false});await render({rootView:'project'});
  await projectMenu();await clickAction('从本机移除');expect(projectNames()).toEqual(['Other']);expect(archiveProject).not.toHaveBeenCalled();
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('项目已从本机移除');
  await act(async()=>resolve([project,secondProject]));expect(projectNames()).toEqual(['Other']);
  await act(async()=>container.querySelector('.drawer-add-project').click());expect(container.querySelector('.bind-session-list').textContent).toContain('demo');
 });
});

function ParentHistoryDrawer(props) {
 useBackButton(true,props.onParentClose);
 return <><div data-testid="main-terminal">%1</div><Drawer {...props}/></>;
}
describe('project menu history and initial order',()=>{
 it('retains stored missing ids while a create completes before the initial list',async()=>{
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(['p2','p1']));
  let resolve;listProjects.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  const created={...project,id:'p3',name:'New'};createProject.mockResolvedValue(created);
  await render({rootView:'project'});await act(async()=>container.querySelector('.drawer-add-project').click());await pickAndSubmit();
  await act(async()=>resolve([project,secondProject]));expect(projectNames()).toEqual(['Other','demo','New']);
  await act(async()=>root.unmount());root=createRoot(container);listProjects.mockResolvedValue([project,secondProject,created]);
  await render({rootView:'project'});expect(projectNames()).toEqual(['Other','demo','New']);
 });
 it('registers one real Back/Escape layer across menu to rename and preserves Drawer/main',async()=>{
  vi.spyOn(history,'back').mockImplementation(()=>{});const push=vi.spyOn(history,'pushState');const parentClose=vi.fn();
  listProjects.mockResolvedValue([project]);await render({rootView:'project',onParentClose:parentClose},ParentHistoryDrawer);
  const main=container.querySelector('[data-testid="main-terminal"]');const parentState=history.state;
  await projectMenu();expect(push).toHaveBeenCalledTimes(2);
  await act(async()=>{history.replaceState(parentState,'');window.dispatchEvent(new PopStateEvent('popstate'));});
  expect(container.querySelector('[role="dialog"]')).toBeNull();expect(parentClose).not.toHaveBeenCalled();
  await projectMenu();const count=push.mock.calls.length;await clickAction('重命名');expect(push).toHaveBeenCalledTimes(count);
  const back=history.back;await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));
  expect(back).toHaveBeenCalled();
  await act(async()=>{history.replaceState(parentState,'');window.dispatchEvent(new PopStateEvent('popstate'));});
  expect(container.querySelector('[role="dialog"]')).toBeNull();expect(parentClose).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="main-terminal"]')).toBe(main);expect(container.querySelector('.drawer.open')).not.toBeNull();
  await projectMenu();const before=vi.mocked(history.back).mock.calls.length;await act(async()=>container.querySelector('.sheet-cancel').click());
  expect(history.back).toHaveBeenCalledTimes(before+1);expect(parentClose).not.toHaveBeenCalled();
 });
 it('restores busy rename Back without dismissing its parent or allowing duplicate submit',async()=>{
  vi.spyOn(history,'back').mockImplementation(()=>{});const forward=vi.spyOn(history,'forward').mockImplementation(()=>{});const parentClose=vi.fn();
  listProjects.mockResolvedValue([project]);await render({rootView:'project',onParentClose:parentClose},ParentHistoryDrawer);
  let resolve;renameProject.mockImplementation(()=>new Promise(r=>{resolve=r;}));await projectMenu();await renameTo('Pending');
  await act(async()=>window.dispatchEvent(new PopStateEvent('popstate')));expect(forward).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.bind-input').value).toBe('Pending');expect(parentClose).not.toHaveBeenCalled();
  await act(async()=>window.dispatchEvent(new PopStateEvent('popstate')));expect(forward).toHaveBeenCalledTimes(1);
  await act(async()=>resolve({...project,name:'Pending',version:2}));expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(parentClose).not.toHaveBeenCalled();expect(container.querySelector('.drawer.open')).not.toBeNull();
 });
});

describe('device project bindings',()=>{
 it('starts empty on a new browser despite the shared catalog',async()=>{
  localStorage.removeItem('handmux.drawer.bound-projects');listProjects.mockResolvedValue([project,secondProject]);
  await render({rootView:'project'});expect(projectNames()).toEqual([]);
 });
 it('binds an available shared project without a server mutation and persists the stable id',async()=>{
  pushBindings.reportBound.mockClear();
  localStorage.removeItem('handmux.drawer.bound-projects');listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  await act(async()=>container.querySelector('.drawer-add-project').click());
  await act(async()=>[...container.querySelectorAll('.bind-session-row')].find(button=>button.textContent.includes('demo')).click());
  expect(projectNames()).toEqual(['demo']);expect(createProject).not.toHaveBeenCalled();expect(renameProject).not.toHaveBeenCalled();expect(archiveProject).not.toHaveBeenCalled();
  await act(async()=>root.unmount());root=createRoot(container);await render({rootView:'project'});expect(projectNames()).toEqual(['demo']);
  await act(async()=>container.querySelector('.drawer-add-project').click());expect([...container.querySelectorAll('.bind-session-list .bind-session-row')].map(button=>button.textContent)).toEqual(['Other']);
 });
 it('only reports a project storage failure after a user changes device bindings',async()=>{
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(['p1']));
  listProjects.mockResolvedValue([project]);
  const save=Storage.prototype.setItem;
  const write=vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
   if(key==='handmux.drawer.bound-projects')throw Error('quota');
   save.call(this,key,value);
  });
  try {
   await render({rootView:'project'});
   expect(document.querySelector('.action-toast')).toBeNull();
   await projectMenu();await clickAction('从本机移除');
   expect(document.querySelector('.action-toast.is-warning')?.textContent).toContain('项目列表变更仅本次有效');
   expect(document.querySelector('.action-toast.is-success')).toBeNull();
   expect(projectNames()).toEqual([]);
  } finally {write.mockRestore();}
 });
 it('unbinds only this device and offers the same catalog identity for rebind',async()=>{
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(['p1']));listProjects.mockResolvedValue([project]);await render({rootView:'project'});
  const otherDeviceStorage=JSON.stringify(['p1']);await projectMenu();await clickAction('从本机移除');expect(projectNames()).toEqual([]);
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('项目已从本机移除');
  expect(archiveProject).not.toHaveBeenCalled();const thisDeviceStorage=localStorage.getItem('handmux.drawer.bound-projects');
  await act(async()=>root.unmount());root=createRoot(container);localStorage.setItem('handmux.drawer.bound-projects',otherDeviceStorage);await render({rootView:'project'});expect(projectNames()).toEqual(['demo']);
  await act(async()=>root.unmount());root=createRoot(container);localStorage.setItem('handmux.drawer.bound-projects',thisDeviceStorage);await render({rootView:'project'});expect(projectNames()).toEqual([]);
  await act(async()=>container.querySelector('.drawer-add-project').click());await act(async()=>container.querySelector('.bind-session-list .bind-session-row').click());
  expect(projectNames()).toEqual(['demo']);expect(JSON.parse(localStorage.getItem('handmux.drawer.bound-projects'))).toEqual(['p1']);expect(createProject).not.toHaveBeenCalled();expect(pushBindings.reportBound).toHaveBeenCalled();
 });
});

describe('shared catalog request ownership',()=>{
 it('shows a retryable catalog error after creation succeeds before the initial GET fails',async()=>{
  localStorage.removeItem('handmux.drawer.bound-projects');let reject;listProjects.mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;}));createProject.mockResolvedValue(project);
  await render({rootView:'project'});await act(async()=>container.querySelector('.drawer-add-project').click());await pickAndSubmit();
  await act(async()=>reject(new Error('Catalog unavailable; retry')));expect(projectNames()).toEqual(['demo']);
  await act(async()=>container.querySelector('.drawer-add-project').click());expect(container.querySelector('.bind-session-sheet [role="alert"]').textContent).toContain('Catalog unavailable');
  expect(container.querySelector('.bind-session-empty')).toBeNull();listProjects.mockResolvedValue([project,secondProject]);
  await act(async()=>container.querySelector('.bind-session-sheet [role="alert"] button').click());expect(container.querySelector('.bind-session-list').textContent).toContain('Other');
 });
});

describe('shared project deletion',()=>{
 it('offers a separately confirmed archive after a lost terminal creation receipt',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  archiveProject.mockRejectedValueOnce(new ApiError('Creation unconfirmed',409,null,'PROJECT_TERMINAL_CREATE_UNCONFIRMED'))
   .mockResolvedValue({...project,archivedAt:'now',version:2});
  await projectMenu();await clickAction('删除项目');await act(async()=>container.querySelector('.sheet-action.armed').click());
  expect(archiveProject).toHaveBeenCalledWith('p1',1,{closeSessions:true});
  expect(projectNames()).toEqual(['demo','Other']);
  expect(actionButton('仅归档项目')).toBeTruthy();
  await clickAction('仅归档项目');
  expect(archiveProject).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.sheet-action.armed').textContent).toMatch(/所有设备.*Agent 配置.*运行中的 Agent、终端和文件.*保留/);
  await act(async()=>container.querySelector('.sheet-action.armed').click());
  expect(archiveProject).toHaveBeenLastCalledWith('p1',1);
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('项目已归档，运行中的 Agent、终端和文件已保留');
  expect(projectNames()).toEqual(['Other']);
 });
 it.each(['PROJECT_TERMINAL_STOP_UNCONFIRMED','PROJECT_AGENT_STOP_UNCONFIRMED','TASK_TRANSITION_INVALID'])(
  'does not offer configuration-only archive on %s',async code=>{
   listProjects.mockResolvedValue([project]);await render({rootView:'project'});
   archiveProject.mockRejectedValueOnce(new ApiError('Cannot delete',409,null,code));
   await projectMenu();await clickAction('删除项目');await act(async()=>container.querySelector('.sheet-action.armed').click());
   expect(actionButton('仅归档项目')).toBeUndefined();
   expect(projectNames()).toEqual(['demo']);
  });
 it('keeps local unbind separate and confirms deletion before removing catalog and own binding',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});await projectMenu();
  expect(actionButton('从本机移除')).toBeTruthy();await clickAction('删除项目');expect(archiveProject).not.toHaveBeenCalled();
  expect(container.querySelector('.sheet-action.armed').textContent).toBe('确认删除项目？将停止项目内所有 Agent 并关闭所有项目终端，保留文件和代码。');
  await act(async()=>container.querySelector('.sheet-cancel').click());expect(archiveProject).not.toHaveBeenCalled();
  let resolve;listProjects.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));await render({rootView:'project',open:false});await render({rootView:'project'});
  archiveProject.mockResolvedValue({...project,archivedAt:'now',version:2});await projectMenu();await clickAction('删除项目');
  await act(async()=>container.querySelector('.sheet-action.armed').click());expect(archiveProject).toHaveBeenCalledWith('p1',1,{closeSessions:true});
  expect(JSON.parse(localStorage.getItem('handmux.drawer.bound-projects'))).toEqual(['p2']);
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('项目已删除');
  await act(async()=>resolve([project,secondProject]));expect(projectNames()).toEqual(['Other']);
  listProjects.mockResolvedValue([secondProject]);await act(async()=>container.querySelector('.drawer-add-project').click());expect(container.querySelector('.bind-session-list')).toBeNull();expect(container.textContent).not.toContain('demo');
 });
 it('guards repeated confirm and busy Back while preserving the main and parent Drawer',async()=>{
  vi.spyOn(history,'back').mockImplementation(()=>{});const forward=vi.spyOn(history,'forward').mockImplementation(()=>{});const parentClose=vi.fn();
  listProjects.mockResolvedValue([project]);await render({rootView:'project',onParentClose:parentClose},ParentHistoryDrawer);const main=container.querySelector('[data-testid="main-terminal"]');
  let resolve;archiveProject.mockImplementation(()=>new Promise(r=>{resolve=r;}));await projectMenu();await clickAction('删除项目');const button=container.querySelector('.sheet-action.armed');
  await act(async()=>{button.click();button.click();});expect(archiveProject).toHaveBeenCalledTimes(1);expect([...container.querySelectorAll('.sheet-action')].every(button=>button.disabled)).toBe(true);
  await act(async()=>window.dispatchEvent(new PopStateEvent('popstate')));expect(forward).toHaveBeenCalledTimes(1);expect(parentClose).not.toHaveBeenCalled();
  await act(async()=>container.querySelector('.sheet-cancel').click());expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async()=>resolve({...project,archivedAt:'now',version:2}));expect(projectNames()).toEqual([]);expect(parentClose).not.toHaveBeenCalled();expect(container.querySelector('.drawer.open')).not.toBeNull();expect(container.querySelector('[data-testid="main-terminal"]')).toBe(main);
 });
 it.each([false,true])('retains menu and row on delete error for explicit retry (conflict %s)',async conflict=>{
  listProjects.mockResolvedValue([project,secondProject]);await render({rootView:'project'});
  const failure=Object.assign(new Error(conflict?'Project changed; retry':'Disk full; free space and retry'),conflict?{code:'VERSION_CONFLICT'}:{});
  archiveProject.mockRejectedValueOnce(failure).mockResolvedValue({...project,archivedAt:'now',version:3});getProject.mockResolvedValue({...project,version:2});
  await projectMenu();await clickAction('删除项目');await act(async()=>container.querySelector('.sheet-action.armed').click());
  expect(projectNames()).toEqual(['demo','Other']);expect(container.querySelector('[role="alert"]').textContent).toContain(failure.message);
  expect(container.querySelector('[role="alert"]').textContent).toContain('部分终端可能已关闭');
  expect(actionButton('删除项目').disabled).toBe(false);await clickAction('删除项目');await act(async()=>container.querySelector('.sheet-action.armed').click());
  expect(archiveProject).toHaveBeenLastCalledWith('p1',conflict?2:1,{closeSessions:true});expect(projectNames()).toEqual(['Other']);
 });
});

describe('project menu summary',()=>{
 it('shows the complete directory and unavailable counts above actions without guessing live-pane associations',async()=>{
  listProjectAgents.mockImplementation(()=>new Promise(()=>{}));
  const path='/repo/'+ 'unbroken-directory'.repeat(30);listProjects.mockResolvedValue([{...project,rootPath:path}]);
  await render({rootView:'project',currentPanes:[{id:'%1'},{id:'%2'},{id:'%3'}]});await projectMenu();
  const summary=container.querySelector('.sheet-meta');expect(summary).not.toBeNull();
  expect(summary.children[0].textContent).toBe(path);expect(summary.children[1].textContent).toBe('Agent — · 终端 0');
  expect(summary.querySelector('button,svg')).toBeNull();
  expect(summary.compareDocumentPosition(container.querySelector('.sheet-action')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await clickAction('删除项目');expect(summary.children[0].textContent).toBe(path);
  expect(container.querySelector('.sheet-action.armed').textContent).toBe('确认删除项目？将停止项目内所有 Agent 并关闭所有项目终端，保留文件和代码。');expect(archiveProject).not.toHaveBeenCalled();
 });
 it('leaves the terminal menu presentation without project metadata',async()=>{
  await render();await waitForSessions();await act(async()=>container.querySelector('.session-section-menu').click());
  expect(container.querySelector('.sheet-meta')).toBeNull();expect(container.querySelector('.sheet-actions').textContent).toContain('从本机移除');
 });
});


describe('project persistent Agent rows',()=>{
 const role={id:'role-1',projectId:'p1',name:'研发',agentId:'pi',responsibilities:'Ship',version:1,createdAt:'now',updatedAt:'now'};
 it('renders roles under their own project and real nonzero count without navigating main',async()=>{
  listProjects.mockResolvedValue([project,secondProject]);listProjectAgents.mockImplementation(async id=>id==='p1'?[role]:[]);
  const onSelectSession=vi.fn();const onSelectProjectAgent=vi.fn();const onManageProjectAgent=vi.fn();await render({rootView:'project',onSelectSession,onSelectProjectAgent,onManageProjectAgent});
  const section=container.querySelector('[data-project-id="p1"]');const row=section.querySelector('[data-project-agent-id]');expect(row?.textContent).toContain('研发');expect(row.textContent).not.toContain('未运行');
  expect(container.querySelector('[data-project-id="p2"] [data-project-agent-id]')).toBeNull();
  await projectMenu();expect(container.querySelector('.sheet-meta').textContent).toContain('Agent 1 · 终端 0');
  await act(async()=>container.querySelector('.sheet-cancel').click());await new Promise(r=>setTimeout(r,20));
  await act(async()=>row.click());expect(onSelectProjectAgent).toHaveBeenCalledWith(project,role);expect(container.querySelector('[role="dialog"]')).toBeNull();
  await act(async()=>row.querySelector('.session-window-menu').click());
  expect(onManageProjectAgent).toHaveBeenCalledWith(project,role,[role],[]);expect(onSelectProjectAgent).toHaveBeenCalledTimes(1);expect(onSelectSession).not.toHaveBeenCalled();
 });
 it('keeps the project collapsed while creating from More, then reveals the saved role',async()=>{
  listProjects.mockResolvedValue([project]);localStorage.setItem('handmux.drawer.expanded-projects',JSON.stringify({p1:false}));createProjectAgent.mockResolvedValue({...role,agentId:'future'});
  await render({rootView:'project'});const section=container.querySelector('[data-project-id="p1"]');await projectMenu();await clickAction('新建 Agent');expect(section.querySelector('.session-section-title').getAttribute('aria-expanded')).toBe('false');
  fireEvent.change(container.querySelector('#project-agent-name'),{target:{value:'研发'}});await act(async()=>container.querySelector('[aria-label="Agent 类型"]').click());
  await act(async()=>container.querySelector('[role="option"][aria-selected="false"]:last-child').click());
  await act(async()=>container.querySelector('.bind-confirm').click());expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(section.querySelector('.session-section-title').getAttribute('aria-expanded')).toBe('true');expect(section.querySelector('[data-project-agent-id]').textContent).toContain('研发');
  await act(async()=>section.querySelector('.session-section-title').click());expect(section.querySelector('[data-project-agent-id]').tabIndex).toBe(-1);
 });
 it('retains roles with actionable refresh error and shows unavailable count on failure',async()=>{
  listProjects.mockResolvedValue([project]);listProjectAgents.mockResolvedValue([role]);await render({rootView:'project'});
  listProjectAgents.mockRejectedValue(new Error('Roles offline; retry'));await render({rootView:'project',open:false});await render({rootView:'project'});
  expect(container.querySelector('[data-project-agent-id]').textContent).toContain('研发');expect(container.textContent).toContain('Roles offline');
  await projectMenu();expect(container.querySelector('.sheet-meta').textContent).toContain('Agent — · 终端 0');
 });
});


describe('Session menu and pending navigation ownership',()=>{
 it('consumes Back at its own menu layer and then leaves the parent Drawer open',async()=>{
  const parent=vi.fn();await render({onParentClose:parent},ParentHistoryDrawer);await waitForSessions();
  await act(async()=>container.querySelector('.session-section-menu').click());
  expect(document.querySelector('.settings-backdrop')).toBeTruthy();
  await act(async()=>{history.back();await new Promise(resolve=>setTimeout(resolve,30))});
  expect(document.querySelector('.settings-backdrop')).toBeNull();expect(parent).not.toHaveBeenCalled();
 });
 it('keeps only the committed window current while another request is pending',async()=>{
  getSessionTopology.mockResolvedValue([{session:{id:'$1',name:'main'},windows:[
   {id:'@1',name:'one',panes:1,active:true},{id:'@2',name:'two',panes:1}]}]);
  let finish;const pending=new Promise(resolve=>{finish=resolve});
  await render({bound:['main'],currentSessionName:'main',currentWindowId:'@1',onSelectSession:()=>pending});
  const rows=container.querySelectorAll('.session-window-row');expect(rows).toHaveLength(2);
  await act(async()=>rows[1].click());
  expect(container.querySelectorAll('.session-window-row[aria-current="page"]')).toHaveLength(1);
  expect(rows[1].getAttribute('aria-busy')).toBe('true');
  await act(async()=>{finish(false);await pending});expect(rows[1].hasAttribute('aria-busy')).toBe(false);
 });
});

it('pins the original session throughout deletion confirmation', async () => {
  const original = { id: '$1', name: 'main', epoch: '1:20' };
  const onDeleteSession = vi.fn();
  getSessions.mockResolvedValue([original]);
  await render({ onDeleteSession, bound: ['main'] });
  await vi.waitFor(() => expect(container.querySelector('.session-section-menu')).toBeTruthy());
  await act(async () => container.querySelector('.session-section-menu').click());
  await clickAction('关闭终端会话');
  getSessions.mockResolvedValue([{ ...original, id: '$9' }]);
  await render({ onDeleteSession, bound: ['main'], windowOrderVersion: 1 });
  expect(getSessions).toHaveBeenCalledTimes(2);
  await act(async () => container.querySelector('.sheet-action.armed').click());
  expect(onDeleteSession).toHaveBeenCalledWith(original);
});

describe('moving a complete window to another independent session', () => {
  const source = {id:'$1',name:'main',epoch:'host'};
  const target = {id:'$2',name:'server',epoch:'host'};
  const moving = shellWindow('@1','editor');
  const header = () => container.querySelector('[data-session-name="server"] .session-section-header');
  const row = id => container.querySelector('[data-window-id="'+id+'"]');
  const setup = async (last,expand = true) => {
    localStorage.setItem('handmux.drawer.expanded-sessions', JSON.stringify({ main: true, server: expand }));
    getSessions.mockResolvedValue([source,target]);
    persistentTopology([{session:source,windows:last?[moving]:[moving,shellWindow('@2','shell')]},
      {session:target,windows:[shellWindow('@3','run'),shellWindow('@4','review')]}]);
    const onTransferWindow = vi.fn(async()=>true);
    await render({desktopNavigation:true,onTransferWindow,onReorderWindow:vi.fn(),onReorderSession:vi.fn()});
    return onTransferWindow;
  };
  it('marks a destination edge and inserts without a confirmation',async()=>{
    const move = await setup(false);
    const before = row('@4');
    before.getBoundingClientRect = () => ({top:20,height:30});
    fireEvent.dragStart(row('@1'));
    const over = new MouseEvent('dragover',{bubbles:true,clientY:24,cancelable:true});
    fireEvent(before,over);
    expect(before.dataset.insert).toBe('before');
    fireEvent(before,new MouseEvent('drop',{bubbles:true,clientY:24,cancelable:true}));
    expect(move).toHaveBeenCalledWith(source,target,moving,'@4',false);
    expect(before.dataset.insert).toBeUndefined();
  });
  it('replaces pre-move reads and refreshes both lists when expanding the destination',async()=>{
    const onTransferWindow = await setup(false,false);
    let finish;
    getSessionTopology.mockReturnValueOnce(new Promise(resolve=>{ finish=resolve; }));
    const props = {desktopNavigation:true,onTransferWindow,onReorderWindow:vi.fn(),onReorderSession:vi.fn()};
    await render({...props,windowOrderVersion:1});
    persistentTopology([{session:source,windows:[shellWindow('@2','shell')]},{session:target,windows:[moving]}]);
    await render({...props,windowOrderVersion:2,transferredTo:{name:'server'}});
    await act(async()=>finish([{session:source,windows:[moving,shellWindow('@2','shell')]}]));
    expect(container.querySelectorAll('[data-window-id="@1"]')).toHaveLength(1);
    expect(row('@1').dataset.sessionName).toBe('server');
  });
  it('opens a collapsed destination and requires explicit consent before moving the last window',async()=>{
    const move = await setup(true,false);
    fireEvent.dragStart(row('@1'));
    fireEvent.dragOver(header());
    await act(async()=>{ await new Promise(resolve=>setTimeout(resolve,540)); });
    expect(row('@3')).not.toBeNull();
    fireEvent.drop(header());
    expect(move).not.toHaveBeenCalled();
    const cancel = document.querySelector('.window-transfer-confirm button');
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(move).not.toHaveBeenCalled();
    fireEvent.dragStart(row('@1'));
    fireEvent.drop(header());
    fireEvent.click(document.querySelector('.window-transfer-confirm button:last-child'));
    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith(source,target,moving,undefined,true);
  });
});
