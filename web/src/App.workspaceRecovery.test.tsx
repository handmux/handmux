import { HomeIcon } from './components/icons.js';
import { recordProjectTerminal, removeProjectTerminal } from './projectTask/useProjectTerminals.js';
import {removeProjectAgentRecord, PROJECT_AGENT_CHANGE_EVENT} from './projectTask/useProjectAgents.js';
import { applyAuthStatus } from './authSession.js';
import * as diagnostics from './diagnostics.js';
import { clearConversationDraftSends, getConversationDraft, saveConversationDraft } from './conversationDraftStore.js';
import { StrictMode, type ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BottomDockProps } from './components/BottomDock.jsx';
import type { TerminalProps } from './components/Terminal.jsx';
import type { WindowBarProps, WorkspaceWindow } from './components/WindowBar.jsx';
import type { WorkspaceRecoveryPlan, WorkspacePlanSession } from './workspaceRecovery.js';
import type { AgentConversationController } from './hooks/useAgentConversation.js';
import { parseConversationControls } from './agentConversationControlsApi.js';
import { readAgentModelControl, updateAgentModelControl } from './agentSessionControlApi.js';
import type { Project, ProjectAgentRole,ProjectAgentRuntimeState } from './projectTask/contracts.js';

type MockWindowBarProps = Omit<WindowBarProps,
  'onSelectWindow' | 'onManageWindow' | 'onManagePane' | 'onPaneMapOpenChange'> & {
  onSelectWindow: (window: WorkspaceWindow) => Promise<void>;
  onManageWindow: (window: WorkspaceWindow) => Promise<void>;
  onManagePane: (paneId: string) => Promise<void>;
  onPaneMapOpenChange: (open: boolean) => void;
};
type MockTerminalProps = TerminalProps & {
  onTap: () => void;
  onRequestDraft: () => void;
  onInputFocusChange: (focused: boolean) => void;
};

const projectTerminalApi=vi.hoisted(()=>({listProjectTerminals:vi.fn(),getProjectTerminal:vi.fn(),createProjectTerminal:vi.fn(),renameProjectTerminal:vi.fn(),closeProjectTerminal:vi.fn(),listProjectTerminalCandidates:vi.fn(),adoptProjectTerminal:vi.fn()}));
const projectRoleApi = vi.hoisted(()=>({getProject:vi.fn(),updateProject:vi.fn(),getProjectAgent:vi.fn(),createProjectAgent:vi.fn(),listProjectAgents:vi.fn(),getProjectAgentRuntime:vi.fn(),getProjectResourceStatus:vi.fn(),startProjectAgent:vi.fn(),restartProjectAgent:vi.fn(),stopProjectAgent:vi.fn(),deleteProjectAgent:vi.fn(),listProjectAgentCandidates:vi.fn(),adoptProjectAgent:vi.fn(),updateProjectAgent:vi.fn()}));
vi.mock('./projectTask/api.js',async(importOriginal)=>({...await importOriginal<typeof import('./projectTask/api.js')>(),...projectRoleApi,...projectTerminalApi}));
const projectGuideProbe=vi.hoisted(()=>({render:vi.fn()}));
vi.mock('./projectTask/ProjectAgentStartupGuide.js',async(importOriginal)=>{
 const original=await importOriginal<typeof import('./projectTask/ProjectAgentStartupGuide.js')>();
 return {...original,default:(props:ComponentProps<typeof original.default>)=>{
  projectGuideProbe.render(props);return <original.default {...props}/>;
 }};
});
const roleEntry = vi.hoisted(()=>({
 notifInbox:null as ComponentProps<typeof import('./components/InboxPage.js').default> | null,
 drawer:null as ComponentProps<typeof import('./components/Drawer.js').default> | null,
 inbox:null as ComponentProps<typeof import('./components/Inbox.js').default> | null,
}));
vi.mock('./components/Drawer.jsx',async(importOriginal)=>{
 const original=await importOriginal<typeof import('./components/Drawer.js')>();
 return {...original,default:(props:ComponentProps<typeof original.default>)=>{roleEntry.drawer=props;return <original.default {...props}/>}};
});
vi.mock('./components/InboxPage.jsx',async(importOriginal)=>{
 const original=await importOriginal<typeof import('./components/InboxPage.js')>();
 return {...original,default:(props:ComponentProps<typeof original.default>)=>{roleEntry.notifInbox=props;return <original.default {...props}/>}};
});
vi.mock('./components/Inbox.jsx',async(importOriginal)=>{
 const original=await importOriginal<typeof import('./components/Inbox.js')>();
 return {...original,default:(props:ComponentProps<typeof original.default>)=>{roleEntry.inbox=props;return <original.default {...props}/>}};
});
const api = vi.hoisted(() => ({
  getSessions: vi.fn(),
  getSessionTopology: vi.fn(),
  getWindows: vi.fn(),
  getPanes: vi.fn(),
  sendInput: vi.fn(),
  getStates: vi.fn(),
  getAgentDiscovery: vi.fn(),
  getAgentCatalog: vi.fn(),
  getOrphans: vi.fn(),
  getServerVersion: vi.fn(),
  getWorkspaceProtectionStatus: vi.fn(),
  getWorkspaceCheckpoints: vi.fn(),
  getWorkspaceRestorePlan: vi.fn(),
  startWorkspaceRestore: vi.fn(),
  getWorkspaceRestoreOperation: vi.fn(),
  resizeWindow: vi.fn(),
  resizePane: vi.fn(),
  resizeRexGrid: vi.fn(),
  getWindowLayout: vi.fn(),
  applyWindowLayout: vi.fn(),
  restoreWindowSize: vi.fn(),
  markAgentTerminalNotificationsRead: vi.fn(),
  fetchDir: vi.fn(), fetchPaneCwd: vi.fn(), gitWorktree: vi.fn(),
  gitRepos: vi.fn(), gitStatus: vi.fn(), gitLog: vi.fn(), gitBranches: vi.fn(),
  fetchDoc: vi.fn(),
  fetchImageUrl: vi.fn(),
  renameSession: vi.fn(),
  deleteWindow: vi.fn(),
  deleteSession: vi.fn(),
  createWindow: vi.fn(),
  closePane: vi.fn(),
  renameWindow: vi.fn(),
  swapWindows: vi.fn(),
  transferWindow: vi.fn(),
}));
const storage = vi.hoisted(() => ({ applyWorkspaceRestoreMapping: vi.fn() }));
const streamOverride = vi.hoisted(() => ({ run: null as typeof import('./agentConversationApi.js').streamAgentConversation | null }));
const conversationApi = vi.hoisted(() => ({
  discoverAgentConversation: vi.fn(), readAgentConversationPage: vi.fn(),
  sendAgentConversationMessage: vi.fn(), queryAgentConversationSubmission: vi.fn(),
}));
const conversation = vi.hoisted(() => ({ controller: null as AgentConversationController | null }));
const controlsInput = vi.hoisted(() => ({ run: null as unknown, enabled: false }));
const controlsApi = vi.hoisted(() => ({ readConversationControls: vi.fn() }));
const controlRequestProbe = vi.hoisted(() => ({
  holdConsumption: false,
  model: null as { id: number; consume: ((id: number) => void) | undefined } | null,
  goal: null as { id: number; consume: ((id: number) => void) | undefined } | null,
}));
vi.mock('./components/AgentModelControl.jsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('./components/AgentModelControl.js')>();
  return { ...original, default: (props: ComponentProps<typeof original.default>) => {
    controlRequestProbe.model = { id: props.openRequest ?? 0, consume: props.onOpenRequestConsumed };
    return <original.default {...props} onOpenRequestConsumed={(id) => {
      if (!controlRequestProbe.holdConsumption) props.onOpenRequestConsumed?.(id);
    }} />;
  } };
});
vi.mock('./components/AgentConversationCapabilityControls.jsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('./components/AgentConversationCapabilityControls.js')>();
  return { ...original, AgentConversationMilestoneControls: (
    props: ComponentProps<typeof original.AgentConversationMilestoneControls>,
  ) => {
    controlRequestProbe.goal = { id: props.goalOpenRequest ?? 0, consume: props.onGoalOpenRequestConsumed };
    return <original.AgentConversationMilestoneControls {...props} onGoalOpenRequestConsumed={(id) => {
      if (!controlRequestProbe.holdConsumption) props.onGoalOpenRequestConsumed?.(id);
    }} />;
  } };
});
vi.mock('./agentSessionControlApi.js', () => ({
  readAgentModelControl: vi.fn(async () => ({ models: [], selected: { model: null, effort: null }, canUpdate: true })),
  updateAgentModelControl: vi.fn(),
}));
const recoveryApi = vi.hoisted(() => ({ getConversationActivationRecovery: vi.fn(), describeConversationActivation: vi.fn() }));
const restartHook = vi.hoisted(() => ({
  result: null as unknown,
  args: null as unknown[] | null,
}));
vi.mock('./hooks/useAgentConversationControls.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./hooks/useAgentConversationControls.js')>();
  return { ...original, useAgentConversationControls: (...args: Parameters<typeof original.useAgentConversationControls>) => {
    controlsInput.run = args[0];
    controlsInput.enabled = args[1];
    return original.useAgentConversationControls(...args);
  } };
});
vi.mock('./agentConversationControlsApi.js', async (importOriginal) => ({
  ...(await importOriginal()), ...controlsApi,
}));
vi.mock('./hooks/useAgentConversation.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./hooks/useAgentConversation.js')>();
  return { ...original, useAgentConversation: (...args: Parameters<typeof original.useAgentConversation>) => {
    conversation.controller = original.useAgentConversation(...args);
    return conversation.controller;
  } };
});
vi.mock('./agentConversationApi.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agentConversationApi.js')>();
  return {
    ...actual, ...conversationApi,
    // Keep the live transport for steady-read checks. Only the multi-pane test simulates streams.
    streamAgentConversation: (...args: Parameters<typeof actual.streamAgentConversation>) =>
      (streamOverride.run ?? actual.streamAgentConversation)(...args),
  };
});
vi.mock('./agentConversationActivationApi.js', async (importOriginal) => ({
  ...(await importOriginal()), ...recoveryApi,
}));
vi.mock('./hooks/useConversationRestart.js', () => ({
  useConversationRestart: (...args: unknown[]) => {
    restartHook.args = args;
    return restartHook.result;
  },
}));
const push = vi.hoisted(() => ({ getNotifications: vi.fn(), clearPaneNotification: vi.fn() }));
const windowBar = vi.hoisted((): { props: WindowBarProps | null; lastProps:WindowBarProps|null; renderNavigation: boolean } => ({ props: null,lastProps:null,renderNavigation: false }));
const terminal = vi.hoisted(() => ({
  props: null as TerminalProps | null,
  byPane:new Map<string,TerminalProps>(),
  flash: vi.fn(),
  refreshGrid: vi.fn(),
  focusInput: vi.fn(),
  blurInput: vi.fn(),
  forwardPageKey: vi.fn(),
}));
const bottomDock = vi.hoisted(() => ({ focusComposer: vi.fn() }));
const backButtons = vi.hoisted(() => ({ entries: [] as Array<{page:boolean;close:()=>void}> }));
const overlayActivity = vi.hoisted(() => {
  const state = {
    active: false,
    listeners: new Set<() => void>(),
    set(active: boolean) {
      state.active = active;
      for (const listener of [...state.listeners]) listener();
    },
  };
  return state;
});

vi.mock('./api.js', async (importOriginal) => ({ ...(await importOriginal()), ...api }));
vi.mock('./storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  applyWorkspaceRestoreMapping: storage.applyWorkspaceRestoreMapping,
}));
vi.mock('./push.js', async (importOriginal) => ({
  ...(await importOriginal()),
  reportBound: vi.fn(),
  clearPaneNotification: push.clearPaneNotification,
  getNotifications: push.getNotifications,
  deleteNotification: vi.fn(async () => {}),
  notifyEnabled: () => false,
  enableNotifications: vi.fn(),
  disableNotifications: vi.fn(),
  pushSupported: () => false,
  getScriptPushKey: vi.fn(async () => null),
}));
vi.mock('./hooks/usePreviews.js', () => ({
  usePreviews: () => ({
    error: null,
    selected: false,
    deactivate: vi.fn(),
    shownPreview: null,
    tabs: [],
    activeName: null,
    startPreview: vi.fn(),
    retryPreview: vi.fn(),
    switchTab: vi.fn(),
    closeTab: vi.fn(),
  }),
}));
vi.mock('./useClaudeHooks.js', () => ({ useClaudeHooks: () => ({ status: 'installed', enable: vi.fn() }) }));
vi.mock('./hooks/useBackButton.js', async () => {
  const {useLayoutEffect,useRef}=await import('react');
  return {
    useBackButton:(active:boolean,onClose:()=>void,page=false)=>{
      const callback=useRef(onClose);callback.current=onClose;
      useLayoutEffect(()=>{
        if(!active)return;
        const entry={page,close:()=>callback.current()};
        const firstOverlay=backButtons.entries.findIndex(row=>!row.page);
        if(page&&firstOverlay>=0)backButtons.entries.splice(firstOverlay,0,entry);else backButtons.entries.push(entry);
        return()=>{backButtons.entries=backButtons.entries.filter(row=>row!==entry);};
      },[active,page]);
    },
    useHistoryLayer:(active:boolean,onBack:()=>void)=>{
      const callback=useRef(onBack);callback.current=onBack;
      useLayoutEffect(()=>{
        if(!active)return;const entry={page:false,close:()=>callback.current()};backButtons.entries.push(entry);
        return()=>{backButtons.entries=backButtons.entries.filter(row=>row!==entry);};
      },[active]);
      return {push:(commit:()=>void)=>commit(),unwind:()=>{}};
    },unwindHistory:()=>{},
  };
});
const exitGuard = vi.hoisted(() => ({ hint: (_visible: boolean) => {} }));
vi.mock('./hooks/useExitConfirm.js', () => ({ useExitConfirm: (_enabled: boolean, hint: typeof exitGuard.hint) => { exitGuard.hint = hint; } }));
vi.mock('./hooks/useOverlayActivity.js', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useOverlayActivity: () => useSyncExternalStore(
      (listener) => {
        overlayActivity.listeners.add(listener);
        return () => overlayActivity.listeners.delete(listener);
      },
      () => overlayActivity.active,
      () => overlayActivity.active,
    ),
  };
});
vi.mock('./hooks/usePageScrollLock.js', () => ({ usePageScrollLock: () => {} }));
vi.mock('./hooks/useLongPress.js', () => ({ useLongPress: (_onLongPress: unknown, options?: {onClick?: () => void}) => ({ onClick: windowBar.renderNavigation ? options?.onClick : () => {} }) }));
vi.mock('./desktopInput.js', async importOriginal => ({
  ...await importOriginal<typeof import('./desktopInput.js')>(),
  detectDevice: () => 'desktop',
}));

vi.mock('./components/WindowBar.jsx', async original => {
  const real = await original<typeof import('./components/WindowBar.js')>();
  const {useLayoutEffect}=await import('react');
  return {default:(props:WindowBarProps)=>{
    useLayoutEffect(()=>{windowBar.props=props;windowBar.lastProps=props;return()=>{if(windowBar.props===props)windowBar.props=null;};},[props]);
    return windowBar.renderNavigation?<real.default {...props}/>:null;
  }};
});
vi.mock('./components/BottomDock.jsx', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(({access,draftKey}: BottomDockProps, ref) => {
      useImperativeHandle(ref, () => ({
        focusComposer: bottomDock.focusComposer,
        composerFocused: () => false,
      }), []);
      return <div className="bottom-dock"><textarea className="input-text" data-testid="dock-input" data-draft-key={draftKey} data-input-allowed={access?.allowed ?? true} /></div>;
    }),
  };
});
vi.mock('./components/Terminal.jsx', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef((props: TerminalProps, ref) => {
      terminal.props = props;
      terminal.byPane.set(props.pane,props);
      useImperativeHandle(ref, () => ({
        flash: terminal.flash,
        refreshGrid: terminal.refreshGrid,
        focusInput: () => {
          terminal.focusInput();
          props.onInputFocusChange?.(true);
        },
        blurInput: () => {
          terminal.blurInput();
          props.onInputFocusChange?.(false);
        },
        forwardPageKey: terminal.forwardPageKey,
      }), [props.onInputFocusChange]);
      return <div data-testid="terminal-pane">{props.pane}</div>;
    }),
  };
});

import App from './App.jsx';
import { ApiError, UnauthorizedError } from './api.js';
import { buildDeepLink } from './hashRoute.js';
import { getBoundSessions, getIdeas, getWorkspacePromptState, setBrowserAccessEnabled, setIdeas } from './storage.js';

const ACTIVE_SESSION = '10000000-0000-4000-8000-000000000001';
const ACTIVE_WINDOW = '20000000-0000-4000-8000-000000000001';
const ACTIVE_PANE = '30000000-0000-4000-8000-000000000001';

interface RecoverySessionFixture extends WorkspacePlanSession {
  activeWindowId?: string;
  windowLinks?: Array<{ windowId: string; index: number }>;
}

interface RecoveryPlanFixture extends Omit<WorkspaceRecoveryPlan, 'sessions'> {
  sessions?: RecoverySessionFixture[];
  active?: { sessionId: string; windowId: string; paneId: string };
}

const activePlan = (overrides: Partial<RecoveryPlanFixture> = {}): RecoveryPlanFixture => ({
  checkpointId: 'checkpoint-a',
  supportsRestoreChoices: true,
  historical: false,
  capturedAt: '2026-07-20T01:42:00.000Z',
  changeReason: 'boot-changed',
  promptEligible: true,
  resolved: false,
  pendingCount: 1,
  summary: { sessions: 1, windows: 1, panes: 2, agents: 0 },
  planSummary: { create: 1, renamed: 0, alreadyPresent: 0, unsupported: 0 },
  sessions: [{
    logicalId: ACTIVE_SESSION,
    sourceName: 'project',
    targetName: 'project-restored',
    action: 'create-renamed',
    activeWindowId: ACTIVE_WINDOW,
    windowLinks: [{ windowId: ACTIVE_WINDOW, index: 0 }],
  }],
  active: { sessionId: ACTIVE_SESSION, windowId: ACTIVE_WINDOW, paneId: ACTIVE_PANE },
  mapping: null,
  ...overrides,
});
const resolvedPlan = (overrides: Partial<RecoveryPlanFixture> = {}): RecoveryPlanFixture => activePlan({
  promptEligible: false,
  resolved: true,
  pendingCount: 0,
  planSummary: { create: 0, renamed: 0, alreadyPresent: 0, unsupported: 0 },
  sessions: [],
  ...overrides,
});

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await Promise.resolve();
  });
};

const deferred = <T = unknown>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const windowBarProps = (): MockWindowBarProps => {
  if (!windowBar.props) throw new Error('expected WindowBar props');
  return windowBar.props as MockWindowBarProps;
};

const terminalProps = (): MockTerminalProps => {
  if (!terminal.props) throw new Error('expected Terminal props');
  const active = document.querySelector<HTMLElement>('.desktop-cell[data-active]')?.dataset.pane;
  return (active ? terminal.byPane.get(active) : terminal.props) as MockTerminalProps;
};

const requiredElement = <T extends Element = HTMLElement>(root: ParentNode, selector: string): T => {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`expected element: ${selector}`);
  return element;
};

// Warm up for ten seconds, then count each polling owner for 30 seconds. Stream
// setup and user operations are excluded, extra metadata reads must stay at zero.
function steadyReads(scope?: {tmuxSession:string; paneId:string; viewId:string}) {
  let snapshots=0, streams=0;
  vi.stubGlobal('fetch', async (path:string) => {
    if (scope && path.startsWith('/api/agents/conversation/live?') && path.includes('scheduleChanges=1')) {
      streams++;
      const {viewId,...scheduleChanges}=scope;
      const checkpoint={viewId,historyVersion:'1',streamSequence:0};
      return new Response(new ReadableStream({start(controller){
        const frame=JSON.stringify({type:'ready',checkpoint,scheduleChanges});
        controller.enqueue(new TextEncoder().encode('data: '+frame+'\n\n'));
      }}));
    }
    if (path==='/api/agents/scheduled-messages') {
      snapshots++;
      return Response.json({serverNow:Date.now(),timeZone:'UTC',tasks:[],exceptions:[]});
    }
    throw Error('Unexpected request '+path);
  });
  return async (pane:unknown,win:unknown,project?:'agent'|'terminal') => {
    api.getPanes.mockImplementation(async(_window,options)=>options?.includeWindows
      ? {panes:[pane],windows:[win]} : [pane]);
    for(let i=0;i<10;i++) await flush(1000);
    expect(streams).toBe(scope?1:0);
    if(scope) expect(snapshots).toBeGreaterThan(0);
    snapshots=0;
    const reads=[projectRoleApi.getProjectAgentRuntime,projectTerminalApi.getProjectTerminal,
      api.getPanes,api.getStates,api.getAgentDiscovery,controlsApi.readConversationControls,
      api.getWorkspaceProtectionStatus,api.getWindows,api.getSessionTopology,projectRoleApi.getProject,
      projectRoleApi.getProjectAgent,conversationApi.discoverAgentConversation,conversationApi.readAgentConversationPage];
    for(const read of reads) read.mockClear();
    for(let i=0;i<30;i++) await flush(1000);
    expect(reads.map(read=>read.mock.calls.length)).toEqual([
      project==='agent'?15:0,project==='terminal'?15:0,6,6,6,scope?6:0,2,0,0,0,0,0,0,
    ]);
    expect(snapshots).toBe(0);
    expect(streams).toBe(scope?1:0);
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    act(()=>{ document.dispatchEvent(new Event('visibilitychange')); });
    for(const read of reads) read.mockClear();
    await flush(30000);
    for(const read of reads) expect(read).not.toHaveBeenCalled();
    expect(snapshots).toBe(0);
  };
}

async function renderApp() {
  const view = render(<App />);
  await flush();
  await flush();
  return view;
}

function chooseProjectHome() {
  const project = {id:'p',name:'Project',rootPath:'/work'} as Project;
  projectRoleApi.getProject.mockResolvedValue(project);
  act(()=>roleEntry.drawer!.onSelectProject!(project));
}

async function chooseIndependentSession() {
  const session = {id:'$independent',name:'Independent'};
  const win = {id:'@independent',name:'main',panes:1,active:true};
  localStorage.setItem('tw_bound', JSON.stringify([session.name]));
  api.getPanes.mockResolvedValue([{id:'%independent',command:'sh',active:true,agent:null}]);
  await act(async () => {
    await roleEntry.drawer!.onSelectSession({session, windows:[win], window:win});
  });
  await flush();
}

async function triggerLogout() {
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  fireEvent.click(requiredElement(document, '.drawer-settings'));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
}

beforeEach(() => {
  streamOverride.run = null;
  windowBar.renderNavigation = false;
  roleEntry.drawer=null;roleEntry.inbox=null;projectGuideProbe.render.mockClear();
  Object.values(projectRoleApi).forEach(mock=>mock.mockReset());
  projectRoleApi.listProjectAgents.mockResolvedValue([]);
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{},terminals:{}});
  projectRoleApi.getProjectAgent.mockImplementation(async(projectId,roleId)=>(await projectRoleApi.listProjectAgents(projectId)).find((role:ProjectAgentRole)=>role.id===roleId));
  Object.values(projectTerminalApi).forEach(mock=>mock.mockReset());projectTerminalApi.listProjectTerminals.mockResolvedValue([]);
  applyAuthStatus({ mode: 'trusted-device', authenticated: true, currentDeviceId: null, tokenEnabled: true, serverTime: Date.now() });
  controlRequestProbe.holdConsumption = false;
  controlRequestProbe.model = null;
  controlRequestProbe.goal = null;
  vi.useFakeTimers();
  Object.values(conversationApi).forEach((mock) => mock.mockReset());
  controlsApi.readConversationControls.mockReset().mockResolvedValue({});
  recoveryApi.getConversationActivationRecovery.mockReset().mockResolvedValue(null);
  recoveryApi.describeConversationActivation.mockReset().mockResolvedValue(null);
  restartHook.result = { status: 'ready', receipt: null, restart: vi.fn(async () => {}),
    recover: vi.fn(async () => {}), retry: vi.fn() };
  restartHook.args = null;
  Object.values(api).forEach((mock) => mock.mockReset());
  storage.applyWorkspaceRestoreMapping.mockReset();
  push.getNotifications.mockReset();
  push.clearPaneNotification.mockReset();
  windowBar.props = null;windowBar.lastProps=null;
  terminal.props = null;
  terminal.byPane.clear();
  terminal.focusInput.mockReset();
  terminal.flash.mockReset();
  terminal.refreshGrid.mockReset();
  terminal.blurInput.mockReset();
  terminal.forwardPageKey.mockReset();
  bottomDock.focusComposer.mockReset();
  backButtons.entries = [];
  overlayActivity.active = false;
  overlayActivity.listeners.clear();
  clearConversationDraftSends();
  localStorage.clear();
  localStorage.setItem('tw_lang', 'zh');
  localStorage.setItem('tw_token', 'good');
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network access is forbidden in Task11 tests'); }));

  api.getSessions.mockResolvedValue([]);
  api.getSessionTopology.mockImplementation(async () => {
    const sessions = await api.getSessions();
    return Promise.all(sessions.map(async (session: { id: string; name: string }) => ({
      session,
      windows: (await api.getWindows(session.id)).map((window: WorkspaceWindow) => ({ ...window, paneList: [] })),
    })));
  });
  api.getWindows.mockResolvedValue([]);
  api.getPanes.mockResolvedValue([]);
  api.sendInput.mockResolvedValue({ ok: true });
  api.getStates.mockResolvedValue({});
  api.getAgentDiscovery.mockResolvedValue({ descriptors: [], runs: [], health: [] });
  api.getAgentCatalog.mockResolvedValue([]);
  api.getOrphans.mockResolvedValue([]);
  api.getServerVersion.mockResolvedValue({ current: '0.0.0', latest: '0.0.0', updateAvailable: false });
  api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', errorCode: null });
  api.getWorkspaceCheckpoints.mockResolvedValue([{ id: 'checkpoint-a', status: 'ok' }]);
  api.getWorkspaceRestorePlan.mockResolvedValue(null);
  api.startWorkspaceRestore.mockResolvedValue({ operationId: 'operation-a', status: 'pending' });
  api.getWorkspaceRestoreOperation.mockResolvedValue({ id: 'operation-a', status: 'pending', progress: { completed: 0, total: 1 }, results: [] });
  api.resizeWindow.mockResolvedValue({ ok: true });
  api.resizePane.mockResolvedValue({ ok: true });
  api.getWindowLayout.mockResolvedValue({ layout: '80x24,0,0{40x24,0,0,1,39x24,41,0,2}' });
  api.applyWindowLayout.mockResolvedValue({ ok: true });
  api.restoreWindowSize.mockResolvedValue({ ok: true });
  api.markAgentTerminalNotificationsRead.mockResolvedValue({ ok: true });
  api.fetchDir.mockImplementation(async path => ({path: path || '/home', home:'/home', parent:null, entries:[]}));
  api.gitRepos.mockResolvedValue({repos:[]});
  api.gitStatus.mockResolvedValue({changes:[]});
  api.gitLog.mockResolvedValue({commits:[]});
  api.gitBranches.mockResolvedValue({branches:[]});
  api.fetchDoc.mockResolvedValue({ type: 'markdown', name: '数据现状.md', content: '# 数据现状' });
  push.getNotifications.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  history.replaceState(history.state, '', '#');
});

describe('App Project root navigation', () => {
  it('keeps pinned navigation independent of the temporary drawer and retains the preference on resize', async () => {
    const media = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (query:string) => query === '(min-width: 1024px)' ? media :
      Object.assign(new EventTarget(), {matches:false}));
    const view = await renderApp();
    const app = requiredElement(view.container, '.app');
    const toggle = requiredElement(app, '.desktop-sidebar-toggle');
    const logo = requiredElement(app, '#session-drawer .drawer-brand img');
    expect(logo.nextElementSibling?.textContent).toBe('handmux');
    expect(logo.parentElement?.querySelector('.drawer-settings')).toBeTruthy();
    expect(toggle.parentElement?.firstElementChild).toBe(toggle);
    expect(app.getAttribute('data-sidebar')).toBe('pinned');
    expect(app.querySelector('.drawer-backdrop')).toBeNull();
    expect(api.getOrphans).toHaveBeenCalledTimes(1);
    await flush(16000);
    expect(api.getOrphans).toHaveBeenCalledTimes(1);
    fireEvent.click(toggle);
    expect(app.getAttribute('data-sidebar')).toBe('closed');
    const editor = document.createElement('textarea');
    document.body.append(editor);
    editor.focus();
    const pointer = new Event('pointerover',{bubbles:true});
    Object.defineProperty(pointer,'pointerType',{value:'mouse'});
    fireEvent(toggle,pointer);
    await flush(200);
    expect(app.getAttribute('data-sidebar')).toBe('peek');
    expect(requiredElement(app,'#session-drawer .drawer-brand img')).toBe(logo);
    expect(requiredElement(app,'.desktop-sidebar-toggle')).toBe(toggle);
    expect(document.activeElement).toBe(editor);
    fireEvent.keyDown(editor,{key:'Escape'});
    editor.remove();
    expect(app.getAttribute('data-sidebar')).toBe('closed');
    const resize = (matches:boolean) => act(() => {
      media.matches = matches;
      media.dispatchEvent(new Event('change'));
    });
    resize(false);
    expect(app.querySelector('#session-drawer .drawer-brand img')).toBe(logo);
    fireEvent.click(requiredElement(app,'.hamburger'));
    expect(app.querySelector('.drawer-backdrop.open')).toBeTruthy();
    resize(true);
    expect(app.getAttribute('data-sidebar')).toBe('closed');
    fireEvent.click(requiredElement(app,'.desktop-sidebar-toggle'));
    expect(app.getAttribute('data-sidebar')).toBe('pinned');
    await flush();
  });

  it.each(['desktop', 'mobile', 'tablet'])('places session creation actions in drawer navigation order on %s', async mode => {
    localStorage.setItem('tw_keyboard_mode', mode);
    api.getSessions.mockResolvedValue([{ id: '$17', name: 'demo' }]);
    await renderApp();
    fireEvent.click(requiredElement(document, '.hamburger'));
    await flush();
    fireEvent.click(requiredElement(document, '.drawer-add-session'));
    await flush();
    const dialog = screen.getByRole('dialog', { name: '添加终端会话' });
    const picker = requiredElement(dialog, '.bind-sheet-page-picker');
    const rows = within(picker).getAllByRole('button');
    const desktop = mode === 'desktop';
    expect(rows.map(row => row.textContent)).toEqual(desktop
      ? ['demo', '新建终端', '新建 Agent']
      : ['新建终端', '新建 Agent', 'demo']);
    expect(Array.from(picker.querySelectorAll('.settings-label'), label => label.textContent))
      .toEqual(desktop ? ['已有终端', '新建'] : ['已有终端']);
    const actions = picker.querySelectorAll('.bind-sheet-create-section .bind-session-create');
    expect(actions).toHaveLength(2);
    for (const action of actions) {
      expect(action.querySelectorAll('svg')).toHaveLength(desktop ? 2 : 1);
    }
  });

  it.each(['auto', 'desktop', 'mobile', 'tablet'])('chooses native selection by pointer in %s mode', async mode => {
    localStorage.setItem('tw_keyboard_mode', mode);
    const view = await renderApp();
    const app = requiredElement(view.container, '.app');
    expect(app.dataset.device).toBe(mode === 'auto' ? 'desktop' : mode);
    const samples = document.createElement('div');
    samples.innerHTML = '<div class="chat-scroll"><p>message</p></div><div class="tool-sheet" role="dialog"><pre>log</pre></div>';
    app.append(samples);
    for (const surface of Array.from(samples.children)) {
      for (const pointerType of ['mouse', 'touch', 'mouse', 'pen']) {
        const down = new Event('pointerdown', {bubbles: true, cancelable: true});
        Object.assign(down, {pointerType});
        fireEvent(surface.firstElementChild!, down);
        expect(surface.hasAttribute('data-mouse-selection')).toBe(pointerType === 'mouse');
        expect(down.defaultPrevented).toBe(false);
      }
    }
  });

  it('restores the empty project perspective in the shared shell', async () => {
    localStorage.setItem('hm_project_task_beta', '1');
    localStorage.setItem('hm_root_view', 'project');
    const view = await renderApp();
    expect(view.container.querySelector('.project-root')).toBeNull();
    expect(view.container.querySelector('.project-agent-empty')).toBeTruthy();
    expect(view.container.querySelector('.topbar .session-name')?.textContent).toBe('项目');
    fireEvent.click(within(requiredElement(document, '.topbar')).getByRole('button', {name: '文件'}));
    const files = within(requiredElement(document, '.file-sheet.open'));
    expect(files.getByText('请先在抽屉中打开一个项目。')).toBeTruthy();
    expect(api.fetchPaneCwd).not.toHaveBeenCalled();
    expect(api.fetchDir).not.toHaveBeenCalled();
  });

  it('shows the shared loading view before the remembered project home arrives', async () => {
    const project = {id: 'opening-project', name: 'Opening Project', rootPath: '/work', version: 1};
    const pending = deferred<typeof project>();
    localStorage.setItem('hm_root_view', 'project');
    localStorage.setItem('handmux.drawer.bound-projects', JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection', JSON.stringify({projectId: project.id, roleId: null}));
    projectRoleApi.getProject.mockReturnValueOnce(pending.promise).mockResolvedValue(project);

    const {container} = await renderApp();
    expect(container.querySelector('.app > .lens-boot')?.textContent).toBe('正在加载');
    expect(container.querySelector('.project-agent-empty')).toBeNull();

    await act(async () => pending.resolve(project));
    await flush();
    expect(container.querySelector('.app > .lens-boot')).toBeNull();
    expect(screen.getByRole('region', {name: '项目'})).toBeTruthy();
  });

  it('shows the shared loading view before the remembered terminal arrives', async () => {
    const session = {id: '$73', name: 'opening-terminal'};
    const pane = {id: '%73', active: true, width: 80, height: 24, agent: null};
    const window = {id: '@73', name: 'terminal', active: true, panes: 1, paneList: [pane]};
    const pending = deferred<typeof session[]>();
    localStorage.setItem('hm_root_view', 'session');
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockReturnValue(pending.promise);
    api.getWindows.mockResolvedValue([window]);
    api.getPanes.mockResolvedValue([pane]);

    const {container} = await renderApp();
    expect(container.querySelector('.app > .lens-boot')?.textContent).toBe('正在加载');
    expect(screen.queryByTestId('terminal-pane')).toBeNull();

    await act(async () => pending.resolve([session]));
    await flush();
    expect(container.querySelector('.app > .lens-boot')).toBeNull();
    expect(terminalProps().pane).toBe(pane.id);
  });
});

describe.each(['claude', 'codex', 'pi'])('App %s conversation activity', (agentId) => {
  it.each([
    { activity: 'working', legacy: null, queued: false },
    { activity: 'compacting', legacy: null, queued: false },
    { activity: 'idle', legacy: 'working', queued: false },
    { activity: 'idle', legacy: null, queued: true },
    { activity: 'unknown', legacy: 'working', queued: true },
    { activity: 'waiting', legacy: 'working', queued: true },
  ])('renders authoritative activity $activity over legacy $legacy with queued=$queued', async ({ activity, legacy, queued }) => {
    const pane = { id: '%73', active: true, width: 80, height: 24, command: agentId, cwd: '/work', agent: agentId };
    const run = { agentId, paneId: pane.id, runId: 'activity-run', sessionId: 'activity-session' };
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([pane]);
    api.getStates.mockResolvedValue(legacy ? {
      [pane.id]: { agent: agentId, kind: legacy, session: 'project', window: '@71' },
    } : {});
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: agentId, label: agentId, capabilities: { conversation: true } }],
      runs: [run], health: [],
    });
    conversationApi.discoverAgentConversation.mockResolvedValue({
      session: { agentId: run.agentId, sessionId: run.sessionId }, run,
      viewId: run.sessionId, historyVersion: '1', capabilities: { history: true, live: 'poll', send: ['prompt'] },
    });
    conversationApi.readAgentConversationPage.mockResolvedValue({
      status: 'ok', page: { sessionId: run.sessionId, viewId: run.sessionId,
        historyVersion: '1', hasMore: false, items: [{ id: 'answer', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: 'Previous Claude answer' }] }] },
    });
    controlsApi.readConversationControls.mockImplementation(async () => parseConversationControls({
      activity,
      ...(agentId === 'claude' ? {} : { context: { activity: 'working' } }),
      queue: {
        activity,
        items: queued ? [{ id: 'queued', text: 'Next task', createdAt: 1, state: 'queued' }] : [],
        canSteer: false, canEdit: true, canRemove: true,
      },
      submissions: [],
    }));
    const view = await renderApp();
    expect(screen.getByText('Previous Claude answer')).toBeTruthy();
    expect(controlsInput.enabled).toBe(true);
    expect(controlsApi.readConversationControls).toHaveBeenCalled();
    expect(view.container.querySelector('.chat-typing') !== null).toBe(activity === 'working');
    expect(view.container.querySelector('.chat-compacting') !== null).toBe(activity === 'compacting');
    if (activity === 'compacting') expect(view.container.querySelector('.chat-compacting .chat-typing-dots')).toBeTruthy();
  });
});

describe('App established conversation during server restart', () => {
  const pane = { id: '%73', active: true, width: 80, height: 24, command: 'codex', cwd: '/work', agent: 'codex' };
  const run = { agentId: 'codex', paneId: pane.id, runId: 'before-restart', sessionId: 'session-1' };
  const descriptors = [{ id: 'codex', label: 'Codex', capabilities: {
    conversation: true, conversationContext: true, conversationRestart: true,
  } }];
  async function openConversation(live=false) {
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([pane]);
    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [run], health: [] });
    conversationApi.discoverAgentConversation.mockImplementation(async (activeRun) => ({
      session: { agentId: activeRun.agentId, sessionId: activeRun.sessionId }, run: activeRun,
      viewId: activeRun.sessionId, historyVersion: '1', retryWindow: 'established-retry-window', capabilities: { history: true, live: live?'delta':'poll', send: ['prompt'] },
    }));
    conversationApi.readAgentConversationPage.mockImplementation(async (activeRun) => ({
      status: 'ok', page: { sessionId: activeRun.sessionId, viewId: activeRun.sessionId,
        historyVersion: '1', hasMore: false, items: [{ id: 'message-1', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: `Saved answer ${activeRun.sessionId}` }] }] },
    }));
    const view = await renderApp();
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(controlsInput.enabled).toBe(true);
    return view;
  }

  it.each([true,false])('bounds all steady reads in an ordinary session (chat %s)',async chat=>{
    const check=steadyReads(chat?{tmuxSession:'project',paneId:pane.id,viewId:run.sessionId}:undefined);
    const win={id:'@71',name:'main',active:true,panes:1};
    if(chat) await openConversation(true);
    else {
      localStorage.setItem('tw_bound',JSON.stringify(['project']));
      api.getSessions.mockResolvedValue([{id:'$71',name:'project'}]);
      api.getWindows.mockResolvedValue([win]);
      api.getPanes.mockResolvedValue([{...pane,agent:null,command:'bash'}]);
      await renderApp();
    }
    await check(chat?pane:{...pane,agent:null,command:'bash'},win);
  });

  it('discards a temporary unknown on actual window navigation and return while retaining formal history', async () => {
    const view = await openConversation();
    controlsApi.readConversationControls.mockClear();
    conversationApi.sendAgentConversationMessage.mockResolvedValue({ status: 'unknown' });
    await act(async () => { await conversation.controller!.send('temporary unknown').catch(() => {}); });
    expect(controlsApi.readConversationControls).toHaveBeenCalledTimes(1);
    expect(screen.getByText('temporary unknown')).toBeTruthy();
    const first = { id: '@71', name: 'main', active: true, panes: 1, activePaneId: pane.id };
    const second = { id: '@72', name: 'other', active: false, panes: 1, activePaneId: '%74' };
    api.getWindows.mockResolvedValue([first, second]);
    api.getPanes.mockResolvedValue([{ ...pane, id: '%74', agent: null, command: 'zsh' }]);
    await act(async () => { await windowBarProps().onSelectWindow(second); });
    expect(screen.queryByText('temporary unknown')).toBeNull();
    api.getPanes.mockResolvedValue([pane]);
    await act(async () => { await windowBarProps().onSelectWindow(first); });
    await flush();
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(screen.queryByText('temporary unknown')).toBeNull();
    expect(conversation.controller?.localSubmissions).toEqual([]);
  });

  it('keeps nonempty settled controls idempotent through real App renders and accepted expiry', async () => {
    controlsApi.readConversationControls.mockResolvedValue({
      activity: 'idle', submissions: [],
      queue: { items: [], settled: [{ id: 'historical', nativeId: 'historical-item' }],
        canSteer: false, canEdit: true, canRemove: true },
    });
    const view = await openConversation();
    const input = requiredElement<HTMLTextAreaElement>(view.container, '.chat-composer textarea.cc-text');
    controlsApi.readConversationControls.mockClear();
    fireEvent.change(input, { target: { value: 'temporary' } });
    fireEvent.change(input, { target: { value: 'temporary accepted' } });
    await flush();
    expect(controlsApi.readConversationControls).not.toHaveBeenCalled();

    const send = deferred<{ status: 'accepted' }>();
    conversationApi.sendAgentConversationMessage.mockReturnValue(send.promise);
    await act(async () => { fireEvent.click(requiredElement(view.container, '.chat-composer .cc-send')); });
    expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(1);
    expect(controlsApi.readConversationControls).not.toHaveBeenCalled();
    await act(async () => { send.resolve({ status: 'accepted' }); });
    expect(controlsApi.readConversationControls).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('.chat-composer textarea.cc-text')).toBe(input);
    expect(screen.getByText('temporary accepted')).toBeTruthy();
    await flush(10_000);
    expect(screen.getByText('temporary accepted')).toBeTruthy();
    expect(controlsApi.readConversationControls).toHaveBeenCalledTimes(4);
    await flush(110_000);
    expect(screen.queryByText('temporary accepted')).toBeNull();
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(conversation.controller?.submissionReceipts).toEqual(expect.arrayContaining([
      { id: 'historical', nativeId: 'historical-item' },
    ]));
    expect(controlsApi.readConversationControls).toHaveBeenCalledTimes(26);
  });

  it.each(['queued', 'stale', 'discovery'])('ignores a late %s send response after navigating away and back', async (outcome) => {
    await openConversation();
    const send = deferred<{ status: 'queued' }>();
    const discovery = deferred<{ descriptors: typeof descriptors; runs: typeof run[]; health: [] }>();
    conversationApi.sendAgentConversationMessage.mockReturnValue(send.promise);
    let pending!: Promise<void>;
    act(() => { pending = conversation.controller!.send('old pending send'); });
    expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(1);
    if (outcome === 'discovery') {
      api.getAgentDiscovery.mockClear().mockReturnValueOnce(discovery.promise);
      await act(async () => { send.reject(new ApiError('stale agent run', 409, 'stale agent run')); });
      expect(api.getAgentDiscovery).toHaveBeenCalledTimes(1);
    }

    const first = { id: '@71', name: 'main', active: true, panes: 1, activePaneId: pane.id };
    const second = { id: '@72', name: 'other', active: false, panes: 1, activePaneId: '%74' };
    api.getWindows.mockResolvedValue([first, second]);
    api.getPanes.mockResolvedValue([{ ...pane, id: '%74', agent: null, command: 'zsh' }]);
    await act(async () => { await windowBarProps().onSelectWindow(second); });
    api.getPanes.mockResolvedValue([pane]);
    await act(async () => { await windowBarProps().onSelectWindow(first); });
    await flush();
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();

    controlsApi.readConversationControls.mockClear();
    api.getAgentDiscovery.mockClear();
    await act(async () => {
      if (outcome === 'stale') send.reject(new ApiError('stale agent run', 409, 'stale agent run'));
      else if (outcome === 'discovery') discovery.resolve({
        descriptors, runs: [{ ...run, runId: 'obsolete-discovery' }], health: [],
      });
      else send.resolve({ status: 'queued' });
      await pending;
    });
    expect(api.getAgentDiscovery).not.toHaveBeenCalled();
    expect(controlsApi.readConversationControls).not.toHaveBeenCalled();
    expect(controlsInput.run).toEqual(run);
    expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('old pending send')).toBeNull();
  });

  it('reads controls after an actual send retried on the verified replacement attachment', async () => {
    await openConversation();
    const replacement = { ...run, runId: 'after-restart' };
    const send = deferred<{ status: 'queued' }>();
    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [replacement], health: [] });
    conversationApi.sendAgentConversationMessage
      .mockRejectedValueOnce(new ApiError('stale agent run', 409, 'stale agent run'))
      .mockReturnValueOnce(send.promise);
    let pending!: Promise<void>;
    await act(async () => { pending = conversation.controller!.send('same-session retry'); });
    await flush();
    expect(conversationApi.sendAgentConversationMessage).toHaveBeenNthCalledWith(2, replacement, expect.any(Object));
    expect(controlsApi.readConversationControls).toHaveBeenCalledWith(replacement, expect.any(AbortSignal));

    controlsApi.readConversationControls.mockClear();
    await act(async () => { send.resolve({ status: 'queued' }); await pending; });
    expect(controlsApi.readConversationControls).toHaveBeenCalledTimes(1);
    expect(controlsApi.readConversationControls).toHaveBeenCalledWith(replacement, expect.any(AbortSignal));
  });

  it.each(['request failure', 'empty discovery', 'missing descriptor', 'canonical null', 'null before discovery', 'sessionless run'])(
    'retains content and chat selection through %s and resumes the same session', async (gap) => {
      await openConversation();
      const readPage = conversationApi.readAgentConversationPage.getMockImplementation()!;
      if (gap === 'request failure') {
        api.getAgentDiscovery.mockRejectedValue(new Error('server restarting'));
        api.getPanes.mockRejectedValue(new Error('server restarting'));
        conversationApi.readAgentConversationPage.mockRejectedValue(new Error('server restarting'));
      } else {
        api.getAgentDiscovery.mockResolvedValue({
          descriptors: ['empty discovery', 'missing descriptor'].includes(gap) ? [] : descriptors,
          runs: ['missing descriptor', 'null before discovery'].includes(gap) ? [run]
            : gap === 'sessionless run' ? [{ agentId: 'codex', paneId: pane.id, runId: 'starting' }] : [],
          health: [],
        });
        if (['canonical null', 'null before discovery'].includes(gap)) api.getPanes.mockResolvedValue([{ ...pane, agent: null }]);
      }
      await flush(5_000);
      expect(screen.getByText('Saved answer session-1')).toBeTruthy();
      expect(screen.queryByTestId('terminal-pane')).toBeNull();
      expect(localStorage.getItem(`tw_lens_${pane.id}`)).toBe('chat');
      if (gap !== 'request failure') {
        expect(conversation.controller?.status).toBe('reconnecting');
        await expect(conversation.controller!.send('must not reach an unverified process')).rejects.toThrow();
        expect(conversationApi.sendAgentConversationMessage).not.toHaveBeenCalled();
        expect(controlsInput.run).toBeNull();
        expect(controlsInput.enabled).toBe(false);
      }
      api.getPanes.mockResolvedValue([pane]);
      conversationApi.readAgentConversationPage.mockImplementation(readPage);
      api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [{ ...run, runId: 'after-restart' }], health: [] });
      await flush(10_000);
      expect(conversationApi.discoverAgentConversation).toHaveBeenCalledWith(expect.objectContaining({ runId: 'after-restart' }));
      expect(screen.getByText('Saved answer session-1')).toBeTruthy();
      expect(conversation.controller?.status).toBe('ready');
    },
  );

  it('keeps verified history and the focused composer while activation preparation is pending', async () => {
    const view = await openConversation();
    const composer = screen.getByPlaceholderText('和 Agent 对话…');
    act(() => composer.focus());
    recoveryApi.describeConversationActivation.mockResolvedValue({ state: 'pending' });
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ ...descriptors[0], capabilities: { ...descriptors[0]!.capabilities, conversationActivation: true } }],
      runs: [{ agentId: 'codex', paneId: pane.id, runId: 'connecting' }], health: [],
    });
    await flush(5_000);
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(screen.getByPlaceholderText('和 Agent 对话…')).toBe(composer);
    expect(document.activeElement).toBe(composer);
    expect(view.container.querySelector('.codex-managed-guide')).toBeNull();
    expect(controlsInput.run).toBeNull();
  });

  it('does not publish an old pending discovery after a newer authoritative session', async () => {
    await openConversation();
    const pending = {
      descriptors: [{ ...descriptors[0], capabilities: { ...descriptors[0]!.capabilities, conversationActivation: true } }],
      runs: [{ agentId: 'codex', paneId: pane.id, runId: 'connecting' }], health: [],
    };
    let settle!: (snapshot: typeof pending) => void;
    recoveryApi.describeConversationActivation.mockImplementation(async () => {
      api.getAgentDiscovery.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
      return { state: 'pending' };
    });
    api.getAgentDiscovery.mockResolvedValue(pending);
    await flush(5_000);
    expect(settle).toBeTypeOf('function');
    expect(recoveryApi.describeConversationActivation).toHaveBeenCalled();
    api.getAgentDiscovery.mockResolvedValue({
      descriptors, runs: [{ ...run, runId: 'authoritative-new', sessionId: 'session-2' }], health: [],
    });
    await flush(5_000);
    expect(controlsInput.run).toMatchObject({ runId: 'authoritative-new', sessionId: 'session-2' });
    api.getAgentDiscovery.mockImplementation(() => new Promise(() => {}));
    await act(async () => { settle(pending); await Promise.resolve(); });
    await flush();
    expect(controlsInput.run).toMatchObject({ runId: 'authoritative-new', sessionId: 'session-2' });
  });

  it.each(['codex', 'pi'])('clears old content when discovery verifies a replacement %s session', async (agentId) => {
    await openConversation();
    api.getPanes.mockResolvedValue([{ ...pane, agent: agentId }]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: agentId, label: agentId, capabilities: { conversation: true } }],
      runs: [{ ...run, agentId, runId: 'replacement', sessionId: 'session-2' }], health: [],
    });
    await flush(5_000);
    expect(screen.queryByText('Saved answer session-1')).toBeNull();
    expect(screen.getByText('Saved answer session-2')).toBeTruthy();
    expect(localStorage.getItem(`tw_lens_${pane.id}`)).toBe('chat');
  });

  it('revokes the old lease when /panes identifies a different Agent before discovery catches up', async () => {
    await openConversation();
    api.getPanes.mockResolvedValue([{ ...pane, agent: 'pi' }]);
    await flush(5_000);
    expect(screen.queryByText('Saved answer session-1')).toBeNull();
    await expect(conversation.controller!.send('must not reach Codex')).rejects.toThrow();
    expect(conversation.controller?.items).toEqual([]);
    expect(localStorage.getItem(`tw_lens_${pane.id}`)).toBe('chat');
  });

  it('does not replace established history with a durable takeover receipt during a discovery gap', async () => {
    recoveryApi.getConversationActivationRecovery.mockResolvedValue({
      operationId: 'a'.repeat(64), phase: 'interrupted', state: 'current', canResume: true,
      recovery: { kind: 'codex_resume', sessionId: 'session-1', command: 'handmux codex resume session-1' },
    });
    await openConversation();
    api.getPanes.mockResolvedValue([{ ...pane, agent: null }]);
    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [], health: [] });
    await flush(5_000);
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(conversation.controller?.status).toBe('reconnecting');
    expect(controlsInput.run).toBeNull();
  });

  it('does not resurrect remembered history after explicitly leaving chat for a shell', async () => {
    await openConversation();
    act(() => windowBarProps().onLensChange?.('terminal'));
    api.getPanes.mockResolvedValue([{ ...pane, agent: null }]);
    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [], health: [] });
    await flush(5_000);
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();
    expect(localStorage.getItem(`tw_chat_agent_${pane.id}`)).toBeNull();
    expect(conversation.controller?.items).toEqual([]);
  });

  it('shows restart progress and restores the draft when the original conversation returns', async () => {
    controlsApi.readConversationControls.mockResolvedValue({ context: { activity: 'unknown' } });
    const view = await openConversation();
    const composer = screen.getByPlaceholderText('和 Agent 对话…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'keep this draft' } });
    expect(restartHook.args?.[3]).toBe(pane.id);

    restartHook.result = { status: 'restarting', receipt: null, restart: vi.fn(async () => {}),
      recover: vi.fn(async () => {}), retry: vi.fn() };
    await act(async () => { view.rerender(<App />); });
    expect(screen.getByText('正在重启 Agent')).toBeTruthy();
    expect(view.container.querySelector('.codex-managed-guide-icon.starting')).toBeTruthy();
    expect(screen.queryByPlaceholderText('和 Agent 对话…')).toBeNull();
    expect(screen.queryByText('Saved answer session-1')).toBeNull();

    restartHook.result = { status: 'ready', receipt: null, restart: vi.fn(async () => {}),
      recover: vi.fn(async () => {}), retry: vi.fn() };
    await act(async () => { view.rerender(<App />); });
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect((screen.getByPlaceholderText('和 Agent 对话…') as HTMLTextAreaElement).value).toBe('keep this draft');
    view.unmount();
  });

  it('keeps the conversation mounted when restart was rejected before stopping Codex', async () => {
    restartHook.result = { status: 'error', receipt: null, error: 'Codex process could not be verified',
      restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() };
    await openConversation();

    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(screen.queryByText('无法确定是否完成')).toBeNull();
    expect(screen.getByPlaceholderText('和 Agent 对话…')).toBeTruthy();
  });

  it.each(['loading', 'unknown'])('keeps ordinary verified conversation sendable during restart GET %s', async (status) => {
    const view = await openConversation();
    const composer = screen.getByPlaceholderText('和 Agent 对话…') as HTMLTextAreaElement;
    act(() => composer.focus());
    fireEvent.change(composer, { target: { value: 'ordinary message' } });
    restartHook.result = { status, receipt: null, error: null,
      restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() };
    await act(async () => { view.rerender(<App />); });
    expect(screen.getByPlaceholderText('和 Agent 对话…')).toBe(composer);
    expect(document.activeElement).toBe(composer);
    const send = view.container.querySelector<HTMLButtonElement>('.cc-send');
    expect(send).toBeTruthy();
    expect(send?.disabled).toBe(false);
  });

  it('keeps delivery paused when a failed GET retains an actual pending receipt for the current session', async () => {
    const view = await openConversation();
    fireEvent.change(screen.getByPlaceholderText('和 Agent 对话…'), { target: { value: 'wait for verified recovery' } });
    restartHook.result = { status: 'unknown', receipt: {
      agentId: 'codex', paneId: pane.id, operationId: 'a'.repeat(64),
      phase: 'resuming', state: 'current', canResume: false,
      recovery: { kind: 'codex_resume', sessionId: 'session-1', command: 'handmux codex resume session-1' },
    }, error: null, restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() };
    await act(async () => { view.rerender(<App />); });
    fireEvent.click(requiredElement(view.container, '.cc-send'));
    expect(conversationApi.sendAgentConversationMessage).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('和 Agent 对话…').value).toBe('wait for verified recovery');
  });

  it('does not let an old restart receipt replace a newly verified live conversation', async () => {
    restartHook.result = { status: 'ready', receipt: {
      agentId: 'codex', paneId: pane.id, operationId: 'a'.repeat(64),
      phase: 'stopped', state: 'current', canResume: true,
      recovery: { kind: 'codex_resume', sessionId: 'session-1', command: 'handmux codex resume session-1' },
    }, restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() };
    await openConversation();

    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(screen.queryByText('无法确定是否完成')).toBeNull();
    expect(screen.getByPlaceholderText('和 Agent 对话…')).toBeTruthy();
  });

  it('keeps a resuming restart in progress while the replacement run is being discovered', async () => {
    const view = await openConversation();
    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [], health: [] });
    await flush(5_000);

    restartHook.result = { status: 'error', receipt: {
      agentId: 'codex', paneId: pane.id, operationId: 'b'.repeat(64),
      phase: 'resuming', state: 'current', canResume: false,
      recovery: { kind: 'codex_resume', sessionId: 'session-1', command: 'handmux codex resume session-1' },
    }, restart: vi.fn(async () => {}), recover: vi.fn(async () => {}), retry: vi.fn() };
    await act(async () => { view.rerender(<App />); });

    expect(screen.getByText('正在重启 Agent')).toBeTruthy();
    expect(screen.getByText('如果出现升级或信任提示，自动启动会中断；请前往终端手动确认。')).toBeTruthy();
    expect(screen.queryByRole('heading',{name:'继续原对话'})).toBeNull();

    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [{
      agentId: run.agentId, paneId: run.paneId, runId: 'starting-run',
    }], health: [] });
    await flush(5_000);
    expect(screen.getByText('正在重启 Agent')).toBeTruthy();
    expect(screen.queryByText('Saved answer session-1')).toBeNull();
    expect(screen.queryByPlaceholderText('和 Agent 对话…')).toBeNull();

    api.getAgentDiscovery.mockResolvedValue({ descriptors, runs: [{ ...run, runId: 'after-restart' }], health: [] });
    await flush(5_000);
    expect(screen.getByText('Saved answer session-1')).toBeTruthy();
    expect(screen.queryByRole('heading',{name:'继续原对话'})).toBeNull();
    view.unmount();
  });
});

describe('App live tmux topology recovery', () => {
  const oldSession = { id: '$71', name: 'project' };
  const oldWindow = { id: '@71', name: 'main', active: true, panes: 1 };
  const oldPane = { id: '%73', active: true, width: 80, height: 24, command: 'zsh', cwd: '/work' };
  const newSession = { id: '$1', name: 'project' };
  const newWindow = { id: '@3', name: 'main', active: true, panes: 1 };
  const newPane = { id: '%4', active: true, width: 80, height: 24, command: 'zsh', cwd: '/work' };

  it('switches to a surviving pane when the remembered pane is closed externally', async () => {
    const refreshed = deferred<typeof oldPane[]>();
    localStorage.setItem('tw_keyboard_mode','mobile');
    localStorage.setItem('tw_bound', JSON.stringify([oldSession.name]));
    api.getSessions.mockResolvedValue([oldSession]);
    api.getWindows.mockResolvedValue([oldWindow]);
    api.getPanes
      .mockResolvedValueOnce([oldPane])
      .mockReturnValueOnce(refreshed.promise)
      .mockResolvedValue([newPane]);

    await renderApp();
    expect(screen.getByTestId('terminal-pane').textContent).toBe(oldPane.id);

    refreshed.resolve([{...oldPane,id:'%9',active:false},newPane]);
    await flush();
    expect(screen.getByTestId('terminal-pane').textContent).toBe(newPane.id);
  });

  it.each(['move','last','recreated','restart'])('checks fresh window ownership before restoring after a 404 (%s)', async change => {
    const session = {...oldSession, epoch:'100:200'};
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValue([{session, windows:[
      {...oldWindow,paneList:[{...oldPane,agent:null}]}, ...(change === 'last' ? [] : [newWindow]),
    ]}]);
    await renderApp();
    expect(terminalProps().pane).toBe(oldPane.id);
    api.getSessionTopology.mockResolvedValue(change === 'last'
      ? [{session:{id:'$2',name:'target'},windows:[]}]
      : [{session:change === 'restart' ? {...session,epoch:'200:300'} : change === 'recreated' ? {...session,id:'$3'} : session,
        windows:[{...newWindow,paneList:[{...newPane,agent:null}]}]}]);
    api.getPanes.mockImplementation(async (_id, options) => {
      if (options?.includeWindows === session.id) throw new ApiError('window not found',404);
      return [newPane];
    });
    await flush(5000);
    if (change === 'restart') {
      expect(terminalProps().pane).toBe(newPane.id);
    } else {
      expect(screen.queryByTestId('terminal-pane')).toBeNull();
      expect(screen.getByText('终端或窗口已变化，请刷新后重新选择窗口。')).toBeTruthy();
      expect(JSON.parse(localStorage.getItem('tw_win')!)[session.id]).toBe(oldWindow.id);
    }
  });

  async function openWithEpoch() {
    const session = {...oldSession,epoch:'100:200'};
    const panes = [{...oldPane,agent:null}];
    const windows = [{...oldWindow,paneList:panes}];
    localStorage.setItem('tw_keyboard_mode','desktop');
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValue([{session,windows}]);
    await renderApp();
    const input = screen.getByTestId<HTMLTextAreaElement>('dock-input');
    expect(input.dataset.draftKey).toContain(session.epoch);
    fireEvent.change(input,{target:{value:'previous instance'}});
    api.getSessionTopology.mockClear();
    api.getPanes.mockClear();
    return {session,panes,windows,input};
  }

  it.each(['poll','focus'])('isolates a draft after tmux reuses all ids on %s', async wake => {
    const {session,panes,windows,input} = await openWithEpoch();
    const replacement = {...session,epoch:'300:400'};
    api.getPanes.mockImplementation(async (_id,options) => options?.includeWindows
      ? {windows,panes,epoch:replacement.epoch} : panes);
    api.getSessionTopology.mockResolvedValue([{session:replacement,windows}]);
    if (wake === 'focus') act(() => window.dispatchEvent(new Event('focus')));
    await flush(wake === 'focus' ? 0 : 5000);
    const next = screen.getByTestId<HTMLTextAreaElement>('dock-input');
    expect(next.dataset.draftKey).toContain(replacement.epoch);
    expect(next).not.toBe(input);
    expect(next.value).toBe('');
    expect(api.getPanes).toHaveBeenCalledOnce();
    expect(api.getSessionTopology).toHaveBeenCalledOnce();
  });

  it.each(['100:200',undefined])('keeps a live draft without additional roster reads for layout epoch %s', async epoch => {
    const {panes,windows,input} = await openWithEpoch();
    api.getPanes.mockResolvedValue({panes,windows,epoch});
    await flush(5000);
    expect(screen.getByTestId('dock-input')).toBe(input);
    expect(input.value).toBe('previous instance');
    expect(api.getPanes).toHaveBeenCalledOnce();
    expect(api.getSessionTopology).not.toHaveBeenCalled();
  });

  it('checks the tmux instance on the first identity read after opening from structure', async () => {
    const session = {...oldSession,epoch:'100:200'};
    const replacement = {...session,epoch:'300:400'};
    const panes = [{...oldPane,agent:null}];
    const windows = [{...oldWindow,paneList:panes}];
    localStorage.setItem('tw_keyboard_mode','desktop');
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValueOnce([{session,windows:[{...oldWindow,paneList:[oldPane]}]}])
      .mockResolvedValue([{session:replacement,windows}]);
    api.getPanes.mockImplementation(async (_id,options) => options?.includeWindows
      ? {windows,panes,epoch:replacement.epoch} : panes);
    await renderApp();
    expect(screen.getByTestId('dock-input').dataset.draftKey).toContain(replacement.epoch);
    expect(api.getPanes).toHaveBeenCalledOnce();
  });

  it('uses the legacy array follow-up to detect a changed tmux epoch', async () => {
    const {session,panes,windows} = await openWithEpoch();
    const replacement = {...session,epoch:'300:400'};
    api.getPanes.mockResolvedValue(panes);
    api.getSessionTopology.mockResolvedValue([{session:replacement,windows}]);
    await flush(5000);
    expect(screen.getByTestId('dock-input').dataset.draftKey).toContain(replacement.epoch);
    expect(api.getPanes).toHaveBeenCalledOnce();
  });

  it('retires the old terminal before resolving a confirmed tmux restart', async () => {
    const {session,panes,windows} = await openWithEpoch();
    const pending = deferred();
    api.getPanes.mockResolvedValue({panes,windows,epoch:'300:400'});
    api.getSessionTopology.mockReturnValue(pending.promise);
    await flush(5000);
    expect(screen.queryByTestId('dock-input')).toBeNull();
    pending.resolve([{session:{...session,name:'unrelated',epoch:'300:400'},windows}]);
    await flush();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(screen.getByText('终端或窗口已变化，请刷新后重新选择窗口。')).toBeTruthy();
  });

  it('does not reclaim a newer navigation when a restart lookup resolves late', async () => {
    const {session,panes,windows} = await openWithEpoch();
    const pending = deferred();
    api.getPanes.mockResolvedValue({panes,windows,epoch:'300:400'});
    api.getSessionTopology.mockReturnValue(pending.promise);
    await flush(5000);
    await chooseIndependentSession();
    expect(terminalProps().pane).toBe('%independent');
    pending.resolve([{session:{...session,epoch:'300:400'},windows}]);
    await flush();
    expect(terminalProps().pane).toBe('%independent');
    expect(screen.queryByText('终端或窗口已变化，请刷新后重新选择窗口。')).toBeNull();
  });

  it('reports a changed tmux owner on a rejected reorder and refreshes the original session', async () => {
    const {session,windows} = await openWithEpoch();
    const extended = [...windows,{...newWindow,paneList:[{...newPane,agent:null}]}];
    api.getSessionTopology.mockResolvedValue([{session,windows:extended}]);
    api.swapWindows.mockRejectedValueOnce(new ApiError('changed',409,null,'TMUX_TOPOLOGY_CHANGED'));
    await act(async () => {await roleEntry.drawer!.onReorderWindow!(session,extended.map(w=>w.id),oldWindow.id,1);});
    expect(api.swapWindows).toHaveBeenCalledOnce();
    expect(api.getSessionTopology).toHaveBeenCalledTimes(2);
    expect(windowBarProps().windows.map(w=>w.id)).toEqual(extended.map(w=>w.id));
    expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('请刷新后重新选择窗口');
  });

  it.each(['window','drawer'])('rejects a cached %s target when the layout belongs to another tmux instance', async entry => {
    const {session,windows} = await openWithEpoch();
    const moved = {...newWindow,paneList:[newPane]};
    api.getPanes.mockResolvedValue({panes:[newPane],windows:[moved],epoch:'300:400'});
    await act(async () => {
      if (entry === 'drawer') await roleEntry.drawer!.onSelectSession({session,windows:[...windows,moved],window:moved});
      else await windowBarProps().onSelectWindow(moved);
    });
    expect(terminalProps().pane).toBe(oldPane.id);
    expect(screen.getByText('终端或窗口已变化，请刷新后重新选择窗口。')).toBeTruthy();
  });

  it('lets a local transfer finish following its pane across a concurrent 404', async () => {
    const target = {id:'$2',name:'target'};
    const moving = {...oldWindow,paneList:[{...oldPane,agent:null}]};
    const remaining = {...newWindow,paneList:[{...newPane,agent:null}]};
    const receipt = deferred<string>();
    localStorage.setItem('tw_bound',JSON.stringify([oldSession.name,target.name]));
    api.getSessions.mockResolvedValue([oldSession,target]);
    api.getSessionTopology.mockResolvedValue([
      {session:oldSession,windows:[moving,remaining]},{session:target,windows:[]},
    ]);
    api.transferWindow.mockReturnValue(receipt.promise);
    await renderApp();
    let transfer: Promise<boolean> | undefined;
    act(() => {transfer = roleEntry.drawer!.onTransferWindow!(oldSession,target,moving,undefined,false);});
    await flush();
    api.getSessionTopology.mockResolvedValue([
      {session:oldSession,windows:[remaining]},{session:target,windows:[moving]},
    ]);
    api.getPanes.mockRejectedValueOnce(new ApiError('window not found',404));
    await flush(5000);
    expect(terminalProps().pane).toBe(oldPane.id);
    await act(async () => { receipt.resolve(moving.id); await transfer; });
    expect(roleEntry.drawer!.currentSessionName).toBe(target.name);
    expect(terminalProps().pane).toBe(oldPane.id);
  });

  it('waits for the next poll when the recovery roster is temporarily empty', async () => {
    localStorage.setItem('tw_bound',JSON.stringify([oldSession.name]));
    api.getSessions.mockResolvedValue([oldSession]);
    api.getSessionTopology.mockResolvedValue([{session:oldSession,windows:[
      {...oldWindow,paneList:[{...oldPane,agent:null}]},
    ]}]);
    await renderApp();
    api.getSessions.mockResolvedValue([]);
    api.getSessionTopology.mockResolvedValue([]);
    api.getPanes.mockRejectedValue(new ApiError('window not found',404));
    await flush(5000);
    expect(terminalProps().pane).toBe(oldPane.id);
    api.getSessions.mockResolvedValue([newSession]);
    api.getSessionTopology.mockResolvedValue([{session:newSession,windows:[
      {...newWindow,paneList:[{...newPane,agent:null}]},
    ]}]);
    await flush(5000);
    expect(terminalProps().pane).toBe(newPane.id);
  });

  it('reopens the same session by name after tmux recreates every topology id', async () => {
    const missing = deferred<typeof oldPane[]>();
    localStorage.setItem('tw_bound', JSON.stringify([oldSession.name]));
    api.getSessions.mockResolvedValueOnce([oldSession]).mockResolvedValue([newSession]);
    api.getWindows.mockResolvedValueOnce([oldWindow]).mockResolvedValue([newWindow]);
    api.getPanes
      .mockResolvedValueOnce([oldPane])
      .mockReturnValueOnce(missing.promise)
      .mockResolvedValue([newPane]);

    await renderApp();
    expect(screen.getByTestId('terminal-pane').textContent).toBe(oldPane.id);

    missing.reject(new ApiError('window not found', 404, 'window not found'));
    await flush();
    await flush();

    expect(api.getSessions.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(api.getWindows).toHaveBeenLastCalledWith(newSession.id);
    expect(screen.getByTestId('terminal-pane').textContent).toBe(newPane.id);
  });
});

describe('App document-link transition', () => {
  async function renderDocumentSession() {
    const session = { id: '$docs', name: 'docs' };
    const workspaceWindow = { id: '@docs', name: 'main', active: true, panes: 1 };
    const pane = {
      id: '%docs', active: true, width: 80, height: 24, command: 'codex', cwd: '/work',
      left: 0, top: 0,
    };
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([workspaceWindow]);
    api.getPanes.mockResolvedValue([pane]);
    return renderApp();
  }

  it('reveals a linked document in place of the open web panel', async () => {
    vi.stubGlobal('matchMedia', (query:string) => Object.assign(new EventTarget(), {
      matches: query === '(min-width: 735px)',
    }));
    await renderDocumentSession();
    fireEvent.click(requiredElement(document,'.browser-entry'));
    await flush();
    const app = requiredElement(document,'.app');
    expect(app.dataset.tool).toBe('browser');
    act(() => terminalProps().onDocLinkTap?.({kind:'doc',path:'/work/docs.md'}, 20, 30));
    fireEvent.click(requiredElement(document,'.doclink-open'));
    await flush();
    expect(app.dataset.tool).toBe('files');
    expect(document.querySelectorAll('.desktop-tool-sheet.open')).toHaveLength(1);
    expect(api.fetchDoc).toHaveBeenCalledWith('/work/docs.md');
    expect(requiredElement(document,'.desktop-tool-sheet.open').textContent).toContain('数据现状.md');
  });

  it('dismisses the card and opens a Chinese document once without waiting for popstate', async () => {
    const view = await renderDocumentSession();

    act(() => terminalProps().onDocLinkTap?.(
      { kind: 'doc', path: '/work/数据现状.md' }, 20, 30,
    ));
    const open = requiredElement<HTMLButtonElement>(document, '.doclink-open');
    fireEvent.click(open);
    expect(document.querySelector('.doclink-pop')).toBeNull();
    expect(document.querySelector('.doclink-backdrop')).toBeNull();
    // The mocked history layer has not delivered a Back event.
    expect(api.fetchDoc).toHaveBeenCalledTimes(1);
    await flush();

    expect(api.fetchDoc).toHaveBeenCalledWith('/work/数据现状.md');
    expect(document.querySelector('.file-sheet.open')).toBeTruthy();
    expect(view.baseElement.textContent).toContain('数据现状.md');
  });

  it('keeps the directory picker open when a relative Chinese document is not under the pane cwd', async () => {
    api.fetchDoc.mockRejectedValueOnce(new Error('/api/file -> 404'));
    api.fetchPaneCwd.mockResolvedValue({ cwd: '/work' });
    await renderDocumentSession();

    act(() => terminalProps().onDocLinkTap?.(
      { kind: 'doc', path: './数据现状.md' }, 20, 30,
    ));
    fireEvent.click(requiredElement<HTMLButtonElement>(document, '.doclink-open'));
    await flush();

    expect(api.fetchDoc.mock.calls).toEqual([['/work/数据现状.md']]);
    expect(document.querySelector('.dirpick-card')).toBeTruthy();
    expect(document.body.textContent).toContain('./数据现状.md');
  });

  it('opens a relative document in the live cwd when the previous directory no longer resolves it', async () => {
    localStorage.setItem('tw_pane_base', JSON.stringify({ '%docs': '/old' }));
    api.fetchDoc.mockRejectedValueOnce(new ApiError('file not found', 404));
    api.fetchPaneCwd.mockResolvedValue({ cwd: '/work/new' });
    await renderDocumentSession();

    act(() => terminalProps().onDocLinkTap?.({ kind: 'doc', path: './数据现状.md' }, 20, 30));
    fireEvent.click(requiredElement<HTMLButtonElement>(document, '.doclink-open'));
    await flush();

    expect(api.fetchDoc.mock.calls).toEqual([['/old/数据现状.md'], ['/work/new/数据现状.md']]);
    expect(document.querySelector('.dirpick-card')).toBeNull();
    expect(document.querySelector('.file-sheet.open .doc-md')?.textContent).toContain('数据现状');
  });

  it('starts manual recovery in the live cwd when the relative document is also missing there', async () => {
    api.fetchDoc.mockRejectedValue(new ApiError('file not found', 404));
    api.fetchPaneCwd.mockResolvedValue({ cwd: '/home/new' });
    await renderDocumentSession();

    act(() => terminalProps().onDocLinkTap?.({ kind: 'doc', path: './数据现状.md' }, 20, 30));
    fireEvent.click(requiredElement<HTMLButtonElement>(document, '.doclink-open'));
    await flush();

    expect(api.fetchDoc).toHaveBeenLastCalledWith('/home/new/数据现状.md');
    expect(document.querySelector('.dirpick-card .browse-pick-confirm')?.textContent).toContain('~/new');
  });
});

describe('App project guideline file viewer',()=>{
  const project:Project={id:'guideline-project',name:'Guideline project',description:'Saved description',rootPath:'/project-root',repositoryRoot:null,defaultAgent:null,executionMode:'project-root',version:1,archivedAt:null,createdAt:'now',updatedAt:'now'};
  async function openProjectHome(openedProject = project){
    projectRoleApi.getProject.mockResolvedValue(openedProject);
    localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null,terminalId:null}));
    localStorage.setItem('handmux.project-page-ui.v1',JSON.stringify({[project.id]:{tab:'settings',scrollPositions:{tasks:0,resources:125,settings:320}}}));
    return renderApp();
  }
  function settingsPanel(){
    return requiredElement(screen.getByRole('dialog',{name:'项目设置'}),'.bind-sheet-body');
  }
  async function openSettings(dockedBrowser?: 'page' | 'consent'){
    if (dockedBrowser) {
      vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), {
        matches: query === '(min-width: 735px)' || query === '(min-width: 1024px)',
      }));
      setBrowserAccessEnabled(dockedBrowser === 'page');
    }
    await openProjectHome();
    if (dockedBrowser) {
      fireEvent.click(requiredElement(document, '.browser-entry'));
      await flush();
      const browser = requiredElement(document, '.desktop-tool-sheet.browser-sheet.open');
      expect(browser.classList.contains('browser-consent')).toBe(dockedBrowser === 'consent');
    }
    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));
    await flush();
    const panel=settingsPanel(),draft=within(panel).getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement;
    fireEvent.change(draft,{target:{value:'Keep this unsaved description'}});panel.scrollTop=280;fireEvent.scroll(panel);
    return {panel,draft};
  }
  async function reopenViewer(){
    await chooseIndependentSession();
    fireEvent.click(screen.getByRole('button',{name:'文件'}));await flush();
  }
  it('opens the single project home at the old resource position and updates it after saving settings',async()=>{
    const {container}=await openProjectHome();
    const home=screen.getByRole('region',{name:'项目'});
    expect(home.scrollTop).toBe(125);
    expect(within(home).getByText(project.description)).toBeTruthy();
    expect(within(home).getByRole('region',{name:/^Agent/})).toBeTruthy();
    expect(within(home).getByRole('region',{name:/^终端/})).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText('敬请期待')).toBeNull();
    expect(screen.queryByRole('dialog',{name:'项目设置'})).toBeNull();

    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));await flush();
    const sheet=screen.getByRole('dialog',{name:'项目设置'});
    expect(settingsPanel().scrollTop).toBe(0);
    const saved={...project,name:'Renamed project',description:'Revised description',version:2};
    projectRoleApi.updateProject.mockResolvedValueOnce(saved);
    fireEvent.change(within(sheet).getByRole('textbox',{name:'名称'}),{target:{value:saved.name}});
    fireEvent.change(within(sheet).getByRole('textbox',{name:'描述'}),{target:{value:saved.description}});
    fireEvent.click(within(sheet).getByRole('button',{name:'保存'}));await flush();
    expect(projectRoleApi.updateProject).toHaveBeenCalledWith(project.id,{name:saved.name,description:saved.description},1);
    expect(container.querySelector('.session-name')?.textContent).toBe(saved.name);
    expect(home.textContent).toContain(saved.description);
    fireEvent.click(within(sheet).getByRole('button',{name:'关闭'}));await flush();
    expect(screen.queryByRole('dialog',{name:'项目设置'})).toBeNull();
    expect(screen.getByRole('region',{name:'项目'})).toBe(home);
    expect(home.scrollTop).toBe(125);
  });
  it.each(['mobile','tablet'])('keeps the original project summary on %s', async device => {
    localStorage.setItem('tw_keyboard_mode',device);
    await openProjectHome();
    const overview = screen.getByRole('region',{name:'项目概况'});
    expect(Array.from(overview.querySelectorAll('dd'), node => node.textContent)).toEqual(['0','0']);
    expect(document.querySelector('.project-resource-count')).toBeNull();
  });
  it('shows compact divergence arrows and the latest commit in the project summary', async () => {
    const repositoryRoot = project.rootPath;
    api.gitBranches.mockResolvedValue({branches:[
      {name:'feature', current:false, upstream:'origin/feature', ahead:0, behind:0},
      {name:'main', current:true, upstream:'origin/main', ahead:3, behind:2},
    ]});
    api.gitLog.mockResolvedValue({commits:[{
      hash:'12345678',short:'1234567',subject:'Polish the project layout',author:'Dev',relDate:'2 hours ago',
    }]});
    api.gitWorktree.mockResolvedValue({path:repositoryRoot});
    await openProjectHome({...project,repositoryRoot});

    const overview = within(screen.getByRole('region',{name:'项目概况'}));
    expect(Array.from(document.querySelectorAll('.project-resource-count'),total => total.textContent)).toEqual(['0','0']);
    expect(api.gitBranches).toHaveBeenCalledTimes(1);
    expect(api.gitBranches).toHaveBeenCalledWith(repositoryRoot);
    expect(api.gitLog).toHaveBeenCalledTimes(1);
    expect(api.gitLog).toHaveBeenCalledWith(repositoryRoot,{limit:1});
    expect(overview.getByText('↑3')).toBeTruthy();
    expect(overview.getByText('↓2')).toBeTruthy();
    expect(overview.getByText('Polish the project layout')).toBeTruthy();
    expect(overview.getByText('2 hours ago')).toBeTruthy();
    fireEvent.click(overview.getByRole('button',{name:/main.*Polish the project layout/}));
    await flush();
    expect(requiredElement(document,'.git-sheet.open')).toBeTruthy();
    expect(api.gitWorktree).toHaveBeenCalledWith(repositoryRoot);
  });
  it.each([
    {upstream:'origin/main', upstreamGone:true, showCounts:false},
    {upstream:null, upstreamGone:false, showCounts:false},
    {upstream:'origin/main', upstreamGone:false, showCounts:true},
  ])('shows zero divergence only with an available upstream ($upstream, gone=$upstreamGone)', async ({upstream, upstreamGone, showCounts}) => {
    api.gitBranches.mockResolvedValue({branches:[{name:'main',current:true,upstream,upstreamGone,ahead:0,behind:0}]});
    await openProjectHome({...project,repositoryRoot:project.rootPath});
    const overview = within(screen.getByRole('region',{name:'项目概况'}));
    expect(!!overview.queryByText('↑0')).toBe(showCounts);
    expect(!!overview.queryByText('↓0')).toBe(showCounts);
  });
  it('opens source from Files and returns to the listing when the content check rejects a binary', async () => {
    await openProjectHome();
    api.fetchDir.mockImplementation(async path => ({path: path ?? '/home', home:'/home', parent:null,
      entries:[{name:'Main.java',type:'file'}, {name:'data.bin',type:'file'}, {name:'guide.md',type:'doc'}]}));
    fireEvent.click(within(requiredElement(document,'.topbar')).getByRole('button',{name:'文件'}));
    await flush();
    const files = within(requiredElement(document,'.file-sheet.open'));
    api.fetchDoc.mockResolvedValueOnce({ type:'markdown', name:'guide.md', content:'# Guide' });
    fireEvent.click(files.getByText('guide.md'));
    await flush();
    fireEvent.click(requiredElement(document,'.file-tab-label'));
    await flush();
    for (const status of [415, 413]) {
      const pending = deferred();
      api.fetchDoc.mockReturnValueOnce(pending.promise);
      fireEvent.click(files.getByText('data.bin'));
      await flush();
      expect(document.querySelector('.file-sheet.open .doc-loading')).toBeTruthy();
      await act(async () => pending.reject(new ApiError('unavailable', status)));
      await flush();
      if (status === 415) expect(screen.getByText(/无法按文本预览/)).toBeTruthy();
    }
    api.fetchDoc.mockResolvedValueOnce({ type:'text', name:'Main.java', content:'public class Main {}' });
    fireEvent.click(files.getByText('Main.java'));
    await flush();
    expect(api.fetchDoc).toHaveBeenLastCalledWith(project.rootPath + '/Main.java');
    expect(requiredElement(document,'.doc-text').textContent).toBe('public class Main {}');
  });
  it('keeps one project tool across split, cover, narrow and nested settings views', async () => {
    localStorage.setItem('tw_chat_tone', 'light');
    const tablet = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (query:string) => query === '(min-width: 735px)' ? tablet :
      Object.assign(new EventTarget(), {matches:false}));
    const resize = (matches:boolean) => act(() => {
      tablet.matches = matches;
      tablet.dispatchEvent(new Event('change'));
    });
    await openProjectHome();
    const app = requiredElement(document, '.app');
    const bar = within(requiredElement(app, '.topbar'));
    const tool = (name:string) => bar.getByRole('button',{name});
    const checkToolPortal = (selector: string) => {
      const panel = requiredElement(document, selector);
      expect(panel.closest('.chat-tone-surface')?.getAttribute('data-chat-tone')).toBe('light');
    };
    fireEvent.click(tool('文件'));
    await flush();
    expect(tool('文件').getAttribute('aria-pressed')).toBe('true');
    const files = requiredElement(document,'.desktop-tool-sheet.open');
    checkToolPortal('.file-manager.open');
    const divider = screen.getByRole('separator',{name:'调整工具栏宽度'});
    const resizeWorkspace = (width: number) => {
      vi.stubGlobal('innerWidth', width);
      fireEvent(window, new Event('resize'));
    };
    resizeWorkspace(1600);
    fireEvent.keyDown(divider,{key:'End'});
    expect(localStorage.getItem('tw_desktop_tool_width')).toBe('1280');
    resizeWorkspace(1100);
    expect(divider.getAttribute('aria-valuenow')).toBe('780');
    resizeWorkspace(1600);
    expect(divider.getAttribute('aria-valuenow')).toBe('1280');
    fireEvent.keyDown(divider,{key:'Home'});
    expect(localStorage.getItem('tw_desktop_tool_width')).toBe('320');
    expect(document.querySelector('.desktop-tool-divider button')).toBeNull();
    fireEvent.doubleClick(divider);
    expect(app.dataset.toolExpanded).toBe('true');
    fireEvent.keyDown(divider,{key:'Enter'});
    expect(app.dataset.toolExpanded).toBeUndefined();
    fireEvent.doubleClick(divider);
    fireEvent.click(tool('Git'));
    await flush();
    expect(app.dataset.tool).toBe('git');
    expect(app.dataset.toolExpanded).toBe('true');
    expect(document.querySelectorAll('.desktop-tool-sheet.open')).toHaveLength(1);
    fireEvent.keyDown(window,{key:'Escape'});
    expect(app.dataset.toolExpanded).toBeUndefined();
    resize(false);
    checkToolPortal('.git-sheet.open');
    resize(true);
    expect(app.dataset.tool).toBe('git');
    fireEvent.click(tool('网页预览器'));
    await flush();
    expect(app.dataset.tool).toBe('browser');
    checkToolPortal('.browser-sheet.open');
    fireEvent.click(tool('文件'));
    await flush();
    expect(requiredElement(document,'.desktop-tool-sheet.open')).toBe(files);
    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));await flush();
    fireEvent.click(within(settingsPanel()).getByRole('button', {name:'AGENTS.md'}));
    await flush();
    expect(files.classList.contains('desktop-tool-sheet')).toBe(false);
    fireEvent.click(within(files).getByRole('button',{name:'最小化'}));
    await flush();
    expect(files.classList.contains('desktop-tool-sheet')).toBe(true);
    fireEvent.click(within(screen.getByRole('dialog',{name:'项目设置'})).getByRole('button',{name:'关闭'}));
    await flush();
    expect(app.dataset.tool).toBe('files');
    fireEvent.click(tool('文件'));
    expect(app.dataset.tool).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue('--tool-width')).toBe('');
  });

  it('opens the shared project toolbar on home without a terminal and returns Files to the project directory', async () => {
    await openProjectHome();
    api.fetchDir.mockImplementation(async path => ({path:path ?? '/home', home:'/home', parent:null,
      entries:path === project.rootPath ? [{name:'src', type:'dir'}] : []}));
    const locateProject = async (browser: ReturnType<typeof within>) => {
      fireEvent.click(browser.getByText('src'));
      await flush();
      expect(api.fetchDir).toHaveBeenLastCalledWith('/project-root/src');
      fireEvent.click(browser.getByRole('button', {name:'项目目录'}));
      await flush();
      expect(api.fetchDir).toHaveBeenLastCalledWith('/project-root');
      expect(browser.getByText('src')).toBeTruthy();
    };
    const bar = within(requiredElement(document, '.topbar'));
    const tools = ['想法', '收件箱', '用量', '网页预览器', 'Git', '文件'];
    const gitShell = requiredElement(document, '.git-sheet');
    expect(bar.getAllByRole('button').slice(2).map(button => button.title)).toEqual(tools);
    expect(api.fetchDir).not.toHaveBeenCalled();
    expect(api.gitWorktree).not.toHaveBeenCalled();
    expect(api.gitBranches).not.toHaveBeenCalled();
    expect(api.gitLog).not.toHaveBeenCalled();
    fireEvent.click(bar.getByRole('button', {name:'收件箱'}));
    expect(screen.getByRole('dialog', {name:'收件箱'})).toBeTruthy();
    fireEvent.click(bar.getByRole('button', {name:'收件箱'}));
    fireEvent.click(bar.getByRole('button', {name:'用量'}));
    fireEvent.click(within(screen.getByRole('dialog', {name:'用量'})).getByRole('button', {name:'关闭'}));
    fireEvent.click(bar.getByRole('button', {name:'网页预览器'}));
    expect(document.querySelector('.browser-sheet.open')).toBeTruthy();
    act(() => backButtons.entries.at(-1)?.close());
    await flush();

    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));await flush();
    fireEvent.click(within(settingsPanel()).getByRole('button', {name:'AGENTS.md'}));
    await flush();
    fireEvent.click(screen.getByRole('button', {name:'最小化'}));
    await flush();
    fireEvent.click(within(screen.getByRole('dialog',{name:'项目设置'})).getByRole('button',{name:'关闭'}));await flush();
    fireEvent.click(bar.getByRole('button', {name:'文件'}));
    await flush();
    const files = requiredElement(document,'.file-sheet.open');
    expect(files.querySelector('.file-tab.active .file-tab-name')).toBeNull();
    expect(within(files).getByRole('tab',{name:'目录'}).getAttribute('aria-selected')).toBe('true');
    expect(api.fetchDir).toHaveBeenLastCalledWith(project.rootPath);
    await locateProject(within(files));
    fireEvent.click(within(files).getByRole('button', {name:'最小化'}));
    await flush();

    api.gitWorktree.mockResolvedValue(null);
    api.gitRepos.mockResolvedValue({repos:[{path:'/project-root/api',name:'api'}, {path:'/project-root/web',name:'web'}]});
    fireEvent.click(bar.getByRole('button', {name:'Git'}));
    await flush();
    expect(requiredElement(document,'.git-sheet.open')).toBe(gitShell);
    expect(api.gitRepos).toHaveBeenCalledWith(project.rootPath);
    expect([...document.querySelectorAll('.git-tab-label')].map(label => label.textContent)).toEqual(['api','web']);
    fireEvent.click(within(gitShell).getByRole('button',{name:'绑定仓库'}));
    await flush();
    const picker = within(screen.getByRole('dialog',{name:'选择目录'}));
    await locateProject(picker);
    fireEvent.click(picker.getByRole('button',{name:'关闭'}));
    await flush();
    expect(api.fetchPaneCwd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'收起'}));
    await flush();
    await chooseIndependentSession();
    await flush();
    expect(within(requiredElement(document,'.topbar')).getAllByRole('button').slice(2).map(button => button.title))
      .toEqual(tools.slice(1));
  });
  it.each(['minimize','Back'])('opens a project-root guideline without any terminal and returns by %s with draft and scroll intact',async mode=>{
    const f=await openSettings(),pending=deferred();api.fetchDoc.mockReturnValueOnce(pending.promise);
    expect(api.fetchDoc).not.toHaveBeenCalled();expect(screen.queryByTestId('terminal-pane')).toBeNull();expect(windowBar.props?.projectHome?.active).toBe(true);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    expect(api.fetchDoc).toHaveBeenCalledWith('/project-root/AGENTS.md');expect(document.querySelector('.file-sheet.open .doc-loading')).toBeTruthy();
    expect(document.querySelector('.project-settings-guideline-sheet')).toBeNull();
    await act(async()=>pending.resolve({type:'markdown',name:'AGENTS.md',content:'# Project guidelines\n\nRead **carefully**.'}));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(within(viewer).getByRole('heading',{name:'Project guidelines'})).toBeTruthy();expect(viewer.querySelector('textarea')).toBeNull();expect(within(viewer).getByRole('button',{name:'放大字体'})).toBeTruthy();
    if(mode==='minimize')fireEvent.click(within(viewer).getByRole('button',{name:'最小化'}));
    else act(()=>backButtons.entries.at(-1)?.close()); // The shared harness invokes the active history boundary; FileManager tests use real popstate.
    await flush();expect(document.querySelector('.file-sheet.open')).toBeNull();expect(settingsPanel()).toBe(f.panel);expect(f.panel.scrollTop).toBe(280);expect(f.draft.value).toBe('Keep this unsaved description');expect(roleEntry.drawer!.currentProjectId).toBe(project.id);expect(screen.queryByTestId('terminal-pane')).toBeNull();
    act(()=>backButtons.entries.at(-1)?.close());await flush();
    expect(screen.queryByRole('dialog',{name:'项目设置'})).toBeNull();
    expect(screen.getByRole('region',{name:'项目'}).scrollTop).toBe(125);
  });
  it.each(['Git', '文件', '网页预览器'] as const)('keeps %s behind project settings and its guideline while narrowing', async tool => {
    const split = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (query: string) => query === '(min-width: 735px)' ? split :
      Object.assign(new EventTarget(), {matches: false}));
    const resize = (matches: boolean) => act(() => {
      split.matches = matches;
      split.dispatchEvent(new Event('change'));
    });
    setBrowserAccessEnabled(true);
    await openProjectHome();
    fireEvent.click(within(requiredElement(document,'.topbar')).getByRole('button', {name:tool}));
    await flush();
    const dock = requiredElement(document, '.desktop-tool-sheet.open');
    fireEvent.click(screen.getByRole('button', {name:'项目设置'}));
    await flush();
    api.fetchDoc.mockResolvedValueOnce({ type: 'markdown', name:'AGENTS.md', content:'# Guide' });
    fireEvent.click(within(settingsPanel()).getByRole('button',{name:'AGENTS.md'}));
    await flush();
    resize(false);
    await flush(20);
    expect(document.querySelectorAll('.file-sheet.open')).toHaveLength(1);
    const viewer = requiredElement(document,'.file-sheet.open[role=dialog]');
    expect(within(viewer).getByRole('heading', {name:'Guide'})).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button',{name:'最小化'}));
    await flush();
    expect(document.querySelector('.file-sheet.open')).toBeNull();
    expect(settingsPanel()).toBeTruthy();
    resize(true);
    await flush();
    expect(requiredElement(document, '.desktop-tool-sheet.open')).toBe(dock);
  });
  it.each([
    {wide:false, allowed:true}, {wide:false, allowed:false},
    {wide:true, allowed:true}, {wide:true, allowed:false},
  ])('allows an explicit link above a guideline (wide=$wide, access=$allowed)', async ({wide, allowed}) => {
    setBrowserAccessEnabled(allowed);
    const {panel} = await openSettings(wide ? (allowed ? 'page' : 'consent') : undefined);
    api.fetchDoc.mockResolvedValueOnce({type:'markdown', name:'AGENTS.md', content:'[Site](https://example.org/)'});
    fireEvent.click(within(panel).getByRole('button',{name:'AGENTS.md'}));
    await flush();
    const viewer = requiredElement(document,'.file-sheet.open[role=dialog]');
    fireEvent.click(within(viewer).getByRole('link',{name:'Site'}));
    await flush();
    fireEvent.click(requiredElement(document,'.doclink-open'));
    await flush();
    const browser = requiredElement(document,'.browser-sheet.open');
    expect(browser.classList.contains('browser-consent')).toBe(!allowed);
    expect(browser.classList.contains('desktop-tool-sheet')).toBe(false);
    expect(viewer.hasAttribute('aria-modal')).toBe(false);
    if (!allowed && wide) act(() => backButtons.entries.at(-1)?.close());
    else fireEvent.click(within(browser).getByRole('button', {name:allowed ? '收起' : '取消'}));
    await flush();
    expect(viewer.getAttribute('aria-modal')).toBe('true');
  });
  it.each(['single', 'page', 'consent'] as const)('hands keyboard focus to the guideline reader and restores each settings trigger on close (%s)', async mode => {
    const {panel}=await openSettings(mode === 'single' ? undefined : mode);
    const footer=screen.getByRole('button',{name:'项目设置'});
    const focusFooter=vi.spyOn(footer,'focus');
    const guideline=within(panel).getByRole('button',{name:'AGENTS.md'});
    api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',
      content:'# Guidelines\n\n## Collapsible section\n\n[Folded link](./hidden.md)'});
    guideline.focus();
    fireEvent.click(guideline);await flush(20);

    const viewer=requiredElement(document,'.file-sheet.open:not(.browser-sheet)');
    expect(viewer.getAttribute('role')).toBe('dialog');
    expect(viewer.getAttribute('aria-modal')).toBe('true');
    if (mode !== 'single') expect(document.querySelector('.desktop-tool-sheet.browser-sheet.open')).toBeTruthy();
    expect(focusFooter).not.toHaveBeenCalled();
    const minimize=within(viewer).getByRole('button',{name:'最小化'});
    expect(document.activeElement).toBe(minimize);
    const fold=requiredElement<HTMLElement>(viewer,'.md-fold');
    fireEvent.click(fold);
    const folded=requiredElement<HTMLElement>(viewer,'.md-section-hidden');
    // jsdom does not load the reader stylesheet, so apply the folded block's display rule.
    folded.style.display='none';
    const focusFold=vi.spyOn(fold,'focus');
    const first=within(viewer).getByRole('button',{name:'文件'});
    first.focus();
    const backwardTab=new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true});
    first.dispatchEvent(backwardTab);
    expect(backwardTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(fold);
    expect(focusFold).toHaveBeenCalledWith();
    const forwardTab=new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});
    fold.dispatchEvent(forwardTab);
    expect(forwardTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    fireEvent.click(minimize);await flush(20);
    expect(document.activeElement).toBe(guideline);
    expect(focusFooter).not.toHaveBeenCalled();
    expect(panel.scrollTop).toBe(280);
    fireEvent.click(within(screen.getByRole('dialog',{name:'项目设置'})).getByRole('button',{name:'关闭'}));await flush();
    expect(document.activeElement).toBe(footer);
  });
  it.each(['AGENTS.md', 'CLAUDE.md'])('keeps %s read-only through refresh and self-links until reopened from Files', async name => {
    const {panel} = await openSettings();
    const path = `/project-root/${name}`;
    api.fetchDoc.mockResolvedValue({
      type: 'markdown', name, content: `# Details\n\n[Anchor](#details) [Self](./${name}#details)`,
    });
    api.fetchDir.mockResolvedValue({path: project.rootPath, home: '/home', parent: null, entries: [{name, type: 'doc'}]});
    fireEvent.click(within(panel).getByRole('button', {name})); await flush();
    const viewer = within(requiredElement(document, '.file-sheet.open'));
    expect(viewer.queryByRole('button', {name: '编辑'})).toBeNull();

    fireEvent.click(viewer.getByRole('button', {name: '文件信息'}));
    expect(viewer.queryByRole('button', {name: '编辑'})).toBeNull();
    fireEvent.click(viewer.getByRole('button', {name: '重新加载'})); await flush(300);
    expect(api.fetchDoc).toHaveBeenLastCalledWith(path, null);
    expect(viewer.queryByRole('button', {name: '编辑'})).toBeNull();

    fireEvent.click(viewer.getByRole('link', {name: 'Anchor'}));
    expect(api.fetchDoc).toHaveBeenCalledTimes(2);
    expect(viewer.queryByRole('button', {name: '编辑'})).toBeNull();
    fireEvent.click(viewer.getByRole('link', {name: 'Self'})); await flush();
    expect(api.fetchDoc).toHaveBeenCalledTimes(3);
    expect(api.fetchDoc).toHaveBeenLastCalledWith(path);
    expect(viewer.getByRole('heading', {name: 'Details'})).toBeTruthy();
    expect(viewer.queryByRole('button', {name: '编辑'})).toBeNull();

    fireEvent.click(viewer.getByRole('button', {name: '最小化'})); await flush();
    fireEvent.click(within(screen.getByRole('dialog',{name:'项目设置'})).getByRole('button',{name:'关闭'}));await flush();
    fireEvent.click(within(requiredElement(document, '.topbar')).getByRole('button', {name: '文件'})); await flush();
    fireEvent.click(within(requiredElement(document, '.file-sheet.open .home-pane')).getByRole('button', {name})); await flush();
    expect(viewer.getByRole('button', {name: '编辑'})).toBeTruthy();
  });
  it('keeps the sibling project guideline read-only when followed from a guideline', async () => {
    const {panel} = await openSettings();
    api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',content:'[Other guideline](./CLAUDE.md)'});
    api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'CLAUDE.md',content:'# Other guideline'});
    fireEvent.click(within(panel).getByRole('button',{name:'AGENTS.md'})); await flush();
    const viewer=within(requiredElement(document,'.file-sheet.open'));
    fireEvent.click(viewer.getByRole('link',{name:'Other guideline'})); await flush();
    expect(api.fetchDoc).toHaveBeenLastCalledWith('/project-root/CLAUDE.md');
    expect(viewer.getByRole('heading',{name:'Other guideline'})).toBeTruthy();
    expect(viewer.queryByRole('button',{name:'编辑'})).toBeNull();
  });
  it('opens linked project files in the same managed viewer without changing the dirty project settings',async()=>{
    const f=await openSettings();api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',content:'[Related](docs/readme.md#details)'}).mockResolvedValueOnce({type:'markdown',name:'readme.md',content:'# Details'});
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(within(requiredElement(document,'.file-sheet.open')).getByRole('link',{name:'Related'}));await flush();
    expect(api.fetchDoc.mock.calls.map(([path])=>path)).toEqual(['/project-root/AGENTS.md','/project-root/docs/readme.md']);expect(within(requiredElement(document,'.file-sheet.open')).getByRole('heading',{name:'Details'})).toBeTruthy();expect(roleEntry.drawer!.currentProjectId).toBe(project.id);expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(within(requiredElement(document,'.file-sheet.open')).getByRole('button',{name:'编辑'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();expect(f.draft.value).toBe('Keep this unsaved description');expect(f.panel.scrollTop).toBe(280);
  });
  it('keeps the double-back hint visible alongside an active error', async () => {
    const f = await openSettings();
    api.fetchDoc.mockRejectedValueOnce(new Error('/api/file -> 404'));
    fireEvent.click(within(f.panel).getByRole('button', {name:'CLAUDE.md'}));
    await flush();
    act(() => exitGuard.hint(true));
    expect(document.querySelector('.exit-toast.alongside-action')).toBeTruthy();
    expect(document.querySelector('.action-toast.is-error')).toBeTruthy();
    act(() => exitGuard.hint(false));
    expect(document.querySelector('.exit-toast')).toBeNull();
    expect(document.querySelector('.action-toast.is-error')).toBeTruthy();
  });
  it.each([[404,'文件不存在'],[403,'打开失败，请重试']] as const)('uses the standard file failure feedback for %s and never leaves a loading tab',async(status,message)=>{
    const f=await openSettings();api.fetchDoc.mockRejectedValueOnce(new Error(`/api/file -> ${status}`));fireEvent.click(within(f.panel).getByRole('button',{name:'CLAUDE.md'}));await flush();await flush();
    expect(api.fetchDoc).toHaveBeenCalledWith('/project-root/CLAUDE.md');expect(document.querySelector('.file-sheet.open')).toBeNull();expect(document.querySelector('.doc-loading')).toBeNull();expect(document.querySelector('.file-tab-name')?.textContent).not.toBe('CLAUDE.md');expect(requiredElement(document,'.action-toast.is-error').textContent).toBe(message);expect(f.draft.value).toBe('Keep this unsaved description');expect(f.panel.scrollTop).toBe(280);
  });
  it('closes the old viewer and draft when switching projects during a pending read',async()=>{
    const f=await openSettings(),pending=deferred();api.fetchDoc.mockReturnValueOnce(pending.promise);fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    const next={...project,id:'next-guidelines',name:'Next project',rootPath:'/next'};projectRoleApi.getProject.mockResolvedValue(next);localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id,next.id]));await act(async()=>roleEntry.drawer!.onSelectProject!(next));await flush();
    await act(async()=>pending.resolve({type:'markdown',name:'AGENTS.md',content:'# Late old content'}));await flush();
    expect(document.querySelector('.file-sheet.open')).toBeNull();expect(roleEntry.drawer!.currentProjectId).toBe(next.id);expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(screen.queryByRole('dialog',{name:'项目设置'})).toBeNull();
    expect(screen.getByRole('region',{name:'项目'}).scrollTop).toBe(0);
    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));await flush();
    expect((within(settingsPanel()).getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement).value).toBe(next.description);
  });
  it.each([404,403])('keeps the newer project viewer and settings when an older read fails with %s',async status=>{
    const f=await openSettings(),pending=deferred();api.fetchDoc.mockReturnValueOnce(pending.promise);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    const next={...project,id:'next-guidelines',name:'Next project',rootPath:'/next'};
    projectRoleApi.getProject.mockResolvedValue(next);localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id,next.id]));
    await act(async()=>roleEntry.drawer!.onSelectProject!(next));await flush();
    fireEvent.click(screen.getByRole('button',{name:'项目设置'}));await flush();
    const panel=settingsPanel(),draft=within(panel).getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement;
    fireEvent.change(draft,{target:{value:'Unsaved next project description'}});panel.scrollTop=190;fireEvent.scroll(panel);
    api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'CLAUDE.md',content:'# Current B guide'});
    fireEvent.click(within(panel).getByRole('button',{name:'CLAUDE.md'}));await flush();
    expect(within(requiredElement(document,'.file-sheet.open')).getByRole('heading',{name:'Current B guide'})).toBeTruthy();
    await act(async()=>pending.reject(new Error(`/api/file -> ${status}`)));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');
    expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('CLAUDE.md');
    expect(within(viewer).getByRole('heading',{name:'Current B guide'})).toBeTruthy();
    expect(roleEntry.drawer!.currentProjectId).toBe(next.id);expect(draft.value).toBe('Unsaved next project description');expect(panel.scrollTop).toBe(190);
    expect(document.querySelector('.action-toast.is-error')).toBeNull();expect(viewer.querySelector('.doc-loading')).toBeNull();
    expect([...viewer.querySelectorAll('.file-tab-name')].map(node=>node.textContent)).not.toContain('AGENTS.md');
  });
  it.each(['pending','ready'] as const)('does not close a newer %s read of the same path after the old read fails',async state=>{
    const f=await openSettings(),old=deferred(),current=deferred();api.fetchDoc.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    const finishCurrent=async()=>{await act(async()=>current.resolve({type:'markdown',name:'AGENTS.md',content:'# New same-path guide'}));await flush();};
    if(state==='ready')await finishCurrent();
    await act(async()=>old.reject(new Error('/api/file -> 404')));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('AGENTS.md');
    if(state==='pending'){expect(viewer.querySelector('.doc-loading')).toBeTruthy();await finishCurrent();}
    expect(within(viewer).getByRole('heading',{name:'New same-path guide'})).toBeTruthy();expect(document.querySelector('.action-toast.is-error')).toBeNull();
    expect(roleEntry.drawer!.currentProjectId).toBe(project.id);expect(f.draft.value).toBe('Keep this unsaved description');expect(f.panel.scrollTop).toBe(280);
  });
  it('does not overwrite a newer same-path read with an older successful response',async()=>{
    const f=await openSettings(),old=deferred();api.fetchDoc.mockReturnValueOnce(old.promise).mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',content:'# New same-path guide'});
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    await act(async()=>old.resolve({type:'markdown',name:'AGENTS.md',content:'# Old same-path guide'}));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('AGENTS.md');
    expect(within(viewer).getByRole('heading',{name:'New same-path guide'})).toBeTruthy();expect(within(viewer).queryByRole('heading',{name:'Old same-path guide'})).toBeNull();
  });
  it('keeps an existing tab selected after switching away from a pending read that later fails',async()=>{
    const f=await openSettings(),pending=deferred(),current={type:'markdown',name:'CLAUDE.md',content:'# Existing current guide'};
    api.fetchDoc.mockResolvedValueOnce(current);fireEvent.click(within(f.panel).getByRole('button',{name:'CLAUDE.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    api.fetchDoc.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(current);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(within(requiredElement(document,'.file-sheet.open')).getByText('CLAUDE.md',{selector:'.file-tab-name'}));await flush();
    await act(async()=>pending.reject(new Error('/api/file -> 404')));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('CLAUDE.md');
    expect(within(viewer).getByRole('heading',{name:'Existing current guide'})).toBeTruthy();expect(document.querySelector('.action-toast.is-error')).toBeNull();
    expect(roleEntry.drawer!.currentProjectId).toBe(project.id);expect(f.draft.value).toBe('Keep this unsaved description');expect(f.panel.scrollTop).toBe(280);
  });
  it.each((['activate','reopen'] as const).flatMap(entry=>(['failure','success'] as const).map(late=>({entry,late}))))('keeps $entry refresh ownership when the initial read settles with $late',async({entry,late})=>{
    const f=await openSettings(),old=deferred();api.fetchDoc.mockReturnValueOnce(old.promise);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    if(entry==='activate'){
      fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
      api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'CLAUDE.md',content:'# B guide'});
      fireEvent.click(within(f.panel).getByRole('button',{name:'CLAUDE.md'}));await flush();
    }else{fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();}
    api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',content:'# Refreshed current guide'});
    if(entry==='activate')fireEvent.click(within(requiredElement(document,'.file-sheet.open')).getByText('AGENTS.md',{selector:'.file-tab-name'}));
    else await reopenViewer();
    await flush();expect(within(requiredElement(document,'.file-sheet.open')).getByRole('heading',{name:'Refreshed current guide'})).toBeTruthy();
    const currentProjectId=roleEntry.drawer!.currentProjectId;
    await act(async()=>late==='failure'?old.reject(new Error('/api/file -> 404')):old.resolve({type:'markdown',name:'AGENTS.md',content:'# Obsolete initial guide'}));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('AGENTS.md');
    expect(within(viewer).getByRole('heading',{name:'Refreshed current guide'})).toBeTruthy();expect(document.querySelector('.action-toast.is-error')).toBeNull();
    expect(roleEntry.drawer!.currentProjectId).toBe(currentProjectId);
    if(entry==='activate'){expect(f.draft.value).toBe('Keep this unsaved description');expect(f.panel.scrollTop).toBe(280);}
  });
  it('cleans a loading tab when its takeover refresh fails before the initial read settles',async()=>{
    const f=await openSettings(),old=deferred();api.fetchDoc.mockReturnValueOnce(old.promise);
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    api.fetchDoc.mockRejectedValueOnce(new Error('/api/file -> 403'));await reopenViewer();
    try{expect(document.querySelector('.doc-loading')).toBeNull();expect([...document.querySelectorAll('.file-tab-name')].map(node=>node.textContent)).not.toContain('AGENTS.md');}
    finally{await act(async()=>old.reject(new Error('/api/file -> 404')));await flush();}
    expect(document.querySelector('.action-toast.is-error')).toBeNull();expect(f.panel.isConnected).toBe(false);
  });
  it('retains ready last-good content when a refresh fails',async()=>{
    const f=await openSettings();api.fetchDoc.mockResolvedValueOnce({type:'markdown',name:'AGENTS.md',content:'# Last-good guide'});
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    api.fetchDoc.mockRejectedValueOnce(new Error('/api/file -> 403'));await reopenViewer();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('AGENTS.md');
    expect(within(viewer).getByRole('heading',{name:'Last-good guide'})).toBeTruthy();expect(viewer.querySelector('.doc-loading')).toBeNull();expect(document.querySelector('.action-toast.is-error')).toBeNull();
  });
  it.each(['open','refresh'] as const)('keeps the latest image URL after stale %s bytes and a not-modified refresh',async source=>{
    const revoke=vi.fn();vi.stubGlobal('URL',class extends URL{static revokeObjectURL=revoke;});
    const f=await openSettings(),old=deferred();api.fetchDoc.mockResolvedValue({type:'markdown',name:'AGENTS.md',content:'[Image](guide.png)'});
    fireEvent.click(within(f.panel).getByRole('button',{name:'AGENTS.md'}));await flush();
    const select=async(name:string)=>{fireEvent.click(within(requiredElement(document,'.file-sheet.open')).getByText(name,{selector:'.file-tab-name'}));await flush();};
    if(source==='open')api.fetchImageUrl.mockReturnValueOnce(old.promise);
    else api.fetchImageUrl.mockResolvedValueOnce({url:'blob:initial',mtimeMs:1});
    fireEvent.click(within(requiredElement(document,'.file-sheet.open')).getByRole('link',{name:'Image'}));await flush();
    await select('AGENTS.md');
    if(source==='refresh'){
      api.fetchImageUrl.mockReturnValueOnce(old.promise);await select('guide.png');await select('AGENTS.md');
    }
    api.fetchImageUrl.mockResolvedValueOnce({url:'blob:current',mtimeMs:2});await select('guide.png');
    await act(async()=>old.resolve({url:'blob:stale',mtimeMs:0}));await flush();
    const viewer=requiredElement(document,'.file-sheet.open');expect(viewer.querySelector('.file-tab.active .file-tab-name')?.textContent).toBe('guide.png');
    expect(viewer.querySelector('img')?.getAttribute('src')).toBe('blob:current');expect(revoke).toHaveBeenCalledWith('blob:stale');expect(revoke).not.toHaveBeenCalledWith('blob:current');
    if(source==='refresh')expect(revoke).toHaveBeenCalledWith('blob:initial');
    fireEvent.click(screen.getByRole('button',{name:'最小化'}));await flush();
    api.fetchImageUrl.mockResolvedValueOnce({notModified:true});await reopenViewer();
    expect(api.fetchImageUrl).toHaveBeenLastCalledWith('/project-root/guide.png',2);expect(viewer.querySelector('img')?.getAttribute('src')).toBe('blob:current');expect(revoke).not.toHaveBeenCalledWith('blob:current');
    fireEvent.click(requiredElement(viewer,'.file-tab.active .file-tab-x'));await flush();expect(revoke.mock.calls.filter(([url])=>url==='blob:current')).toHaveLength(1);
  });
});

describe('App visible-pane acknowledgement', () => {
  it('keeps a pane unread while a full-screen tool obscures the Session workspace', async () => {
    const session = { id: '$visible', name: 'visible' };
    const workspaceWindow = { id: '@visible', name: 'main', active: true, panes: 1 };
    const pane = {
      id: '%visible', active: true, width: 80, height: 24, command: 'codex', cwd: '/repo',
      left: 0, top: 0,
    };
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([workspaceWindow]);
    api.getPanes.mockResolvedValue([pane]);
    api.getStates.mockResolvedValue({});
    await renderApp();
    push.clearPaneNotification.mockReset();
    api.markAgentTerminalNotificationsRead.mockClear();

    act(() => overlayActivity.set(true));
    api.getStates.mockResolvedValue({
      [pane.id]: {
        session: session.name, window: workspaceWindow.id, windowName: workspaceWindow.name,
        kind: 'done', msg: 'finished behind settings', ts: 10,
        terminalUnread: true, terminalNotificationId: 'notification-visible',
      },
    });
    await flush(5_000);

    expect(push.clearPaneNotification).not.toHaveBeenCalledWith(pane.id);
    expect(api.markAgentTerminalNotificationsRead).not.toHaveBeenCalled();

    act(() => overlayActivity.set(false));
    await flush();
    expect(push.clearPaneNotification).toHaveBeenCalledWith(pane.id);
    expect(api.markAgentTerminalNotificationsRead)
      .toHaveBeenCalledWith(['notification-visible']);
  });
});

describe('App navigation identity projection', () => {
  it.each([{}, {agentIdentityPending:true}, {agent:null}])('preserves startup identity uncertainty and canonical shell (%j)', async hint => {
    localStorage.setItem('tw_bound',JSON.stringify(['current']));
    api.getSessions.mockResolvedValue([{id:'$7',name:'current'}]);
    api.getWindows.mockResolvedValue([{id:'@1',name:'main',active:true,panes:1,activePaneId:'%1'}]);
    api.getPanes.mockResolvedValue([{id:'%1',active:true,width:80,...hint}]);
    if ('agentIdentityPending' in hint) api.getStates.mockResolvedValue({'%1':{window:'@1',agent:'codex'}});
    await renderApp();
    expect(windowBarProps().currentWindowId).toBe('@1');
    if ('agent' in hint) expect(windowBarProps().windowAgents?.['@1']).toBeNull();
    else expect(windowBarProps().windowAgents?.['@1']).toBeUndefined();
  });
});

describe('App automatic navigation identities', () => {
  beforeEach(() => localStorage.setItem('tw_keyboard_mode','mobile'));
  const session = {id:'$7',name:'current'};
  const firstPane = {id:'%1',command:'zsh',active:true,width:80,height:24};
  const otherPane = {id:'%2',command:'node',active:true,width:80,height:24};
  const windows = [{id:'@1',name:'main',panes:1,active:true,activePaneId:'%1',paneList:[firstPane]},
    {id:'@2',name:'other',panes:1,activePaneId:'%2',paneList:[otherPane]}];
  const configure = () => {
    windowBar.renderNavigation = true;
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue(windows);
    api.getSessionTopology.mockResolvedValue([{session,windows}]);
  };

  it('selects a desktop sibling through the title while retaining the host navigation identity', async () => {
    localStorage.setItem('tw_keyboard_mode','desktop');
    configure();
    api.getPanes.mockImplementation(async id => id === '@2' ? [{...otherPane,agent:'codex'}] : [{...firstPane,agent:null}]);
    const view = await renderApp();
    const slot = requiredElement(view.container, '#desktop-window-slot');
    fireEvent.click(requiredElement(slot, '.window-picker-trigger'));
    expect(slot.querySelector('[data-win="@2"] .agent-mark')).toBeTruthy();
    expect(terminalProps().pane).toBe('%1');
    fireEvent.click(requiredElement(slot, '[data-win="@2"]'));
    await flush();
    expect(terminalProps().pane).toBe('%2');
    expect(slot.querySelector('.dd-menu')).toBeNull();
    expect(requiredElement(slot,'.window-picker-trigger').textContent).toContain('other');
  });

  it('uses fresh identity after a structural selection and a foreground wake, sharing only timer reads', async () => {
    configure();
    let stale = true;
    const selectedRead = () => api.getPanes.mock.calls.filter(([id, options]) =>
      id === '@2' && options?.onReadStart).at(-1)?.[1];
    api.getPanes.mockImplementation(async (id, options) => {
      if (id !== '@2') return [{...firstPane, agent: null}];
      if (options?.identity === false) return [{...otherPane, agentIdentityPending: true}];
      if (!options?.fresh && stale) return [{...otherPane, id: '%old', agent: null}];
      return [{...otherPane, agent: null}];
    });
    const view = await renderApp();
    expect(api.getPanes).toHaveBeenCalledWith('@1', expect.objectContaining({fresh: true}));
    fireEvent.click(requiredElement(view.container, '[data-win="@2"]'));
    await flush();
    expect(terminalProps().pane).toBe('%2');
    expect(selectedRead()).toMatchObject({fresh: true});
    stale = false;
    await flush(5_000);
    expect(selectedRead()).toMatchObject({fresh: false});
    stale = true;
    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(terminalProps().pane).toBe('%2');
    expect(selectedRead()).toMatchObject({fresh: true});
  });

  it.each([null,'codex','future-agent'])('shows an unclicked window identity %s without delaying the terminal', async agent => {
    configure();
    const background = deferred();
    api.getPanes.mockImplementation(async id => id === '@2' ? background.promise : [{...firstPane,agent:null}]);
    const view = await renderApp();
    const terminal = screen.getByTestId('terminal-pane');
    const dock = screen.getByTestId('dock-input');
    expect(windowBarProps().currentWindowId).toBe('@1');
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark, [data-win="@2"] .agent-mark')).toBeNull();
    expect(api.getPanes).toHaveBeenCalledWith('@2');
    await act(async () => { background.resolve([{...otherPane,agent}]); });
    await flush();
    const mark = view.container.querySelector(`[data-win="@2"] .${agent === null ? 'terminal-mark' : 'agent-mark'}`);
    expect(mark).not.toBeNull();
    expect(windowBarProps().currentWindowId).toBe('@1');
    expect(screen.getByTestId('terminal-pane')).toBe(terminal);
    expect(screen.getByTestId('dock-input')).toBe(dock);
  });

  it.each((['drawer','window'] as const).flatMap(entry => [null,'codex','future-agent'].map(agent => ({entry,agent}))))(
    'retains confirmed $agent navigation identity through real $entry selection while canonical identity is pending', async ({entry,agent}) => {
    configure();
    const canonical = deferred();
    let selected = false;
    api.getPanes.mockImplementation(async (id,options) => {
      if (id !== '@2') return [{...firstPane,agent:null}];
      if (options?.identity === false) { selected = true; return [{...otherPane,agentIdentityPending:true}]; }
      return selected ? canonical.promise : [{...otherPane,agent}];
    });
    const view = await renderApp();
    const mark = agent === null ? 'terminal-mark' : 'agent-mark';
    if (entry === 'drawer') {
      fireEvent.click(requiredElement(document,'.hamburger')); await flush();
      expect(document.querySelector(`[data-window-id="@2"] .${mark}`)).not.toBeNull();
      fireEvent.click(requiredElement(document,'[data-window-id="@2"]'));
    } else fireEvent.click(requiredElement(view.container,'[data-win="@2"]'));
    await flush();
    expect(api.getPanes).toHaveBeenCalledWith('@2',{fresh:true,identity:false,includeWindows:session.id});
    expect(windowBarProps().currentWindowId).toBe('@2');
    expect(terminalProps().pane).toBe('%2');
    expect(view.container.querySelector(`[data-win="@2"] .${mark}`)).not.toBeNull();
    expect(roleEntry.drawer!.currentPanes).toEqual([expect.objectContaining({id:'%2',agent})]);
    expect(windowBarProps().currentAgent).toBeNull();
    expect(controlsInput.enabled).toBe(false);
    const terminal = screen.getByTestId('terminal-pane');
    const dock = screen.getByTestId('dock-input');
    const nextAgent = agent === null ? 'future-agent' : null;
    await act(async () => {canonical.resolve([{...otherPane,agent:nextAgent}]);});
    await flush();
    expect(view.container.querySelector(`[data-win="@2"] .${nextAgent === null ? 'terminal-mark' : 'agent-mark'}`)).not.toBeNull();
    expect(view.container.querySelector(`[data-win="@2"] .${mark}`)).toBeNull();
    expect(roleEntry.drawer!.currentPanes).toEqual([expect.objectContaining({agent:nextAgent})]);
    expect(screen.getByTestId('terminal-pane')).toBe(terminal);
    expect(screen.getByTestId('dock-input')).toBe(dock);
  });

  it.each((['inconclusive','management','rename','swap'] as const).flatMap(publication => [null,'future-agent'].map(agent => ({publication,agent}))))(
    'retains $agent navigation identity after $publication publication following a real selection', async ({publication,agent}) => {
    configure();
    const canonical = deferred();let selected = false;
    api.getPanes.mockImplementation(async (id,options) => {
      if (id !== '@2') return [{...firstPane,agent:null}];
      if (options?.identity === false) {selected=true;return [{...otherPane,agentIdentityPending:true}];}
      return selected ? canonical.promise : [{...otherPane,agent}];
    });
    const view = await renderApp();
    fireEvent.click(requiredElement(view.container,'[data-win="@2"]'));await flush();
    const selector = `[data-win="@2"] .${agent === null ? 'terminal-mark' : 'agent-mark'}`;
    expect(view.container.querySelector(selector)).not.toBeNull();
    const terminal = screen.getByTestId('terminal-pane'),dock = screen.getByTestId('dock-input');
    try {
      if (publication === 'inconclusive') {
        await act(async () => {canonical.resolve([otherPane]);});await flush();
      } else {
        api.getWindows.mockResolvedValue(windows.map(({paneList:_paneList,...window}) => window));
        await act(async () => {await windowBarProps().onManageWindow(windows[1]!);});await flush();
        expect(view.container.querySelector(selector)).not.toBeNull();
        if (publication === 'rename') {
          api.renameWindow.mockResolvedValue(undefined);
          fireEvent.click(screen.getByRole('button',{name:'重命名'}));await flush();
          fireEvent.change(requiredElement(document,'.settings-card .bind-input'),{target:{value:'renamed'}});
          fireEvent.click(requiredElement(document,'.settings-card .bind-confirm'));await flush();
          expect(api.renameWindow).toHaveBeenCalledWith('@2','renamed');
        } else if (publication === 'swap') {
          api.swapWindows.mockImplementationOnce(async () => {
            api.getSessionTopology.mockResolvedValue([{session,windows:[...windows].reverse()}]);
          });
          fireEvent.click(screen.getByRole('button',{name:'上移'}));await flush();
          expect(api.swapWindows).toHaveBeenCalledWith('@1','@2',session);
          expect(windowBarProps().windows.map(item => item.id)).toEqual(['@2','@1']);
        }
      }
      expect(windowBarProps().currentWindowId).toBe('@2');
      expect(view.container.querySelector(selector)).not.toBeNull();
      expect(roleEntry.drawer!.currentPanes).toEqual([expect.objectContaining({id:'%2',agent})]);
      expect(windowBarProps().currentAgent).toBeNull();expect(controlsInput.enabled).toBe(false);
      expect(screen.getByTestId('terminal-pane')).toBe(terminal);expect(screen.getByTestId('dock-input')).toBe(dock);
    } finally {
      await act(async () => {canonical.resolve([{...otherPane,agent:null}]);});await flush();
    }
  });

  it.each(['structural','pending','agent'] as const)('merges Drawer canonical fields with the existing %s App outline on real selection', async appIdentity => {
    configure();
    const canonical = deferred();let selected = false;let reads = 0;
    api.getPanes.mockImplementation(async (id,options) => {
      if (id !== '@2') return [{...firstPane,agent:null}];
      if (options?.identity === false) {selected=true;return [{...otherPane,agentIdentityPending:true}];}
      if (selected) return canonical.promise;
      return ++reads === 1 ? [{...otherPane,...(appIdentity === 'pending' ? {agentIdentityPending:true}
        : appIdentity === 'agent' ? {agent:'codex'} : {})}] : [{...otherPane,agent:null}];
    });
    const view = await renderApp();
    expect(windowBarProps().windowAgents?.['@2']).toBe(appIdentity === 'agent' ? 'codex' : undefined);
    fireEvent.click(requiredElement(document,'.hamburger')); await flush();
    expect(document.querySelector('[data-window-id="@2"] .terminal-mark')).not.toBeNull();
    fireEvent.click(requiredElement(document,'[data-window-id="@2"]')); await flush();
    expect(windowBarProps().currentWindowId).toBe('@2');
    const expectedMark = appIdentity === 'structural' ? 'terminal-mark' : appIdentity === 'agent' ? 'agent-mark' : null;
    const mark = view.container.querySelector('[data-win="@2"] .terminal-mark, [data-win="@2"] .agent-mark');
    if (expectedMark) expect(mark?.classList.contains(expectedMark)).toBe(true);
    else expect(mark).toBeNull();
    expect(windowBarProps().currentAgent).toBeNull();expect(controlsInput.enabled).toBe(false);
    await act(async () => {canonical.resolve([{...otherPane,agent:null}]);}); await flush();
  });

  it.each(['unknown','command','pane','explicit-pending'] as const)('does not retain a stale identity for %s through a real Drawer click', async change => {
    configure();
    let selected = false;
    const canonical = deferred();
    const structural = {...otherPane,...(change === 'command' ? {command:'sh'} : change === 'pane' ? {id:'%3'} : {}),agentIdentityPending:true};
    api.getPanes.mockImplementation(async (id,options) => {
      if (id !== '@2') return [{...firstPane,agent:null}];
      if (options?.identity === false) {selected = true;return [structural];}
      return selected ? canonical.promise : [change === 'unknown' ? otherPane : {...otherPane,agent:null}];
    });
    const view = await renderApp();
    if (change === 'explicit-pending') expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
    fireEvent.click(requiredElement(document,'.hamburger')); await flush();
    fireEvent.click(requiredElement(document,'[data-window-id="@2"]')); await flush();
    expect(windowBarProps().currentWindowId).toBe('@2');
    if (change === 'explicit-pending') {
      expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
      await act(async () => {canonical.resolve([{...otherPane,agentIdentityPending:true}]);}); await flush();
    }
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark, [data-win="@2"] .agent-mark')).toBeNull();
    expect(windowBarProps().currentAgent).toBeNull();
    expect(controlsInput.enabled).toBe(false);
    expect(roleEntry.drawer!.currentPanes).toEqual([expect.objectContaining({id:structural.id,agentIdentityPending:true})]);
    // Drawer may also have a background request awaiting this reply; release its shared read slot.
    if (change !== 'explicit-pending') {
      await act(async () => {canonical.resolve([{...structural,agentIdentityPending:false,agent:null}]);});
      await flush();
    }
  });

  it('retries failed/unknown background identity on a later refresh without inventing shell', async () => {
    configure();
    let attempts = 0;
    api.getPanes.mockImplementation(async id => {
      if (id !== '@2') return [{...firstPane,agent:null}];
      attempts++;
      if (attempts === 1) throw new Error('probe unavailable');
      return attempts === 2 ? [otherPane] : [{...otherPane,agent:null}];
    });
    const view = await renderApp();
    expect(attempts).toBe(1);
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).toBeNull();
    await flush(5_000);
    expect(attempts).toBe(2);
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).toBeNull();
    await flush(5_000);
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
    expect(windowBarProps().currentWindowId).toBe('@1');
  });

  it('keeps confirmed background identity until an offline/online invalidation and while its probe is pending', async () => {
    configure();
    const pending = deferred();let reads = 0;
    api.getPanes.mockImplementation(async id => id === '@2'
      ? (++reads === 1 ? [{...otherPane,agent:null}] : pending.promise) : [{...firstPane,agent:null}]);
    const view = await renderApp();
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
    await flush(5_000);expect(reads).toBe(1);
    act(()=>{window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'));});await flush();
    expect(reads).toBe(2);
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
    await act(async () => {pending.resolve([{...otherPane,agent:'future-agent'}]);});
    await flush();
    expect(view.container.querySelector('[data-win="@2"] .agent-mark')?.getAttribute('aria-label')).toBe('future-agent');
    expect(windowBarProps().currentWindowId).toBe('@1');
  });

  it('does not overwrite a newer selected canonical identity with an old background response', async () => {
    configure();const pending = deferred();
    api.getPanes.mockImplementation(async (id,options) => id !== '@2' ? [{...firstPane,agent:null}]
      : options?.fresh ? [{...otherPane,agent:null}] : pending.promise);
    const view = await renderApp();
    await act(async () => {await windowBarProps().onSelectWindow(windows[1]!);});
    await flush();
    expect(windowBarProps().currentWindowId).toBe('@2');
    const dock = screen.getByTestId('dock-input');
    await act(async () => {pending.resolve([{...otherPane,agent:'codex'}]);});
    await flush();
    expect(view.container.querySelector('[data-win="@2"] .agent-mark')).toBeNull();
    expect(view.container.querySelector('[data-win="@2"] .terminal-mark')).not.toBeNull();
    expect(screen.getByTestId('dock-input')).toBe(dock);
  });

  it('does not apply an old background response after switching session', async () => {
    configure();const pending = deferred();
    api.getPanes.mockImplementation(async id => id === '@2' ? pending.promise : [{...firstPane,agent:null}]);
    const view = await renderApp();
    const nextSession={id:'$8',name:'next'},pane={...firstPane,id:'%8',agent:null};
    const nextWindow={id:'@8',name:'next',panes:1,activePaneId:'%8',paneList:[pane]};
    localStorage.setItem('tw_bound',JSON.stringify([session.name,nextSession.name]));
    api.getSessions.mockResolvedValue([session,nextSession]);
    await act(async () => {await roleEntry.drawer!.onSelectSession({session:nextSession,windows:[nextWindow],window:nextWindow,panes:[pane]});});
    await flush();
    expect(windowBarProps().currentWindowId).toBe('@8');
    await act(async () => {pending.resolve([{...otherPane,agent:'codex'}]);});
    await flush();
    expect(windowBarProps().currentWindowId).toBe('@8');
    expect(view.container.querySelector('[data-win="@2"]')).toBeNull();
  });

  it.each(['deleted','command','pane'])('rejects background identity after %s changes', async change => {
    configure();
    const background = deferred();
    api.getPanes.mockImplementation(async id => id === '@2' ? background.promise : [{...firstPane,agent:null}]);
    const view = await renderApp();
    expect(api.getPanes).toHaveBeenCalledWith('@2');
    const changed = change === 'deleted' ? [windows[0]] : [windows[0], {...windows[1],
      paneList:[{...otherPane,...(change === 'command' ? {command:'sh'} : {id:'%3'})}]}];
    api.getSessionTopology.mockResolvedValue([{session,windows:changed}]);
    await flush(5_000);
    await act(async () => { background.resolve([{...otherPane,agent:'codex'}]); });
    await flush();
    expect(view.container.querySelector('[data-win="@2"] .agent-mark')).toBeNull();
    expect(windowBarProps().currentWindowId).toBe('@1');
    expect(terminalProps().pane).toBe('%1');
    if (change === 'deleted') expect(view.container.querySelector('[data-win="@2"]')).toBeNull();
  });
});

describe('App management dimensions', () => {
  const session = { id: '$7', name: 'current' };
  const staleWindow = { id: '@1', name: 'work', active: true, panes: 2, width: 80, height: 24 };
  const stalePanes = [
    { id: '%1', active: true, width: 39, height: 24, command: 'zsh', cwd: '/work', left: 0, top: 0 },
    { id: '%2', active: false, width: 40, height: 24, command: 'node', cwd: '/work', left: 40, top: 0 },
  ];

  async function renderManagedSession() {
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue(stalePanes);
    const view = await renderApp();
    expect(windowBar.props).toBeTruthy();
    return view;
  }

  it('tiles desktop splits, scopes keyboard and draft targets, and keeps maximization local', async () => {
    localStorage.setItem('tw_keyboard_mode','desktop');
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue([{...stalePanes[0],width:29},{...stalePanes[1],left:30,width:50}]);
    api.sendInput.mockResolvedValue({ok:true});
    const view = await renderApp();
    const cells = view.container.querySelectorAll<HTMLElement>('.desktop-cell');
    expect(cells).toHaveLength(2);
    const [a,b]=[cells[0]!,cells[1]!];
    const first=requiredElement(a,'[data-testid="terminal-pane"]');
    expect(a.dataset.active).toBe('true');
    expect(terminal.byPane.get('%2')?.autoFocusInput).toBe(false);
    expect(a.querySelector('.pane-lens')).toBeNull();
    fireEvent.pointerDown(requiredElement(view.container,'.topbar'),{button:0});
    expect(view.container.querySelector('.desktop-cell[data-active]')).toBeNull();
    fireEvent.keyDown(document.body,{key:'x'});
    expect(terminal.forwardPageKey).not.toHaveBeenCalled();
    fireEvent.pointerDown(a,{button:0});
    expect(a.dataset.active).toBe('true');
    fireEvent.keyDown(document.body,{key:'x'});
    expect(terminal.forwardPageKey).toHaveBeenCalledOnce();
    fireEvent.click(requiredElement(a,'.pane-draft-trigger'));
    expect(requiredElement(a,'.pane-draft-area').hidden).toBe(false);
    expect(requiredElement(b,'.pane-draft-area').hidden).toBe(true);
    fireEvent.pointerDown(b,{button:0});
    act(() => terminal.byPane.get('%2')?.onInputFocusChange?.(true));
    expect(b.dataset.active).toBe('true');
    fireEvent.keyDown(document.body,{key:'Enter',shiftKey:true});
    expect(requiredElement(a,'.pane-draft-area').hidden).toBe(false);
    expect(requiredElement(b,'.pane-draft-area').hidden).toBe(false);
    const secondDraft = requiredElement(b,'[data-testid="dock-input"]');
    expect(requiredElement(a,'[data-testid="terminal-pane"]')).toBe(first);
    act(() => terminal.byPane.get('%2')?.onInputData?.('%2','x'));
    await flush();
    expect(api.sendInput).toHaveBeenCalledWith('%2','78');
    fireEvent.click(within(b).getByRole('button',{name:'最大化窗格'}));
    expect(a.hidden).toBe(true);
    fireEvent.click(within(b).getByRole('button',{name:'恢复窗格'}));
    expect(a.hidden).toBe(false);
    expect(api.resizePane).not.toHaveBeenCalled();
    fireEvent.doubleClick(requiredElement(view.container,'.pane-divider'));
    await flush();
    expect(api.resizePane).toHaveBeenCalledWith('%1',40,undefined);
    api.getPanes.mockResolvedValue([{...stalePanes[1],left:0,width:80,active:true}]);
    await flush(5000);
    expect(view.container.querySelectorAll('.desktop-cell')).toHaveLength(1);
    expect(requiredElement(document,'.pane-draft-area').hidden).toBe(false);
    expect(screen.getByTestId('dock-input')).toBe(secondDraft);
    expect(secondDraft.dataset.inputAllowed).toBe('true');
  });

  it('exposes only the selected Rex layer and releases hidden terminal readers',async()=>{
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue(stalePanes.map((p,layer)=>({...p,layout:{x:0,y:0,width:1,height:1,layer}})));
    const view=await renderApp();
    const active=()=>requiredElement(view.container,'.desktop-cell:not([hidden])').dataset.pane;
    expect(active()).toBe('%1');
    expect(terminal.byPane.get('%2')?.readEnabled).toBe(false);
    fireEvent.click(requiredElement(view.container,'.pane-layers .dd-trigger'));
    fireEvent.click(requiredElement(view.container,'.pane-layers [role="option"]:last-child'));
    await flush();
    expect(active()).toBe('%2');
    expect(terminal.byPane.get('%1')?.readEnabled).toBe(false);
    expect(terminal.byPane.get('%2')?.readEnabled).toBe(true);
  });

  it('reports a confirmed notification deletion', async () => {
    await renderManagedSession();
    await act(async () => { await roleEntry.notifInbox!.onDelete('notification-id'); });
    expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('通知已删除');
  });

  it.each(['unbind', 'delete', 'rejected', 'cancel', 'storage'] as const)(
    'only reports a completed drawer session removal (%s)', async outcome => {
      await renderManagedSession();
      fireEvent.click(requiredElement(document, '.hamburger'));
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'current 更多操作' }));
      if (outcome === 'unbind') {
        fireEvent.click(screen.getByRole('button', { name: '从本机移除' }));
        await flush();
        expect(api.deleteSession).not.toHaveBeenCalled();
        expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('终端已从本机移除，程序仍在运行，其他设备不受影响');
        expect(getBoundSessions()).toEqual([]);
        return;
      }
      fireEvent.click(screen.getByRole('button', { name: '关闭终端会话' }));
      expect(api.deleteSession).not.toHaveBeenCalled();
      expect(document.querySelector('.action-toast')).toBeNull();
      if (outcome === 'cancel') {
        act(() => roleEntry.drawer!.onClose());
        await flush();
        expect(api.deleteSession).not.toHaveBeenCalled();
        expect(document.querySelector('.action-toast')).toBeNull();
        return;
      }
      if (outcome === 'rejected') api.deleteSession.mockRejectedValueOnce(Error('offline'));
      else api.deleteSession.mockResolvedValueOnce(undefined);
      const setItem = Storage.prototype.setItem;
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
        if (outcome === 'storage' && key === 'tw_bound') throw new DOMException('Full', 'QuotaExceededError');
        setItem.call(this, key, value);
      });
      try {
        fireEvent.click(screen.getByRole('button', { name: '所有窗口和分屏中的程序将结束，再点一次关闭' }));
        await flush();
        expect(api.deleteSession).toHaveBeenCalledOnce();
        if (outcome === 'delete') {
          expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('终端会话已关闭');
          expect(getBoundSessions()).toEqual([]);
        } else {
          expect(document.querySelector('.action-toast.is-success')).toBeNull();
          expect(requiredElement(document, '.action-toast').textContent).toContain(outcome === 'storage' ? '无法保存本机终端列表' : '无法关闭终端会话');
          expect(getBoundSessions()).toEqual([session.name]);
        }
      } finally { spy.mockRestore(); }
    });

  it.each([
    ['TMUX_TOPOLOGY_CHANGED', '请刷新后重新选择窗口'],
    ['TMUX_WINDOW_LINKED', '多个终端共用'],
  ])('keeps the original tmux window confirmation scoped and never retries %s', async (code, message) => {
    const expected = { ...session, epoch: '7:101' };
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([expected]);
    api.getWindows.mockResolvedValue([staleWindow, { ...staleWindow, id: '@2' }]);
    api.getPanes.mockResolvedValue(stalePanes);
    await renderApp();
    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
    fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
    api.getSessions.mockResolvedValue([{ ...session, epoch: '8:102' }]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.deleteWindow.mockRejectedValueOnce(new ApiError('changed', 409, null, code));
    fireEvent.click(screen.getByRole('button', { name: '确认删除?再点一次' }));
    await flush();
    expect(api.deleteWindow.mock.calls).toEqual([[staleWindow.id, 'window', expected]]);
    expect(screen.queryByRole('button', { name: '删除窗口' })).toBeNull();
    expect(requiredElement(document, '.action-toast').textContent).toContain(message);
    expect(getBoundSessions()).toEqual([session.name]);
  });

  it.each(['gone', 'survived', 'replaced', 'unavailable', 'incomplete'] as const)(
    'verifies the tmux session after a last-window delete (%s)', async outcome => {
      await renderManagedSession();
      const next = { ...staleWindow, id: '@2', paneList: stalePanes };
      await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
      const confirm = () => {
        fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
        fireEvent.click(screen.getByRole('button', { name: '删除最后一个窗口会关闭终端会话，结束所有分屏中的程序。再点一次删除' }));
      };
      if (outcome === 'gone') {
        api.deleteWindow.mockRejectedValueOnce(Error('offline'));
        confirm();
        await flush();
        expect(requiredElement(document, '.action-toast.is-error').textContent).toContain('删除失败');
        await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
      }
      api.deleteWindow.mockResolvedValueOnce(undefined);
      api.getSessionTopology.mockClear();
      if (outcome === 'unavailable') api.getSessionTopology.mockRejectedValueOnce(Error('offline'));
      else api.getSessionTopology.mockResolvedValueOnce(outcome === 'gone' ? [] : [{
        session: outcome === 'replaced' ? { ...session, id: '$9' } : session,
        windows: outcome === 'survived' ? [next] : [],
      }]);
      confirm();
      await flush();
      expect(api.deleteWindow).toHaveBeenLastCalledWith(staleWindow.id, 'session', session);
      expect(api.getSessionTopology).toHaveBeenCalledWith([session.id], { fresh: true });
      expect(getBoundSessions()).toEqual(outcome === 'gone' ? [] : [session.name]);
      if (outcome === 'gone') {
        expect(requiredElement(document, '.action-toast.is-success').textContent).toContain('终端会话已关闭');
      } else if (outcome === 'survived') {
        expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('窗口已删除');
        expect(windowBarProps().currentWindowId).toBe(next.id);
      } else {
        expect(requiredElement(document, '.action-toast.is-warning').textContent).toContain('暂时无法刷新');
        expect(windowBarProps().currentWindowId).toBe(staleWindow.id);
      }
    });

  it.each(['closed', 'rejected', 'readback', 'stale', 'empty'] as const)(
    'only reports a confirmed pane close (%s)', async outcome => {
      await renderManagedSession();
      await act(async () => { await windowBarProps().onManagePane('%2'); });
      if (outcome === 'rejected') api.closePane.mockRejectedValueOnce(Error('offline'));
      else api.closePane.mockResolvedValueOnce({ ok: true });
      if (outcome === 'closed') api.getPanes.mockResolvedValue([stalePanes[0]]);
      if (outcome === 'empty') {
        localStorage.setItem('tw_chat_agent_%2', 'codex');
        api.getPanes.mockResolvedValueOnce([]);
      }
      if (outcome === 'readback') api.getPanes.mockRejectedValueOnce(Error('offline'));
      fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
      expect(document.querySelector('.action-toast')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '确认关闭此分屏？再点一次' }));
      await flush();
      expect(api.closePane).toHaveBeenCalledWith('%2');
      if (outcome === 'empty') {
        expect(localStorage.getItem('tw_chat_agent_%2')).toBe('codex');
        expect(windowBarProps().windows[0]?.panes).toBe(2);
      }
      if (outcome === 'closed') {
        expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('分屏已关闭');
      } else {
        expect(document.querySelector('.action-toast.is-success')).toBeNull();
        expect(requiredElement(document, '.action-toast').textContent).toContain(outcome === 'rejected' ? '关闭失败' : '暂时无法确认');
      }
    });

  it('refreshes the renamed window when moving ideas exceeds storage quota', async () => {
    const ideas = [{ id: 'one', text: 'Idea' }];
    setIdeas(session.name, staleWindow.name, ideas);
    await renderManagedSession();
    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
    fireEvent.click(screen.getByRole('button', { name: '重命名' }));
    const editor = within(screen.getByRole('dialog', { name: '重命名窗口' }));
    fireEvent.change(editor.getByRole('textbox'), { target: { value: 'renamed' } });
    api.renameWindow.mockResolvedValueOnce(undefined);
    api.getWindows.mockResolvedValue([{ ...staleWindow, name: 'renamed' }]);
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if (key === 'tw_ideas') throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    try {
      fireEvent.click(editor.getByRole('button', { name: '保存' }));
      await flush();
      expect(screen.queryByRole('dialog', { name: '重命名窗口' })).toBeNull();
      expect(windowBarProps().windows[0]?.name).toBe('renamed');
      expect(requiredElement(document, '.action-toast.is-warning').textContent).toContain('未能迁移窗口的想法');
      expect(getIdeas(session.name, staleWindow.name)).toEqual(ideas);
    } finally { spy.mockRestore(); }
  });

  it.each(['pane','window'] as const)('keeps one local error for unconfirmed %s size and clears it after retry', async target => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') await windowBarProps().onManagePane('%1');
      else await windowBarProps().onManageWindow(staleWindow);
    });
    const button = screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' });
    const resize = target === 'pane' ? api.resizePane : api.resizeWindow;
    resize.mockRejectedValueOnce(new Error('offline'));
    api.getPanes.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button);
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('尺寸更新未确认');
    expect(document.querySelector('.action-toast')).toBeNull();
    fireEvent.click(button);
    await flush();
    expect(screen.queryByText(/尺寸更新未确认/)).toBeNull();
  });

  it.each(['empty','missing','disconnected'])('closes the completed tmux creation form on %s readback', async result => {
    await renderManagedSession();
    api.fetchPaneCwd.mockResolvedValue({cwd:'/tmp'});
    api.createWindow.mockResolvedValue({id:'@new'});
    await act(async () => windowBarProps().onNewWindow());
    if (result === 'empty') {
      api.getWindows.mockResolvedValue([staleWindow, {...staleWindow, id:'@new'}]);
      api.getPanes.mockResolvedValue([]);
    } else if (result === 'disconnected') api.getWindows.mockRejectedValueOnce(Error('offline'));
    fireEvent.click(within(screen.getByRole('dialog',{name:'新建窗口'})).getByRole('button',{name:'新建'}));
    await flush();
    expect(api.createWindow).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog',{name:'新建窗口'})).toBeNull();
    expect(windowBarProps().currentWindowId).toBe(staleWindow.id);
    expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('窗口已创建');
  });

  it('reports a failed inbox navigation without marking that notification read', async () => {
    await renderManagedSession();
    await act(async () => { await roleEntry.inbox!.onSelectRow({
      pane:'%9',session:'gone',window:'@9',windowName:'gone',view:'done',msg:'Done',ts:3,agent:'codex',terminalNotificationId:'keep',
    }); });
    expect(api.markAgentTerminalNotificationsRead).not.toHaveBeenCalled();
    expect(screen.getByText('终端可能已关闭，请选择其他终端或重试。')).toBeTruthy();
  });

  it.each(['inbox','picker'])('rejects a stale %s pane even when it is still in the visible outline', async entry => {
    localStorage.setItem('tw_keyboard_mode','mobile');
    await renderManagedSession();
    api.getPanes.mockResolvedValue([stalePanes[0]]);
    await act(async () => {
      if (entry === 'inbox') await roleEntry.inbox!.onSelectRow({
        pane:'%2',session:session.name,window:staleWindow.id,windowName:staleWindow.name,
        view:'done',msg:'Done',ts:3,agent:'codex',terminalNotificationId:'keep',
      });
      else await roleEntry.drawer!.onSelectSession({session,windows:[staleWindow],window:staleWindow,paneId:'%2'});
    });
    expect(terminalProps().pane).toBe('%1');
    expect(api.markAgentTerminalNotificationsRead).not.toHaveBeenCalled();
    expect(screen.getByText('要打开的内容暂时不可用。')).toBeTruthy();
  });

  it('loads the new session when a drawer selection reuses tmux ids after a restart', async () => {
    localStorage.setItem('tw_keyboard_mode','mobile');
    await renderManagedSession();
    api.getPanes.mockResolvedValue([{...stalePanes[0],id:'%new'}]);
    await act(async () => { await roleEntry.drawer!.onSelectSession({
      session:{...session,epoch:'200:300'}, windows:[staleWindow], window:staleWindow,
    }); });
    expect(terminalProps().pane).toBe('%new');
  });

  it('rejects a delayed pane-map selection after the tapped pane has closed', async () => {
    localStorage.setItem('tw_keyboard_mode','mobile');
    await renderManagedSession();
    const choose = windowBarProps().onSelectPane;
    api.getPanes.mockResolvedValue([stalePanes[0]]);
    await flush(5000);
    act(() => choose('%2'));
    expect(terminalProps().pane).toBe('%1');
    expect(JSON.parse(localStorage.getItem('tw_pane')!)['@1']).toBe('%1');
    expect(screen.getByText('要打开的内容暂时不可用。')).toBeTruthy();
  });

  it.each(['window','drawer'])('checks the session of a cached %s target on the existing fresh pane read', async entry => {
    await renderManagedSession();
    const moved = {...staleWindow,id:'@moved'};
    api.getPanes.mockImplementation(async (_id, options) => {
      if (options?.includeWindows === session.id) throw new ApiError('window not found',404);
      return [{...stalePanes[0],id:'%moved'}];
    });
    await act(async () => {
      if (entry === 'drawer') await roleEntry.drawer!.onSelectSession({session,windows:[staleWindow,moved],window:moved});
      else await windowBarProps().onSelectWindow(moved);
    });
    expect(windowBarProps().currentWindowId).toBe(staleWindow.id);
    expect(terminalProps().pane).toBe('%1');
    expect(screen.getByText('要打开的内容暂时不可用。')).toBeTruthy();
  });

  it('keeps the newer created window selected after an older readback finishes last', async () => {
    await renderManagedSession();
    const first = { ...staleWindow, id: '@2', panes: 1 };
    const second = { ...staleWindow, id: '@3', panes: 1 };
    const delayed = deferred<(typeof staleWindow)[]>();
    api.fetchPaneCwd.mockResolvedValue({ cwd: '/tmp' });
    api.createWindow.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    api.getWindows.mockReturnValueOnce(delayed.promise).mockResolvedValue([staleWindow, first, second]);
    api.getPanes.mockResolvedValue([{ ...stalePanes[0], id: '%9' }]);
    for (const name of ['first', 'second']) {
      await act(async () => windowBarProps().onNewWindow());
      const form = within(screen.getByRole('dialog', { name: '新建窗口' }));
      fireEvent.change(form.getByRole('textbox', { name: /窗口名称/ }), { target: { value: name } });
      fireEvent.click(form.getByRole('button', { name: '新建' }));
      await flush();
      expect(screen.queryByRole('dialog', { name: '新建窗口' })).toBeNull();
    }
    expect(windowBarProps().currentWindowId).toBe(second.id);
    await act(async () => delayed.resolve([staleWindow, first]));
    await flush();
    expect(windowBarProps().currentWindowId).toBe(second.id);
    expect(api.getPanes).not.toHaveBeenCalledWith(first.id, { fresh: true });
  });

  it('rejects creation in a replaced session and prompts for a new selection', async () => {
    const expected = { ...session, epoch: '7:101' };
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([expected]);
    api.getSessionTopology.mockResolvedValue([{session:expected,windows:[staleWindow]}]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue(stalePanes);
    await renderApp();
    api.fetchPaneCwd.mockResolvedValue({cwd:'/tmp'});
    const realApi = await vi.importActual<typeof import('./api.js')>('./api.js');
    api.createWindow.mockImplementationOnce(realApi.createWindow);
    let body;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/windows' && init?.method === 'POST') {
        body = JSON.parse(String(init.body));
        return Response.json({error:'changed',code:'TMUX_TOPOLOGY_CHANGED'}, {status:409});
      }
      throw new Error('Unexpected request ' + url);
    }));
    await act(async () => windowBarProps().onNewWindow());
    fireEvent.click(within(screen.getByRole('dialog',{name:'新建窗口'})).getByRole('button',{name:'新建'}));
    await flush();
    expect(screen.queryByRole('dialog',{name:'新建窗口'})).toBeNull();
    expect(body).toMatchObject({session:session.id,expected,pane:'%1'});
    expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('终端已变化');
  });

  it('opens a created terminal and preserves the startup warning after closing the form', async () => {
    await renderManagedSession();
    const added = { id: '$8', name: 'fresh' };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/config') return Response.json({});
      if (url === '/api/sessions' && init?.method === 'POST') {
        api.getSessions.mockResolvedValue([session, added]);
        api.getSessionTopology.mockResolvedValue([{ session: added, windows: [staleWindow] }]);
        return Response.json({ ...added, startupUnconfirmed: true }, { status: 201 });
      }
      throw new Error('Unexpected request ' + url);
    }));
    fireEvent.click(requiredElement(document, '.hamburger'));
    await flush();
    fireEvent.click(requiredElement(document, '.drawer-add-session'));
    await flush();
    const binder = within(screen.getByRole('dialog', { name: '添加终端会话' }));
    fireEvent.click(binder.getByRole('button', { name: '新建终端' }));
    fireEvent.change(binder.getByLabelText('终端名称'), { target: { value: added.name } });
    fireEvent.click(binder.getByRole('button', { name: '新建并打开' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: '添加终端会话' })).toBeNull();
    expect(getBoundSessions()).toContain(added.name);
    expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('终端已创建');
  });

  it.each([false, true])('uses the created tmux window identity after readback (startupUnconfirmed %s)', async startupUnconfirmed => {
    await renderManagedSession();
    api.fetchPaneCwd.mockResolvedValue({cwd:'/tmp'});
    api.createWindow.mockResolvedValue({id:'@new',startupUnconfirmed});
    await act(async () => windowBarProps().onNewWindow());
    api.getWindows.mockResolvedValue([{...staleWindow,id:'@new',panes:1},staleWindow]);
    api.getPanes.mockResolvedValue([{...stalePanes[0],id:'%9'}]);
    fireEvent.click(within(screen.getByRole('dialog',{name:'新建窗口'})).getByRole('button',{name:'新建'}));
    await flush();
    expect(windowBarProps().currentWindowId).toBe('@new');
    expect(api.createWindow.mock.calls[0]?.[0]).toMatchObject(session);
    if (startupUnconfirmed) expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('启动命令');
    else expect(document.querySelector('.action-toast')).toBeNull();
  });

  it('keeps the previous workspace and explains an explicit window switch failure', async () => {
    await renderManagedSession();
    api.getPanes.mockRejectedValueOnce(Error('offline'));
    await act(async () => { await windowBarProps().onSelectWindow({...staleWindow, id:'@2'}); });
    await flush();
    expect(windowBarProps().currentWindowId).toBe(staleWindow.id);
    expect(screen.getByText('暂时无法打开工作区，请重试。')).toBeTruthy();
  });

  it('refreshes the window dimensions from tmux before opening window management', async () => {
    await renderManagedSession();
    api.getWindows.mockResolvedValueOnce([{ ...staleWindow, width: 160, height: 48 }]);
    // The window list also refreshes on the panes tick now, so the assertion is about this action causing
    // a read — not about the total number of reads.
    const readsBefore = api.getWindows.mock.calls.length;

    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });

    expect(screen.getByRole('dialog', { name: '窗口管理，work · @1' })).toBeTruthy();
    expect(api.getWindows.mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it('resizes the whole window from Window Management, including multi-pane windows', async () => {
    const loneWindow = { ...staleWindow, panes: 1 };
    const lonePane = [{ ...stalePanes[0], width: 80 }];
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([loneWindow]);
    api.getPanes.mockResolvedValue(lonePane);
    await renderApp();

    await act(async () => { await windowBarProps().onManageWindow(loneWindow); });
    expect(within(requiredElement(document,'.action-sheet')).getByRole('button', { name: /左右分屏/ }).closest('.sheet-row'))
      .toBe(within(requiredElement(document,'.action-sheet')).getByRole('button', { name: /上下分屏/ }).closest('.sheet-row'));
    api.getWindows.mockResolvedValueOnce([{ ...loneWindow, width: 81 }]);
    api.getPanes.mockResolvedValueOnce([{ ...lonePane[0], width: 81 }]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '窗口宽度 +1' }));
      await flush();
    });

    expect(api.resizeWindow).toHaveBeenCalledWith('@1', 81, null);
    expect(terminal.refreshGrid).toHaveBeenCalledWith('width');
    expect(screen.getByText('81 列')).toBeTruthy();
  });

  it('resizes a multi-pane window height independently of pane controls', async () => {
    const view = await renderManagedSession();
    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
    expect([...view.container.querySelectorAll('.sheet-size-control .settings-label')].map((node) => node.textContent))
      .toEqual(['窗口宽度', '窗口高度']);
    api.getWindows.mockResolvedValueOnce([{ ...staleWindow, height: 25 }]);
    api.getPanes.mockResolvedValueOnce(stalePanes.map((pane) => ({ ...pane, height: 12 })));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '窗口高度 +1' }));
      await flush();
    });
    expect(api.resizeWindow).toHaveBeenCalledWith('@1', null, 25);
    expect(screen.getByText('25 行')).toBeTruthy();
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')).toMatchObject({ height: 12 });
    expect(terminal.flash).toHaveBeenCalledWith({ cols: 39, rows: 12 });
    expect(terminal.refreshGrid).toHaveBeenCalledWith('height');
  });

  it('refreshes the displayed pane when its neighbor takes columns', async () => {
    await renderManagedSession();
    await act(async () => { await windowBarProps().onManagePane('%2'); });
    api.getPanes.mockResolvedValueOnce(stalePanes.map(pane => ({
      ...pane, width: pane.id === '%1' ? 38 : 41,
    })));
    fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +1' }));
    await flush();
    expect(terminal.refreshGrid).toHaveBeenCalledWith('width');
  });

  it('ignores a manual size readback after switching panes', async () => {
    await renderManagedSession();
    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
    const pending = deferred<typeof stalePanes>();
    api.getPanes.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: '窗口高度 +1' }));
    await flush();
    act(() => windowBarProps().onSelectPane('%2'));
    await act(async () => pending.resolve(stalePanes.map(pane => ({...pane, height: 25}))));
    expect(terminal.refreshGrid).not.toHaveBeenCalled();
    expect(terminal.flash).not.toHaveBeenCalled();
  });

  it.each(['pane', 'window'])('drops a late %s readback after a newer size was accepted', async target => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') await windowBarProps().onManagePane('%1');
      else await windowBarProps().onManageWindow(staleWindow);
    });
    const step = screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' });
    const late = deferred<typeof stalePanes>();
    api.getPanes.mockReturnValueOnce(late.promise);
    api.getWindows.mockResolvedValueOnce([{ ...staleWindow, width: 81 }]);
    fireEvent.click(step);
    await flush();
    api.getPanes.mockResolvedValueOnce(stalePanes.map(pane => ({ ...pane, width: 41 })));
    api.getWindows.mockResolvedValueOnce([{ ...staleWindow, width: 82 }]);
    fireEvent.click(step);
    await flush();
    await act(async () => late.resolve(stalePanes.map(pane => ({ ...pane, width: 40 }))));
    expect(windowBarProps().panes[0]?.width).toBe(41);
    expect(screen.getByText(target === 'pane' ? '41 列' : '82 列')).toBeTruthy();
    expect(terminal.refreshGrid).toHaveBeenCalledOnce();
  });

  it('fits both accepted row counts when a second click returns to the initial height', async () => {
    await renderManagedSession();
    await act(async () => { await windowBarProps().onManageWindow(staleWindow); });
    const first = deferred<typeof stalePanes>();
    const second = deferred();
    api.getPanes.mockReturnValueOnce(first.promise);
    api.getWindows.mockResolvedValueOnce([{ ...staleWindow, height: 25 }]);
    fireEvent.click(screen.getByRole('button', { name: '窗口高度 +1' }));
    await flush();
    api.resizeWindow.mockReturnValueOnce(second.promise);
    fireEvent.click(screen.getByRole('button', { name: '窗口高度 −1' }));
    await flush();
    await act(async () => {
      first.resolve(stalePanes.map(pane => ({ ...pane, height: 25 })));
      // Accept both readbacks in a single React batch.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(terminal.refreshGrid).toHaveBeenCalledWith('height');
      second.resolve({ ok: true });
    });
    await flush();
    expect(terminal.refreshGrid.mock.calls).toEqual([['height'], ['height']]);
  });

  it('refreshes the pane dimensions from tmux before opening split management', async () => {
    await renderManagedSession();
    const callsBeforeOpen = api.getPanes.mock.calls.length;
    api.getPanes.mockResolvedValueOnce(stalePanes.map((pane) => (
      pane.id === '%1' ? { ...pane, width: 59, height: 30 } : { ...pane, width: 60, height: 30, left: 60 }
    )));

    await act(async () => { await windowBarProps().onManagePane('%1'); });

    expect(screen.getByRole('dialog', { name: '分屏管理，① zsh · %1' })).toBeTruthy();
    expect(api.getPanes).toHaveBeenCalledTimes(callsBeforeOpen + 1);
  });

  it.each(['pane', 'window'] as const)('discards a delayed pre-resize poll after %s resize and increments the accepted size', async (target) => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') await windowBarProps().onManagePane('%1');
      else await windowBarProps().onManageWindow(staleWindow);
    });
    let resolveOld!: (panes: typeof stalePanes) => void;
    api.getPanes.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    await flush(5_000);
    expect(resolveOld).toBeTruthy();
    const acceptedPanes = stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 42 } : { ...pane, left: 43, width: target === 'pane' ? 37 : 40 });
    api.getPanes.mockResolvedValue(acceptedPanes);
    api.getWindows.mockResolvedValue([{ ...staleWindow, width: 83 }]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' }));
      await flush();
    });
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')?.width).toBe(42);
    await act(async () => { resolveOld(stalePanes); await flush(); });
    expect(terminal.refreshGrid).toHaveBeenLastCalledWith('width');
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')?.width).toBe(42);
    expect(api.getPanes).toHaveBeenLastCalledWith('@1', { fresh: true });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' }));
      await flush();
    });
    if (target === 'pane') expect(api.resizePane).toHaveBeenLastCalledWith('%1', 43, undefined);
    else expect(api.resizeWindow).toHaveBeenLastCalledWith('@1', 84, null);
  });

  it.each(['pane', 'window'] as const)('keeps the open %s management dimensions current after an external resize', async (target) => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') await windowBarProps().onManagePane('%1');
      else await windowBarProps().onManageWindow(staleWindow);
    });
    api.getPanes.mockResolvedValue(stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 42, height: 30 } : { ...pane, left: 43, width: 40, height: 30 }));
    api.getWindows.mockResolvedValue([{ ...staleWindow, width: 83, height: 30 }]);
    await flush(5_000);
    expect(screen.getByText(target === 'pane' ? '42 列' : '83 列')).toBeTruthy();
    if (target === 'window') expect(screen.getByText('30 行')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' }));
      await flush();
    });
    if (target === 'pane') expect(api.resizePane).toHaveBeenLastCalledWith('%1', 43, undefined);
    else expect(api.resizeWindow).toHaveBeenLastCalledWith('@1', 84, null);
  });

  it('does not let the current window poll overwrite a resized different managed window', async () => {
    const other = { ...staleWindow, id: '@2', name: 'other', active: false };
    await renderManagedSession();
    api.getWindows.mockResolvedValue([staleWindow, other]);
    await act(async () => { await windowBarProps().onManageWindow(other); });
    api.getPanes.mockResolvedValue(stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 40 } : { ...pane, left: 41, width: 38 }));
    let resolveOld!: (windows: typeof staleWindow[]) => void;
    api.getWindows.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    await flush(5_000);
    expect(resolveOld).toBeTruthy();
    api.getWindows.mockResolvedValue([staleWindow, { ...other, width: 83 }]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '窗口宽度 +1' }));
      await flush();
    });
    expect(screen.getByText('83 列')).toBeTruthy();
    await act(async () => { resolveOld([staleWindow, other]); await flush(); });
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')?.width).toBe(40);
    expect(windowBarProps().windows.find((window) => window.id === '@2')?.width).toBe(83);
    expect(screen.getByText('83 列')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '窗口宽度 +1' }));
      await flush();
    });
    expect(api.resizeWindow).toHaveBeenLastCalledWith('@2', 84, null);
  });

  it.each(['pane', 'window'] as const)('discards a delayed pre-restore poll after restoring %s geometry', async (target) => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') {
        await windowBarProps().onManagePane('%1');
      } else await windowBarProps().onManageWindow(staleWindow);
    });
    if (target === 'pane') await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +1' }));
      await flush();
    });
    let resolveOld!: (panes: typeof stalePanes) => void;
    api.getPanes.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    await flush(5_000);
    expect(resolveOld).toBeTruthy();
    api.getPanes.mockResolvedValue(stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 42 } : { ...pane, left: 43, width: target === 'pane' ? 37 : 40 }));
    api.getWindows.mockResolvedValue([{ ...staleWindow, width: 83 }]);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: target === 'pane' ? /恢复分屏比例/ : /恢复自动尺寸/ })[0]!);
      await flush();
    });
    expect(terminal.refreshGrid).toHaveBeenLastCalledWith('width');
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')?.width).toBe(42);
    await act(async () => { resolveOld(stalePanes); await flush(); });
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')?.width).toBe(42);
    expect(screen.getByText(target === 'pane' ? '42 列' : '83 列')).toBeTruthy();
  });

  it.each(['pane', 'window'] as const)('keeps the optimistic %s size while its mutation is pending', async (target) => {
    await renderManagedSession();
    await act(async () => {
      if (target === 'pane') await windowBarProps().onManagePane('%1');
      else await windowBarProps().onManageWindow(staleWindow);
    });
    let finish!: (value: unknown) => void;
    const mutation = target === 'pane' ? api.resizePane : api.resizeWindow;
    mutation.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: target === 'pane' ? '分屏宽度 +1' : '窗口宽度 +1' }));
      await flush();
    });
    expect(finish).toBeTruthy();
    api.getPanes.mockResolvedValue(stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 38 } : { ...pane, left: 39, width: 39 }));
    api.getWindows.mockResolvedValue([{ ...staleWindow, width: 78 }]);
    await flush(5_000);
    expect(screen.getByText(target === 'pane' ? '40 列' : '81 列')).toBeTruthy();
    api.getPanes.mockResolvedValue(stalePanes.map((pane) => pane.id === '%1'
      ? { ...pane, width: 42 } : { ...pane, left: 43, width: 40 }));
    api.getWindows.mockResolvedValue([{ ...staleWindow, width: 83 }]);
    await act(async () => { finish({ ok: true }); await flush(); });
    expect(screen.getByText(target === 'pane' ? '42 列' : '83 列')).toBeTruthy();
  });

  it('shows pane height below width and resizes only the selected pane rows', async () => {
    const gridPanes = [
      { id: '%1', active: true, width: 39, height: 12, command: 'zsh', cwd: '/work', left: 0, top: 0 },
      { id: '%2', active: false, width: 40, height: 12, command: 'node', cwd: '/work', left: 40, top: 0 },
      { id: '%3', active: false, width: 39, height: 11, command: 'bash', cwd: '/work', left: 0, top: 13 },
      { id: '%4', active: false, width: 40, height: 11, command: 'vim', cwd: '/work', left: 40, top: 13 },
    ];
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue(gridPanes);
    await renderApp();
    await act(async () => { await windowBarProps().onManagePane('%1'); });

    expect(screen.getByRole('dialog', { name: '分屏管理，① zsh · %1' })).toBeTruthy();
    expect([...document.querySelectorAll('.sheet-size-control .settings-label')].map((label) => label.textContent))
      .toEqual(['分屏宽度', '分屏高度']);
    expect(screen.getAllByRole('button', { name: /恢复分屏比例/ })).toHaveLength(2);
    api.getPanes.mockResolvedValueOnce(gridPanes.map((pane) => (
      pane.id === '%1' ? { ...pane, height: 13 } : pane
    )));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '分屏高度 +1' }));
      await flush();
    });
    expect(api.resizePane).toHaveBeenCalledWith('%1', null, 13);
    expect(terminal.refreshGrid).toHaveBeenCalledWith('height');
    expect(screen.getByText('13 行')).toBeTruthy();
    expect(windowBarProps().panes.find((pane) => pane.id === '%1')).toMatchObject({ height: 13 });

    const heightRestore = screen.getAllByRole('button', { name: /恢复分屏比例/ })[1];
    if (!heightRestore) throw new Error('expected pane-height restore button');
    await act(async () => {
      fireEvent.click(heightRestore);
      await flush();
    });
    expect(api.applyWindowLayout).toHaveBeenCalledWith('@1', '80x24,0,0{40x24,0,0,1,39x24,41,0,2}');
  });

  it('resizes the selected side-by-side pane and restores only its saved split ratio', async () => {
    await renderManagedSession();
    await act(async () => { await windowBarProps().onManagePane('%1'); });
    const horizontalSplitRow = within(requiredElement(document,'.action-sheet')).getByRole('button', { name: /左右分屏/ }).closest('.sheet-row');
    expect(horizontalSplitRow).not.toBeNull();
    expect(horizontalSplitRow).toBe(within(requiredElement(document,'.action-sheet')).getByRole('button', { name: /上下分屏/ }).closest('.sheet-row'));
    expect(screen.getByText(/无法单独调整高度。请在窗口管理中调整窗口高度。/)).toBeTruthy();

    api.getPanes.mockResolvedValueOnce(stalePanes.map((pane) => (
      pane.id === '%1' ? { ...pane, width: 40 } : pane
    )));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +1' }));
      await flush();
    });
    expect(api.getWindowLayout).toHaveBeenCalledWith('@1');
    expect(api.resizePane).toHaveBeenCalledWith('%1', 40, undefined);

    api.getPanes.mockResolvedValueOnce(stalePanes.map((pane) => (
      pane.id === '%1' ? { ...pane, width: 41 } : pane
    )));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +1' }));
      await flush();
    });
    expect(api.getWindowLayout).toHaveBeenCalledOnce();
    expect(api.resizePane).toHaveBeenLastCalledWith('%1', 41, undefined);
    expect(screen.getByText('41 列')).toBeTruthy();

    const restore = screen.getByRole('button', { name: /恢复分屏比例/ });
    if (!(restore instanceof HTMLButtonElement)) throw new Error('expected restore button');
    expect(restore.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(restore);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.applyWindowLayout).toHaveBeenCalledWith('@1', '80x24,0,0{40x24,0,0,1,39x24,41,0,2}');
    expect(api.restoreWindowSize).not.toHaveBeenCalled();
  });

  it('shows height but not width control for a pure top/bottom split', async () => {
    const stack = [
      { ...stalePanes[0], width: 80, height: 12, left: 0, top: 0 },
      { ...stalePanes[1], width: 80, height: 11, left: 0, top: 13 },
    ];
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue(stack);
    const view = await renderApp();

    await act(async () => { await windowBarProps().onManagePane('%1'); });
    expect(view.container.querySelector('.sheet-size-control .settings-label')?.textContent).toBe('分屏高度');
    expect(view.container.querySelector('button[aria-label="分屏宽度 +1"]')).toBeNull();
    expect(screen.getByText(/无法单独调整宽度。请在窗口管理中调整窗口宽度。/)).toBeTruthy();
  });

  it('adjusts and restores actual Rex split sizes in the existing pane management sheet', async () => {
    const sessionId = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const windowId = 'ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
    const binding = `rex:session:${sessionId}`;
    const rexSession = { id: `rex:s:fixture:${sessionId}`, name: binding, backend: 'rex', displayName: 'work' };
    const rexWindow = { id: `rex:w:fixture:${sessionId}:${windowId}`, name: 'work', panes: 2 };
    const first = `rex:p:fixture:${sessionId}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`;
    const second = `rex:p:fixture:${sessionId}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e1`;
    const split = 'split:0cb0234e-28b5-4db3-90c8-87209d4e8760';
    const files = `rex:p:fixture:${sessionId}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e2`;
    const panes = (ratio: number, columns = 80, neighborColumns = 80) => [
      { id: first, width: columns, height: 29, splitRatios: { width: { id: split, ratio, beforeRatio: ratio } }, layout: { x: 0, y: 0, width: ratio, height: 1, layer: 0 } },
      { id: second, width: neighborColumns, height: 29, splitRatios: { width: { id: split, ratio: 1 - ratio, beforeRatio: ratio } }, layout: { x: ratio, y: 0, width: 1 - ratio, height: 1, layer: 0 } },
      { id: files, renderable: false, paneType: 'com.superlogical.fs',
        splitRatios: { height: { id: 'unrelated', ratio: .5, beforeRatio: .5 } } },
      { id: `rex:p:fixture:${sessionId}:${windowId}:975efde3-0fa4-45df-bea1-364dc6d4b0e3`,
        renderable: false, splitSizeOwner: { dividerIds: ['unrelated'], label: 'Another Mac' } },
    ];
    localStorage.setItem('tw_bound', JSON.stringify([binding]));
    api.getSessions.mockResolvedValue([rexSession]);
    api.getWindows.mockResolvedValue([rexWindow]);
    api.getPanes.mockResolvedValue(panes(.5));
    api.resizeRexGrid.mockImplementationOnce(async () => {
      api.getPanes.mockResolvedValue(panes(.6, 94, 70));
      return {
        dividers: [{ id: split, ratio: .5, expectedRatio: .6 }],
        layout: [{ id: split, signature: 'a'.repeat(64), ratio: .6 }],
        sizes: [
          { block: 'block:' + first.split(':').at(-1), axis: 'width', size: 84, expectedSize: 94 },
          { block: 'block:' + second.split(':').at(-1), axis: 'width', size: 80, expectedSize: 70 },
        ],
      };
    }).mockImplementationOnce(async () => {
      api.getPanes.mockResolvedValue(panes(.5, 84));
      return { ok: true };
    });
    await renderApp();
    await act(async () => { await windowBarProps().onManagePane(first); });
    expect(screen.getByText('80 列')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '分屏高度 +1' })).toBeNull();

    api.getPanes.mockResolvedValueOnce(panes(.5, 84));
    await act(async () => { await windowBarProps().onBeforePaneMapOpen?.(rexWindow.id); });
    expect(windowBarProps().panes[0]?.width).toBe(84);
    const oldMap = deferred<ReturnType<typeof panes>>();
    api.getPanes.mockReturnValueOnce(oldMap.promise);
    const pendingMap = windowBarProps().onBeforePaneMapOpen?.(rexWindow.id);
    const staleOpen = deferred<ReturnType<typeof panes>>();
    api.getPanes.mockReturnValueOnce(staleOpen.promise);
    const pendingOpen = windowBarProps().onManagePane(second);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +10' }));
      await flush();
    });
    expect(api.resizeRexGrid).toHaveBeenLastCalledWith(first, { axis: 'width', id: split, delta: 10 });
    expect(terminal.refreshGrid).toHaveBeenCalledWith('width');
    expect(screen.getByText('94 列')).toBeTruthy();
    expect(windowBarProps().panes[0]?.layout).toMatchObject({ width: .6 });
    await act(async () => { oldMap.resolve(panes(.5, 84)); await pendingMap; });
    expect(windowBarProps().panes[0]?.width).toBe(94);
    expect(screen.getByText('94 列')).toBeTruthy();
    await act(async () => { staleOpen.resolve(panes(.5, 84)); await pendingOpen; });
    expect(screen.getByText('70 列')).toBeTruthy();
    await act(async () => { await windowBarProps().onManagePane(files); });
    expect(screen.queryByRole('button', { name: '分屏宽度 +10' })).toBeNull();
    expect(screen.getByRole('button', { name: '恢复分屏布局' }).matches(':enabled')).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '恢复分屏布局' }));
      await flush();
    });
    expect(api.resizeRexGrid).toHaveBeenLastCalledWith(files, {
      restore: {
        dividers: [{ id: split, ratio: .5, expectedRatio: .6 }],
        layout: [{ id: split, signature: 'a'.repeat(64), ratio: .6 }],
        sizes: [
          { block: 'block:' + first.split(':').at(-1), axis: 'width', size: 84, expectedSize: 94 },
          { block: 'block:' + second.split(':').at(-1), axis: 'width', size: 80, expectedSize: 70 },
        ],
      },
    });
    expect(screen.queryByRole('button', { name: '恢复分屏布局' })).toBeNull();
    expect(windowBarProps().panes[0]?.width).toBe(84);
    expect(terminal.flash).not.toHaveBeenCalled();
    expect(terminal.refreshGrid).toHaveBeenCalledTimes(2);
  });

  it('locks the Rex size controls when an earlier divider to restore gains an owner', async () => {
    const sessionId = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
    const windowId = 'ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
    const suffix = `fixture:${sessionId}:${windowId}`;
    const binding = `rex:session:${sessionId}`;
    const rexWindow = { id: `rex:w:${suffix}`, name: 'work', panes: 3 };
    const left = `rex:p:${suffix}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`;
    const right = `rex:p:${suffix}:975efde3-0fa4-45df-bea1-364dc6d4b0e1`;
    const rightSibling = `rex:p:${suffix}:975efde3-0fa4-45df-bea1-364dc6d4b0e2`;
    const leftColumn = { id: 'left-column', ratio: .5, beforeRatio: .5 };
    const leftRow = { id: 'left-row', ratio: .5, beforeRatio: .5 };
    const panes = (ratio: number, owner?: { label?: string }) => [
      { id: left, width: 80, height: 24, splitRatios: { width: leftColumn, height: leftRow } },
      { id: right, width: ratio === .5 ? 80 : 90, height: 24, splitRatios: { width: { id: 'right-column', ratio, beforeRatio: ratio } } },
      { id: rightSibling, width: ratio === .5 ? 80 : 70, height: 24, splitRatios: { width: { id: 'right-column', ratio: 1 - ratio, beforeRatio: ratio } },
        ...(owner ? { splitSizeOwner: { dividerIds: ['root-column', 'right-column'], ...owner } } : {}) },
    ];
    localStorage.setItem('tw_bound', JSON.stringify([binding]));
    api.getSessions.mockResolvedValue([{ id: `rex:s:fixture:${sessionId}`, name: binding, backend: 'rex', displayName: 'work' }]);
    api.getWindows.mockResolvedValue([rexWindow]);
    api.getPanes.mockResolvedValue(panes(.5));
    api.resizeRexGrid.mockImplementationOnce(async () => {
      api.getPanes.mockResolvedValue(panes(.6));
      return {
        dividers: [{ id: 'right-column', ratio: .5, expectedRatio: .6 }],
        layout: [{ id: 'right-column', signature: 'a'.repeat(64), ratio: .6 }],
        sizes: [{ block: 'block:' + right.split(':').at(-1), axis: 'width', size: 80, expectedSize: 90 }],
      };
    }).mockImplementationOnce(async () => {
      api.getPanes.mockResolvedValue(panes(.5));
      return { ok: true };
    });
    await renderApp();
    const staleMap = deferred<ReturnType<typeof panes>>();
    api.getPanes.mockReturnValueOnce(staleMap.promise);
    const pendingMap = windowBarProps().onBeforePaneMapOpen?.(rexWindow.id);
    api.getPanes.mockResolvedValue(panes(.5, { label: 'Louie MacBook' }));
    await act(async () => { await windowBarProps().onManagePane(right); });
    expect(api.getPanes).toHaveBeenLastCalledWith(rexWindow.id, { fresh: true });
    expect(screen.getByText('Louie MacBook 正在控制尺寸，暂无法修改')).toBeTruthy();
    expect(screen.getByText('80 列')).toBeTruthy();
    await act(async () => { staleMap.resolve(panes(.5)); await pendingMap; });
    expect(screen.getByRole('button', { name: '分屏宽度 +10' }).matches(':disabled')).toBe(true);

    api.getPanes.mockResolvedValue(panes(.5));
    await flush(5_000);
    fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +10' }));
    await flush();
    expect(api.resizeRexGrid).toHaveBeenLastCalledWith(right, { axis: 'width', id: 'right-column', delta: 10 });

    await act(async () => { await windowBarProps().onManagePane(left); });
    const sizeButtons = () => screen.getAllByRole('button', { name: /分屏(宽度|高度) |恢复分屏布局/ });
    expect(sizeButtons()).toHaveLength(10);
    expect(sizeButtons().every(button => button.matches(':enabled'))).toBe(true);

    api.getPanes.mockResolvedValue(panes(.6, { label: 'Louie MacBook' }));
    await flush(5_000);
    expect(screen.getByText('Louie MacBook 正在控制尺寸，暂无法修改')).toBeTruthy();
    expect(sizeButtons().every(button => button.matches(':disabled'))).toBe(true);
    expect(within(requiredElement(document,'.action-sheet')).getByRole('button', { name: '左右分屏' }).matches(':enabled')).toBe(true);
    expect(within(requiredElement(document,'.action-sheet')).getByRole('button', { name: '上下分屏' }).matches(':enabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '分屏宽度 +10' }));
    fireEvent.click(screen.getAllByRole('button', { name: '恢复分屏布局' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
    expect(screen.getByRole('button', { name: '确认关闭此分屏？再点一次' })).toBeTruthy();
    await flush();
    expect(api.resizeRexGrid).toHaveBeenCalledOnce();

    api.getPanes.mockResolvedValue(panes(.6, {}));
    await flush(5_000);
    expect(screen.getByText('Rex 客户端正在控制尺寸，暂无法修改')).toBeTruthy();
    expect(sizeButtons().every(button => button.matches(':disabled'))).toBe(true);

    api.getPanes.mockResolvedValue(panes(.6));
    await flush(5_000);
    expect(screen.queryByText(/正在控制尺寸/)).toBeNull();
    expect(sizeButtons().every(button => button.matches(':enabled'))).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: '恢复分屏布局' })[0]!);
    await flush();
    expect(api.resizeRexGrid).toHaveBeenLastCalledWith(left, { restore: {
      dividers: [{ id: 'right-column', ratio: .5, expectedRatio: .6 }],
      layout: [{ id: 'right-column', signature: 'a'.repeat(64), ratio: .6 }],
      sizes: [{ block: 'block:' + right.split(':').at(-1), axis: 'width', size: 80, expectedSize: 90 }],
    } });

    const failedOpen = deferred<ReturnType<typeof panes>>();
    api.getPanes.mockReturnValueOnce(failedOpen.promise);
    const pendingOpen = windowBarProps().onManagePane(right);
    await act(async () => { await windowBarProps().onManagePane(left); });
    await act(async () => { failedOpen.reject(new Error('older ownership read failed')); await pendingOpen; });
    expect(screen.getByRole('button', { name: '分屏高度 +10' })).toBeTruthy();

    const pickedPane = deferred<ReturnType<typeof panes>>();
    api.getPanes.mockReturnValueOnce(pickedPane.promise);
    const pickedPaneOpen = windowBarProps().onManagePane(right);
    act(() => windowBarProps().onSelectPane(right));
    await act(async () => { pickedPane.resolve(panes(.5)); await pickedPaneOpen; });
    expect(screen.queryByRole('button', { name: '分屏高度 +10' })).toBeNull();
    api.closePane.mockResolvedValue({ ok: true });
    api.getPanes.mockResolvedValue(panes(.5).filter(pane => pane.id !== right));
    fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭此分屏？再点一次' }));
    await flush();
    expect(api.closePane).toHaveBeenCalledWith(right);
  });

  it('refreshes pane geometry from tmux before opening the pane map', async () => {
    await renderManagedSession();
    const callsBeforeOpen = api.getPanes.mock.calls.length;
    api.getPanes.mockResolvedValueOnce(stalePanes.map((pane) => (
      pane.id === '%1' ? { ...pane, width: 59, height: 30 } : { ...pane, width: 60, height: 30, left: 60 }
    )));

    await act(async () => { await windowBarProps().onBeforePaneMapOpen?.('@1'); });

    expect(windowBarProps().panes.find((pane) => pane.id === '%1')).toMatchObject({ width: 59, height: 30 });
    expect(api.getPanes).toHaveBeenCalledTimes(callsBeforeOpen + 1);
  });

  it('keeps a pane switched under the pane map unfocused and restores the prior terminal owner on close', async () => {
    await renderManagedSession();
    act(() => terminalProps().onInputFocusChange(true));

    act(() => {
      windowBarProps().onPaneMapOpenChange(true);
      overlayActivity.set(true);
    });
    await flush();
    expect(terminal.blurInput).toHaveBeenCalled();
    expect(terminalProps().autoFocusInput).toBe(false);

    act(() => windowBarProps().onSelectPane('%2'));
    await flush();
    expect(terminalProps().pane).toBe('%2');
    expect(terminalProps().autoFocusInput).toBe(false);
    expect(terminal.focusInput).not.toHaveBeenCalled();

    act(() => {
      windowBarProps().onPaneMapOpenChange(false);
      overlayActivity.set(false);
    });
    await flush(20);
    expect(terminal.focusInput).toHaveBeenCalledOnce();
  });

  it('returns desktop keyboard ownership to the terminal when the terminal is tapped', async () => {
    await renderManagedSession();

    act(() => terminalProps().onTap());

    expect(terminal.focusInput).toHaveBeenCalledOnce();
  });

  it('preserves the saved theme and keeps the terminal override independent of appearance', async () => {
    localStorage.setItem('tw_chat_tone','ink');
    const view = await renderManagedSession();
    const app = requiredElement(view.container, '.app');
    const check = (tone: string, terminal = tone) => {
      expect(app.dataset.chatTone).toBe(tone);
      expect(app.dataset.terminalTone).toBe(terminal);
      expect(localStorage.getItem('tw_chat_tone')).toBe(tone);
    };
    check('ink');
    fireEvent.click(requiredElement(app,'.drawer-settings'));
    await flush();
    fireEvent.click(screen.getByRole('button',{name:/外观主题/}));
    const group = within(screen.getByRole('group',{name:'外观主题'}));
    expect(group.getAllByRole('button')).toHaveLength(5);
    const toggle = screen.getByRole('checkbox',{name:'终端始终使用经典深色'});
    fireEvent.click(toggle);
    expect(localStorage.getItem('tw_terminal_classic')).toBe('1');
    fireEvent.click(group.getByRole('button',{name:'暖黄'}));
    check('light','classic');
    fireEvent.click(group.getByRole('button',{name:'纯净浅色'}));
    check('pure','classic');
    fireEvent.click(toggle);
    check('pure');
    expect(localStorage.getItem('tw_terminal_classic')).toBeNull();
    fireEvent.click(group.getByRole('button',{name:'石墨深色'}));
    check('classic');
  });

  it('switches input and layout together without changing the selected terminal', async () => {
    vi.stubGlobal('matchMedia', (query:string) => Object.assign(new EventTarget(), {
      matches: query === '(min-width: 1024px)' || query === '(min-width: 735px)',
    }));
    const view = await renderManagedSession();
    const app = requiredElement(view.container, '.app');
    expect(app.dataset.sidebar).toBe('pinned');
    const pane = terminalProps().pane;
    fireEvent.click(within(requiredElement(app, '.topbar')).getByRole('button', {name:'文件'}));
    await flush();
    expect(document.querySelector('.desktop-tool-sheet.open')).toBeTruthy();
    fireEvent.click(requiredElement(app,'.drawer-settings'));await flush();
    fireEvent.click(screen.getByRole('button',{name:/设备模式/}));await flush();
    const choose = async (name:string) => {
      const options = within(screen.getByRole('group',{name:'设备模式'}));
      fireEvent.click(options.getByRole('button',{name}));await flush();
      expect(terminalProps().pane).toBe(pane);
    };
    await choose('手机');
    expect(app.dataset.sidebar).toBeUndefined();
    expect(app.dataset.device).toBe('mobile');
    expect(terminalProps().desktop).toBe(false);
    expect(app.querySelector('.hamburger')).toBeTruthy();
    expect(document.querySelector('.desktop-tool-sheet')).toBeNull();
    expect(document.querySelector('.file-sheet.open')).toBeNull();
    await choose('平板');
    expect(app.dataset.sidebar).toBe('closed');
    expect(terminalProps().desktop).toBe(false);
    expect(document.querySelector('.desktop-tool-sheet.open')).toBeTruthy();
    expect(localStorage.getItem('tw_keyboard_mode')).toBe('tablet');
    await choose('电脑');
    expect(terminalProps().desktop).toBe(true);
    expect(app.dataset.sidebar).toBe('pinned');
    await choose('自动识别');
    expect(app.dataset.device).toBe('desktop');
    expect(localStorage.getItem('tw_keyboard_mode')).toBe('auto');
  });

  it('supports tablet draft shortcuts without forwarding bare keys to the terminal', async () => {
    localStorage.setItem('tw_keyboard_mode','tablet');
    const view = await renderManagedSession();
    expect(view.container.querySelector('.app')?.getAttribute('data-device')).toBe('tablet');
    fireEvent.keyDown(document.body, {key:'Enter',shiftKey:true});
    expect(bottomDock.focusComposer).toHaveBeenCalledOnce();
    const capture = document.createElement('input');
    capture.className = 'cmd-capture';
    view.container.append(capture);
    fireEvent.keyDown(capture, {key:'Enter', shiftKey:true, isComposing:true});
    expect(bottomDock.focusComposer).toHaveBeenCalledOnce();
    fireEvent.keyDown(capture, {key:'Enter', shiftKey:true});
    expect(bottomDock.focusComposer).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document.body,{key:'a'});
    expect(terminal.forwardPageKey).not.toHaveBeenCalled();
  });

  it('keeps sidebar activation and preview dismissal out of the live terminal', async () => {
    vi.stubGlobal('matchMedia', (query:string) => Object.assign(new EventTarget(), {matches:query === '(min-width: 1024px)'}));
    const view = await renderManagedSession();
    terminal.forwardPageKey.mockReturnValue(true);
    const toggle = requiredElement(view.container,'.desktop-sidebar-toggle');
    for (const key of [' ', 'Enter', 'Tab']) fireEvent.keyDown(toggle,{key});
    fireEvent.click(toggle);
    fireEvent.click(requiredElement(view.container,'.session-name'));
    expect(view.container.querySelector('.app[data-sidebar=peek]')).toBeTruthy();
    fireEvent.keyDown(document.body,{key:'Escape'});
    expect(view.container.querySelector('.app[data-sidebar=closed]')).toBeTruthy();
    expect(terminal.forwardPageKey).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body,{key:'a'});
    expect(terminal.forwardPageKey).toHaveBeenCalledOnce();
    await flush();
  });

  it('moves desktop keyboard ownership into the draft on Shift+Enter', async () => {
    await renderManagedSession();

    act(() => terminalProps().onRequestDraft());

    expect(terminal.blurInput).toHaveBeenCalledOnce();
    expect(bottomDock.focusComposer).toHaveBeenCalledOnce();
  });

  it('keeps page-level physical keys connected to the terminal after toolbar focus', async () => {
    const view = await renderManagedSession();
    terminal.forwardPageKey.mockReturnValue(true);
    const toolbarButton = document.createElement('button');
    view.container.append(toolbarButton);
    toolbarButton.focus();

    fireEvent.keyDown(toolbarButton, { key: 'a', code: 'KeyA', keyCode: 65 });

    expect(terminal.forwardPageKey).toHaveBeenCalledOnce();
    expect(terminal.forwardPageKey.mock.calls[0]?.[0]).toMatchObject({ key: 'a', code: 'KeyA' });
  });

  it('opens the draft page-wide while leaving editors, F5, and F12 alone', async () => {
    const view = await renderManagedSession();
    const toolbarButton = document.createElement('button');
    const editor = document.createElement('textarea');
    view.container.append(toolbarButton, editor);

    fireEvent.keyDown(toolbarButton, { key: 'Enter', shiftKey: true });
    expect(bottomDock.focusComposer).toHaveBeenCalledOnce();
    expect(terminal.forwardPageKey).not.toHaveBeenCalled();

    fireEvent.keyDown(toolbarButton, { key: 'F5' });
    fireEvent.keyDown(toolbarButton, { key: 'F12' });
    fireEvent.keyDown(editor, { key: 'x', code: 'KeyX', keyCode: 88 });
    expect(terminal.forwardPageKey).not.toHaveBeenCalled();
  });

  it('focuses the chat composer page-wide on Shift+Enter but leaves focused Shift+Enter local', async () => {
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue([{ ...stalePanes[0], agent: 'pi', command: 'pi' }, stalePanes[1]]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: 'pi', label: 'Pi', capabilities: {
        inbox: true, conversation: true, interaction: false, subscriptionUsage: false,
      } }],
      runs: [{ agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' }],
      health: [],
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const path = String(input);
      const body = path.includes('/api/agents/conversation/discover') ? {
        descriptor: {
          session: { agentId: 'pi', sessionId: 'session-1' },
          run: { agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' },
          viewId: 'view-1', historyVersion: 'history-1',
          capabilities: { history: true, live: 'poll', sendable: true },
        },
      } : path.includes('/api/agents/conversation/page') ? {
        status: 'ok', page: {
          sessionId: 'session-1', viewId: 'view-1', historyVersion: 'history-1',
          items: [], hasMore: false,
        },
      } : path.includes('/api/agents/conversation-controls') ? {
        controls: {
          activity: 'idle', submissions: [],
          queue: { items: [], canSteer: false, canEdit: true, canRemove: true },
        },
      } : {};
      return { ok: true, status: 200, json: async () => body } as Response;
    }));
    const view = await renderApp();
    await flush();
    act(() => windowBarProps().onLensChange?.('chat'));
    await flush();

    const input = requiredElement<HTMLTextAreaElement>(view.container, '.chat-composer textarea.cc-text');
    const toolbarButton = document.createElement('button');
    view.container.append(toolbarButton);
    toolbarButton.focus();

    fireEvent.keyDown(toolbarButton, { key: 'Enter', shiftKey: true });
    expect(document.activeElement).toBe(input);
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('keeps the composer mounted while the new session history is still loading', async () => {
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([staleWindow]);
    api.getPanes.mockResolvedValue([{ ...stalePanes[0], agent: 'pi', command: 'pi' }, stalePanes[1]]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: 'pi', label: 'Pi', capabilities: {
        inbox: true, conversation: true, interaction: false, subscriptionUsage: false,
      } }],
      runs: [{ agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' }],
      health: [],
    });
    const pageResponse = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const path = String(input);
      const body = path.includes('/api/agents/conversation/discover') ? {
        descriptor: {
          session: { agentId: 'pi', sessionId: 'session-1' },
          run: { agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1' },
          viewId: 'view-1', historyVersion: 'history-1',
          capabilities: { history: true, live: 'poll', sendable: true },
        },
      } : path.includes('/api/agents/conversation-controls') ? {
        controls: {
          activity: 'idle', submissions: [],
          queue: { items: [], settled: [], canSteer: false, canEdit: true, canRemove: true },
        },
      } : null;
      if (path.includes('/api/agents/conversation/page')) return pageResponse.promise;
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
    }));
    const view = await renderApp();
    act(() => windowBarProps().onLensChange?.('chat'));
    await flush();

    expect(view.container.querySelector('.agent-conversation-state')).toBeTruthy();
    const composer = requiredElement<HTMLTextAreaElement>(
      view.container, '.chat-composer textarea.cc-text',
    );
    fireEvent.change(composer, { target: { value: 'loading 期间也能编辑' } });
    expect(composer.value).toBe('loading 期间也能编辑');

    pageResponse.resolve({
      ok: true, status: 200, json: async () => ({
        status: 'ok', page: {
          sessionId: 'session-1', viewId: 'view-1', historyVersion: 'history-1',
          items: [], hasMore: false,
        },
      }),
    } as Response);
    await flush();
  });
});

describe('App window switching', () => {
  it.each(['restore','drawer','tab'])('uses host focus on %s when memory is stale and retains a valid local selection', async entry => {
    localStorage.setItem('tw_keyboard_mode','mobile');
    const session = {id:'$1',name:'work'};
    const home = {id:'@1',name:'home',panes:1};
    const panes = [{id:'%2',active:false,agent:null},{id:'%3',active:true,agent:null}];
    const target = {id:'@2',name:'target',panes:2,activePaneId:'%2',paneList:panes};
    const windows = entry === 'restore' ? [target] : [home,target];
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    localStorage.setItem('tw_pane',JSON.stringify({'@2':'%gone'}));
    api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValue([{session,windows}]);
    api.getPanes.mockImplementation(async id => id === home.id ? [{id:'%1',agent:null}] : panes);
    await renderApp();
    await act(async () => {
      if (entry === 'tab') await windowBarProps().onSelectWindow(target);
      if (entry === 'drawer') await roleEntry.drawer!.onSelectSession({session,windows,window:target});
    });
    expect(terminalProps().pane).toBe('%3');
    api.getPanes.mockResolvedValue(panes.map(pane => ({...pane,active:!pane.active})));
    await flush(5000);
    expect(terminalProps().pane).toBe('%3');
  });

  it.each(['window','pane','project'])('keeps the current workspace when a notification has a stale target (%s)', async kind => {
    const worker = new EventTarget();
    Object.defineProperty(navigator,'serviceWorker',{value:worker,configurable:true});
    const current = {id:'$1',name:'current'}, source = {id:'$2',name:'source'};
    const home = {id:'@1',name:'home',panes:1,paneList:[{id:'%1',agent:null}]};
    const remaining = {id:'@2',name:'remaining',panes:1,paneList:[{id:'%2',agent:null}]};
    localStorage.setItem('tw_bound',JSON.stringify([current.name]));
    api.getSessions.mockResolvedValue([current,source]);
    api.getSessionTopology.mockResolvedValue([{session:current,windows:[home]},{session:source,windows:[remaining]}]);
    const view = await renderApp();
    if (kind === 'project') { chooseProjectHome(); await flush(); }
    const surface = requiredElement(view.container,kind === 'project' ? '.project-content' : '[data-testid="terminal-pane"]');
    await act(async () => {
      worker.dispatchEvent(new MessageEvent('message',{data:{type:'navigate',session:source.name,
        window:kind === 'pane' ? remaining.id : '@moved', pane:'%gone'}}));
    });
    await flush();
    expect(view.container.contains(surface)).toBe(true);
    expect(roleEntry.drawer!.rootView).toBe(kind === 'project' ? 'project' : 'session');
    if (kind !== 'project') expect(terminalProps().pane).toBe('%1');
    expect(JSON.parse(localStorage.getItem('tw_win')!)[source.id]).toBeUndefined();
    expect(screen.getByText('要打开的内容暂时不可用。')).toBeTruthy();
  });

  it('keeps a late Session rename off another perspective and preserves a newer rename form',async()=>{
    const a={id:'$1',name:'a'},b={id:'$2',name:'b'},w={id:'@1',name:'a',panes:1,active:true};
    const rename=deferred();localStorage.setItem('tw_bound',JSON.stringify(['a','b']));
    api.getSessions.mockResolvedValue([a,b]);api.getWindows.mockResolvedValue([w]);api.getPanes.mockResolvedValue([{id:'%1',active:true,width:80,agent:null}]);
    api.renameSession.mockReturnValue(rename.promise);const view=await renderApp();
    await act(async()=>{roleEntry.drawer!.onRenameSession!(a)});
    fireEvent.change(requiredElement(view.container,'.settings-card .bind-input'),{target:{value:'renamed'}});
    fireEvent.click(requiredElement(view.container,'.settings-card .bind-confirm'));await flush();
    fireEvent.click(requiredElement(view.container,'.settings-card .settings-close'));await flush();
    chooseProjectHome();await flush();
    await act(async()=>{roleEntry.drawer!.onRenameSession!(b)});await flush();
    await act(async()=>{rename.resolve({})});await flush();
    expect(location.hash.replace(/^#/, '')).toBe('');
    expect(requiredElement<HTMLInputElement>(view.container,'.settings-card .bind-input').value).toBe('b');
    expect(JSON.parse(localStorage.getItem('tw_bound')!)).toEqual(['renamed','b']);
  });
  it('cancels a bound Drawer selection when its session is unbound before panes resolve', async () => {
    const a={id:'$1',name:'a'},b={id:'$2',name:'b'};
    const wa={id:'@1',name:'a',panes:1,active:true},wb={id:'@2',name:'b',panes:1,active:true};
    const slow=deferred();localStorage.setItem('tw_bound',JSON.stringify(['a','b']));
    api.getSessions.mockResolvedValue([a,b]);api.getWindows.mockImplementation(async id=>id===a.id?[wa]:[wb]);
    api.getPanes.mockImplementation(async id=>id===wa.id?[{id:'%1',active:true,width:80,agent:null}]:slow.promise);
    await renderApp();
    act(()=>{roleEntry.drawer!.onSelectSession({session:b,windows:[wb],window:wb})});
    await act(async()=>{roleEntry.drawer!.onUnbind('b')});
    await act(async()=>{slow.resolve([{id:'%2',active:true,width:80,agent:null}])});await flush();
    expect(terminalProps().pane).toBe('%1');expect(location.hash).not.toContain('b');
    expect(localStorage.getItem('tw_bound')).toBe(JSON.stringify(['a']));
  });
  it('does not let a previous row close timer dismiss a newer perspective Drawer', async()=>{
    const a={id:'$1',name:'a'},w={id:'@1',name:'a',panes:1,active:true};
    localStorage.setItem('tw_bound',JSON.stringify(['a']));
    api.getSessions.mockResolvedValue([a]);api.getWindows.mockResolvedValue([w]);api.getPanes.mockResolvedValue([{id:'%1',active:true,width:80,agent:null}]);
    await renderApp();fireEvent.click(requiredElement(document,'.hamburger'));await flush();
    act(()=>{roleEntry.drawer!.onSelectSession({session:a,windows:[w],window:w})});
    chooseProjectHome();
    fireEvent.click(requiredElement(document,'.hamburger'));await flush(140);
    expect(roleEntry.drawer!.open).toBe(true);
  });
  it.each(['#/project/P/agent/R','#/s/b/w/@2/p/%2'])('ignores internally traversed deep link %s',async(hash)=>{
    const a={id:'$1',name:'a'},w={id:'@1',name:'a',panes:1,active:true};
    localStorage.setItem('tw_bound',JSON.stringify(['a']));api.getSessions.mockResolvedValue([a]);
    api.getWindows.mockResolvedValue([w]);api.getPanes.mockResolvedValue([{id:'%1',active:true,width:80,agent:null}]);
    await renderApp();projectRoleApi.getProject.mockClear();api.getSessions.mockClear();
    await act(async()=>{history.replaceState({exitRoot:true},'',hash);window.dispatchEvent(new HashChangeEvent('hashchange'))});await flush();
    expect(terminalProps().pane).toBe('%1');expect(projectRoleApi.getProject).not.toHaveBeenCalled();
    expect(api.getSessions).not.toHaveBeenCalled();expect(location.hash).toBe('#a');
  });

  it('keeps the terminal input focused when a cached pane is corrected and a restore plan arrives', async () => {
    localStorage.setItem('tw_keyboard_mode','mobile');
    const pane = { id: '%1', active: true, width: 80, agent: null };
    localStorage.setItem('tw_bound', JSON.stringify(['current']));
    api.getSessions.mockResolvedValue([{ id: '$7', name: 'current' }]);
    api.getWindows.mockResolvedValue([{ id: '@1', name: 'one', panes: 1, active: true, activePaneId: pane.id }]);
    api.getPanes.mockResolvedValue([pane]);
    await renderApp();
    const dock = screen.getByTestId('dock-input');
    act(() => dock.focus());
    api.getPanes.mockResolvedValue([{ ...pane, id: '%2' }]);
    await flush(5_000);
    expect(screen.getByTestId('terminal-pane').textContent).toBe('%2');
    expect(document.activeElement).toBe(dock);
    api.getSessions.mockResolvedValue([]);
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: activePlan() });
    await flush(15_000);
    expect(screen.queryByRole('dialog', {name: '恢复工作区'})).toBeNull();
    expect(document.activeElement).toBe(dock);
    act(() => dock.blur());
    await flush(15_000);
    expect(screen.queryByRole('dialog', {name: '恢复工作区'})).toBeNull();
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
  });

  it.each([false, true])('rechecks panes on foreground wake after selection (background switch %s)', async background => {
    const session = { id: '$7', name: 'current' };
    const win = { id: '@1', name: 'one', panes: 1, active: true, activePaneId: '%1' };
    const pane = { id: '%1', active: true, width: 80, agent: null };
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    const target = background ? { ...win, id: '@2', active: false } : win;
    api.getWindows.mockResolvedValue(background ? [win, target] : [win]);
    api.getPanes.mockResolvedValue([pane]);
    await renderApp();
    if (background) Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => { await windowBarProps().onSelectWindow(target); });
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    api.getPanes.mockClear().mockResolvedValue([{ ...pane, id: '%2' }]);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(api.getPanes).toHaveBeenCalledWith(target.id, expect.objectContaining({ fresh: true }));
    expect(terminalProps().pane).toBe('%2');
  });

  it('preserves the Dock for current window/pane reselect and A → slow B → A', async () => {
    const session={id:'$7',name:'current'};
    const first={id:'@1',name:'one',panes:1,active:true,activePaneId:'%1'};
    const second={id:'@2',name:'two',panes:1,activePaneId:'%2'};
    const pane={id:'%1',active:true,width:80,agent:null};const slow=deferred();
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([first,second]);
    api.getPanes.mockImplementation(async id=>id===first.id?[pane]:slow.promise);
    await renderApp();const dock=screen.getByTestId('dock-input');
    await act(async()=>{await windowBarProps().onSelectWindow(first)});
    expect(screen.getByTestId('dock-input')).toBe(dock);
    await act(async()=>{windowBarProps().onSelectPane('%1')});
    expect(screen.getByTestId('dock-input')).toBe(dock);
    let pending:Promise<void>|undefined;act(()=>{pending=windowBarProps().onSelectWindow(second)});
    await act(async()=>{await windowBarProps().onSelectWindow(first)});
    await act(async()=>{slow.resolve([{...pane,id:'%2'}]);await pending});
    expect(screen.getByTestId('dock-input')).toBe(dock);
    expect(windowBarProps().currentWindowId).toBe(first.id);
  });

  it('publishes Window and panes together and ignores a slower stale pane response', async () => {
    const session = { id: '$7', name: 'current' };
    const first = { id: '@1', name: 'one', active: true, panes: 1, activePaneId: '%1' };
    const second = { id: '@2', name: 'two', active: false, panes: 1, activePaneId: '%2' };
    const third = { id: '@3', name: 'three', active: false, panes: 1, activePaneId: '%3' };
    const secondPanes = deferred();
    const thirdPanes = deferred();
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([first, second, third]);
    api.getPanes
      .mockResolvedValueOnce([{ id: '%1', active: true, width: 80, agent: null }])
      .mockReturnValueOnce(secondPanes.promise)
      .mockReturnValueOnce(thirdPanes.promise);
    await renderApp();

    let secondSwitch: Promise<void> | undefined;
    act(() => { secondSwitch = windowBarProps().onSelectWindow(second); });
    expect(windowBarProps().currentWindowId).toBe('@1');
    expect(screen.getByTestId('terminal-pane').textContent).toBe('%1');

    let thirdSwitch: Promise<void> | undefined;
    act(() => { thirdSwitch = windowBarProps().onSelectWindow(third); });
    expect(windowBarProps().currentWindowId).toBe('@1');
    expect(screen.getByTestId('terminal-pane').textContent).toBe('%1');

    await act(async () => {
      thirdPanes.resolve([{ id: '%3', active: true, width: 120 }]);
      await thirdSwitch;
    });
    await act(async () => {
      secondPanes.resolve([{ id: '%2', active: true, width: 90 }]);
      await secondSwitch;
    });

    expect(windowBarProps().currentWindowId).toBe('@3');
    expect(screen.getByTestId('terminal-pane').textContent).toBe('%3');
  });

  it.each([false, true])('keeps the focused chat composer mounted while a switched window identifies its Agent (pending=%s)', async (pending) => {
    const session = { id: '$7', name: 'current' };
    const first = { id: '@1', name: 'one', active: true, panes: 1, activePaneId: '%1' };
    const second = { id: '@2', name: 'two', active: false, panes: 1, activePaneId: '%2' };
    const firstPane = { id: '%1', active: true, width: 80, height: 24, command: 'codex', cwd: '/work', agent: 'codex' };
    const secondPane = { ...firstPane, id: '%2' };
    const firstRun = { agentId: 'codex', paneId: '%1', runId: 'run-1', sessionId: 'session-1' };
    const secondRun = { agentId: 'codex', paneId: '%2', runId: 'run-2', sessionId: 'session-2' };
    const secondPanes = deferred<typeof secondPane[]>();
    const secondPage = deferred<{
      status: 'ok'; page: {
        sessionId: string; viewId: string; historyVersion: string; hasMore: boolean;
        items: unknown[];
      };
    }>();
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    localStorage.setItem(`tw_lens_${firstPane.id}`, 'chat');
    localStorage.setItem(`tw_lens_${secondPane.id}`, 'chat');
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([first, second]);
    api.getPanes.mockImplementation((windowId: string) => windowId === first.id
      ? Promise.resolve([firstPane]) : secondPanes.promise);
    recoveryApi.describeConversationActivation.mockResolvedValue({state:'pending'});
    const discovery = {
      descriptors: [{ id: 'codex', label: 'Codex', capabilities: { conversation: true, conversationActivation: pending } }],
      runs: [firstRun, secondRun], health: [],
    };
    api.getAgentDiscovery.mockResolvedValue(pending ? {...discovery, runs:[firstRun, {...secondRun, sessionId:undefined}]} : discovery);
    conversationApi.discoverAgentConversation.mockImplementation(async (run: typeof firstRun) => ({
      session: { agentId: run.agentId, sessionId: run.sessionId }, run,
      viewId: run.sessionId, historyVersion: '1',
      capabilities: { history: true, live: 'poll', send: ['prompt'] },
    }));
    conversationApi.readAgentConversationPage.mockImplementation(async (run: typeof firstRun) => (
      run.sessionId === firstRun.sessionId ? {
        status: 'ok', page: { sessionId: run.sessionId, viewId: run.sessionId,
          historyVersion: '1', hasMore: false, items: [] },
      } : secondPage.promise
    ));
    const view = await renderApp();
    const composer = requiredElement<HTMLTextAreaElement>(view.container, '.cc-text');
    act(() => composer.focus());

    if (pending) fireEvent.change(composer, { target: { value: 'first draft' } });
    let switchPromise!: Promise<unknown>;
    act(() => { switchPromise = windowBarProps().onSelectWindow(second); });
    expect(windowBarProps().currentWindowId).toBe(first.id);
    expect(view.container.querySelector('.cc-text')).toBe(composer);
    expect(document.activeElement).toBe(composer);

    await act(async () => {
      secondPanes.resolve([secondPane]);
      await switchPromise;
    });
    await flush();
    expect(view.container.querySelector('.cc-text')).toBe(composer);
    expect(document.activeElement).toBe(composer);

    if (pending) {
      expect(composer.value).toBe('');
      fireEvent.change(composer, { target: { value: 'second draft' } });
      expect(getConversationDraft('codex', firstRun.sessionId)).toBe('first draft');
      api.getAgentDiscovery.mockResolvedValue(discovery);
      await flush(5_000);
      expect(document.activeElement).toBe(composer);
      expect(composer.value).toBe('second draft');
      expect(getConversationDraft('codex', secondRun.sessionId)).toBe('second draft');
      act(() => {
        saveConversationDraft('codex', firstRun.sessionId, '');
        saveConversationDraft('codex', secondRun.sessionId, '');
      });
    }
    await act(async () => {
      secondPage.resolve({
        status: 'ok', page: { sessionId: secondRun.sessionId, viewId: secondRun.sessionId,
          historyVersion: '1', hasMore: false, items: [] },
      });
      await secondPage.promise;
    });
    await flush();
    expect(view.container.querySelector('.cc-text')).toBe(composer);
    expect(document.activeElement).toBe(composer);
  });
});

describe('App unified drawer navigation', () => {
  const project = {id:'p',name:'Project',rootPath:'/work',description:'',version:1,createdAt:'now',updatedAt:'now',archivedAt:null,repositoryRoot:null,defaultAgent:null,executionMode:'project-root'} satisfies Project;
  const session = {id:'$7',name:'current'};
  const win = {id:'@7',name:'main',active:true,panes:1};
  const pane = {id:'%7',command:'sh',active:true,agent:null};
  async function open() {
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    projectRoleApi.getProject.mockResolvedValue(project);
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([win]);
    api.getPanes.mockResolvedValue([pane]);
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url==='/api/projects?archived=false')return Response.json([project]);
      throw new Error('Unexpected request: '+url);
    }));
    const view=await renderApp();
    fireEvent.click(requiredElement(view.container,'.hamburger'));await flush();
    return view;
  }

  it('lists both groups and lets users inspect another project without losing the active terminal', async()=>{
    const {container}=await open();
    const drawer=requiredElement(container,'#session-drawer');
    expect(drawer.querySelector('.project-root-switch')).toBeNull();
    const row=requiredElement(drawer,'[data-project-id="p"]');
    expect(drawer.querySelector('[data-session-name="current"]')).toBeTruthy();
    const terminal=screen.getByTestId('terminal-pane'),dock=screen.getByTestId('dock-input');
    fireEvent.click(requiredElement(row,'.session-section-title'));await flush();
    act(()=>roleEntry.drawer!.onCreateProjectTerminal!(project));await flush();
    expect(screen.getByRole('dialog',{name:'新建终端'}).textContent).toContain('/work');
    expect(screen.getByTestId('terminal-pane')).toBe(terminal);
    expect(screen.getByTestId('dock-input')).toBe(dock);
    expect(container.querySelector('.action-toast')).toBeNull();
  });

  it('refreshes a background session after adding its second window while keeping the project selected',async()=>{
    await open();
    act(()=>roleEntry.drawer!.onSelectProject!(project));await flush();
    const before=roleEntry.drawer!.windowOrderVersion;
    api.fetchPaneCwd.mockResolvedValue({cwd:'/work'});
    api.createWindow.mockResolvedValue({id:'@8'});
    api.getSessionTopology.mockResolvedValue([{session, windows:[{...win,paneList:[pane]}]}]);
    api.getWindows.mockResolvedValue([win,{...win,id:'@8',name:'extra'}]);
    await act(async()=>{await roleEntry.drawer!.onNewWindow!(session.name);});
    fireEvent.click(within(screen.getByRole('dialog',{name:'新建窗口'})).getByRole('button',{name:'新建'}));
    await flush();
    expect(api.createWindow).toHaveBeenCalledOnce();
    expect(roleEntry.drawer!.windowOrderVersion).not.toBe(before);
    expect(roleEntry.drawer!.currentProjectId).toBe(project.id);
  });

  it('waits for a usable independent pane before leaving the project and ignores superseded reads', async()=>{
    const {container}=await open();
    act(()=>roleEntry.drawer!.onSelectProject!(project));await flush();
    const home=requiredElement(container,'.project-content');
    const pending=deferred();
    api.getPanes.mockReturnValueOnce(pending.promise);
    act(()=>{void roleEntry.drawer!.onSelectSession({session,window:win,windows:[win]});});
    await flush();
    expect(requiredElement(container,'.project-content')).toBe(home);
    act(()=>roleEntry.drawer!.onSelectProject!(project));
    await act(async()=>pending.resolve([pane]));await flush();
    expect(requiredElement(container,'.project-content')).toBe(home);
    await act(async()=>{await roleEntry.drawer!.onSelectSession({session,window:win,windows:[win]});});
    expect(terminalProps().pane).toBe(pane.id);
    expect(roleEntry.drawer!.rootView).toBe('session');
    expect(container.querySelector('.action-toast')).toBeNull();
  });

  it('keeps the binding confirmation when opening an independent session from a project', async()=>{
    const {container}=await open();
    act(()=>roleEntry.drawer!.onSelectProject!(project));
    const available = {id:'$8',name:'available'};
    api.getSessions.mockResolvedValue([session,available]);
    const second = {...pane,id:'%second'};
    localStorage.setItem('tw_pane',JSON.stringify({[win.id]:second.id}));
    api.getSessionTopology.mockResolvedValue([{session:available,windows:[
      {...win,panes:2,paneList:[{...pane,active:false},second]},
    ]}]);
    act(()=>roleEntry.drawer!.onBind());await flush();
    fireEvent.click(screen.getByRole('button',{name:'available'}));await flush();
    expect(terminalProps().pane).toBe(pane.id);
    expect(document.querySelectorAll('.action-toast')).toHaveLength(1);
    expect(requiredElement(document,'.action-toast').textContent).toBe('已将终端「available」添加到本机');
    await flush(2600);expect(container.querySelector('.action-toast')).toBeNull();
  });
});

describe('App perspective restore request stages',()=>{
  beforeEach(() => localStorage.setItem('tw_keyboard_mode','mobile'));
  const session={id:'$801',name:'ordinary'},pane={id:'%801',command:'sh',active:true,agent:null};
  const win={id:'@801',name:'main',panes:1,active:true,paneList:[pane]};
  async function ordinary(){
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValue([{session,windows:[win]}]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
    const view=await renderApp();fireEvent.click(requiredElement(view.container,'.hamburger'));await flush();return view;
  }
  const restoreProject=async()=>{
    localStorage.setItem('hm_root_view','project');
    return renderApp();
  };
  const restoreSession=()=>{
    history.replaceState(null,'','#ordinary');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  it('does not follow a reused session id under another name after a name-only lookup',async()=>{
    const worker=new EventTarget();
    Object.defineProperty(navigator,'serviceWorker',{value:worker,configurable:true});
    await renderApp();
    api.getSessions.mockResolvedValue([session]);
    api.getSessionTopology.mockResolvedValue([{session:{...session,name:'unrelated'},windows:[win]}]);
    await act(async()=>{worker.dispatchEvent(new MessageEvent('message',{data:{type:'navigate',session:session.name}}));});
    await flush();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(api.getSessionTopology).toHaveBeenCalledWith([session.id], {fresh:true});
  });

  it('rechecks a roster miss before declaring a just-created bound session missing',async()=>{
    localStorage.setItem('tw_bound',JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([]);
    api.getSessionTopology.mockImplementation(async ids=>[{session,windows:ids.length ? [win] : []}]);
    await renderApp();
    expect(api.getSessionTopology).toHaveBeenCalledWith([], {fresh:true});
    expect(api.getSessionTopology).toHaveBeenCalledWith([session.id], {fresh:true});
    expect(terminalProps().pane).toBe(pane.id);
  });

  it.each(['complete','recreated','incomplete'] as const)('restores ordinary %s topology without waiting for a separate directory read',async variant=>{
    await ordinary();
    chooseProjectHome();await flush();
    const directory=deferred();api.getSessions.mockReturnValue(directory.promise);
    const next=variant==='recreated'?{...session,id:'$802'}:session;
    const panes=deferred();
    api.getSessionTopology.mockClear();
    api.getSessionTopology.mockImplementation(async ids=>variant==='recreated'&&ids.includes(session.id)
      ?[{session:next,windows:[]}]:[{session:next,windows:[variant==='incomplete'?{...win,panes:2}:win]}]);
    if(variant==='incomplete')api.getPanes.mockReturnValue(panes.promise);
    // This case counts only the perspective recovery owner. The open Drawer has its own catalog owner.
    act(restoreSession);await flush();
    expect(api.getSessionTopology).toHaveBeenCalledWith([session.id], {fresh:true});
    if(variant==='incomplete'){
      expect(api.getPanes).toHaveBeenCalledWith(win.id,{fresh:true});expect(screen.queryByTestId('terminal-pane')).toBeNull();
      await act(async()=>{panes.resolve([pane,{...pane,id:'%802'}]);});await flush();
    }
    expect(terminalProps().pane).toBe(pane.id);expect(screen.getByTestId('terminal-pane')).toBeTruthy();
    expect(api.getSessionTopology).toHaveBeenCalledTimes(variant==='recreated'?2:1);
    if(variant==='recreated')expect(api.getSessionTopology).toHaveBeenLastCalledWith([next.id], {fresh:true});
    await act(async()=>{directory.resolve([next]);});await flush();
  });

  it('does not refetch the unified drawer directory when session restoration repairs incomplete topology',async()=>{
    await ordinary();
    chooseProjectHome();await flush();
    act(()=>roleEntry.drawer!.onOpen?.());await flush();
    const directory=deferred(),panes=deferred();api.getSessions.mockReturnValue(directory.promise);
    const complete={...win,panes:2,paneList:[pane,{...pane,id:'%802'}]};let repaired=false;
    api.getSessionTopology.mockClear();api.getSessionTopology.mockImplementation(async()=>[{session,windows:[repaired?complete:{...win,panes:2}]}]);api.getPanes.mockReturnValue(panes.promise);
    act(restoreSession);await flush();expect(api.getSessionTopology).toHaveBeenCalledTimes(1);expect(api.getPanes).toHaveBeenCalledWith(win.id,{fresh:true});expect(screen.queryByTestId('terminal-pane')).toBeNull();
    repaired=true;api.getWindows.mockResolvedValue([complete]);
    await act(async()=>panes.resolve(complete.paneList));await flush();
    expect(api.getSessionTopology).toHaveBeenCalledTimes(1);expect(api.getSessionTopology.mock.calls.every(([ids])=>JSON.stringify(ids)==='["$801"]')).toBe(true);
    expect(roleEntry.drawer!.open).toBe(true);expect(terminalProps().pane).toBe(pane.id);expect(screen.getByTestId('terminal-pane')).toBeTruthy();
    await act(async()=>directory.resolve([session]));await flush();expect(api.getSessionTopology).toHaveBeenCalledTimes(1);
    // Recovery and Drawer have settled; the next five-second tick belongs to the active Session poll.
    await flush(5000);expect(api.getSessionTopology).toHaveBeenCalledTimes(2);expect(api.getSessionTopology).toHaveBeenLastCalledWith([session.id], {fresh:false});
    expect(windowBarProps().currentWindowId).toBe(win.id);expect(terminalProps().pane).toBe(pane.id);expect(windowBarProps().windows[0]?.paneList).toEqual(complete.paneList);
  });

  it.each((['agent','terminal'] as const).flatMap(kind=>(['missing','failed'] as const).map(failure=>({kind,failure}))))(
    'handles $failure remembered project $kind without treating transient errors as deletion',async({kind,failure})=>{
    const project={id:'fallback-project',name:'Project'},role={id:'old-role',projectId:project.id,name:'Role',version:1,agentId:'codex'};
    const nextRole={...role,id:'next-role'},resource={id:'old-terminal',projectId:project.id,name:'Terminal',version:1};
    const nextResource={...resource,id:'next-terminal'};
    const owned={id:'$805',name:'hm-owned-fallback',projectOwned:true},ownedPane={...pane,id:'%805'},ownedWin={...win,id:'@805',paneList:[ownedPane]};
    const target={sessionId:owned.id,sessionName:owned.name,windowId:ownedWin.id,paneId:ownedPane.id};
    const state={status:'running',canStart:false,agentId:'codex',roleVersion:1,continuity:'existing',operationId:'fallback-op',target};
    const snapshot={terminal:nextResource,runtime:{status:'running',operationId:'fallback-op',target}};
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:kind==='agent'?role.id:null,...(kind==='terminal'?{terminalId:resource.id}:{})}));
    localStorage.setItem('tw_lens_'+ownedPane.id,'terminal');
    projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(nextRole);
    projectRoleApi.getProjectAgentRuntime.mockResolvedValue(state);projectTerminalApi.getProjectTerminal.mockResolvedValue(snapshot);
    const error=failure==='missing'?new ApiError('missing',404,null,kind==='agent'?'PROJECT_AGENT_NOT_FOUND':'PROJECT_TERMINAL_NOT_FOUND'):new Error('fresh read unavailable');
    if(kind==='agent')projectRoleApi.getProjectAgent.mockRejectedValueOnce(error);else projectTerminalApi.getProjectTerminal.mockRejectedValueOnce(error);
    projectRoleApi.listProjectAgents.mockResolvedValue(kind==='agent'?[nextRole]:[]);
    // A fallback list may predate a tmux restart. Never use its pane for navigation.
    const stale={...snapshot,runtime:{...snapshot.runtime,target:{...target,sessionId:'$799',paneId:'%799'}}};
    const exited={terminal:{...resource,id:'closed'},runtime:{status:'exited',operationId:'exited-op'}};
    projectTerminalApi.listProjectTerminals.mockImplementation(async(_projectId,read)=>read==='fresh'?[exited,snapshot]:[stale]);
    api.getSessionTopology.mockImplementation(async ids=>ids.includes(owned.id)?[{session:owned,windows:[ownedWin]}]:[{session,windows:[win]}]);
    const {container}=await restoreProject();await flush();
    if(failure==='missing'){
      if(kind==='terminal'){
        expect(projectTerminalApi.listProjectTerminals).toHaveBeenCalledWith(project.id,'fresh');
        expect(api.getSessionTopology.mock.calls.some(([ids]) => ids?.includes('$799'))).toBe(false);
      }
      expect(terminalProps().pane).toBe(ownedPane.id);
      expect(windowBarProps().currentWindowId).toBe(kind==='agent'?nextRole.id:nextResource.id);
    }else{
      expect(screen.queryByTestId('terminal-pane')).toBeNull();
      expect(screen.getByText('暂时无法打开项目，请重试。')).toBeTruthy();
      expect(container.querySelector('.app > .workspace-load-error')).toBeNull();
      expect(JSON.parse(localStorage.getItem('handmux.project-agent-selection')!).projectId).toBe(project.id);
    }
    expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  });

  it.each([false,true])('preserves project-home selection and rejects an archived remembered project, archived=%s',async archived=>{
    const unrelated=deferred();
    const project={id:'home-project',name:'Home',archivedAt:archived?'now':null};
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
    projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.listProjectAgents.mockReturnValue(unrelated.promise);projectTerminalApi.listProjectTerminals.mockReturnValue(unrelated.promise);
    const {container}=await restoreProject();
    expect(roleEntry.drawer!.currentProjectId).toBe(archived?null:project.id);
    expect(roleEntry.drawer!.currentProjectRoleId).toBeNull();expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(projectRoleApi.getProjectAgentRuntime).not.toHaveBeenCalled();expect(projectTerminalApi.getProjectTerminal).not.toHaveBeenCalled();
    await act(async()=>{unrelated.resolve([]);});await flush();
  });

  it('drops a remembered project restore retry when that project is unbound',async()=>{
    const broken={id:'removed-restore',name:'Broken'},other={id:'other-restore',name:'Other'};
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([broken.id,other.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:broken.id,roleId:null}));
    projectRoleApi.getProject.mockImplementation(async id=>{
      if(id===broken.id)throw new ApiError('/api/private -> 502',502,'private restore');
      return other;
    });
    const {container}=await restoreProject();
    const recovery=screen.getByText('暂时无法连接服务，请重试。').parentElement!;
    const retry=within(recovery).getByRole('button',{name:'重试'});
    await act(async()=>{
      localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([other.id]));
      roleEntry.drawer!.onUnbindProject!(broken.id);
    });
    expect(screen.queryByText('暂时无法连接服务，请重试。')).toBeNull();
    fireEvent.click(retry);await flush();
    expect(projectRoleApi.getProject).not.toHaveBeenCalledWith(other.id);
  });

  it.each(['agent','terminal'] as const)('retries remembered project %s with new fresh authority after topology preparation fails',async kind=>{
    const project={id:'retry-project',name:'Project'},role={id:'retry-role',projectId:project.id,name:'Role',version:1,agentId:'codex'};
    const resource={id:'retry-terminal',projectId:project.id,name:'Terminal',version:1};
    const owned={id:'$804',name:'hm-owned-retry',projectOwned:true},ownedPane={...pane,id:'%804'},ownedWin={...win,id:'@804',paneList:[ownedPane]};
    const target={sessionId:owned.id,sessionName:owned.name,windowId:ownedWin.id,paneId:ownedPane.id};
    const state={status:'running',canStart:false,agentId:'codex',roleVersion:1,continuity:'existing',operationId:'retry-op',target};
    const snapshot={terminal:resource,runtime:{status:'running',operationId:'retry-op',target}};
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:kind==='agent'?role.id:null,...(kind==='terminal'?{terminalId:resource.id}:{})}));
    localStorage.setItem('tw_lens_'+ownedPane.id,'terminal');
    projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);
    projectRoleApi.getProjectAgentRuntime.mockResolvedValue(state);projectTerminalApi.getProjectTerminal.mockResolvedValue(snapshot);
    projectRoleApi.listProjectAgents.mockResolvedValue([role]);projectTerminalApi.listProjectTerminals.mockResolvedValue([snapshot]);
    api.getSessionTopology.mockRejectedValue(new Error('fresh topology unavailable'));
    const {container}=await restoreProject();
    const recovery = screen.getByText('暂时无法打开项目，请重试。').parentElement!;
    expect(container.querySelector('.app > .workspace-load-error')).toBeNull();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    const read=kind==='agent'?projectRoleApi.getProjectAgentRuntime:projectTerminalApi.getProjectTerminal;read.mockClear();
    api.getSessionTopology.mockResolvedValue([{session:owned,windows:[ownedWin]}]);
    fireEvent.click(within(recovery).getByRole('button',{name:'重试'}));await flush();await flush();
    expect(read).toHaveBeenCalledWith(project.id,kind==='agent'?role.id:resource.id,'fresh');
    expect(terminalProps()).toMatchObject({pane:ownedPane.id,readEnabled:true,writeEnabled:true});
  });

  it('drops a pending project roster when a session window supersedes the project opening', async () => {
    await ordinary();
    const project = {id:'pending-project',name:'Pending'} as Project;
    const role = {id:'pending-role',projectId:project.id,name:'Pending',version:1,agentId:'codex'} as ProjectAgentRole;
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    const runtime=deferred(), roles=deferred(), retry=deferred();
    projectRoleApi.getProject.mockResolvedValue(project);
    projectRoleApi.getProjectAgent.mockResolvedValue(role);
    projectRoleApi.getProjectAgentRuntime.mockReturnValueOnce(runtime.promise).mockResolvedValue({status:'stopped'});
    projectRoleApi.listProjectAgents.mockReturnValueOnce(roles.promise).mockReturnValue(retry.promise);
    act(() => { roleEntry.drawer!.onSelectProjectAgent!(project,role); });
    await flush();
    expect(projectRoleApi.listProjectAgents).toHaveBeenCalledTimes(1);
    await act(async () => { await windowBarProps().onSelectWindow(win); });
    await flush();
    await act(async () => { roles.resolve([role]); runtime.resolve({status:'stopped'}); });
    await flush();
    expect(windowBarProps().currentWindowId).toBe(win.id);
    act(() => { roleEntry.drawer!.onSelectProjectAgent!(project,role); });
    await flush();
    expect(windowBarProps().currentWindowId).toBe(role.id);
    expect(windowBarProps().windows).toEqual([]);
    await act(async () => { retry.resolve([role]); });
    expect(windowBarProps().windows.map(row => row.id)).toEqual([role.id]);
  });

  it.each(['agent','terminal'] as const)('restores remembered project %s without unrelated lists and still awaits fresh runtime and owned topology',async kind=>{
    const project={id:'fast-project',name:'Project'},role={id:'fast-role',projectId:project.id,name:'Role',version:1,agentId:'codex'};
    const resource={id:'fast-terminal',projectId:project.id,name:'Terminal',version:1};
    const owned={id:'$803',name:'hm-owned',projectOwned:true},ownedPane={...pane,id:'%803'},ownedWin={...win,id:'@803',paneList:[ownedPane]};
    const target={sessionId:owned.id,sessionName:owned.name,windowId:ownedWin.id,paneId:ownedPane.id};
    const runtime=deferred(),topology=deferred(),unrelated=deferred(),health=deferred();
    localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
    localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:kind==='agent'?role.id:null,...(kind==='terminal'?{terminalId:resource.id}:{})}));
    localStorage.setItem('tw_lens_'+ownedPane.id,'terminal');
    projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);
    projectRoleApi.listProjectAgents.mockReturnValue(unrelated.promise);projectTerminalApi.listProjectTerminals.mockReturnValue(unrelated.promise);
    projectRoleApi.getProjectAgentRuntime.mockReset().mockReturnValueOnce(runtime.promise).mockReturnValue(health.promise);
    projectTerminalApi.getProjectTerminal.mockReset().mockReturnValueOnce(runtime.promise).mockReturnValue(health.promise);
    api.getSessionTopology.mockClear().mockImplementation(ids=>ids.includes(owned.id)?topology.promise:Promise.resolve([{session,windows:[win]}]));
    const {container}=await restoreProject();
    const read=kind==='agent'?projectRoleApi.getProjectAgentRuntime:projectTerminalApi.getProjectTerminal;
    expect(read).toHaveBeenCalledTimes(1);expect(screen.queryByTestId('terminal-pane')).toBeNull();
    const state={status:'running',canStart:false,agentId:'codex',roleVersion:1,continuity:'existing',operationId:'fast-op',target};
    const snapshot={terminal:resource,runtime:{status:'running',operationId:'fast-op',target}};
    await act(async()=>{runtime.resolve(kind==='agent'?state:snapshot);});await flush();
    expect(api.getSessionTopology).toHaveBeenCalledWith([owned.id], {fresh:true});expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(projectRoleApi.listProjectAgents).toHaveBeenCalledWith(project.id);
    expect(projectTerminalApi.listProjectTerminals).toHaveBeenCalledWith(project.id);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async()=>{topology.resolve([{session:owned,windows:[ownedWin]}]);});await flush();await flush();
    expect(terminalProps()).toMatchObject({pane:ownedPane.id,readEnabled:true,writeEnabled:true});
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(1);expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
    await act(async()=>{unrelated.resolve([]);health.resolve(kind==='agent'?state:snapshot);});await flush();
  });
});

describe('App workspace recovery', () => {
  function recoveryRow() {
    return screen.getByRole('button', { name: /^恢复工作区/ });
  }

  async function openRecoverySettings() {
    fireEvent.click(requiredElement(document, '.drawer-settings'));
    await flush();
  }

  async function logoutFromRecovery() {
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
  }

  async function renderRecovery() {
    const view = await renderApp();
    await openRecoverySettings();
    fireEvent.click(recoveryRow());
    await flush();
    return view;
  }

  it('opens a project and returns to the terminal directly without adding history', async () => {
    const session = {id:'$7',name:'current'}, win = {id:'@7',name:'main',active:true,panes:1};
    localStorage.setItem('tw_bound', JSON.stringify([session.name]));
    api.getSessions.mockResolvedValue([session]);
    api.getWindows.mockResolvedValue([win]);
    api.getPanes.mockResolvedValue([{id:'%7',active:true,width:80,height:24,command:'bash',cwd:'/'}]);
    await renderApp();
    const pane=terminalProps().pane;
    const push=vi.spyOn(history,'pushState');
    chooseProjectHome();await flush();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(roleEntry.drawer!.currentProjectId).toBe('p');
    await act(async()=>{await roleEntry.drawer!.onSelectSession({session,windows:[win],window:win});});
    expect(terminalProps().pane).toBe(pane);
    expect(roleEntry.drawer!.currentProjectId).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it.each(['session', 'project'])('opens the Drawer from the menu and title, leaving the spare topbar space inert (%s)', async (perspective) => {
    localStorage.setItem('hm_root_view', perspective);
    localStorage.setItem('tw_bound', JSON.stringify(['current']));
    api.getSessions.mockResolvedValue([{ id: '$7', name: 'current' }]);
    api.getWindows.mockResolvedValue([{ id: '@7', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([{ id: '%7', active: true, width: 80, height: 24, command: 'bash', cwd: '/' }]);
    const { container } = await renderApp();
    const menu = requiredElement<HTMLButtonElement>(container, '.hamburger');
    const titleArea = requiredElement(container, '.topbar-title');
    const title = requiredElement<HTMLButtonElement>(titleArea, '.session-name');

    fireEvent.click(titleArea);
    await flush();
    expect(requiredElement(container, '.drawer').classList.contains('open')).toBe(false);
    expect(title.getAttribute('aria-expanded')).toBe('false');
    fireEvent.pointerDown(title, { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(title);
    fireEvent.click(title);
    await flush();
    expect(requiredElement(container, '.drawer').classList.contains('open')).toBe(true);
    expect(title.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(container.querySelector('.drawer-backdrop')!);
    await flush();
    expect(requiredElement(container, '.drawer').classList.contains('open')).toBe(false);
    fireEvent.click(menu);
    await flush();
    expect(requiredElement(container, '.drawer').classList.contains('open')).toBe(true);
  });

  it('scans for unmanaged Agents only while the drawer is open', async () => {
    localStorage.setItem('tw_bound', JSON.stringify(['current']));
    api.getSessions.mockResolvedValue([{ id: '$7', name: 'current' }]);
    api.getWindows.mockResolvedValue([{ id: '@7', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([{ id: '%7', active: true, width: 80, height: 24, command: 'bash', cwd: '/' }]);
    const { container } = await renderApp();
    await flush(15000);
    expect(api.getOrphans).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
    fireEvent.click(requiredElement(container, '.hamburger'));
    await flush();
    expect(api.getOrphans).toHaveBeenCalledOnce();
    fireEvent.click(requiredElement(container, '.drawer-backdrop'));
    await flush(15000);
    expect(api.getOrphans).toHaveBeenCalledOnce();
  });

  it('polls only workspace status until a device explicitly opens recovery', async () => {
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: activePlan() });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    const { container } = await renderApp();
    const sessionsAtEntry = api.getSessions.mock.calls.length;
    await flush(30_000);
    expect(api.getWorkspaceProtectionStatus.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(api.getSessions).toHaveBeenCalledTimes(sessionsAtEntry);
    expect(api.getWorkspaceCheckpoints).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
    await openRecoverySettings();
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
    expect(recoveryRow().textContent).toContain('检测到可恢复的工作区');
    fireEvent.click(recoveryRow());
    await flush();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '恢复 1 个终端' })).toBeTruthy();
  });

  it.each(['close', 'back'])('opens recovery in General settings and restores focus on %s', async (action) => {
    api.getSessions.mockResolvedValue([{ id: '$7', name: 'current' }]);
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    const { container } = await renderApp();
    fireEvent.click(requiredElement(container, '.hamburger'));
    await flush();
    expect(screen.queryByRole('button', { name: /^恢复工作区/ })).toBeNull();
    await openRecoverySettings();
    const row = recoveryRow();
    expect(row.closest('.settings-page-group')?.textContent).toContain('通用');
    expect(row.textContent).not.toContain('检测到可恢复的工作区');
    expect(getWorkspacePromptState('checkpoint-a')).toEqual({});
    // A touch click need not focus the row before the settings page becomes inert.
    fireEvent.click(row);
    await flush();
    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    if (action === 'close') fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    else act(() => backButtons.entries.at(-1)?.close());
    await flush();
    expect(document.activeElement).toBe(row);
    expect(recoveryRow()).toBe(row);
    act(() => backButtons.entries.at(-1)?.close());
    await flush();
    expect(container.querySelector('.settings-page')).toBeNull();
    expect(requiredElement(container, '.drawer').classList.contains('open')).toBe(true);
  });

  it('keeps recovery discoverable after the device ignores a pending backup, without opening automatically', async () => {
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: activePlan() });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    const { container } = await renderApp();
    expect(screen.queryByRole('dialog', { name: '恢复工作区' })).toBeNull();
    fireEvent.click(requiredElement(container, '.workspace-restore-hint'));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush(15_000);
    expect(getWorkspacePromptState('checkpoint-a')).toEqual({});
    expect(container.querySelector('.workspace-restore-hint')).toBeTruthy();
    await openRecoverySettings();
    fireEvent.click(recoveryRow());
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '不再提示' }));
    await flush(15_000);
    expect(getWorkspacePromptState('checkpoint-a')).toEqual({ ignored: true });
    expect(container.querySelector('.workspace-restore-hint')).toBeNull();
    expect(recoveryRow()).toBeTruthy();
  });

  it('applies a remote mapping from status even after the prompt expires', async () => {
    const mapping = { id: 'mapping-from-another-device', runtime: { sessions: { '$1': '$9' } } };
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: resolvedPlan({ mapping }) });
    const { container } = await renderApp();
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenCalledWith(mapping, undefined);
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
    expect(container.querySelector('.workspace-restore-hint')).toBeNull();
  });

  it('opens the pending checkpoint, retries the selected history item, and submits only checked sessions', async () => {
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: activePlan({ checkpointId: 'other' }) });
    api.getWorkspaceCheckpoints.mockResolvedValue([
      { id: 'checkpoint-a', status: 'ok', sessionCount: 1 },
      { id: 'other', status: 'ok', sessionCount: 2 },
    ]);
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan())
      .mockRejectedValueOnce(new Error('/private/path'))
      .mockResolvedValue(activePlan({ checkpointId: 'other', historical: true, mapping: { id: 'stale' }, sessions: [
        { action: 'create', sourceName: 'one' },
        { action: 'create-renamed', sourceName: 'two', targetName: 'two-restored' },
        { action: 'already-present', sourceName: 'live' },
      ] }));
    await renderRecovery();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledWith('checkpoint-a', false);
    const dialog = screen.getByRole('dialog', { name: '恢复工作区' });
    fireEvent.click(within(dialog).getByText('工作区快照'));
    fireEvent.click(within(dialog).getByText('2 个终端'));
    await flush();
    expect(within(dialog).queryByText(/private/)).toBeNull();
    fireEvent.click(within(dialog).getByText('重试'));
    await flush();
    expect(api.getWorkspaceRestorePlan).toHaveBeenLastCalledWith('other', true);
    expect(storage.applyWorkspaceRestoreMapping).not.toHaveBeenCalled();
    const submit = within(dialog).getByRole('button', { name: '恢复 0 个终端' });
    expect(within(dialog).getByRole('checkbox', { name: /live/ }).matches(':disabled')).toBe(true);
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(api.startWorkspaceRestore).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText('two'));
    fireEvent.click(submit);
    await flush();
    expect(api.startWorkspaceRestore).toHaveBeenCalledWith({ checkpointId: 'other', sessions: ['two'], historical: true });
    api.getWorkspaceRestoreOperation.mockResolvedValue({
      id: 'operation-a', status: 'succeeded', mapping: { id: 'old-mapping' },
      results: [{ status: 'restored', sourceName: 'two', targetName: 'two-restored-2' }],
    });
    await flush(1000);
    expect(storage.applyWorkspaceRestoreMapping).not.toHaveBeenCalled();
    expect(screen.getByText('two → two-restored-2')).toBeTruthy();
    expect(getBoundSessions()).toEqual(['two-restored-2']);
  });

  it('uses the fresh archive list ahead of a stale resolved hint and keeps opt-out after status catches up', async () => {
    const checkpointId = 'checkpoint-b';
    const mapping = { id: 'mapping-b', checkpointId, names: { project: 'project-restored' } };
    const archivedAt = '2026-07-20T01:45:00.000Z';
    const actual = await vi.importActual<typeof import('./storage.js')>('./storage.js');
    storage.applyWorkspaceRestoreMapping.mockImplementation(actual.applyWorkspaceRestoreMapping);
    api.getWorkspaceProtectionStatus.mockResolvedValueOnce({ status: 'protected', recovery: resolvedPlan() })
      .mockResolvedValue({ status: 'protected', recovery: resolvedPlan({ checkpointId, mapping, archivedAt }) });
    api.getWorkspaceCheckpoints.mockResolvedValue([
      { id: checkpointId, status: 'ok', archivedAt }, { id: 'checkpoint-a', status: 'ok' },
    ]);
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan({ checkpointId }));
    api.getWorkspaceRestoreOperation.mockResolvedValue({
      id: 'operation-a', status: 'succeeded', mapping,
      results: [{ status: 'restored', sourceName: 'project', targetName: 'project-restored' }],
    });
    await renderRecovery();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledWith(checkpointId, false);
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    fireEvent.click(screen.getByLabelText('恢复后添加到本机'));
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenNthCalledWith(1, { ...mapping, archivedAt }, new Set(['project']));
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenNthCalledWith(2, { ...mapping, archivedAt }, undefined);
    expect(getBoundSessions()).toEqual(['project']);
  });

  it('offers only unfinished sessions by default and permits confirming a surviving target', async () => {
    api.getWorkspaceProtectionStatus.mockResolvedValue({ status: 'protected', recovery: activePlan() });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan({
      sessions: [{ sourceName: 'survivor', action: 'already-present' }],
      planSummary: { create: 0, renamed: 0, alreadyPresent: 1 },
    }));
    await renderRecovery();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledWith('checkpoint-a', false);
    expect(screen.getByText(/不会重新创建/)).toBeTruthy();
    expect(screen.queryByLabelText('恢复后添加到本机')).toBeNull();
    expect(screen.queryByText(/升级 Handmux/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确认关联 1 个终端' }));
    await flush();
    expect(api.startWorkspaceRestore).toHaveBeenCalledWith({ checkpointId: 'checkpoint-a', sessions: ['survivor'], confirmOnly: ['survivor'] });
  });

  it('refreshes a stale confirmation without automatically creating a closed session', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan({
      sessions: [{ sourceName: 'old', action: 'already-present' }],
    })).mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockResolvedValue({ id: 'operation-a', status: 'failed', errorCode: 'plan-failed' });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '确认关联 1 个终端' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '刷新预览' }));
    await flush();
    expect(api.getWorkspaceRestorePlan).toHaveBeenLastCalledWith('checkpoint-a', false);
    expect(api.startWorkspaceRestore).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '恢复 1 个终端' })).toBeTruthy();
  });

  it.each(['succeeded', 'failed', 'rejected', 'lost response', '408'])('honors opt-out until the restore outcome is known after %s', async status => {
    const actual = await vi.importActual<typeof import('./storage.js')>('./storage.js');
    storage.applyWorkspaceRestoreMapping.mockImplementation(actual.applyWorkspaceRestoreMapping);
    const mapping = { id: 'first', checkpointId: 'checkpoint-a', names: { project: 'custom', other: 'other-copy' } };
    const start = deferred();
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.startWorkspaceRestore.mockReturnValueOnce(start.promise);
    api.getWorkspaceRestoreOperation.mockResolvedValue(status === 'succeeded' ? {
      id: 'operation-a', status, mapping,
      results: [{ status: 'restored', sourceName: 'project', targetName: 'custom' }],
    } : { id: 'operation-a', status: 'failed', errorCode: 'workspace_target_unavailable' });
    await renderRecovery();
    localStorage.setItem('tw_bound', JSON.stringify(['project', 'other']));
    fireEvent.click(screen.getByLabelText('恢复后添加到本机'));
    fireEvent.change(screen.getByLabelText('project 恢复后的名称'), { target: { value: 'custom' } });
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    if (status === 'succeeded') {
      // Another page shares storage but has no access to the initiating page's React refs.
      actual.applyWorkspaceRestoreMapping(mapping);
      expect(getBoundSessions()).toEqual(['project', 'other', 'other-copy']);
    }
    if (status === 'rejected') start.reject(new ApiError('rejected', 400));
    else if (status === '408') start.reject(new ApiError('timeout', 408));
    else if (status === 'lost response') start.reject(new Error('timeout'));
    else start.resolve({ operationId: 'operation-a', status: 'pending' });
    await flush();
    if (status === 'lost response' || status === '408') {
      actual.applyWorkspaceRestoreMapping(mapping);
      expect(getBoundSessions()).toEqual(['project', 'other', 'other-copy']);
    }
    expect(getBoundSessions()).not.toContain('custom');
    actual.applyWorkspaceRestoreMapping({ ...mapping, id: 'later', names: { ...mapping.names, project: 'different' } });
    expect(getBoundSessions()).toContain('different');
  });

  it('retries an occupied name, preserves opt-out across status polls, and verifies identity before binding', async () => {
    const mapping = { id: 'next', checkpointId: 'checkpoint-a', names: { project: 'custom' },
      logical: { sessions: { [ACTIVE_SESSION]: '$8' } } };
    const actual = await vi.importActual<typeof import('./storage.js')>('./storage.js');
    storage.applyWorkspaceRestoreMapping.mockImplementation(actual.applyWorkspaceRestoreMapping);
    api.getWorkspaceProtectionStatus.mockResolvedValueOnce({ status: 'protected', recovery: null })
      .mockResolvedValueOnce({ status: 'protected', recovery: null })
      .mockResolvedValue({ status: 'protected', recovery: resolvedPlan({ mapping }) });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'failed', errorCode: 'workspace_target_unavailable',
    }).mockResolvedValue({
      id: 'operation-a', status: 'succeeded', mapping,
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'custom', status: 'restored' }],
    });
    await renderRecovery();
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    fireEvent.click(screen.getByLabelText('恢复后添加到本机'));
    fireEvent.change(screen.getByLabelText('project 恢复后的名称'), { target: { value: 'taken' } });
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('名称已被占用');
    fireEvent.change(screen.getByLabelText('project 恢复后的名称'), { target: { value: 'custom' } });
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush(15000);
    expect(api.startWorkspaceRestore).toHaveBeenLastCalledWith({
      checkpointId: 'checkpoint-a', sessions: ['project'], targetNames: { project: 'custom' },
    });
    expect(getBoundSessions()).toEqual(['project']);
    const enter = screen.getByRole('button', { name: '添加到本机并打开 custom' });
    const session = { name: 'custom', id: '$8', logicalId: ACTIVE_SESSION };
    const windows = [{ id: '@7', name: 'main', panes: 1, paneList: [{ id: '%7', width: 80 }] }];
    for (const replacement of [{ id: '$9' }, { logicalId: null }, { logicalId: 'other' }, { projectOwned: true }]) {
      api.getSessionTopology.mockResolvedValueOnce([{ session: { ...session, ...replacement }, windows }]);
      fireEvent.click(enter);
      await flush();
      expect(screen.queryByTestId('terminal-pane')).toBeNull();
      expect(getBoundSessions()).toEqual(['project']);
    }
    api.getSessionTopology.mockResolvedValueOnce([{ session, windows }]);
    fireEvent.click(enter);
    await flush();
    expect(terminalProps().pane).toBe('%7');
    expect(getBoundSessions()).toEqual(['project', 'custom']);
  });

  it('discards a late direct-entry response after closing the result', async () => {
    const topology = deferred();
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockResolvedValue({
      id: 'operation-a', status: 'succeeded',
      mapping: { logical: { sessions: { [ACTIVE_SESSION]: '$8' } } },
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'custom', status: 'restored' }],
    });
    await renderRecovery();
    fireEvent.click(screen.getByLabelText('恢复后添加到本机'));
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    api.getSessionTopology.mockReturnValueOnce(topology.promise);
    fireEvent.click(screen.getByRole('button', { name: '添加到本机并打开 custom' }));
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await flush();
    topology.resolve([{
      session: { name: 'custom', id: '$8', logicalId: ACTIVE_SESSION },
      windows: [{ id: '@7', name: 'main', panes: 1, paneList: [{ id: '%7', width: 80 }] }],
    }]);
    await flush();
    expect(getBoundSessions()).toEqual([]);
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(recoveryRow()).toBeTruthy();
  });

  it('applies the latest mapping without binding opted-out names when status has not arrived', async () => {
    const delayed = deferred();
    const mapping = { id: 'current-mapping' };
    api.getWorkspaceProtectionStatus.mockReturnValueOnce(delayed.promise);
    api.getWorkspaceCheckpoints.mockResolvedValue([
      { id: 'bad', status: 'corrupt' }, { id: 'checkpoint-a', status: 'ok' },
    ]);
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockResolvedValue({
      id: 'operation-a', status: 'succeeded', mapping,
      results: [{ status: 'restored', sourceName: 'project', targetName: 'project-restored' }],
    });
    await renderRecovery();
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    fireEvent.click(screen.getByLabelText('恢复后添加到本机'));
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenCalledWith(mapping, new Set(['project']));
    delayed.resolve({ status: 'protected', recovery: resolvedPlan({ mapping }) });
    await flush();
    expect(getBoundSessions()).toEqual(['project']);
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenCalledOnce();
  });

  it('keeps historical recovery unavailable on older servers and only submits their pending subset', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan({ historical: false, supportsRestoreChoices: false }));
    await renderRecovery();
    fireEvent.click(screen.getByText('工作区快照'));
    fireEvent.click(screen.getByText('未知时间'));
    await flush();
    expect(screen.getByText(/升级 Handmux/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByText('project'));
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.startWorkspaceRestore).toHaveBeenCalledWith({ checkpointId: 'checkpoint-a', sessions: ['project'] });
  });

  it('does not request a plan without any saved checkpoints', async () => {
    api.getWorkspaceCheckpoints.mockResolvedValue([]);
    await renderRecovery();
    expect(api.getWorkspaceRestorePlan).not.toHaveBeenCalled();
    expect(screen.getByText(/暂时没有可恢复的快照/)).toBeTruthy();
  });

  it('posts once, retries with the same operationId, applies mapping, and opens a verified session only on request', async () => {
    const mapping = {
      id: 'mapping-success',
      names: { project: 'project-restored' },
      runtime: { sessions: { '$1': '$10' }, windows: { '@1': '@10' }, panes: { '%1': '%12' } },
      logical: {
        sessions: { [ACTIVE_SESSION]: '$10' },
        windows: { [ACTIVE_WINDOW]: '@10' },
        panes: { [ACTIVE_PANE]: '%12' },
      },
    };
    api.getWorkspaceProtectionStatus.mockResolvedValueOnce({ status: 'protected', recovery: activePlan() })
      .mockResolvedValue({ status: 'protected', recovery: resolvedPlan() });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getSessions.mockResolvedValue([{ id: '$10', name: 'project-restored', logicalId: ACTIVE_SESSION }]);
    api.getWindows.mockResolvedValue([{ id: '@10', name: 'main' }]);
    api.getPanes.mockResolvedValue([{ id: '%11', width: 80 }, { id: '%12', width: 80 }]);
    api.getWorkspaceRestoreOperation
      .mockResolvedValueOnce({ id: 'operation-a', status: 'pending', progress: { completed: 0, total: 3 }, results: [] })
      .mockRejectedValueOnce(new ApiError('/private/server failure', 503, 'workspace unavailable'))
      .mockRejectedValueOnce(new ApiError('timeout', 408))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ id: 'operation-a', status: 'running', progress: { completed: 2, total: 3 }, results: [] })
      .mockResolvedValueOnce({
        id: 'operation-a', status: 'succeeded', progress: { completed: 3, total: 3 },
        summary: { sessions: 1, windows: 1, panes: 2 },
        results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored' }],
        mapping,
      });

    const { container } = await renderRecovery();
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    const restore = screen.getByRole('button', { name: '恢复 1 个终端' });
    fireEvent.click(restore);
    fireEvent.click(restore);
    await flush();
    expect(api.startWorkspaceRestore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: '恢复工作区' })).toBeNull();

    await flush(1_000); // 503 poll; operationId must be retained
    await flush(1_000); // HTTP timeout
    await flush(1_000); // disconnected transport poll; operationId must still be retained
    await flush(1_000); // running 2 / 3
    expect(recoveryRow().textContent).toContain('正在恢复 2 / 3…');
    fireEvent.click(recoveryRow());
    await flush();
    expect(within(screen.getByRole('dialog', { name: '恢复工作区' })).getByText('正在恢复 2 / 3…')).toBeTruthy();
    await flush(1_000); // succeeded

    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(6);
    expect(api.getWorkspaceRestoreOperation.mock.calls.every(([id]) => id === 'operation-a')).toBe(true);
    expect(storage.applyWorkspaceRestoreMapping).toHaveBeenCalledWith(mapping, new Set(['project']));
    expect(api.getSessions).not.toHaveBeenCalled();
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(api.getPanes).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(getBoundSessions()).toEqual(['project', 'project-restored']);
    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    expect(screen.getByText('本次恢复：1 个终端 · 1 个窗口 · 2 个分屏')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '打开 project-restored' }));
    await flush();
    expect(api.getSessionTopology).toHaveBeenCalledWith(['$10'], { fresh: true });
    expect(screen.queryByRole('dialog', { name: '恢复工作区' })).toBeNull();
    expect(container.querySelector('.settings-page')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '添加终端会话' })).toBeNull();
    expect(terminalProps().pane).toBe('%11');
  });

  it('keeps a succeeded operation visible when safe server warnings need attention', async () => {
    const mapping = {
      id: 'mapping-warning', names: { project: 'project-restored' },
      runtime: { sessions: {}, windows: {}, panes: {} },
      logical: { sessions: { [ACTIVE_SESSION]: '$30' }, windows: {}, panes: {} },
    };
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getSessions.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: '$30', name: 'project-restored' }]);
    api.getWindows.mockResolvedValue([{ id: '@30', name: 'main' }]);
    api.getPanes.mockResolvedValue([{ id: '%30', width: 80 }]);
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, mapping,
      warningCodes: ['live-reconcile-failed'],
      results: [{
        logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored',
        warningCodes: ['agent-warning'], warningMessage: '/private/agent-secret',
      }],
    });

    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();

    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    expect(screen.getByText(/实时工作区状态核对失败/)).toBeTruthy();
    expect(screen.getByText(/project：Agent 未能继续原对话/)).toBeTruthy();
    expect(screen.queryByText(/private\/agent-secret/)).toBeNull();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
  });

  it('keeps a warned success through a resolved poll until the user dismisses it', async () => {
    api.getWorkspaceRestorePlan
      .mockResolvedValueOnce(activePlan())
      .mockResolvedValue(resolvedPlan());
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, mapping: null,
      warningCodes: ['live-reconcile-failed'],
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', status: 'already-present' }],
    });

    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(screen.getByText(/实时工作区状态核对失败/)).toBeTruthy();

    await flush(15_000);
    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    expect(screen.getByText(/实时工作区状态核对失败/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush();
    await flush(15_000);
    expect(screen.queryByRole('dialog', { name: '恢复工作区' })).toBeNull();
  });

  it('keeps the completion result without attempting to open the restored session', async () => {
    const mapping = {
      id: 'mapping-retry', names: { project: 'project-restored' },
      runtime: { sessions: {}, windows: {}, panes: {} },
      logical: { sessions: { [ACTIVE_SESSION]: '$40' }, windows: {}, panes: {} },
    };
    const terminal = {
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, mapping,
      warningCodes: [],
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored', warningCodes: [] }],
    };
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan()).mockResolvedValueOnce(resolvedPlan());
    api.getSessions
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('/private/session refresh failed'))
      .mockResolvedValue([{ id: '$40', name: 'project-restored' }]);
    api.getWindows
      .mockRejectedValueOnce(new Error('/private/window refresh failed'))
      .mockResolvedValue([{ id: '@40', name: 'main' }]);
    api.getPanes.mockResolvedValue([{ id: '%40', width: 80 }]);
    api.getWorkspaceRestoreOperation.mockResolvedValue(terminal);

    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    expect(screen.getByText('本次恢复：1 个终端 · 0 个窗口 · 0 个分屏')).toBeTruthy();
    expect(api.getSessions).not.toHaveBeenCalled();
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(api.getPanes).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('clears a warned completion result when the dialog is closed', async () => {
    const mapping = {
      id: 'mapping-warning-retry', names: { project: 'project-restored' },
      runtime: { sessions: {}, windows: {}, panes: {} },
      logical: { sessions: { [ACTIVE_SESSION]: '$45' }, windows: {}, panes: {} },
    };
    const terminal = {
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, mapping,
      warningCodes: ['live-reconcile-failed'],
      results: [{
        logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored',
        warningCodes: ['agent-warning'],
      }],
    };
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getSessions
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('/private/first navigation failed'))
      .mockResolvedValueOnce([{ id: '$45', name: 'project-restored' }]);
    api.getWindows.mockResolvedValue([{ id: '@45', name: 'main' }]);
    api.getPanes.mockResolvedValue([{ id: '%45', width: 80 }]);
    api.getWorkspaceRestoreOperation.mockResolvedValue(terminal);

    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(screen.getByText(/实时工作区状态核对失败/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: '恢复工作区' })).toBeNull();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('stops operation polling immediately after an auth failure', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockRejectedValue(new UnauthorizedError());
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);

    await flush(5_000);
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
  });

  it('does not let a late start response revive an operation after logout', async () => {
    const start = deferred();
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.startWorkspaceRestore.mockReturnValueOnce(start.promise);
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();

    await logoutFromRecovery();
    await flush();
    start.resolve({ operationId: 'operation-stale', status: 'pending' });
    await flush();
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: 'new-token' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    await flush();

    expect(api.getWorkspaceRestoreOperation).not.toHaveBeenCalled();
  });

  it('keeps monitoring the active operation when a newer checkpoint plan poll arrives', async () => {
    const operation = deferred();
    const nextPlan = activePlan({ checkpointId: 'checkpoint-b', capturedAt: '2026-07-20T02:42:00.000Z' });
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceProtectionStatus.mockResolvedValueOnce({ status: 'protected' })
      .mockResolvedValue({ status: 'protected', recovery: nextPlan });
    api.getWorkspaceRestoreOperation
      .mockReturnValueOnce(operation.promise)
      .mockResolvedValue({ id: 'operation-a', status: 'succeeded', mapping: { id: 'mapping-old' }, results: [] });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);

    await flush(15_000);
    const restoring = within(screen.getByRole('dialog', { name: '恢复工作区' })).getByRole('button', { name: /正在恢复/ });
    if (!(restoring instanceof HTMLButtonElement)) throw new Error('expected restoring button');
    expect(restoring.disabled).toBe(true);
    operation.resolve({ id: 'operation-a', status: 'pending', progress: { completed: 0, total: 1 }, results: [] });
    await flush();
    await flush(1_000);

    expect(storage.applyWorkspaceRestoreMapping).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(2);
    expect(api.getWorkspaceRestoreOperation.mock.calls.every(([id]) => id === 'operation-a')).toBe(true);
  });

  it('stops on operation 404 and renders only the safe operation-not-found copy', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockRejectedValue(new ApiError('/private/missing operation', 404, 'operation not found'));
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(screen.getByText(/此恢复任务已不可用/)).toBeTruthy();
    expect(screen.queryByText(/private\/missing/)).toBeNull();

    await flush(5_000);
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
  });

  it('stops other non-auth 4xx polls with a safe generic error', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockRejectedValue(new ApiError('/private/conflict', 409, 'secret conflict'));
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(screen.getByText(/终端未恢复；请检查 handmux 日志后重试/)).toBeTruthy();
    expect(screen.queryByText(/private|secret conflict/)).toBeNull();

    await flush(5_000);
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
  });

  it('cancels an unresolved operation poll on logout without applying its late response', async () => {
    const pending = deferred();
    api.getWorkspaceRestorePlan.mockResolvedValue(activePlan());
    api.getWorkspaceRestoreOperation.mockReturnValueOnce(pending.promise);
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);

    await logoutFromRecovery();
    await flush();
    pending.resolve({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 },
      mapping: { id: 'late-mapping' }, results: [], warningCodes: [],
    });
    await flush();
    await flush(5_000);
    expect(storage.applyWorkspaceRestoreMapping).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
  });

  it('does not refresh restored session topology after completion', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan());
    api.getSessions.mockResolvedValueOnce([]);
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, warningCodes: [],
      mapping: { id: 'mapping-cancelled' },
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored', warningCodes: [] }],
    });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.getSessions).not.toHaveBeenCalled();
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledOnce();
    expect(api.getWorkspaceProtectionStatus).toHaveBeenCalledTimes(2);
  });

  it.each(['windows', 'panes'])('does not request restored-session %s topology', async (stage) => {
    const mapping = {
      id: `mapping-cancelled-${stage}`, names: { project: 'project-restored' },
      runtime: { sessions: {}, windows: {}, panes: {} },
      logical: { sessions: { [ACTIVE_SESSION]: '$60' }, windows: {}, panes: {} },
    };
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan());
    api.getSessions.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: '$60', name: 'project-restored' }]);
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, warningCodes: [], mapping,
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', targetName: 'project-restored', status: 'restored', warningCodes: [] }],
    });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(api.getPanes).not.toHaveBeenCalled();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('ignores late plan/protection results after logout cancels terminal finalization', async () => {
    const planStatus = deferred();
    const protectionStatus = deferred();
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan()).mockReturnValueOnce(planStatus.promise);
    api.getWorkspaceProtectionStatus.mockResolvedValueOnce({ status: 'protected' }).mockReturnValueOnce(protectionStatus.promise);
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, warningCodes: [], mapping: null,
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', status: 'already-present', warningCodes: [] }],
    });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.getWorkspaceRestorePlan).toHaveBeenCalledOnce();
    await logoutFromRecovery();
    await flush();
    planStatus.resolve(resolvedPlan({ mapping: { id: 'late-plan-mapping' } }));
    protectionStatus.resolve({ status: 'degraded', errorCode: 'live-corrupt' });
    await flush();
    expect(storage.applyWorkspaceRestoreMapping).not.toHaveBeenCalled();
  });

  it('shows partial session errors and the restored topology without navigating', async () => {
    const successId = '10000000-0000-4000-8000-000000000002';
    const failedId = ACTIVE_SESSION;
    const partialPlan = activePlan({
      pendingCount: 2,
      planSummary: { create: 2, renamed: 0, alreadyPresent: 0, unsupported: 0 },
      sessions: [
        { logicalId: successId, sourceName: 'docs', targetName: 'docs', action: 'create', activeWindowId: 'w-docs', windowLinks: [] },
        { logicalId: failedId, sourceName: 'web', targetName: 'web', action: 'create', activeWindowId: ACTIVE_WINDOW, windowLinks: [] },
      ],
      active: { sessionId: failedId, windowId: ACTIVE_WINDOW, paneId: ACTIVE_PANE },
    });
    const mapping = {
      id: 'mapping-partial',
      names: { docs: 'docs' },
      runtime: { sessions: {}, windows: {}, panes: {} },
      logical: { sessions: { [successId]: '$20' }, windows: {}, panes: {} },
    };
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(partialPlan).mockResolvedValueOnce(partialPlan);
    api.getSessions
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('/private/navigation-secret'))
      .mockResolvedValueOnce([{ id: '$20', name: 'docs' }]);
    api.getWindows.mockResolvedValue([{ id: '@20', name: 'docs' }]);
    api.getPanes.mockResolvedValue([{ id: '%20', width: 80 }]);
    api.getWorkspaceRestoreOperation.mockResolvedValue({
      id: 'operation-a', status: 'partial', progress: { completed: 2, total: 2 }, mapping,
      results: [
        { logicalId: successId, sourceName: 'docs', targetName: 'docs', status: 'restored' },
        { logicalId: failedId, sourceName: 'web', status: 'failed', errorCode: 'tmux-unavailable', errorMessage: '/private/secret' },
      ],
    });

    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 2 个终端' }));
    await flush();
    await flush();

    expect(screen.getByText('本次恢复：1 个终端 · 0 个窗口 · 0 个分屏')).toBeTruthy();
    expect(screen.getByText(/web：tmux 不可用；请确认 tmux 已运行后重试/)).toBeTruthy();
    expect(screen.queryByText(/private\/(secret|navigation-secret)/)).toBeNull();
    expect(api.getWorkspaceRestoreOperation).toHaveBeenCalledTimes(1);
    expect(getBoundSessions()).toEqual(['docs']);
    expect(api.getWindows).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('shows an idempotent all-already-present result without a rebind action', async () => {
    api.getWorkspaceRestorePlan.mockResolvedValueOnce(activePlan()).mockResolvedValueOnce(resolvedPlan());
    api.getSessions.mockResolvedValue([]);
    api.getWorkspaceRestoreOperation.mockResolvedValueOnce({
      id: 'operation-a', status: 'succeeded', progress: { completed: 1, total: 1 }, mapping: null,
      results: [{ logicalId: ACTIVE_SESSION, sourceName: 'project', status: 'already-present' }],
    });
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    await flush();
    expect(screen.getByRole('dialog', { name: '恢复工作区' })).toBeTruthy();
    expect(screen.getByText('本次恢复：0 个终端 · 0 个窗口 · 0 个分屏')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /打开/ })).toBeNull();
    expect(getBoundSessions()).toEqual([]);
    expect(screen.getByRole('button', { name: '完成' })).toBeTruthy();
    expect(api.getWindows).not.toHaveBeenCalled();
  });

  it('drops a late preview after closing and reopening on another checkpoint', async () => {
    const delayed = deferred();
    api.getWorkspaceCheckpoints.mockResolvedValueOnce([{ status: 'ok', id: 'old' }])
      .mockResolvedValue([{ status: 'ok', id: 'checkpoint-a' }]);
    api.getWorkspaceRestorePlan.mockReturnValueOnce(delayed.promise).mockResolvedValue(activePlan());
    await renderRecovery();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await flush();
    fireEvent.click(recoveryRow());
    await flush();
    delayed.resolve(activePlan({ checkpointId: 'old', sessions: [] }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '恢复 1 个终端' }));
    await flush();
    expect(api.startWorkspaceRestore).toHaveBeenCalledWith(expect.objectContaining({ checkpointId: 'checkpoint-a' }));
  });

  it('shows a sanitized degraded protection warning in Settings and removes it after protection recovers', async () => {
    api.getWorkspaceRestorePlan.mockRejectedValue(new Error('no checkpoint'));
    api.getWorkspaceProtectionStatus
      .mockResolvedValueOnce({ status: 'degraded', lastSuccessfulCaptureAt: null, errorCode: 'live-corrupt' })
      .mockResolvedValueOnce({ status: 'protected', lastSuccessfulCaptureAt: '2026-07-20T02:00:00.000Z', errorCode: null });
    await renderApp();
    fireEvent.click(requiredElement(document, '.hamburger'));
    await flush();
    fireEvent.click(requiredElement(document, '.drawer-settings'));
    await flush();
    expect(screen.getByText('工作区未受保护')).toBeTruthy();
    expect(screen.getByText(/工作区状态副本已损坏/)).toBeTruthy();

    await flush(15_000);
    expect(screen.queryByText('工作区未受保护')).toBeNull();
  });
});


describe('App consumes conversation control commands', () => {
  async function openControls(commandsOnly = false, mode='mobile') {
    localStorage.setItem('tw_keyboard_mode',mode);
    const pane = { id: '%73', active: true, width: 80, height: 24, command: 'codex', cwd: '/work', agent: 'codex' };
    const otherPane = { ...pane, id: '%74', active: false };
    const run = { agentId: 'codex', paneId: pane.id, runId: 'control-run', sessionId: 'control-session' };
    const otherRun = { ...run, paneId: otherPane.id, runId: 'other-run', sessionId: 'other-session' };
    localStorage.setItem(`tw_lens_${otherPane.id}`, 'chat');
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 2 }]);
    api.getPanes.mockResolvedValue([pane, otherPane]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: 'codex', label: 'Codex', capabilities: {
        conversation: true, ...(commandsOnly ? { conversationCommands: true }
          : { sessionControl: true, conversationGoal: true }),
      } }], runs: [run, otherRun], health: [],
    });
    conversationApi.discoverAgentConversation.mockImplementation(async (run) => ({
      session: { agentId: run.agentId, sessionId: run.sessionId }, run,
      viewId: run.sessionId, historyVersion: '1', capabilities: { history: true, live: 'poll', send: ['prompt'] },
    }));
    conversationApi.readAgentConversationPage.mockImplementation(async (run) => ({
      status: 'ok', page: { sessionId: run.sessionId, viewId: run.sessionId,
        historyVersion: '1', hasMore: false, items: [] },
    }));
    const view = render(<StrictMode><App /></StrictMode>);
    await flush(); await flush();
    return view;
  }
  async function sendCommand(command: string) {
    const input = requiredElement(document, '.cc-text');
    fireEvent.change(input, { target: { value: command } });
    fireEvent.click(requiredElement(document,'.cc-send'));
    await flush();
  }
  it('limits three desktop chats to two live streams and releases hidden panes on maximize',async()=>{
    localStorage.setItem('tw_bound','["three"]');
    api.getSessions.mockResolvedValue([{id:'$1',name:'three'}]);
    api.getWindows.mockResolvedValue([{id:'@1',name:'three',active:true,panes:3}]);
    const panes=['%1','%2','%3'].map((id,i)=>({id,active:!i,agent:'fixture',command:'fixture'}));
    const runs=panes.map(({id})=>({agentId:'fixture',runId:'run'+id,sessionId:'session'+id,paneId:id}));
    for(const {id} of panes)localStorage.setItem('tw_lens_'+id,'chat');
    api.getPanes.mockResolvedValue(panes);
    api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'fixture',label:'Fixture',capabilities:{conversation:true}}],runs,health:[]});
    conversationApi.discoverAgentConversation.mockImplementation(async run=>({
      session:run,run,viewId:run.sessionId,historyVersion:'1',capabilities:{history:true,live:'delta'},
    }));
    const live=new Set<string>();
    streamOverride.run = async(run,opts)=>{
      live.add(run.paneId);
      await new Promise<void>(resolve=>opts?.signal?.addEventListener('abort',()=>{live.delete(run.paneId);resolve();}));
    };
    conversationApi.readAgentConversationPage.mockImplementation(async run=>({
      status:'ok',page:{sessionId:run.sessionId,viewId:run.sessionId,historyVersion:'1',hasMore:false,items:[]},
    }));
    const view=await renderApp();
    expect(live).toEqual(new Set(['%1','%2']));
    expect(conversationApi.readAgentConversationPage.mock.calls.some(([run])=>run.paneId==='%3')).toBe(true);
    act(()=>windowBarProps().onSelectPane('%3'));
    await flush();
    expect(live).toEqual(new Set(['%1','%3']));
    fireEvent.click(within(requiredElement(view.container,'.desktop-cell[data-active]')).getByRole('button',{name:'最大化窗格'}));
    await flush();
    expect(live).toEqual(new Set(['%3']));
    conversationApi.readAgentConversationPage.mockClear();
    await flush(7000);
    expect(conversationApi.readAgentConversationPage).not.toHaveBeenCalled();
  });

  it('opens shared window ideas next to Schedule on each desktop conversation', async () => {
    const {container} = await openControls(false,'desktop');
    expect(container.querySelector('.topbar [title="想法"]')).toBeNull();
    const entries = container.querySelectorAll('.desktop-cell .cc-quick .scheduled-shortcut + .idea-entry');
    expect(entries).toHaveLength(2);
    fireEvent.pointerDown(entries[1]!, {button:0});
    fireEvent.click(entries[1]!);
    await flush();
    expect(screen.getByRole('dialog',{name:'想法'})).toBeTruthy();
  });
  it('keeps two desktop conversations independent when switching one cell to a terminal', async () => {
    await openControls(false,'desktop');
    const [a,b] = document.querySelectorAll<HTMLElement>('.desktop-cell');
    const first = requiredElement<HTMLTextAreaElement>(a!,'.cc-text');
    const second = requiredElement<HTMLTextAreaElement>(b!,'.cc-text');
    fireEvent.change(first,{target:{value:'one'}});
    fireEvent.change(second,{target:{value:'two'}});
    fireEvent.click(requiredElement(a!,'.pane-lens button:first-child'));
    await flush();
    expect(requiredElement(a!,'[data-testid="terminal-pane"]').textContent).toBe('%73');
    expect(requiredElement(b!,'.cc-text')).toBe(second);
    expect(second.value).toBe('two');
    fireEvent.click(requiredElement(a!,'.pane-lens button:last-child'));
    await flush();
    expect(requiredElement<HTMLTextAreaElement>(a!,'.cc-text').value).toBe('one');
  });
  it('mounts the session action popover for a commands-only Agent in the real App', async () => {
    controlsApi.readConversationControls.mockResolvedValue(parseConversationControls({ commands: ['compact', 'clear'] }));
    await openControls(true);
    fireEvent.click(screen.getByRole('button', { name: '上下文状态，用量暂不可用' }));
    expect(screen.getByRole('button', { name: '压缩上下文' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '新对话' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重启 Agent' })).toBeNull();
  });
  it.each(['/model', '/effort', '/goal', '/goal edit'])('does not replay %s after closing or remounting, but accepts a new command', async (command) => {
    await openControls();
    const model = !command.startsWith('/goal');
    const selector = model ? '.agent-model-menu' : '.conversation-goal-menu';
    const close = () => fireEvent.click(requiredElement(document,
      model ? '.agent-model-backdrop' : '.conversation-goal-sheet-x'));
    await sendCommand(command);
    expect(document.querySelector(selector)).toBeTruthy();
    close(); await flush();
    expect(document.querySelector(selector)).toBeNull();
    act(() => windowBarProps().onLensChange?.('terminal')); await flush();
    act(() => windowBarProps().onLensChange?.('chat')); await flush();
    expect(document.querySelector(selector)).toBeNull();
    await sendCommand(command);
    expect(document.querySelector(selector)).toBeTruthy();
    close(); await flush();
    if (model) {
      fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
      expect(document.querySelector(selector)).toBeTruthy();
    }
  });

  it.each(['model', 'goal'] as const)('isolates pending %s requests across sessions and ignores old consumption', async (kind) => {
    controlRequestProbe.holdConsumption = true;
    await openControls();
    await sendCommand(`/${kind}`);
    const old = controlRequestProbe[kind]!;
    expect(old.id).toBeGreaterThan(0);
    await act(async () => { await windowBarProps().onSelectPane('%74'); });
    await flush();
    expect(controlRequestProbe.model?.id).toBe(0);
    expect(controlRequestProbe.goal?.id).toBe(0);
    const other = kind === 'model' ? 'goal' : 'model';
    await sendCommand(`/${other}`);
    expect(controlRequestProbe[kind]?.id).toBe(0);
    const otherPending = controlRequestProbe[other]!;
    expect(otherPending.id).toBeGreaterThan(old.id);
    await sendCommand(`/${kind}`);
    const current = controlRequestProbe[kind]!;
    expect(current.id).toBeGreaterThan(otherPending.id);
    act(() => old.consume?.(old.id));
    expect(controlRequestProbe[kind]?.id).toBe(current.id);
    // Both command types may be pending; acknowledging one must preserve the other.
    act(() => otherPending.consume?.(otherPending.id));
    expect(controlRequestProbe[other]?.id).toBe(0);
    expect(controlRequestProbe[kind]?.id).toBe(current.id);
    await sendCommand(`/${kind}`);
    const newer = controlRequestProbe[kind]!;
    expect(newer.id).toBeGreaterThan(current.id);
    act(() => current.consume?.(current.id));
    expect(controlRequestProbe[kind]?.id).toBe(newer.id);
    act(() => newer.consume?.(newer.id));
    expect(controlRequestProbe[kind]?.id).toBe(0);
  });
});

// The user's report: open the conversation page, tap the composer while its first page is still in
// flight, and the keyboard goes away the moment the content arrives. The composer is mounted before the
// content (its identity comes from Runtime discovery, not from the page), so a focus that survives means
// the textarea must be the SAME element across the loading → ready switch.
describe.each(['claude', 'codebuddy', 'codex'])('App %s chat composer focus across the first page load', (agentId) => {
  const pane = { id: '%73', active: true, width: 80, height: 24, command: agentId, cwd: '/work', agent: agentId };
  const run = { agentId, paneId: pane.id, runId: 'load-run', sessionId: 'load-session' };

  async function openLoadingConversation(): Promise<{ view: ReturnType<typeof render>; deliverPage: () => void }> {
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([pane]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: agentId, label: agentId, capabilities: { conversation: true } }],
      runs: [run], health: [],
    });
    conversationApi.discoverAgentConversation.mockResolvedValue({
      session: { agentId: run.agentId, sessionId: run.sessionId }, run,
      viewId: run.sessionId, historyVersion: '1',
      capabilities: { history: true, live: 'poll', send: ['prompt'] },
    });
    let deliverPage!: () => void;
    conversationApi.readAgentConversationPage.mockImplementation(() => new Promise((resolve) => {
      deliverPage = () => resolve({
        status: 'ok', page: { sessionId: run.sessionId, viewId: run.sessionId,
          historyVersion: '1', hasMore: false, items: [{ id: 'saved', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'Saved answer' }] }] },
      });
    }));
    const view = await renderApp();
    return { view, deliverPage };
  }

  it('defers background reload prompts while editing during initial load', async () => {
    const { view } = await openLoadingConversation();
    const input = requiredElement<HTMLTextAreaElement>(view.container, '.cc-text');
    act(() => input.focus());
    act(() => { window.dispatchEvent(new Event('handmux:server-version')); });
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('.server-reload-dialog')).toBeNull();
    act(() => input.blur());
    expect(document.querySelector('.server-reload-dialog')).toBeTruthy();
  });

  it('keeps the SAME focused composer element when the first page arrives', async () => {
    const { view, deliverPage } = await openLoadingConversation();
    const input = requiredElement<HTMLTextAreaElement>(view.container, '.cc-text');
    act(() => input.focus());
    expect(document.activeElement).toBe(input);

    await act(async () => { deliverPage(); });
    await flush();

    expect(screen.getByText('Saved answer')).toBeTruthy();
    expect(view.container.querySelector('.cc-text')).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it('keeps the focused composer while the pane is re-identified as another Agent', async () => {
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 1 }]);
    api.getPanes.mockResolvedValue([{ ...pane, command: 'claude', agent: 'claude' }]);
    const claudeRun = { agentId: 'claude', paneId: pane.id, runId: 'run-claude', sessionId: 'session-claude' };
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [
        { id: 'claude', label: 'Claude', capabilities: { conversation: true } },
        { id: 'codebuddy', label: 'CodeBuddy', capabilities: { conversation: true } },
      ],
      runs: [claudeRun], health: [],
    });
    conversationApi.discoverAgentConversation.mockImplementation(async (activeRun: { agentId: string; sessionId: string }) => ({
      session: { agentId: activeRun.agentId, sessionId: activeRun.sessionId }, run: activeRun,
      viewId: activeRun.sessionId, historyVersion: '1',
      capabilities: { history: true, live: 'poll', send: ['prompt'] },
    }));
    conversationApi.readAgentConversationPage.mockImplementation(async (activeRun: { agentId: string; sessionId: string }) => ({
      status: 'ok', page: { sessionId: activeRun.sessionId, viewId: activeRun.sessionId,
        historyVersion: '1', hasMore: false, items: [{ id: 'saved', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: 'Claude answer' }] }] },
    }));
    const view = await renderApp();
    const input = requiredElement<HTMLTextAreaElement>(view.container, '.cc-text');
    act(() => input.focus());
    expect(document.activeElement).toBe(input);

    // The pane probe now names CodeBuddy, one poll before Runtime publishes its run.
    api.getPanes.mockResolvedValue([{ ...pane, command: 'codebuddy', agent: 'codebuddy' }]);
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [
        { id: 'claude', label: 'Claude', capabilities: { conversation: true } },
        { id: 'codebuddy', label: 'CodeBuddy', capabilities: { conversation: true } },
      ],
      runs: [], health: [],
    });
    await flush(5_000);

    expect(view.container.querySelector('.cc-text')).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it('keeps the focused composer when the cached pane hint is corrected by topology polling', async () => {
    const replacementPane = { ...pane, id: '%74' };
    localStorage.setItem('tw_bound', JSON.stringify(['project']));
    localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
    localStorage.setItem(`tw_lens_${replacementPane.id}`, 'chat');
    api.getSessions.mockResolvedValue([{ id: '$71', name: 'project' }]);
    api.getWindows.mockResolvedValue([{ id: '@71', name: 'main', active: true, panes: 1, activePaneId: pane.id }]);
    api.getPanes
      .mockResolvedValueOnce([pane])
      .mockResolvedValueOnce([pane])
      .mockResolvedValue([replacementPane]);
    const oldRun = { agentId, paneId: pane.id, runId: 'old-run', sessionId: 'old-session' };
    const replacementRun = { agentId, paneId: replacementPane.id, runId: 'replacement-run', sessionId: 'replacement-session' };
    api.getAgentDiscovery.mockResolvedValue({
      descriptors: [{ id: agentId, label: agentId, capabilities: { conversation: true } }],
      runs: [oldRun, replacementRun], health: [],
    });
    conversationApi.discoverAgentConversation.mockImplementation(async (run: typeof oldRun) => ({
      session: { agentId: run.agentId, sessionId: run.sessionId }, run,
      viewId: run.sessionId, historyVersion: '1',
      capabilities: { history: true, live: 'poll', send: ['prompt'] },
    }));
    const page = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const path = String(input);
      if (path.includes('/api/agents/conversation/page')) return page.promise;
      if (path.includes('/api/agents/conversation/discover')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    }));
    const view = await renderApp();
    const input = requiredElement<HTMLTextAreaElement>(view.container, '.cc-text');
    act(() => input.focus());
    expect(document.activeElement).toBe(input);

    await flush(5_000);

    expect(view.container.querySelector('.cc-text')).toBe(input);
    expect(document.activeElement).toBe(input);
    page.resolve({
      ok: true, status: 200, json: async () => ({ status: 'ok', page: {
        sessionId: replacementRun.sessionId, viewId: replacementRun.sessionId,
        historyVersion: '1', hasMore: false, items: [],
      } }),
    } as Response);
    await flush();
  });

});

describe('App project Agent shared entry',()=>{
 it.each(['notification','hash'] as const)('lets a newer explicit %s cancel a slower project perspective restore',async(source)=>{
  const previous={id:'restore-A',name:'Previous'},next={id:'explicit-B',name:'Explicit'};
  const roleA={id:'role-A',projectId:previous.id,name:'Previous role',agentId:'codex',version:1};
  const roleB={...roleA,id:'role-B',projectId:next.id,name:'Explicit role'};
  const ordinary={id:'$1',name:'ordinary'},owned={id:'$2',name:'hm-a-explicit',projectOwned:true};
  const ordinaryWindow={id:'@1',name:'ordinary',panes:1,active:true},ownedWindow={id:'@2',name:'private',panes:1,active:true};
  const paneA={id:'%1',active:true,width:80,height:24,command:'sh',agent:null},paneB={...paneA,id:'%2'};
  const oldMetadata=deferred<typeof previous>(),newMetadata=deferred<typeof next>(),oldRuntime=deferred();
  localStorage.setItem('tw_bound',JSON.stringify([ordinary.name]));
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([previous.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:previous.id,roleId:roleA.id}));
  localStorage.setItem('tw_lens_%2','terminal');
  projectRoleApi.getProject.mockImplementation(id=>id===previous.id?oldMetadata.promise:newMetadata.promise);
  projectRoleApi.getProjectAgent.mockImplementation(async(_id,roleId)=>roleId===roleA.id?roleA:roleB);
  projectRoleApi.listProjectAgents.mockImplementation(async id=>id===previous.id?[roleA]:[roleB]);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_id,roleId)=>roleId===roleA.id
    ?oldRuntime.promise
    :{status:'starting',canStart:false,operationId:'explicit-operation',agentId:'codex',target:{sessionId:owned.id,sessionName:owned.name,windowId:ownedWindow.id,paneId:paneB.id}});
  api.getSessions.mockResolvedValue([ordinary,owned]);api.getWindows.mockImplementation(async id=>id===ordinary.id?[ordinaryWindow]:[ownedWindow]);
  api.getPanes.mockImplementation(async id=>id===ordinaryWindow.id?[paneA]:[paneB]);
  const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
  const navigate=()=>source==='notification'
    ?sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-agent',projectId:next.id,roleId:roleB.id}}))
    :(history.pushState(null,'',`#/project/${next.id}/agent/${roleB.id}`),window.dispatchEvent(new HashChangeEvent('hashchange')));
  localStorage.setItem('hm_root_view','project');
  await renderApp();
  await flush(2600);expect(document.querySelector('.action-toast')).toBeNull();
  await act(async()=>{navigate()});await flush();
  expect(document.querySelector('.action-toast')).toBeNull();
  await act(async()=>{oldMetadata.resolve(previous)});await flush();
  await act(async()=>{newMetadata.resolve(next)});await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(roleB.id);expect(terminalProps().pane).toBe(paneB.id);
  expect(projectRoleApi.getProjectAgentRuntime.mock.calls.some(([,roleId])=>roleId===roleA.id)).toBe(true);
  const surface=screen.getByTestId('terminal-pane'),dock=screen.getByTestId('dock-input');
  await act(async()=>{oldRuntime.resolve({status:'stopped',canStart:true,agentId:'codex'});});await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).toBe(roleB.id);expect(terminalProps().pane).toBe(paneB.id);
  expect(screen.getByTestId('terminal-pane')).toBe(surface);expect(screen.getByTestId('dock-input')).toBe(dock);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  await act(async()=>{navigate()});await flush();
  expect(screen.getByTestId('terminal-pane')).toBe(surface);expect(screen.getByTestId('dock-input')).toBe(dock);
 });
 it('cancels an older terminal Drawer commit while newer project notification metadata is pending',async()=>{
  const a={id:'$1',name:'a'},b={id:'$2',name:'b'},wa={id:'@1',name:'a',panes:1,active:true},wb={id:'@2',name:'b',panes:1,active:true};
  const terminalPanes=deferred(),metadata=deferred();
  localStorage.setItem('tw_bound',JSON.stringify(['a','b']));api.getSessions.mockResolvedValue([a,b]);
  api.getWindows.mockImplementation(async id=>id===a.id?[wa]:[wb]);
  api.getPanes.mockImplementation(async id=>id===wa.id?[{id:'%1',active:true,width:80,agent:null}]:terminalPanes.promise);
  projectRoleApi.getProject.mockReturnValue(metadata.promise);projectRoleApi.getProjectAgent.mockReturnValue(new Promise(()=>{}));
  const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
  await renderApp();const surface=screen.getByTestId('terminal-pane');
  act(()=>{roleEntry.drawer!.onSelectSession({session:b,windows:[wb],window:wb})});
  await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-agent',projectId:'new-project',roleId:'new-role'}}))});
  await act(async()=>{terminalPanes.resolve([{id:'%2',active:true,width:80,agent:null}])});await flush();
  expect(windowBarProps().currentWindowId).toBe(wa.id);expect(screen.getByTestId('terminal-pane')).toBe(surface);
  expect(location.hash).not.toBe('#b');
 });

 it.each(['operation','carrier','native-session','identity-mismatch','stopped'])('releases a mounted project Conversation on %s replacement',async(boundary)=>{
  const project={id:'p-boundary',name:'Product'},role={id:'r-boundary',projectId:project.id,name:'Builder',agentId:'codex',version:1};
  const session={id:'$71',name:'hm-a-boundary'};
  const pane={id:'%73',active:true,width:80,height:24,command:'node',cwd:'/work',agent:'codex'};
  const win={id:'@71',name:'private',active:true,panes:1};
  const run={agentId:'codex',paneId:pane.id,runId:'boundary-run',sessionId:'boundary-session'};
  const target={sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id};
  const active={status:'running',canStart:false,operationId:'boundary-operation',agentId:'codex',roleVersion:1,continuity:'existing',target,run};
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:role.id}));
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(active);
  api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
  api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:[run],health:[]});
  conversationApi.discoverAgentConversation.mockResolvedValue({session:{agentId:'codex',sessionId:run.sessionId},run,viewId:'boundary-view',historyVersion:'1',capabilities:{history:true,live:'poll',send:['prompt']}});
  conversationApi.readAgentConversationPage.mockResolvedValue({status:'ok',page:{sessionId:run.sessionId,viewId:'boundary-view',historyVersion:'1',hasMore:false,items:[{id:'answer',kind:'message',role:'assistant',content:[{type:'text',text:'Only original conversation'}]}]}});
  const view=await renderApp();expect(screen.getByText('Only original conversation')).toBeTruthy();
  const composer=requiredElement(view.container,'.cc-text');
  const replacement=boundary==='operation'?{...active,operationId:'next-operation',status:'starting',run:undefined}
    :boundary==='carrier'?{...active,status:'starting',target:{...target,paneId:'%74'},run:undefined}
    :boundary==='native-session'?{...active,run:{...run,runId:'next-run',sessionId:'next-session'}}
    :boundary==='identity-mismatch'?{...active,status:'interrupted',error:'identity-mismatch',target:undefined,run:undefined}
    :{...active,status:'interrupted',canStart:true,carrierDead:true,run:undefined};
  if(boundary==='carrier')api.getPanes.mockResolvedValue([{...pane,id:'%74'}]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(replacement);await flush(2_000);
  expect(screen.queryByText('Only original conversation')).toBeNull();
  expect(view.container.querySelector('.cc-text')).not.toBe(composer);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });

 it.each([false,true])('restores a role into Conversation with delayed provider=%s after atomic topology preparation',async(delayedProvider)=>{
  const project:Project={id:'project-1',name:'Product',description:'',rootPath:'/work',repositoryRoot:null,defaultAgent:null,executionMode:'project-root',version:1,archivedAt:null,createdAt:'now',updatedAt:'now'};
  const role:ProjectAgentRole={id:'role-1',projectId:project.id,name:'Builder',agentId:'codex',version:1,responsibilities:'Build',createdAt:'now',updatedAt:'now'};
  const session={id:'$71',name:'hm-a-private'};const pane={id:'%73',active:true,width:80,height:24,command:'codex',cwd:'/work',agent:'codex'};
  const win={id:'@71',name:'private',active:true,panes:1,paneList:[pane]};const run={agentId:'codex',paneId:pane.id,runId:'role-run',sessionId:'role-session'};
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:role.id}));
 localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async()=>({status:'running',canStart:false,operationId:'operation-1',agentId:'codex',roleVersion:1,continuity:'existing',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id},run}));
  api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
  api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:delayedProvider?[]:[run],health:[]});
  if(delayedProvider)api.getPanes.mockResolvedValue([{...pane,command:'node',agent:null}]);
  conversationApi.discoverAgentConversation.mockResolvedValue({session:{agentId:'codex',sessionId:'role-session'},run,viewId:'role-view',historyVersion:'1',capabilities:{history:true,live:'poll',send:['prompt']}});
  conversationApi.readAgentConversationPage.mockResolvedValue({status:'ok',page:{sessionId:'role-session',viewId:'role-view',historyVersion:'1',hasMore:false,items:[{id:'role-answer',kind:'message',role:'assistant',content:[{type:'text',text:'Saved role answer'}]}]}});
  const slow=deferred<Array<{session:typeof session;windows:typeof win[]}>>();api.getSessionTopology.mockReturnValue(slow.promise);
  const view=await renderApp();await flush(4_000);expect(projectRoleApi.getProjectAgentRuntime).toHaveBeenCalledTimes(1);
  await act(async()=>slow.resolve([{session,windows:[{...win,paneList:[]}]}]));await flush();await flush();
  if(delayedProvider){
    expect(screen.queryByTestId('terminal-pane')).toBeNull();expect(screen.getByText('正在确认当前对话，连接后会自动打开。')).toBeTruthy();
    api.getPanes.mockResolvedValue([pane]);api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:[run],health:[]});await flush(5_000);await flush();
  }
  expect(screen.getByText('Saved role answer')).toBeTruthy();expect(windowBarProps().currentWindowId).toBe(role.id);
  expect(projectRoleApi.getProjectAgentRuntime.mock.calls.length).toBeGreaterThan(1);
  expect(view.container.querySelector('.session-name')?.textContent).toBe('Product');expect(windowBarProps().windows).toContainEqual({id:role.id,name:role.name,panes:0});
  expect(view.container.querySelector('.topbar')?.textContent).not.toContain('hm-a-');expect(location.hash).not.toContain('hm-a-');
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(api.getSessionTopology).toHaveBeenCalledTimes(1);
  const composer=requiredElement<HTMLTextAreaElement>(view.container,'.cc-text');act(() => composer.focus());
  const active=await projectRoleApi.getProjectAgentRuntime();
  const oldSend=conversation.controller!.send;
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...active,status:'unavailable',error:'launch-unknown',target:undefined,run:undefined});
  await flush(2_000);
  expect(view.container.querySelector('.cc-text')).toBe(composer);
  expect(screen.getByText('Saved role answer')).toBeTruthy();
  expect(conversation.controller!.descriptor).toBeNull();
  const filePicker = vi.spyOn(requiredElement<HTMLInputElement>(view.container, 'input[type="file"].browse-file-input'), 'click');
  fireEvent.click(requiredElement(view.container, '.cc-attach'));
  expect(filePicker).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(composer);
  await act(async()=>{await expect(conversation.controller!.send('blocked while unknown')).rejects.toThrow()});
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(active);await flush(2_000);
  await act(async()=>{await expect(oldSend('old callback after revalidation')).rejects.toThrow()});
  expect(conversationApi.sendAgentConversationMessage).not.toHaveBeenCalled();
  await act(async()=>{windowBarProps().onLensChange!('terminal')});await flush();expect(terminalProps().pane).toBe('%73');
  await flush(4_000);expect(screen.getByTestId('terminal-pane')).toBeTruthy();expect(api.getSessionTopology).toHaveBeenCalledTimes(1);
  expect(api.getStates).toHaveBeenCalledWith([],['project-1']);
  await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(project,role)});await flush();
  expect(screen.getByTestId('terminal-pane')).toBeTruthy();expect(terminalProps().pane).toBe('%73');
  const terminalBeforeInbox=screen.getByTestId('terminal-pane');
  const dockBeforeInbox=screen.getByTestId('dock-input');
  await act(async()=>{roleEntry.inbox!.onSelectRow({pane:pane.id,session:session.name,window:win.id,windowName:win.name,view:'needs',msg:'Review',ts:1,agent:'codex',projectAgent:{projectId:project.id,roleId:role.id,projectName:project.name,roleName:role.name}})});await flush();
  expect(screen.getByTestId('terminal-pane')).toBeTruthy();expect(terminalProps().pane).toBe('%73');
  expect(screen.getByTestId('terminal-pane')).toBe(terminalBeforeInbox);
  expect(screen.getByTestId('dock-input')).toBe(dockBeforeInbox);
  expect(api.getSessionTopology).toHaveBeenCalledTimes(1);
  // Metadata resolution has its own request owner: reselecting the visible role cancels an older
  // explicit target without changing the visible Surface identity.
  const lateRole=deferred<ProjectAgentRole>();projectRoleApi.getProjectAgent.mockReturnValueOnce(lateRole.promise);
  let lateNavigation:unknown;
  act(()=>{lateNavigation=roleEntry.inbox!.onSelectRow({pane:'%late',session:session.name,window:win.id,windowName:win.name,view:'needs',msg:'Late',ts:2,agent:'codex',projectAgent:{projectId:project.id,roleId:'late-role',projectName:project.name,roleName:'Late'}})});
  await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(project,role)});
  await act(async()=>{lateRole.resolve({...role,id:'late-role'});await lateNavigation});await flush();
  expect(windowBarProps().currentWindowId).toBe(role.id);
  expect(screen.getByTestId('terminal-pane')).toBe(terminalBeforeInbox);
  const otherRole={...role,id:'role-empty',agentId:'pi',name:'Planner'};
  const activeRuntime=await projectRoleApi.getProjectAgentRuntime();
  projectRoleApi.getProjectAgent.mockImplementation(async(_p,id)=>id===role.id?role:otherRole);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_p,id)=>id===role.id?activeRuntime:{status:'unavailable',canStart:false,agentId:'pi',roleVersion:1,continuity:'new',error:'launch-unsupported'});
  await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(project,otherRole)});await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(project,role)});await flush();await flush();
  expect(terminalProps().pane).toBe('%73');
  expect(api.getSessionTopology).toHaveBeenCalledTimes(2);expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
});

describe.each(['claude', 'codebuddy'])('Project %s native launch entry', agentId => {
 it.each(['before-first-message', 'bridge-not-configured'])('keeps the owned terminal usable while %s', async phase => {
  const project = {id: 'native-project', name: 'Native project', rootPath: '/work', version: 1};
  const role = {id: 'native-role', projectId: project.id, name: 'Reviewer', agentId, version: 1};
  const session = {id: '$181', name: 'hm-a-private-native', projectOwned: true};
  const pane = {id: '%183', active: true, width: 80, height: 24, command: agentId, agent: agentId, cwd: '/work'};
  const win = {id: '@181', name: 'private', active: true, panes: 1, paneList: [pane]};
  const pending = {status: 'starting', canStart: false, operationId: 'native-op', agentId, roleVersion: 1, continuity: 'new', target: {sessionId: session.id, sessionName: session.name, windowId: win.id, paneId: pane.id}};
  localStorage.setItem('hm_root_view', 'project');
  localStorage.setItem('handmux.drawer.bound-projects', JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection', JSON.stringify({projectId: project.id, roleId: role.id}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.getProjectAgent.mockResolvedValue(role);
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status: 'stopped', canStart: true, agentId, roleVersion: 1, continuity: 'new'});
  projectRoleApi.startProjectAgent.mockImplementation(async () => {
    projectRoleApi.getProjectAgentRuntime.mockResolvedValue(pending);
    return pending;
  });
  api.getSessions.mockResolvedValue([session]); api.getWindows.mockResolvedValue([win]); api.getPanes.mockResolvedValue([pane]);
  api.getAgentDiscovery.mockResolvedValue({descriptors: [{id: agentId, label: agentId, capabilities: {cliLaunch: true, conversation: true}}],
    runs: phase === 'before-first-message' ? [{agentId, paneId: pane.id, runId: 'native-process'}] : [], health: []});
  const view = await renderApp();
  fireEvent.click(screen.getByRole('button', {name: '新对话'})); await flush(); await flush();
  expect(view.container.querySelector('.cc-text')).toBeNull();
  expect(conversationApi.sendAgentConversationMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name: '前往终端'})); await flush();
  expect(terminalProps()).toMatchObject({pane: pane.id, readEnabled: true, writeEnabled: true});
  expect(view.container.querySelector('.topbar')?.textContent).not.toContain('hm-a-');
  expect(windowBarProps().currentWindowId).toBe(role.id);
  expect(projectRoleApi.startProjectAgent).toHaveBeenCalledTimes(1);
  await flush(4_000);
  expect(terminalProps()).toMatchObject({pane: pane.id, readEnabled: true, writeEnabled: true});
  expect(projectRoleApi.startProjectAgent).toHaveBeenCalledTimes(1);
 });

 it('enters the existing conversation once the exact native session is published', async () => {
  const project = {id: 'native-chat-project', name: 'Native project', rootPath: '/work', version: 1};
  const role = {id: 'native-chat-role', projectId: project.id, name: 'Reviewer', agentId, version: 1};
  const session = {id: '$191', name: 'hm-a-native-chat', projectOwned: true};
  const pane = {id: '%193', active: true, width: 80, height: 24, command: agentId, agent: agentId, cwd: '/work'};
  const win = {id: '@191', name: 'private', active: true, panes: 1, paneList: [pane]};
  const run = {agentId, paneId: pane.id, runId: 'native-chat-run', sessionId: 'native-session'};
  localStorage.setItem('hm_root_view', 'project');
  localStorage.setItem('handmux.drawer.bound-projects', JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection', JSON.stringify({projectId: project.id, roleId: role.id}));
  projectRoleApi.getProject.mockResolvedValue(project); projectRoleApi.getProjectAgent.mockResolvedValue(role); projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status: 'running', canStart: false, operationId: 'native-chat-op', agentId, roleVersion: 1, continuity: 'existing', run,
    target: {sessionId: session.id, sessionName: session.name, windowId: win.id, paneId: pane.id}});
  api.getSessions.mockResolvedValue([session]); api.getWindows.mockResolvedValue([win]); api.getPanes.mockResolvedValue([pane]);
  api.getAgentDiscovery.mockResolvedValue({descriptors: [{id: agentId, label: agentId, capabilities: {cliLaunch: true, conversation: true}}], runs: [run], health: []});
  conversationApi.discoverAgentConversation.mockResolvedValue({session: {agentId, sessionId: run.sessionId}, run, viewId: 'native-chat-view', historyVersion: '1', capabilities: {history: true, live: 'poll', send: ['prompt']}});
  conversationApi.readAgentConversationPage.mockResolvedValue({status: 'ok', page: {sessionId: run.sessionId, viewId: 'native-chat-view', historyVersion: '1', hasMore: false,
    items: [{id: 'native-answer', kind: 'message', role: 'assistant', content: [{type: 'text', text: 'Native role answer'}]}]}});
  const view = await renderApp(); await flush();
  expect(screen.getByText('Native role answer')).toBeTruthy();
  expect(view.container.querySelector('.cc-text')).not.toBeNull();
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  await act(async () => { windowBarProps().onLensChange!('terminal'); }); await flush();
  expect(terminalProps()).toMatchObject({pane: pane.id, readEnabled: true, writeEnabled: true});
 });
});

it.each([true,false])('keeps an owned failed launch reachable with new-launch support=%s',async(supported)=>{
 const project={id:'p-failed',name:'Product'};const role={id:'r-failed',projectId:project.id,name:'Builder',agentId:'codex',version:1};
 const session={id:'$81',name:'hm-a-failed'};const pane={id:'%83',active:true,width:80,height:24,command:'node',cwd:'/work',agent:null};
 const win={id:'@81',name:'private',active:true,panes:1};
 localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:role.id}));
 localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
 projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);projectRoleApi.listProjectAgents.mockResolvedValue([role]);
 projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:supported?'interrupted':'unavailable',canStart:supported,...(!supported?{error:'launch-unsupported'}:{}),operationId:'failed-operation',agentId:'codex',roleVersion:1,continuity:'existing',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id}});
 api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
 await renderApp();await flush();expect(!!screen.queryByRole('button',{name:'新对话'})).toBe(supported);
 fireEvent.click(screen.getByRole('button',{name:'留在终端'}));await flush();expect(terminalProps().pane).toBe('%83');
 expect(localStorage.getItem('tw_lens_%83')).toBe('terminal');
 expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(windowBarProps().currentWindowId).toBe(role.id);
 await act(async()=>{windowBarProps().onLensChange!('chat')});await flush();expect(!!screen.queryByRole('button',{name:'新对话'})).toBe(supported);
});

it.each(['warm','cold','cold-new'])('opens the explicit %s project notification ahead of a remembered role and preserves same-role lens',async(mode)=>{
 const project={id:'push-project',name:'Product'};const role={id:'push-role',projectId:project.id,name:'Builder',agentId:'codex',version:1};
 const owned={id:'$91',name:'hm-a-push',projectOwned:true};const ordinary={id:'$92',name:'ordinary'};
 const pane={id:'%91',active:true,width:80,height:24,command:'node',cwd:'/work',agent:null};const win={id:'@91',name:'private',active:true,panes:1,paneList:[pane]};
 const ordinaryPane={...pane,id:'%92'};const ordinaryWin={...win,id:'@92',paneList:[ordinaryPane]};
 if(mode!=='cold-new')localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:'previous-project',roleId:'previous-role'}));
 projectRoleApi.getProject.mockImplementation(async id=>id===project.id?project:{id:'previous-project',name:'Previous'});
 projectRoleApi.getProjectAgent.mockImplementation(async(_p,id)=>id===role.id?role:{...role,id:'previous-role',name:'Previous role'});
 projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_p,id)=>id===role.id?{status:'starting',canStart:false,operationId:'push-op',agentId:'codex',roleVersion:1,continuity:'existing',target:{sessionId:owned.id,sessionName:owned.name,windowId:win.id,paneId:pane.id}}:{status:'stopped',canStart:true,agentId:'codex',roleVersion:1,continuity:'new'});
 api.getSessions.mockResolvedValue([owned,ordinary]);api.getWindows.mockImplementation(async id=>id===owned.id?[win]:[ordinaryWin]);api.getPanes.mockImplementation(async id=>id===win.id?[pane]:[ordinaryPane]);
 const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
 const notification={type:'navigate-project-agent',projectId:project.id,roleId:role.id,terminalNotificationId:'notification-push'};
 const projectOpening=deferred<typeof project>();
 if(mode!=='warm'){
  projectRoleApi.getProject.mockReturnValueOnce(projectOpening.promise);
  history.replaceState(history.state,'','#/project/push-project/agent/push-role?notification=notification-push');
 }
 let view=await renderApp();
 if(mode==='warm')await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:notification}))});
 else {
  expect(view.container.querySelector('.app > .lens-boot')?.textContent).toBe('正在加载');
  await act(async()=>projectOpening.resolve(project));
 }
 await flush();await flush();
 expect(view.container.querySelector('.session-name')?.textContent).toBe('Product');expect(windowBarProps().currentWindowId).toBe(role.id);
 expect(JSON.parse(localStorage.getItem('handmux.project-agent-selection')!)).toEqual({projectId:project.id,roleId:role.id});
 expect(location.hash.replace(/^#/, '')).toBe('');
 expect(JSON.parse(localStorage.getItem('handmux.drawer.bound-projects')||'[]')).toEqual([]);
 if(mode!=='warm'){
  // A later default restore uses this device's binding; an explicit notification itself does not bind.
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  view.unmount();view=await renderApp();await flush();await flush();
  expect(windowBarProps().windows).toContainEqual({id:role.id,name:role.name,panes:0});
 }
 await act(async()=>{windowBarProps().onLensChange!('terminal')});await flush();expect(terminalProps().pane).toBe('%91');
 const terminalBeforeNotification=screen.getByTestId('terminal-pane');
 await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:notification}))});await flush();
 expect(screen.getByTestId('terminal-pane')).toBe(terminalBeforeNotification);
 expect(terminalProps().pane).toBe('%91');expect(screen.getByTestId('terminal-pane')).toBeTruthy();
 expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledWith(['notification-push']);
 expect(location.hash).not.toContain('hm-a');expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 // A stale or private terminal notification must not discard the role context.
 for(const session of ['gone','hm-a-push']){await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate',session,window:'@91',pane:'%91'}}))});await flush();expect(windowBarProps().currentWindowId).toBe(role.id);}
 await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate',session:'ordinary',window:'@92',pane:'%92'}}))});await flush();
 expect(view.container.querySelector('.session-name')?.textContent).toBe('ordinary');expect(terminalProps().pane).toBe('%92');
 const late=deferred<typeof project>();projectRoleApi.getProject.mockReturnValueOnce(late.promise);
 await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:notification}))});
 await triggerLogout();await flush();await act(async()=>late.resolve(project));await flush();
 expect(JSON.parse(localStorage.getItem('handmux.project-agent-selection')!)).toEqual({projectId:project.id,roleId:role.id});
 expect(screen.getByRole('button',{name:'登录'})).toBeTruthy();
});


describe('project role Window prepare and atomic publication',()=>{
 it.each(['tab','pane'])('keeps the prepared ordinary openSession owner through publication after newer %s',async(action)=>{
  const a={id:'$401',name:'ordinary-A'},b={id:'$402',name:'ordinary-B'},pane={id:'%401',active:true,width:80,agent:null};
  const wa={id:'@401',name:'A',panes:1,active:true,paneList:[pane]},wb={...wa,id:'@402',name:'B',paneList:[{...pane,id:'%402'}]};
  const topology=deferred();localStorage.setItem('tw_bound',JSON.stringify([a.name,b.name]));
  api.getSessions.mockResolvedValue([a,b]);api.getWindows.mockImplementation(async id=>id===a.id?[wa]:[wb]);
  api.getPanes.mockResolvedValue([pane]);
  api.getSessionTopology.mockImplementation(ids=>ids.includes(b.id)?topology.promise:Promise.resolve([{session:a,windows:[wa]}]));
  const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
  await renderApp();const surface=screen.getByTestId('terminal-pane');
  await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate',session:b.name,window:wb.id,pane:'%402'}}))});await flush();
  let newer:Promise<unknown>|undefined;
  await act(async()=>{
   topology.resolve([{session:b,windows:[wb]}]);
   queueMicrotask(()=>{
    if(action==='tab')newer=windowBarProps().onSelectWindow(wa);
    else windowBarProps().onSelectPane(pane.id);
   });
   await topology.promise;await Promise.resolve();await newer;
  });await flush();
  expect(windowBarProps().currentWindowId).toBe(wa.id);expect(screen.getByTestId('terminal-pane')).toBe(surface);
  expect(location.hash).not.toBe('#ordinary-B');
 });
 async function coldPreparation(){
  const project={id:'cold-bound',name:'Cold'},role={id:'cold-role',projectId:project.id,name:'B',agentId:'codex',version:1};
  const session={id:'$501',name:'hm-a-cold',projectOwned:true},pane={id:'%501',active:true,width:80,agent:'codex'};
  const win={id:'@501',name:'private',panes:1,active:true,paneList:[pane]};
  const run={agentId:'codex',paneId:pane.id,runId:'cold-run',sessionId:'cold-native'};
  const state={status:'running',canStart:false,agentId:'codex',operationId:'cold-operation',roleVersion:1,continuity:'existing',
   target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id},run};
  const snapshot={descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:[run],health:[]};
  const runtime=deferred(),topology=deferred(),discovery=deferred();
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:role.id}));
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectRoleApi.getProjectAgentRuntime.mockReturnValue(runtime.promise);api.getSessions.mockResolvedValue([session]);
  api.getSessionTopology.mockReturnValue(topology.promise);api.getAgentDiscovery.mockResolvedValue(snapshot);
  api.getPanes.mockResolvedValue([pane]);api.getWindows.mockResolvedValue([win]);
  const view=await renderApp();return{view,project,role,session,win,state,snapshot,runtime,topology,discovery};
 }
 it.each(['drawer','restore'].flatMap(origin=>['runtime','discovery'].flatMap(stage=>[false,true].map(rebind=>({origin,stage,rebind})))))
 ('revokes bound $origin preparation in $stage after unbind, rebind=$rebind',async({origin,stage,rebind})=>{
  const f=origin==='restore'?await coldPreparation():await setup('terminal','chat');
  if(origin==='drawer')act(()=>{(f as Awaited<ReturnType<typeof setup>>).select('drawer')});await flush();
  const runtime=f.runtime;const state='state' in f?f.state:f.runtimeB;
  const topology=f.topology;const session='session' in f?f.session:f.sessionB,win='win' in f?f.win:f.winB;
  const discovery=deferred();
  if(stage==='discovery'){
   api.getAgentDiscovery.mockReturnValueOnce(discovery.promise);
   await act(async()=>runtime.resolve(state as ProjectAgentRuntimeState));await flush();
   await act(async()=>topology.resolve([{session,windows:[win]}]));await flush();
  }
  const previous=JSON.parse(localStorage.getItem('handmux.project-agent-selection')!);
  await act(async()=>{
   localStorage.setItem('handmux.drawer.bound-projects','[]');
   roleEntry.drawer!.onUnbindProject?.(f.project.id);
   if(rebind)localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([f.project.id]));
  });
  await act(async()=>{
   runtime.resolve(state as ProjectAgentRuntimeState);topology.resolve([{session,windows:[win]}]);
   discovery.resolve({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:[state.run],health:[]});
  });await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).not.toBe('roleB' in f?f.roleB.id:f.role.id);
  expect(JSON.parse(localStorage.getItem('handmux.project-agent-selection')!)).toEqual(previous);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it.each(['runtime','topology','discovery'])('ends failed cold $0 preparation with the existing restore error/empty state and retry',async(stage)=>{
  const f=await coldPreparation();
  if(stage==='discovery')api.getAgentDiscovery.mockRejectedValueOnce(new Error('cold discovery unavailable'));
  await act(async()=>{
   if(stage==='runtime')f.runtime.reject(new Error('cold runtime unavailable'));
   else{f.runtime.resolve(f.state);if(stage==='topology')f.topology.reject(new Error('cold topology unavailable'));}
  });await flush();
  const recovery=screen.getByText('暂时无法打开项目，请重试。').parentElement!;
  await flush(4_100);
  expect(screen.queryByText('cold '+stage+' unavailable')).toBeNull();
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(f.state);api.getAgentDiscovery.mockResolvedValue(f.snapshot);
  api.getSessionTopology.mockResolvedValue([{session:f.session,windows:[f.win]}]);
  fireEvent.click(within(recovery).getByRole('button',{name:'重试'}));await flush();await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).toBe(f.role.id);expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });

 it.each(['tab','pane'].flatMap(action=>['runtime','discovery'].map(stage=>({action,stage}))))
 ('cancels pending project notification when ordinary $action is reselected during $stage preparation',async({action,stage})=>{
  const session={id:'$301',name:'ordinary-A'},pane={id:'%301',active:true,width:80,height:24,agent:null};
  const win={id:'@301',name:'ordinary-A',panes:1,active:true,paneList:[pane]};
  const project={id:'cancel-project',name:'Project B'},role={id:'cancel-role',projectId:project.id,name:'B',agentId:'codex',version:1};
  const owned={id:'$302',name:'hm-a-cancel-B',projectOwned:true},ownedPane={...pane,id:'%302',agent:'codex'};
  const ownedWin={...win,id:'@302',name:'private-B',paneList:[ownedPane]};
  const run={agentId:'codex',paneId:ownedPane.id,runId:'cancel-run-B',sessionId:'cancel-session-B'};
  const state={status:'running',canStart:false,agentId:'codex',operationId:'cancel-operation',roleVersion:1,continuity:'existing',
   target:{sessionId:owned.id,sessionName:owned.name,windowId:ownedWin.id,paneId:ownedPane.id},run};
  const runtime=deferred(),topology=deferred(),discovery=deferred();
  localStorage.setItem('tw_bound',JSON.stringify([session.name]));
  api.getSessions.mockResolvedValue([session,owned]);api.getWindows.mockImplementation(async id=>id===session.id?[win]:[ownedWin]);
  api.getPanes.mockImplementation(async id=>id===win.id?[pane]:[ownedPane]);
  api.getSessionTopology.mockImplementation(async ids=>ids.includes(owned.id)?topology.promise:[{session,windows:[win]}]);
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockResolvedValue(role);
  projectRoleApi.getProjectAgentRuntime.mockReturnValue(runtime.promise);projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
  const view=await renderApp(),surface=screen.getByTestId('terminal-pane');projectGuideProbe.render.mockClear();
  api.getAgentDiscovery.mockReturnValueOnce(discovery.promise);
  await act(async()=>{sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-agent',projectId:project.id,roleId:role.id,terminalNotificationId:'cancel-notification'}}))});await flush();
  expect(projectRoleApi.getProjectAgentRuntime).toHaveBeenCalledWith(project.id,role.id,'fresh');
  if(stage==='discovery'){
   await act(async()=>{runtime.resolve(state)});await flush();
   expect(api.getSessionTopology).toHaveBeenCalledWith([owned.id], {fresh:true});
   await act(async()=>{topology.resolve([{session:owned,windows:[ownedWin]}])});await flush();
  }
  if(action==='tab')await act(async()=>{await windowBarProps().onSelectWindow(win)});
  else await act(async()=>{windowBarProps().onSelectPane(pane.id)});
  await act(async()=>{
   runtime.resolve(state);topology.resolve([{session:owned,windows:[ownedWin]}]);
   discovery.resolve({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true}}],runs:[run],health:[]});
  });await flush();await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).toBeNull();expect(windowBarProps().currentWindowId).toBe(win.id);
  expect(screen.getByTestId('terminal-pane')).toBe(surface);expect(terminalProps().pane).toBe(pane.id);
  expect(view.container.querySelector('.session-name')?.textContent).toBe(session.name);
  expect(api.markAgentTerminalNotificationsRead).not.toHaveBeenCalled();expect(projectGuideProbe.render).not.toHaveBeenCalled();
 });

 async function setup(lensA:'chat'|'terminal',lensB:'chat'|'terminal',restart?:boolean,live=false){
  const project={id:'atomic-project',name:'Atomic project',rootPath:'/project-root'};
  const roleA={id:'atomic-A',projectId:project.id,name:'A',agentId:'codex',responsibilities:'',version:1};
  const roleB={...roleA,id:'atomic-B',name:'B'};
  const sessionA={id:'$101',name:'hm-a-atomic-A',projectOwned:true},sessionB={id:'$102',name:'hm-a-atomic-B',projectOwned:true};
  const paneA={id:'%101',active:true,width:80,height:24,command:'node',agent:'codex' as string|null,cwd:'/work'},paneB={...paneA,id:'%102'};
  const winA={id:'@101',name:'private-A',panes:1,active:true,paneList:[paneA]},winB={...winA,id:'@102',name:'private-B',paneList:[paneB]};
  const runA={agentId:'codex',runId:'atomic-run-A',paneId:paneA.id,sessionId:'atomic-session-A'},runB={...runA,runId:'atomic-run-B',paneId:paneB.id,sessionId:'atomic-session-B'};
  const state=(target:typeof sessionA,win:typeof winA,run:typeof runA)=>({status:'running' as const,canStart:false,agentId:'codex',operationId:run.runId,roleVersion:1,continuity:'existing' as const,
   target:{sessionId:target.id,sessionName:target.name,windowId:win.id,paneId:run.paneId},run});
  const runtimeA={...state(sessionA,winA,runA),...(restart?{canStop:true}:{})},runtimeB=state(sessionB,winB,runB);
  const runtime=deferred<ProjectAgentRuntimeState>(),topology=deferred();
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:roleA.id}));
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('tw_lens_'+paneA.id,lensA);localStorage.setItem('tw_lens_'+paneB.id,lensB);
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.getProjectAgent.mockImplementation(async(_p,id)=>id===roleA.id?roleA:roleB);
  projectRoleApi.listProjectAgents.mockResolvedValue([roleA,roleB]);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_p,id)=>id===roleA.id?runtimeA:runtime.promise);
  api.getSessions.mockResolvedValue([sessionA,sessionB]);api.getWindows.mockImplementation(async id=>id===sessionA.id?[winA]:[winB]);
  api.getPanes.mockImplementation(async id=>id===winA.id?[paneA]:[paneB]);
  api.getSessionTopology.mockImplementation(async(ids:string[])=>ids.includes(sessionB.id)?topology.promise:[{session:sessionA,windows:[winA]}]);
  api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true,...(restart!==undefined?{conversationRestart:true}:{})}}],runs:[runA,runB],health:[]});
  conversationApi.discoverAgentConversation.mockImplementation(async(run)=>({session:{agentId:run.agentId,sessionId:run.sessionId},run,
   viewId:run.sessionId,historyVersion:'1',capabilities:{history:true,live:live?'delta':'poll',sendable:true,send:['prompt']}}));
  conversationApi.readAgentConversationPage.mockImplementation(async(target)=>({status:'ok',page:{sessionId:target.sessionId,viewId:target.sessionId,historyVersion:'1',hasMore:false,
   items:[{id:target.sessionId,kind:'message',role:'assistant',content:[{type:'text',text:target.sessionId===runA.sessionId?'Answer A':'Answer B'}]}]}}));
  const sw=new EventTarget();Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true});
  const view=await renderApp();await flush();projectGuideProbe.render.mockClear();
  const select=(entry:string)=>{
   if(entry==='tab')windowBarProps().onSelectWindow({id:roleB.id,name:roleB.name,panes:0});
   else if(entry==='drawer')roleEntry.drawer!.onSelectProjectAgent!(project as Project,roleB as ProjectAgentRole);
   else sw.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-agent',projectId:project.id,roleId:roleB.id}}));
  };
  return {view,project,roleA,roleB,paneA,paneB,sessionB,winA,winB,runtime,runtimeA,runtimeB,topology,select};
 }
 it.each(['chat','terminal'] as const)('shares stable project runtime and layout polls through fetch and revalidates on focus in %s',async lens=>{
  const f=await setup(lens,'terminal');
  const terminal=await vi.importActual<typeof import('./api.js')>('./api.js');
  const agents=await vi.importActual<typeof import('./projectTask/api.js')>('./projectTask/api.js');
  api.getPanes.mockImplementation(terminal.getPanes);
  api.getWindows.mockImplementation(terminal.getWindows);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(agents.getProjectAgentRuntime);
  projectRoleApi.getProject.mockClear();
  projectRoleApi.getProjectAgent.mockClear();
  const runtime=`/api/projects/${f.project.id}/agents/${f.roleA.id}/runtime?include=selection`;
  const panes='/api/panes?window=%40101',windows='/api/windows?session=%24101';
  const requests:string[]=[];
  vi.stubGlobal('fetch',async(path:string)=>{
   if(path==='/api/agents/scheduled-messages')return Response.json({serverNow:Date.now(),timeZone:'UTC',tasks:[],exceptions:[]});
   requests.push(path);
   const dates = {createdAt:'today',updatedAt:'today'};
   if (path.startsWith(runtime)) return Response.json({
    project:{...f.project,...dates,description:'',version:1}, role:{...f.roleA,...dates}, runtime:f.runtimeA,
   });
   if (path.includes('include=windows')) return Response.json({panes:[f.paneA],windows:[f.winA]});
   return Response.json(path.startsWith(panes)?[f.paneA]:[f.winA]);
  });
  for(let i=0;i<30;i++)await flush(1_000);
  expect(requests.sort()).toEqual([
   ...Array(15).fill(runtime),
   ...Array(6).fill(panes+'&session=%24101&include=windows'),
  ].sort());
  expect(projectRoleApi.getProject).not.toHaveBeenCalled();
  expect(projectRoleApi.getProjectAgent).not.toHaveBeenCalled();
  requests.length=0;
  act(()=>{window.dispatchEvent(new Event('focus'));});
  await flush();
  expect(requests.sort()).toEqual([runtime+'&fresh=1',panes+'&fresh=1',windows+'&fresh=1'].sort());
 });
 it('bounds all steady reads in a project Agent conversation',async()=>{
  const check = steadyReads({tmuxSession:'hm-a-atomic-A',paneId:'%101',viewId:'atomic-session-A'});
  const f=await setup('chat','terminal',undefined,true);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({project:f.project,role:f.roleA,runtime:f.runtimeA});
  await check(f.paneA,f.winA,'agent');
 });
 it('suspends a failed project opening until the page returns',async()=>{
  const f=await setup('terminal','terminal');
  api.getSessionTopology.mockClear().mockRejectedValueOnce(Error('offline'));
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...f.runtimeA,operationId:'replacement'});
  await flush(2000);
  expect(api.getSessionTopology).toHaveBeenCalledOnce();
  const visibility=(hidden:boolean)=>{
   Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
   act(()=>{document.dispatchEvent(new Event('visibilitychange'));});
  };
  visibility(true);
  await flush(30000);
  expect(api.getSessionTopology).toHaveBeenCalledOnce();
  visibility(false);
  await flush();
  expect(api.getSessionTopology).toHaveBeenCalledTimes(2);
 });
 it('includes unmanaged sessions when opening the unified drawer from a project',async()=>{
  const {view}=await setup('terminal','terminal');
  fireEvent.click(requiredElement(view.container,'.hamburger'));
  await flush();
  expect(api.getOrphans).toHaveBeenCalledOnce();
 });
 it('leaves runtime polling to the project owner while pane reads fail',async()=>{
  await setup('terminal','terminal');
  api.getPanes.mockRejectedValue(Error('layout unavailable'));
  projectRoleApi.getProjectAgentRuntime.mockClear();
  for(let i=0;i<10;i++)await flush(1_000);
  expect(projectRoleApi.getProjectAgentRuntime).toHaveBeenCalledTimes(5);
  expect(projectRoleApi.getProjectAgentRuntime.mock.calls.some(([, ,read])=>read==='fresh')).toBe(false);
 });
 it('waits for the project owner to reopen the carrier after a tmux epoch change',async()=>{
  const f=await setup('terminal','terminal');
  const session={id:f.runtimeA.target.sessionId,name:f.runtimeA.target.sessionName,projectOwned:true,epoch:'100:200'};
  api.getSessionTopology.mockResolvedValue([{session,windows:[f.winA]}]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...f.runtimeA,operationId:'before-restart'});
  await flush(2000);
  expect(screen.getByTestId('dock-input').dataset.inputAllowed).toBe('true');
  api.getSessionTopology.mockClear();
  api.getPanes.mockResolvedValue({panes:[f.paneA],windows:[f.winA],epoch:'300:400'});
  await flush(5000);
  expect(screen.getByTestId('dock-input').dataset.inputAllowed).toBe('false');
  expect(api.getSessionTopology).not.toHaveBeenCalled();
  api.getSessionTopology.mockResolvedValue([{session:{...session,epoch:'300:400'},windows:[f.winA]}]);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...f.runtimeA,operationId:'after-restart'});
  await flush(2000);
  expect(screen.getByTestId('dock-input').dataset.inputAllowed).toBe('true');
  expect(api.getSessionTopology).toHaveBeenCalledOnce();
 });
 it('restarts a project role through the existing confirmation and follows the same conversation to its replacement pane',async()=>{
  const f=await setup('chat','terminal',true);
  const pending=deferred<ProjectAgentRuntimeState>();
  projectRoleApi.restartProjectAgent.mockReturnValueOnce(pending.promise);
  expect(restartHook.args?.[1]).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'上下文状态，用量暂不可用'}));
  fireEvent.click(screen.getByRole('button',{name:'重启 Agent'}));
  const dialog=screen.getByRole('alertdialog',{name:'重启 Agent？'});
  expect(dialog.textContent).toContain('继续原对话');
  expect(projectRoleApi.restartProjectAgent).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button',{name:'重启 Agent'}));
  await flush();
  expect(projectRoleApi.restartProjectAgent).toHaveBeenCalledWith(f.project.id,f.roleA.id,{
   requestId:expect.any(String),expectedVersion:1,expectedOperationId:f.runtimeA.operationId,expectedRunId:f.runtimeA.run.runId,
  });
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  expect(projectRoleApi.stopProjectAgent).not.toHaveBeenCalled();
  expect(projectGuideProbe.render).toHaveBeenCalledWith(expect.objectContaining({starting:true}));
  const replacement={...f.runtimeB,run:{...f.runtimeB.run,sessionId:f.runtimeA.run.sessionId}};
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(replacement);
  api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'codex',label:'Codex',capabilities:{conversation:true,conversationRestart:true}}],runs:[replacement.run],health:[]});
  await act(async()=>{f.topology.resolve([{session:f.sessionB,windows:[f.winB]}]);pending.resolve(replacement)});
  await flush(5100);await flush();
  expect(conversationApi.discoverAgentConversation).toHaveBeenCalledWith(expect.objectContaining(replacement.run));
  expect(screen.getByText('Answer A')).toBeTruthy();
  expect(roleEntry.drawer!.currentProjectRoleId).toBe(f.roleA.id);
 });
 it('reads back a lost project restart without submitting a new session and leaves recovery available',async()=>{
  const f=await setup('chat','chat',true);
  const stopped={status:'interrupted',agentId:'codex',roleVersion:1,operationId:f.runtimeA.operationId,
    continuity:'existing',canStart:true,canResume:true};
  projectRoleApi.restartProjectAgent.mockRejectedValueOnce(new Error('lost response'));
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(stopped);
  fireEvent.click(screen.getByRole('button',{name:'上下文状态，用量暂不可用'}));
  fireEvent.click(screen.getByRole('button',{name:'重启 Agent'}));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button',{name:'重启 Agent'}));
  await flush();
  expect(screen.getByRole('button',{name:'继续原对话'})).toBeTruthy();
  await flush(5100);
  expect(projectRoleApi.restartProjectAgent).toHaveBeenCalledTimes(1);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('drops an old confirmation when the project role configuration changes',async()=>{
  const f=await setup('chat','chat',true);
  fireEvent.click(screen.getByRole('button',{name:'上下文状态，用量暂不可用'}));
  fireEvent.click(screen.getByRole('button',{name:'重启 Agent'}));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  projectRoleApi.getProjectAgent.mockResolvedValue({...f.roleA,version:2});
  await flush(2100);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(projectRoleApi.restartProjectAgent).not.toHaveBeenCalled();
 });
 it('does not offer project restart without a recoverable run, even with a positive shell preflight',async()=>{
  restartHook.result={status:'ready',canRestart:true,receipt:null,restart:vi.fn()};
  await setup('chat','chat',false);
  fireEvent.click(screen.getByRole('button',{name:'上下文状态，用量暂不可用'}));
  expect(screen.queryByRole('button',{name:'重启 Agent'})).toBeNull();
 });
 it('confirms Agent deletion only after the server accepts it',async()=>{
  const f=await setup('chat','terminal');
  projectRoleApi.deleteProjectAgent.mockResolvedValue(undefined);
  projectRoleApi.listProjectAgents.mockResolvedValue([f.roleA]);
  act(()=>roleEntry.drawer!.onManageProjectAgent!(f.project as Project,f.roleB as ProjectAgentRole,[]));
  await flush();
  const sheet=within(screen.getByRole('dialog',{name:f.roleB.name}));
  fireEvent.click(sheet.getByRole('button',{name:'删除 Agent'}));
  expect(document.querySelector('.action-toast.is-success')).toBeNull();
  fireEvent.click(sheet.getByRole('button',{name:/确认删除并结束运行/}));
  await flush();
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('Agent 已删除');
 });
 it.each([
  ['PROJECT_AGENT_LAUNCH_UNCONFIRMED','上次启动结果未确认'],
  ['PROJECT_AGENT_STOP_UNCONFIRMED','无法确认 Agent 已停止'],
  ['PROJECT_AGENT_RUNTIME_UNAVAILABLE','Agent 服务不可用'],
  ['PROJECT_AGENT_ADOPTION_PENDING','分屏移入结果尚未确认'],
  ['PROJECT_AGENT_IDENTITY_MISMATCH','运行身份已变化'],
  ['VERSION_CONFLICT','配置已在其他设备修改'],
  ['TASK_TRANSITION_INVALID','请先取消或核对待发送的项目任务'],
  ['internal_error','未能确认删除结果，请刷新列表后重试'],
 ])('explains a rejected Agent deletion without redirecting (%s)',async(code, message)=>{
  const f=await setup('chat','terminal');
  projectRoleApi.deleteProjectAgent.mockRejectedValue(new ApiError('internal',409,null,code));
  act(()=>roleEntry.drawer!.onManageProjectAgent!(f.project as Project,f.roleA as ProjectAgentRole,[]));
  await flush();
  const sheet=within(screen.getByRole('dialog',{name:f.roleA.name}));
  expect(sheet.queryByRole('button',{name:'仅删除 Agent 配置'})).toBeNull();
  fireEvent.click(sheet.getByRole('button',{name:'删除 Agent'}));
  fireEvent.click(sheet.getByRole('button',{name:/确认删除并结束运行/}));
  await flush();
  expect(sheet.getByRole('alert').textContent).toContain(message);
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);
  const fallback=sheet.queryByRole('button',{name:'仅删除 Agent 配置'});
  if(!['PROJECT_AGENT_STOP_UNCONFIRMED','PROJECT_AGENT_LAUNCH_UNCONFIRMED','PROJECT_AGENT_IDENTITY_MISMATCH'].includes(code)){
   expect(fallback).toBeNull();
   return;
  }
  fireEvent.click(fallback!);
  expect(projectRoleApi.deleteProjectAgent).toHaveBeenCalledTimes(1);
  projectRoleApi.deleteProjectAgent.mockResolvedValue(undefined);
  projectRoleApi.listProjectAgents.mockResolvedValue([f.roleB]);
  fireEvent.click(sheet.getByRole('button',{name:/确认仅删除配置/}));
  await flush();
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('已移除 Agent 配置');
  expect(projectRoleApi.deleteProjectAgent).toHaveBeenLastCalledWith(f.project.id,f.roleA.id,1,{configOnly:true});
  expect(projectRoleApi.stopProjectAgent).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog',{name:f.roleA.name})).toBeNull();
 });
 it('does not offer config-only removal after another device edits the role',async()=>{
  const f=await setup('chat','terminal');
  projectRoleApi.deleteProjectAgent.mockRejectedValue(new ApiError('unknown',409,null,'PROJECT_AGENT_STOP_UNCONFIRMED'));
  projectRoleApi.getProjectAgent.mockResolvedValue({...f.roleA,version:2});
  act(()=>roleEntry.drawer!.onManageProjectAgent!(f.project as Project,f.roleA as ProjectAgentRole,[]));
  await flush();
  const sheet=within(screen.getByRole('dialog',{name:f.roleA.name}));
  fireEvent.click(sheet.getByRole('button',{name:'删除 Agent'}));
  fireEvent.click(sheet.getByRole('button',{name:/确认删除并结束运行/}));
  await flush();
  expect(projectRoleApi.deleteProjectAgent).toHaveBeenCalledTimes(1);
  expect(sheet.queryByRole('button',{name:'仅删除 Agent 配置'})).toBeNull();
 });
 it.each([true,false])('confirms stopping only the chosen role and preserves selection (selected=%s)',async(selected)=>{
  const f=await setup('chat','terminal');
  const role=selected?f.roleA:f.roleB;
  const state=selected?f.runtimeA:f.runtimeB;
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...state,canStop:true});
  projectRoleApi.stopProjectAgent.mockResolvedValue({status:'interrupted',operationId:state.operationId,canStart:true,canResume:true,continuity:'existing',agentId:role.agentId,roleVersion:1});
  act(()=>roleEntry.drawer!.onManageProjectAgent!(f.project as Project,role as ProjectAgentRole,[role as ProjectAgentRole]));
  await flush();
  const sheet=within(screen.getByRole('dialog',{name:role.name}));
  fireEvent.click(sheet.getByRole('button',{name:'停止运行'}));
  expect(projectRoleApi.stopProjectAgent).not.toHaveBeenCalled();
  fireEvent.click(sheet.getByRole('button',{name:/确认停止/}));
  await flush();
  expect(projectRoleApi.stopProjectAgent).toHaveBeenCalledWith(f.project.id,role.id,{expectedVersion:1,expectedOperationId:state.operationId,expectedRunId:state.run.runId});
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);
  if(selected){
   expect(screen.queryByText('Answer A')).toBeNull();
   expect(screen.getByRole('button',{name:'继续原对话'})).toBeTruthy();
   expect(screen.getByRole('button',{name:'新对话'})).toBeTruthy();
  }else expect(screen.getByText('Answer A')).toBeTruthy();
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('discards stop eligibility from a closed menu when a different role is unsupported',async()=>{
  const f=await setup('chat','terminal');
  const first=deferred();
  projectRoleApi.getProjectAgentRuntime.mockReturnValueOnce(first.promise).mockResolvedValue(f.runtimeB);
  const open=(role:typeof f.roleA)=>act(()=>roleEntry.drawer!.onManageProjectAgent!(f.project as Project,role as ProjectAgentRole,[]));
  open(f.roleA);await flush();
  fireEvent.click(within(screen.getByRole('dialog',{name:'A'})).getByRole('button',{name:'取消'}));
  open(f.roleB);await flush();
  await act(async()=>first.resolve({...f.runtimeA,canStop:true}));await flush();
  const sheet=within(screen.getByRole('dialog',{name:'B'}));
  expect(sheet.queryByRole('button',{name:'停止运行'})).toBeNull();
  expect(sheet.getByRole('button',{name:'Agent 配置'})).toBeTruthy();
 });
 it('keeps the project directory and its Back history when the selected Agent runtime fails', async () => {
   const f = await setup('chat','terminal');
   const bar = within(requiredElement(document,'.topbar'));
   api.fetchDir.mockImplementation(async path => ({path, home:'/home', parent:f.project.rootPath,
     entries:path === f.project.rootPath ? [{name:'src', type:'dir'}] : []}));
   fireEvent.click(bar.getByRole('button',{name:'文件'}));
   await flush();
   const fileSheet = requiredElement(document,'.file-sheet.open');
   fireEvent.click(within(fileSheet).getByText('src'));
   await flush();
   expect(api.fetchDir).toHaveBeenLastCalledWith('/project-root/src');
   projectRoleApi.getProjectAgentRuntime.mockRejectedValue(Error('carrier unavailable'));
   await flush(2000);
   expect(document.querySelector('.file-sheet.open')).toBe(fileSheet);
   expect(api.fetchDir).toHaveBeenLastCalledWith('/project-root/src');
   act(() => backButtons.entries.at(-1)?.close());
   await flush();
   expect(within(fileSheet).getByText('src')).toBeTruthy();
   act(() => backButtons.entries.at(-1)?.close());
   expect(document.querySelector('.file-sheet.open')).toBeNull();

   api.gitWorktree.mockResolvedValue({path:f.project.rootPath});
   fireEvent.click(bar.getByRole('button',{name:'Git'}));
   await flush();
   expect(api.gitStatus).toHaveBeenCalledWith(f.project.rootPath);
   expect(api.fetchPaneCwd).not.toHaveBeenCalled();
 });
 it('opens project Files even when the selected Agent is stopped', async () => {
   const f = await setup('terminal','terminal');
   projectRoleApi.getProjectAgentRuntime.mockResolvedValue({...f.runtimeA, status:'stopped', target:undefined, run:undefined});
   await flush(2000);
   fireEvent.click(within(requiredElement(document,'.topbar')).getByRole('button',{name:'文件'}));
   await flush();
   expect(api.fetchDir).toHaveBeenLastCalledWith(f.project.rootPath);
   expect(api.fetchPaneCwd).not.toHaveBeenCalled();
 });
 it.each(['tab','drawer','notification'].flatMap(entry=>['chat','terminal'].flatMap(a=>['chat','terminal'].map(b=>({entry,a:a as 'chat'|'terminal',b:b as 'chat'|'terminal'})))))
 ('keeps A owned while preparing B then publishes directly for $entry $a → $b',async({entry,a,b})=>{
  const f=await setup(a,b);const original=a==='chat'?requiredElement(f.view.container,'.cc-text'):screen.getByTestId('terminal-pane');
  act(()=>f.select(entry));await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);
  expect(a==='chat'?requiredElement(f.view.container,'.cc-text'):screen.getByTestId('terminal-pane')).toBe(original);
  expect(projectGuideProbe.render).not.toHaveBeenCalled();
  await act(async()=>{f.runtime.resolve(f.runtimeB)});await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);
  expect(projectGuideProbe.render).not.toHaveBeenCalled();
  await act(async()=>{f.topology.resolve([{session:f.sessionB,windows:[f.winB]}])});await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleB.id);
  if(b==='chat'){
   expect(screen.getByText('Answer B')).toBeTruthy();expect(screen.queryByText('Answer A')).toBeNull();
   expect(conversation.controller!.descriptor?.session.sessionId).toBe('atomic-session-B');
  }else expect(terminalProps()).toMatchObject({pane:f.paneB.id,readEnabled:true,writeEnabled:true});
  expect(projectGuideProbe.render).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it.each(['pending','shell','different-Agent'] as const)('mounts B display-only with a %s pane hint and grants writes only after enrichment',async(hint)=>{
  const f=await setup('chat','chat'),enrichment=deferred();
  const pendingPane={...f.winB.paneList[0]!,agent:hint==='different-Agent'?'pi':null,agentIdentityPending:hint==='pending'};
  const win={...f.winB,paneList:[pendingPane]};
  api.getPanes.mockReturnValue(enrichment.promise);
  act(()=>f.select('tab'));await act(async()=>{f.runtime.resolve(f.runtimeB);f.topology.resolve([{session:f.sessionB,windows:[win]}])});await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleB.id);expect(requiredElement(f.view.container,'.cc-text')).toBeTruthy();
  if(hint==='pending')expect(api.getPanes).toHaveBeenCalledWith(f.winB.id,expect.objectContaining({fresh:true}));
  expect(conversation.controller!.descriptor).toBeNull();
  const filePicker = vi.spyOn(requiredElement<HTMLInputElement>(f.view.container, 'input[type="file"].browse-file-input'), 'click');
  fireEvent.click(requiredElement(f.view.container, '.cc-attach'));
  expect(filePicker).not.toHaveBeenCalled();
  expect(projectGuideProbe.render).not.toHaveBeenCalled();expect(screen.queryByText('Answer A')).toBeNull();
  await act(async()=>enrichment.resolve([f.winB.paneList[0]]));await flush(hint==='pending'?0:5_000);
  expect(screen.getByText('Answer B')).toBeTruthy();expect(requiredElement<HTMLButtonElement>(f.view.container,'.cc-attach').disabled).toBe(false);
  expect(projectGuideProbe.render).not.toHaveBeenCalled();
 });
 it.each(['deferred','failed'] as const)('uses Conversation own loading/error for B native discovery %s without a Guide',async(mode)=>{
  const f=await setup('chat','chat'),native=deferred();
  if(mode==='deferred')conversationApi.discoverAgentConversation.mockReturnValueOnce(native.promise);
  else conversationApi.discoverAgentConversation.mockRejectedValueOnce(new Error('native discovery unavailable'));
  act(()=>f.select('tab'));await act(async()=>{f.runtime.resolve(f.runtimeB);f.topology.resolve([{session:f.sessionB,windows:[f.winB]}])});await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleB.id);
  expect(requiredElement(f.view.container,'.cc-text')).toBeTruthy();expect(screen.queryByText('Answer A')).toBeNull();
  expect(projectGuideProbe.render).not.toHaveBeenCalled();
 });
 it.each(['runtime','topology','discovery'] as const)('keeps A owned and offers read-only retry if B prepare %s fails',async(stage)=>{
  const f=await setup('terminal','chat'),surface=screen.getByTestId('terminal-pane');
  const snapshot=await api.getAgentDiscovery();
  if(stage==='discovery')api.getAgentDiscovery.mockRejectedValue(new Error('discovery unavailable'));
  act(()=>f.select('drawer'));await flush();
  await act(async()=>{
   if(stage==='runtime')f.runtime.reject(new Error('runtime unavailable'));
   else{f.runtime.resolve(f.runtimeB);if(stage==='topology')f.topology.reject(new Error('topology unavailable'));}
  });await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);expect(screen.getByTestId('terminal-pane')).toBe(surface);
  expect(terminalProps().pane).toBe(f.paneA.id);expect(projectGuideProbe.render).not.toHaveBeenCalled();
  const toast=requiredElement(f.view.container,'.doc-toast');
  expect(toast.textContent).toContain('暂时无法打开项目，请重试。');
  expect(f.view.container.textContent).not.toContain(stage+' unavailable');
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue(f.runtimeB);api.getAgentDiscovery.mockResolvedValue(snapshot);
  api.getSessionTopology.mockResolvedValue([{session:f.sessionB,windows:[f.winB]}]);
  fireEvent.click(within(toast).getByRole('button',{name:'重试'}));await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleB.id);expect(screen.getByText('Answer B')).toBeTruthy();
 });
 it('retries the failed project window list read without replacing the terminal',async()=>{
  const f=await setup('terminal','chat');
  const surface=screen.getByTestId('terminal-pane');
  api.getWindows.mockRejectedValue(new ApiError('/api/windows -> 502',502,'internal window list'));
  await flush(5_000);
  const toast=requiredElement(f.view.container,'.doc-toast');
  expect(toast.textContent).toContain('无法读取项目窗口');
  expect(terminalProps().writeEnabled).toBe(false);

  const read=deferred();
  api.getWindows.mockClear().mockReturnValueOnce(read.promise);
  fireEvent.click(within(toast).getByRole('button',{name:'重试'}));await flush();
  expect(api.getWindows).toHaveBeenCalledWith('$101', {fresh: true});
  expect(terminalProps().writeEnabled).toBe(false);
  expect(screen.getByTestId('terminal-pane')).toBe(surface);
  await act(async()=>read.resolve([{id:'@101',name:'private-A',panes:1,active:true,paneList:[f.paneA]}]));await flush();
  expect(terminalProps().writeEnabled).toBe(true);
  expect(f.view.container.querySelector('.doc-toast')).toBeNull();
 });
 it.each(['stopped','unknown'] as const)('keeps the real lifecycle entry for a %s B without auto-start',async(status)=>{
  const f=await setup('terminal','chat');
  const {target:_target,run:_run,...lifecycle}=f.runtimeB;
  act(()=>f.select('drawer'));await act(async()=>f.runtime.resolve({...lifecycle,status:status==='unknown'?'unavailable':'stopped',
   canStart:status==='stopped',...(status==='unknown'?{error:'launch-unknown' as const}:{})}));await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleB.id);expect(projectGuideProbe.render).toHaveBeenCalled();
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(screen.queryByText('Answer A')).toBeNull();
  if(status==='stopped'){
   const start=deferred();projectRoleApi.startProjectAgent.mockReturnValue(start.promise);
   fireEvent.click(screen.getByRole('button',{name:'新对话'}));await flush();
   expect(projectRoleApi.startProjectAgent).toHaveBeenCalledTimes(1);
   expect(f.view.container.querySelector('.codex-managed-guide-icon.starting')).toBeTruthy();
  }else expect(screen.queryByRole('button',{name:'新对话'})).toBeNull();
 });
 it.each(['session','other-role','removed'] as const)('rejects late B preparation after a newer %s intent',async(boundary)=>{
  const f=await setup('terminal','terminal');act(()=>f.select('tab'));await flush();
  if(boundary==='session')await chooseIndependentSession();
  else if(boundary==='removed'){
   const {removeProjectAgentRecord}=await import('./projectTask/useProjectAgents.js');
   act(()=>removeProjectAgentRecord(f.project.id,f.roleB.id));
  }else{
   localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([f.project.id,'other-project']));
   projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_p,id)=>id===f.roleB.id?f.runtime.promise:{status:'stopped',canStart:true,agentId:'codex'});
   await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!({...f.project,id:'other-project'} as Project,{...f.roleA,id:'other-role',projectId:'other-project'} as ProjectAgentRole)});await flush();
  }
  await act(async()=>{f.runtime.resolve(f.runtimeB);f.topology.resolve([{session:f.sessionB,windows:[f.winB]}])});await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).not.toBe(f.roleB.id);
  expect(screen.queryByText('Answer B')).toBeNull();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it.each(['chat','terminal'] as const)('cancels slow B by reselecting mounted A without remount in %s',async(lens)=>{
  const f=await setup(lens,lens);const original=lens==='chat'?requiredElement(f.view.container,'.cc-text'):screen.getByTestId('terminal-pane');
  act(()=>f.select('tab'));await flush();
  await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(f.project as Project,f.roleA as ProjectAgentRole)});
  await act(async()=>{f.runtime.resolve(f.runtimeB);f.topology.resolve([{session:f.sessionB,windows:[f.winB]}])});await flush();
  expect(windowBarProps().currentWindowId).toBe(f.roleA.id);
  expect(lens==='chat'?requiredElement(f.view.container,'.cc-text'):screen.getByTestId('terminal-pane')).toBe(original);
  expect(projectGuideProbe.render).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
});


describe('project ordinary terminal composition',()=>{
 function projectResourcePanel(){
  if (windowBar.props) expect(windowBar.props.desktop && windowBar.props.projectHome?.active).toBe(true);
  return screen.getByRole('region',{name:'项目'});
 }
 it('shows and updates current list status and time on the project home', async()=>{
  const project={id:'project-resource-status',name:'Project',rootPath:'/work',version:1};
  const role={id:'agent-card',projectId:project.id,name:'Builder',agentId:'codex',responsibilities:'Build',version:1};
  const terminal={id:'terminal-card',projectId:project.id,name:'Debug',description:'Inspect',cwd:'/work',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectTerminalApi.listProjectTerminals.mockResolvedValue([{terminal,runtime:{status:'running',operationId:'terminal-op'}}]);
  const now=Date.now();
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({
   agents:{[role.id]:{status:'done',activityAt:now}},
   terminals:{[terminal.id]:{status:'running',activityAt:now-120_000}},
  });
  await renderApp();
  const panel=within(projectResourcePanel());
  const done = panel.getByText('已完成');
  expect(done.matches('.inbox-chip.done:not(.working)')).toBe(true);
  expect(panel.getByText('刚刚')).toBeTruthy();
  const running = panel.getByText('进行中');
  expect(running.matches('.inbox-chip.working')).toBe(true);
  expect(panel.getByText('2分钟前')).toBeTruthy();
  const reads=projectRoleApi.getProjectResourceStatus.mock.calls.length;
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({
   agents:{[role.id]:{status:'idle',activityAt:now}},terminals:{[terminal.id]:{status:'running',activityAt:now-120_000}},
  });
  await flush(10_000);
  expect(projectRoleApi.getProjectResourceStatus.mock.calls.length).toBeGreaterThan(reads);
  expect(panel.getByText('空闲').classList.contains('inbox-chip')).toBe(false);
 });
 it('keeps unread rows on failed explicit clear and reports the failure once',async()=>{
  api.getStates.mockResolvedValue({'%1':{kind:'done',terminalUnread:true,terminalNotificationId:'completion',
   projectAgent:{projectId:'project',projectName:'Project',roleId:'agent',roleName:'Runner'}}});
  api.markAgentTerminalNotificationsRead.mockRejectedValueOnce(Error('offline'));
  await renderApp();
  act(()=>roleEntry.inbox!.onMarkAllRead());await flush();
  expect(requiredElement(document,'.action-toast.is-error').textContent).toContain('标为已读');
  act(()=>roleEntry.inbox!.onMarkAllRead());await flush();
  expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledTimes(2);
 });

 it('refreshes the visible resource cards once clearing Inbox completions succeeds',async()=>{
  const project={id:'project-resource-read',name:'Project',rootPath:'/work',version:1};
  const role={id:'agent-card',projectId:project.id,name:'Builder',agentId:'codex',responsibilities:'Build',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  api.getStates.mockResolvedValue({'%1':{kind:'done',terminalUnread:true,terminalNotificationId:'completion',
   projectAgent:{projectId:project.id,projectName:project.name,roleId:role.id,roleName:role.name}}});
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{[role.id]:{status:'done'}},terminals:{}});
  const read=deferred();
  api.markAgentTerminalNotificationsRead.mockReturnValueOnce(read.promise);
  await renderApp();
  const panel=within(projectResourcePanel());
  expect(panel.getByText('已完成')).toBeTruthy();
  act(()=>roleEntry.inbox!.onMarkAllRead());await flush();
  expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledWith(['completion']);
  expect(panel.getByText('已完成')).toBeTruthy();
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{[role.id]:{status:'idle'}},terminals:{}});
  await act(async()=>read.resolve({ok:true}));await flush();
  expect(panel.getByText('空闲')).toBeTruthy();
 });
 it('shares Inbox alerts and the read lifecycle with Agent and terminal cards',async()=>{
  const project={id:'project-resource-alerts',name:'Project',rootPath:'/work',version:1};
  const role={id:'agent-card',projectId:project.id,name:'Builder',agentId:'codex',responsibilities:'Build',version:1};
  const terminal={id:'terminal-card',projectId:project.id,name:'Debug',description:'Inspect',cwd:'/work',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  projectTerminalApi.listProjectTerminals.mockResolvedValue([{terminal,runtime:{status:'running',operationId:'terminal-op'}}]);
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{[role.id]:{status:'running'}},terminals:{[terminal.id]:{status:'idle'}}});
  api.getStates.mockResolvedValue({
   '%1':{kind:'permission',projectAgent:{projectId:project.id,projectName:project.name,roleId:role.id,roleName:role.name}},
   '%2':{kind:'error',terminalUnread:true,terminalNotificationId:'project-error',
    projectTerminal:{projectId:project.id,projectName:project.name,terminalId:terminal.id,terminalName:terminal.name}},
  });
  api.markAgentTerminalNotificationsRead.mockResolvedValue({ok:true});
  await renderApp();
  const panel=within(projectResourcePanel());
  expect(panel.getByRole('button',{name:/Builder.*需要你/})).toBeTruthy();
  expect(panel.getByRole('button',{name:/Debug.*出错/})).toBeTruthy();
  expect(panel.getByText('需要你').matches('.inbox-chip.needs:not(.working)')).toBe(true);
  expect(panel.getByText('出错').matches('.inbox-chip.error:not(.working)')).toBe(true);

  act(()=>roleEntry.inbox!.onMarkAllRead());await flush();
  expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledWith(['project-error']);
  expect(panel.getByRole('button',{name:/Debug.*空闲/})).toBeTruthy();
  expect(panel.getByRole('button',{name:/Builder.*需要你/})).toBeTruthy();
 });
 it.each(['new','resume','retry'] as const)('launches the menu Agent in %s mode and shows its startup guide',async mode=>{
  const project={id:'project-resource-launch',name:'Project',rootPath:'/work',version:1};
  const other={id:'sibling-card',projectId:project.id,name:'Reviewer',agentId:'pi',responsibilities:'Review',version:1};
  const role={...other,id:'agent-card',name:'Builder',agentId:'codex',version:2};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockResolvedValue([other,role]);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_projectId,id)=>({
   status:id===role.id&&mode!=='new'?'interrupted':'stopped',canStart:mode!=='retry',agentId:role.agentId,roleVersion:role.version,
   ...(id===role.id&&mode!=='new'?{operationId:'previous',canResume:true,continuity:'existing',carrierDead:true,
    ...(mode==='retry'?{pendingHistory:{agentId:role.agentId,sessionId:'selected'}}:{}),
    target:{paneId:'%91',sessionId:'$91',windowId:'@91',sessionName:'hm-a-previous'}}:{continuity:'new'}),
  }));
  projectRoleApi.startProjectAgent.mockReturnValue(deferred().promise);
  await renderApp();
  fireEvent.click(within(projectResourcePanel()).getByRole('button',{name:'管理 Builder'}));
  await flush();
  fireEvent.click(screen.getByRole('button',{name:mode==='retry'?'重试启动':mode==='resume'?'继续原对话':'启动'}));
  await flush();
  expect(projectRoleApi.startProjectAgent).toHaveBeenCalledTimes(1);
  expect(projectRoleApi.startProjectAgent).toHaveBeenCalledWith(project.id,role.id,expect.objectContaining({
   expectedVersion:role.version,requestId:expect.any(String),
   ...mode!=='new'?{mode:'resume',expectedOperationId:'previous'}:{expectedOperationId:null},
  }));
  expect(projectGuideProbe.render).toHaveBeenLastCalledWith(expect.objectContaining({starting:true}));
  expect(windowBarProps().currentWindowId).toBe(role.id);
 });
 it('drops a late launch choice when navigation replaces the project shown by its menu',async()=>{
  const project={id:'menu-source',name:'Source',rootPath:'/work',version:1} as Project;
  const next={...project,id:'menu-next',name:'Next'};
  const role={id:'agent-card',projectId:project.id,name:'Builder',agentId:'codex',responsibilities:'Build',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id,next.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockImplementation(async id=>id===next.id?next:project);
  projectRoleApi.listProjectAgents.mockImplementation(async id=>id===project.id?[role]:[]);
  const pending=deferred();
  projectRoleApi.getProjectAgentRuntime.mockReturnValue(pending.promise);
  await renderApp();
  fireEvent.click(within(projectResourcePanel()).getByRole('button',{name:'管理 Builder'}));
  await flush();
  act(()=>roleEntry.drawer!.onSelectProject!(next));await flush();
  await act(async()=>pending.resolve({status:'stopped',canStart:true,agentId:role.agentId,roleVersion:1,continuity:'new'}));
  await flush();
  expect(screen.queryByRole('button',{name:'启动'})).toBeNull();
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('refreshes the visible resource status as soon as the chosen Agent stops',async()=>{
  const project={id:'project-resource-stop',name:'Project',rootPath:'/work',version:1};
  const role={id:'agent-card',projectId:project.id,name:'Builder',agentId:'codex',responsibilities:'Build',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  const run={agentId:role.agentId,paneId:'%1',runId:'run',sessionId:'native'};
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'running',canStart:false,canStop:true,
   agentId:role.agentId,roleVersion:1,continuity:'existing',operationId:'first',run});
  projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{[role.id]:{status:'running'}},terminals:{}});
  projectRoleApi.stopProjectAgent.mockImplementation(async()=>{
   projectRoleApi.getProjectResourceStatus.mockResolvedValue({agents:{[role.id]:{status:'stopped'}},terminals:{}});
   return {status:'interrupted',canStart:true,canResume:true,agentId:role.agentId,roleVersion:1,continuity:'existing',operationId:'first'};
  });
  await renderApp();
  const panel=within(projectResourcePanel());
  expect(panel.getByText('进行中')).toBeTruthy();
  fireEvent.click(panel.getByRole('button',{name:'管理 Builder'}));
  await flush();
  fireEvent.click(screen.getByRole('button',{name:'停止运行'}));
  fireEvent.click(screen.getByRole('button',{name:/确认停止/}));
  await flush();
  expect(panel.getByText('已停止')).toBeTruthy();
 });
 function expectClosedOnProjectPage(resource:{id:string;name:string}){
  const panel=projectResourcePanel();
  expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(resource.id);
  expect(within(panel).queryByText(resource.name,{selector:'.project-resource-name'})).toBeNull();
 }
 function expectUnboundProjectEmpty(){
  expect(windowBar.props).toBeNull();expect(screen.queryByTestId('terminal-pane')).toBeNull();
  expect(roleEntry.drawer!.currentProjectId).toBeNull();expect(roleEntry.drawer!.currentProjectTerminalId).toBeNull();
  expect(screen.getByText('在左侧栏选择项目或会话，也可以直接添加')).toBeTruthy();
 }
 async function terminalFixture(options: {live?: boolean; savedChat?: boolean; conversation?: boolean; sessionControl?: boolean;
   actionControls?: boolean; description?: string} = {}){
  const project={id:'terminal-project',name:'Terminal project',description:options.description??'',rootPath:'/work',version:1} as Project;
  const terminalResource={id:'terminal-debug',projectId:project.id,name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'};
  const session={id:'$601',name:'hm-t-hidden',projectOwned:true};
  const pane={id:'%601',active:true,width:80,height:24,command:options.conversation===undefined?'zsh':'pi',agent:options.conversation===undefined?null:'pi',cwd:'/work'};
  const win={id:'@601',name:'hidden-window',panes:1,active:true,paneList:[pane]};
  const snapshot={terminal:terminalResource,runtime:{status:'running',operationId:'terminal-op',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id}}};
  projectRoleApi.getProject.mockResolvedValue(project);projectTerminalApi.getProjectTerminal.mockResolvedValue(snapshot);projectTerminalApi.listProjectTerminals.mockResolvedValue([snapshot]);
  api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);api.getSessionTopology.mockResolvedValue([{session,windows:[win]}]);
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null,terminalId:terminalResource.id}));
  if (options.savedChat) localStorage.setItem(`tw_lens_${pane.id}`, 'chat');
  if (options.conversation !== undefined) {
    const run = {agentId: 'pi', paneId: pane.id, runId: 'terminal-conversation-run', sessionId: 'terminal-conversation-session'};
    api.getAgentDiscovery.mockResolvedValue({descriptors: [{id: 'pi', label: 'Pi', capabilities: {
      conversation: options.conversation, sessionControl: options.sessionControl,
      conversationContext: options.actionControls, conversationPermission: options.actionControls,
      conversationCommands: options.actionControls,
    }}], runs: [run], health: []});
    conversationApi.discoverAgentConversation.mockResolvedValue({session: {agentId: 'pi', sessionId: run.sessionId}, run, viewId: 'terminal-view', historyVersion: '1', retryWindow: 'terminal-retry-window', capabilities: {history: true, live: options.live?'delta':'poll', send: ['prompt']}});
    conversationApi.readAgentConversationPage.mockResolvedValue({status: 'ok', page: {sessionId: run.sessionId, viewId: 'terminal-view', historyVersion: '1', hasMore: false,
      items: [{id: 'terminal-answer', kind: 'message', role: 'assistant', content: [{type: 'text', text: 'Existing terminal conversation'}]}]}});
  }
  Object.defineProperty(navigator,'serviceWorker',{value:new EventTarget(),configurable:true});
  const view=await renderApp();await flush();return {view,project,terminalResource,session,pane,win,snapshot};
 }
 it('bounds all steady reads in a project terminal conversation',async()=>{
  const check=steadyReads({tmuxSession:'hm-t-hidden',paneId:'%601',viewId:'terminal-view'});
  const f=await terminalFixture({conversation:true,savedChat:true,live:true,actionControls:true});
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot,project:f.project});
  await check(f.pane,f.win,'terminal');
 });
 it.each(['terminal', 'agent'] as const)('reuses window width, height and auto size for a project %s', async (kind) => {
  const f = await terminalFixture();
  const role = {id:'role-size',projectId:f.project.id,name:'Builder',agentId:'codex',version:1} as ProjectAgentRole;
  const target = kind === 'terminal' ? f.snapshot.runtime.target
   : {sessionId:'$602',sessionName:'hm-a-hidden',windowId:'@602',paneId:'%602'};
  const size = { ...f.win, id: target.windowId, width: 100, height: 34 };
  const reportWindow = (window: typeof size) => {
   api.getWindows.mockImplementation(async sessionId => sessionId === target.sessionId ? [window] : [f.win]);
  };
  reportWindow(size);
  if (kind === 'agent') {
   projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'running', target});
   act(() => roleEntry.drawer!.onManageProjectAgent!(f.project, role, [role]));
  } else act(() => windowBarProps().onManageWindow({id:f.terminalResource.id,name:'debug',panes:0}));
  await flush();
  const sheet = within(screen.getByRole('dialog', {name:kind === 'agent' ? 'Builder' : 'debug'}));
  expect(sheet.getByText('100 列')).toBeTruthy();
  expect(sheet.getByText('34 行')).toBeTruthy();
  reportWindow({ ...size, width: 101 });
  api.getPanes.mockResolvedValue([{ ...f.pane, id: target.paneId, width: 101, height: f.pane.height }]);
  fireEvent.click(sheet.getByRole('button', {name:'窗口宽度 +1'}));
  await flush();
  expect(api.resizeWindow).toHaveBeenLastCalledWith(target.windowId, 101, null);
  reportWindow({ ...size, width: 101, height: 44 });
  api.getPanes.mockResolvedValue([{ ...f.pane, id: target.paneId, width: 101, height: 44 }]);
  fireEvent.click(sheet.getByRole('button', {name:'窗口高度 +10'}));
  await flush();
  expect(api.resizeWindow).toHaveBeenLastCalledWith(target.windowId, null, 44);
  expect(terminal.refreshGrid.mock.calls).toEqual(kind === 'terminal' ? [['width'], ['height']] : []);
  reportWindow(size);
  api.getPanes.mockResolvedValue([f.pane]);
  fireEvent.click(sheet.getAllByRole('button', {name:'恢复自动尺寸'})[0]!);
  await flush();
  expect(api.restoreWindowSize).toHaveBeenCalledWith(target.windowId);
  expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(sheet.getByText('100 列')).toBeTruthy();
  expect(sheet.getByText('34 行')).toBeTruthy();
 });
 it('does not reuse window size from a previously opened project menu', async () => {
  const f = await terminalFixture();
  const firstRead = deferred();
  api.getWindows.mockResolvedValue([{ ...f.win, width: 110, height: 40 }]);
  projectTerminalApi.getProjectTerminal.mockReturnValueOnce(firstRead.promise);
  act(() => windowBarProps().onManageWindow({id:f.terminalResource.id,name:'debug',panes:0}));
  await flush();
  fireEvent.click(within(screen.getByRole('dialog', {name:'debug'})).getByRole('button', {name:'取消'}));
  const stopped = {id:'stopped-role',projectId:f.project.id,name:'Stopped',agentId:'codex',version:1} as ProjectAgentRole;
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'stopped'});
  act(() => roleEntry.drawer!.onManageProjectAgent!(f.project, stopped, [stopped]));
  await act(async () => { firstRead.resolve(f.snapshot); });
  await flush();
  const sheet = within(screen.getByRole('dialog', {name:'Stopped'}));
  expect(sheet.queryByRole('button', {name:'窗口宽度 +1'})).toBeNull();
  expect(sheet.getByRole('button', {name:'Agent 配置'})).toBeTruthy();
 });
 it('opens the same Files and Git from the project terminal and project home', async () => {
   const f = await terminalFixture();
   const bar = within(requiredElement(document, '.topbar'));
   const {addGitRepos, setBrowseDir} = await import('./storage.js');
   addGitRepos(f.win.id, ['/ordinary-repo']);
   setBrowseDir(f.win.id, '/ordinary-files');
   api.fetchPaneCwd.mockResolvedValue({cwd:'/other-worktree/src'});
   api.gitWorktree.mockResolvedValue({path:f.project.rootPath});
   const checkTools = async () => {
     api.gitWorktree.mockClear();
     api.gitStatus.mockClear();
     api.fetchDir.mockClear();
     fireEvent.click(bar.getByRole('button',{name:'Git'}));
     await flush();
     expect(api.gitWorktree).toHaveBeenLastCalledWith(f.project.rootPath);
     expect(api.gitStatus).toHaveBeenLastCalledWith(f.project.rootPath);
     expect(api.gitStatus).not.toHaveBeenCalledWith('/ordinary-repo');
     fireEvent.click(screen.getByRole('button',{name:'收起'}));
     await flush();
     fireEvent.click(bar.getByRole('button',{name:'文件'}));
     await flush();
     expect(api.fetchDir).toHaveBeenLastCalledWith(f.project.rootPath);
     expect(api.fetchDir).not.toHaveBeenCalledWith('/ordinary-files');
     expect(within(requiredElement(document,'.file-sheet.open')).queryByRole('button',{name:'终端目录'})).toBeNull();
     fireEvent.click(screen.getByRole('button',{name:'最小化'}));
     await flush();
   };
   await checkTools();
   await act(async () => roleEntry.drawer!.onSelectProject!(f.project));
   await flush();
   expect(screen.getByRole('region',{name:'项目'})).toBeTruthy();
   await checkTools();
   expect(api.fetchPaneCwd).not.toHaveBeenCalled();
 });
 it('keeps the verified member window directory when its file viewer opens from a document link', async () => {
   const f = await terminalFixture();
   const {setBrowseDir} = await import('./storage.js');
   setBrowseDir(f.win.id, '/work/member-docs');
   act(() => terminalProps().onDocLinkTap?.({kind:'doc', path:'/work/readme.md'}, 20, 30));
   fireEvent.click(requiredElement(document,'.doclink-open'));
   await flush();
   const viewer = requiredElement(document,'.file-sheet.open');
   fireEvent.click(within(viewer).getByRole('button', {name:'文件'}));
   await flush();
   expect(api.fetchDir).toHaveBeenLastCalledWith('/work/member-docs');
 });
 it('restores a stable terminal selection in the shared WindowBar and Terminal without a role guide',async()=>{
  const f=await terminalFixture();expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);expect(terminalProps()).toMatchObject({pane:f.pane.id,readEnabled:true,writeEnabled:true});
  expect(f.view.container.querySelector('.session-name')?.textContent).toBe(f.project.name);expect(projectGuideProbe.render).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(f.view.container.textContent).not.toContain('hm-t-hidden');
 });
 it('keeps the desktop picker on project home and selects members below a separate home row',async()=>{
   localStorage.setItem('tw_keyboard_mode','desktop');
   windowBar.renderNavigation = true;
   const {view, terminalResource} = await terminalFixture();
   const slot = requiredElement(view.container,'#desktop-window-slot');
   const trigger = () => requiredElement(slot,'.window-picker-trigger');
   fireEvent.click(trigger());
   expect(requiredElement(slot,'.dd-menu > :first-child [data-project-home]').textContent).toContain('项目首页');
   expect(slot.querySelector('.dd-menu > hr:nth-child(2)')).toBeTruthy();
   fireEvent.click(requiredElement(slot,'[data-project-home]'));
   await flush();
   expect(trigger().textContent).toContain('项目首页');
   fireEvent.click(trigger());
   expect(requiredElement(slot,'[aria-current=true]').hasAttribute('data-project-home')).toBe(true);
   fireEvent.click(requiredElement(slot,`[data-win="${terminalResource.id}"]`));
   await flush();
   expect(trigger().textContent).toContain('debug');
   expect(slot.querySelector('.dd-menu')).toBeNull();
 });
 it.each(['success','failure'])('publishes project window tabs together after a slower agent list (%s)', async outcome => {
  localStorage.setItem('tw_keyboard_mode','mobile');
   windowBar.renderNavigation = true;
   const roles = deferred<ProjectAgentRole[]>();
   projectRoleApi.listProjectAgents.mockReturnValue(roles.promise);
   const f = await terminalFixture();
   expect(terminalProps().pane).toBe(f.pane.id);
   expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);
   expect(windowBarProps().windows).toEqual([]);
   const bar = requiredElement(f.view.container, '.windowbar');
   expect(bar.querySelector('[aria-busy="true"]')).not.toBeNull();
   expect(projectRoleApi.listProjectAgents).toHaveBeenCalledTimes(1);
   expect(projectTerminalApi.listProjectTerminals).toHaveBeenCalledTimes(1);
   const role = {id:'builder',projectId:f.project.id,name:'Builder',agentId:'codex',version:1} as ProjectAgentRole;
   await act(async () => {
     if (outcome === 'failure') roles.reject(new Error('offline'));
     else roles.resolve([role]);
   });
   await flush();
   const ids = outcome === 'failure' ? [f.terminalResource.id] : [role.id, f.terminalResource.id];
   expect(windowBarProps().windows.map(row => row.id)).toEqual(ids);
   expect(bar.querySelector('[aria-busy="true"]')).toBeNull();
   expect(bar.querySelector('.win-tab.active')?.textContent).toContain('debug');
   const refresh = deferred<ProjectAgentRole[]>();
   fireEvent.click(requiredElement(document, '.hamburger'));
   await flush();
   projectRoleApi.listProjectAgents.mockReturnValue(refresh.promise);
   act(() => roleEntry.drawer!.onClose());
   await flush();
   expect(projectRoleApi.listProjectAgents).toHaveBeenCalledTimes(2);
   expect(windowBarProps().windows.map(row => row.id)).toEqual(ids);
   await act(async () => refresh.resolve([role]));
   expect(windowBarProps().windows.map(row => row.id)).toEqual([role.id, f.terminalResource.id]);
 });
 it('returns to the saved home scroll position and expanded description from the fixed icon-only back button', async () => {
  localStorage.setItem('tw_keyboard_mode','mobile');
   windowBar.renderNavigation = true;
   localStorage.setItem('handmux.project-page-ui.v1', JSON.stringify({
     'terminal-project': {tab: 'retired-view', scrollPositions: {resources: 160, settings: 320}},
   }));
   const {get: readHeight}=Object.getOwnPropertyDescriptor(Element.prototype,'scrollHeight')!;
   const {set: writeTop}=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop')!;
   const getStyle=window.getComputedStyle.bind(window);
   vi.spyOn(Element.prototype,'scrollHeight','get').mockImplementation(function(this: Element){
     return this.matches('.project-description p') ? 240 : readHeight!.call(this);
   });
   vi.spyOn(window,'getComputedStyle').mockImplementation((element,pseudo) => {
     const style=getStyle(element,pseudo);
     if(element.matches('.project-description p')) style.lineHeight='24px';
     return style;
   });
   vi.spyOn(Element.prototype,'scrollTop','set').mockImplementation(function(this: Element,value:number){
     if(this.matches('.project-content-scroll') && !this.querySelector('.project-description button[aria-expanded="true"]')){
       value=Math.min(value,160);
     }
     writeTop!.call(this,value);
   });
   const {view} = await terminalFixture({description:'长项目描述。'.repeat(50)});
   const bar = requiredElement(view.container, '.windowbar');
   const back = within(bar).getByRole('button', {name: '返回项目'});
   expect(back.textContent).toBe('');
   const homeIcon = render(<HomeIcon />);
   expect(back.querySelector('svg')?.isEqualNode(homeIcon.container.firstChild)).toBe(true);
   homeIcon.unmount();
   expect(back.closest('.windowbar-scroll')).toBeNull();

   fireEvent.click(back);
   await flush();
   const home=projectResourcePanel();
   expect(home.scrollTop).toBe(160);
   expect(screen.queryByRole('dialog',{name:'项目设置'})).toBeNull();
   fireEvent.click(within(home).getByRole('button',{name:'展开'}));
   home.scrollTop=245;
   fireEvent.scroll(home);
   fireEvent.click(within(home).getByText('debug',{exact:true}));await flush();
   expect(screen.getByTestId('terminal-pane')).toBeTruthy();
   expect(JSON.parse(localStorage.getItem('handmux.project-page-ui.v1')!)['terminal-project'].scrollPositions.resources).toBe(245);
   fireEvent.click(screen.getByRole('button',{name:'返回项目'}));await flush();
   expect(projectResourcePanel().scrollTop).toBe(245);
   expect(within(projectResourcePanel()).getByRole('button',{name:'收起'}).getAttribute('aria-expanded')).toBe('true');
 });
 it('keeps a provider without Conversation fully usable in the ordinary project terminal', async () => {
  const f = await terminalFixture();
  api.getPanes.mockResolvedValue([{...f.pane, command: 'pi', agent: 'pi'}]);
  api.getAgentDiscovery.mockResolvedValue({descriptors: [{id: 'pi', label: 'Pi', capabilities: {conversation: false}}], runs: [{agentId: 'pi', paneId: f.pane.id, runId: 'terminal-only-run'}], health: []});
  await flush(5_000);
  expect(windowBarProps().chatLensEnabled).toBe(false);
  expect(terminalProps()).toMatchObject({pane: f.pane.id, readEnabled: true, writeEnabled: true});
  expect(projectGuideProbe.render).not.toHaveBeenCalled();
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  expect(conversationApi.discoverAgentConversation).not.toHaveBeenCalled();
 });
 it('restores the native terminal instead of LensBoot when saved chat is explicitly unsupported', async () => {
  const f = await terminalFixture({savedChat: true, conversation: false});
  await flush(5_000);
  expect(terminalProps()).toMatchObject({pane: f.pane.id, readEnabled: true, writeEnabled: true});
  expect(windowBarProps().lens).toBe('terminal');
  expect(windowBarProps().chatLensEnabled).toBe(false);
  expect(localStorage.getItem(`tw_lens_${f.pane.id}`)).toBe('terminal');
  expect(conversationApi.discoverAgentConversation).not.toHaveBeenCalled();
 });
 it.each(['unsupported', 'unknown'] as const)('handles selected chat capability becoming %s without losing the ordinary terminal', async state => {
  const f = await terminalFixture({savedChat: true, conversation: true});
  await flush(5_000);
  expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
  const composer = requiredElement(f.view.container, '.cc-text');
  api.getAgentDiscovery.mockResolvedValue({descriptors: state === 'unsupported' ? [{id: 'pi', label: 'Pi', capabilities: {conversation: false}}] : [],
    runs: [{agentId: 'pi', paneId: f.pane.id, runId: 'terminal-conversation-run', sessionId: 'terminal-conversation-session'}], health: []});
  await flush(5_000);
  if (state === 'unsupported') {
    expect(windowBarProps().lens).toBe('terminal');
    expect(windowBarProps().chatLensEnabled).toBe(false);
    expect(terminalProps()).toMatchObject({pane: f.pane.id, readEnabled: true, writeEnabled: true});
    expect(screen.queryByText('Existing terminal conversation')).toBeNull();
    expect(localStorage.getItem(`tw_lens_${f.pane.id}`)).toBe('terminal');
  } else {
    expect(windowBarProps().lens).toBe('chat');
    expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
    expect(f.view.container.querySelector('.cc-text')).toBe(composer);
    expect(localStorage.getItem(`tw_lens_${f.pane.id}`)).toBe('chat');
  }
 });
 it('keeps a dead real pane read-only without an Agent restart guide and removes only confirmed exits',async()=>{
  const f=await terminalFixture();const surface=screen.getByTestId('terminal-pane');
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot,runtime:{...f.snapshot.runtime,status:'dead'}});await flush(2000);
  expect(screen.getByTestId('terminal-pane')).toBe(surface);expect(terminalProps()).toMatchObject({readEnabled:true,writeEnabled:false});expect(projectGuideProbe.render).not.toHaveBeenCalled();
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot,runtime:{status:'exited',operationId:'terminal-op'}});projectTerminalApi.listProjectTerminals.mockResolvedValue([{...f.snapshot,runtime:{status:'exited',operationId:'terminal-op'}}]);await flush(2000);await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();expectClosedOnProjectPage(f.terminalResource);expect(within(projectResourcePanel()).getByText('尚无终端')).toBeTruthy();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('keeps an unknown terminal visible but blocks remote input without remounting its existing surface',async()=>{
  const f=await terminalFixture();const surface=screen.getByTestId('terminal-pane');
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot,runtime:{status:'unavailable',operationId:'terminal-op',error:'terminal-unknown'}});await flush(2000);
  expect(screen.getByTestId('terminal-pane')).toBe(surface);expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);expect(terminalProps().writeEnabled).toBe(false);
 });
 it('retains the project terminal dock through a runtime API failure and restores input on recovery', async () => {
  const f = await terminalFixture();
  const terminal = screen.getByTestId('terminal-pane');
  const dock = screen.getByTestId('dock-input');
  expect(dock.getAttribute('data-input-allowed')).toBe('true');

  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Bad Gateway', 502));
  await flush(2_000);
  expect(screen.getByTestId('terminal-pane')).toBe(terminal);
  expect(terminalProps().writeEnabled).toBe(false);
  expect(screen.getByTestId('dock-input')).toBe(dock);
  expect(dock.getAttribute('data-input-allowed')).toBe('false');

  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(screen.getByTestId('dock-input')).toBe(dock);
  expect(dock.getAttribute('data-input-allowed')).toBe('true');
  expect(terminalProps().writeEnabled).toBe(true);
 });
 it('keeps definitively rejected prompt after transient project runtime failure', async () => {
  const f = await terminalFixture({savedChat:true, conversation:true});
  await flush(5_000);
  const composer = requiredElement<HTMLTextAreaElement>(f.view.container,'.cc-text');
  const send = deferred<{ status: 'rejected'; nativeMutation: false }>();
  conversationApi.sendAgentConversationMessage.mockReturnValueOnce(send.promise);
  fireEvent.change(composer,{target:{value:'draft before disconnection'}});
  fireEvent.click(requiredElement(f.view.container,'.cc-send'));
  await flush();
  expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(1);
  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Bad Gateway',502));
  await flush(2_000);
  expect(conversation.controller!.descriptor).toBeNull();
  await act(async () => { send.resolve({status:'rejected', nativeMutation:false}); });
  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
  expect(composer.value).toBe('draft before disconnection');
  expect(composer.getAttribute('aria-readonly')).toBe('false');
 });
 it.each(['accepted', 'missing', 'expired'] as const)('checks a lost send receipt once after reconnect when it is %s', async outcome => {
  const f = await terminalFixture({savedChat:true, conversation:true});
  await flush(5_000);
  const composer = requiredElement<HTMLTextAreaElement>(f.view.container, '.cc-text');
  act(() => composer.focus());
  fireEvent.change(composer, {target:{value:'unconfirmed draft'}});
  const failed = deferred<never>();
  conversationApi.sendAgentConversationMessage.mockReturnValueOnce(failed.promise).mockResolvedValueOnce(outcome === 'expired'
   ? {status:'unknown', reason:'retry_window_expired', nativeMutation:'unknown'} : {status:'queued'});
  fireEvent.click(requiredElement(f.view.container, '.cc-send'));
  await flush();
  const original = conversationApi.sendAgentConversationMessage.mock.calls[0]![1];
  expect(localStorage.getItem('tw_agent_conversation_drafts_v1')).toContain(original.clientRequestId);
  const expectSingleOutgoing = () => {
   expect(composer.value).toBe('');
   expect(screen.getAllByText('unconfirmed draft')).toHaveLength(1);
   expect(document.activeElement).toBe(composer);
  };
  expectSingleOutgoing();
  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Bad Gateway', 502));
  await flush(2_000);
  expect(conversation.controller!.descriptor).toBeNull();
  await act(async () => { failed.reject(new ApiError('Network timeout', 502)); });
  expectSingleOutgoing();
  conversationApi.queryAgentConversationSubmission.mockResolvedValue({status:'rejected', reason:'invalid_request'});
  conversationApi.queryAgentConversationSubmission.mockResolvedValueOnce(outcome === 'accepted'
    ? {status:'accepted'} : {status:'rejected', reason:'invalid_request'});
  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(conversationApi.queryAgentConversationSubmission).toHaveBeenCalledTimes(1);
  expect(conversationApi.queryAgentConversationSubmission).toHaveBeenCalledWith(
    expect.objectContaining({sessionId:'terminal-conversation-session'}), {submissionId:original.clientRequestId});
  expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(1);
  expect(requiredElement(f.view.container, '.cc-text')).toBe(composer);
  expect(document.activeElement).toBe(composer);
  if (outcome === 'accepted') {
   expect(composer.value).toBe('');
   return;
  }
  expectSingleOutgoing();
  fireEvent.change(composer, {target:{value:'altered answer'}});
  fireEvent.click(requiredElement(f.view.container, '.cc-send'));
  await flush();
  expect(conversationApi.sendAgentConversationMessage.mock.calls[1]![1]).toEqual({
   ...original, retry: {window:'terminal-retry-window'},
  });
  if (outcome === 'expired') {
   expect(composer.value).toBe('unconfirmed draft');
   expect(composer.getAttribute('aria-readonly')).toBe('false');
   expect(screen.getByText('无法确认消息是否送达，已超过重试期限。请先核对对话。')).toBeTruthy();
   fireEvent.click(requiredElement(f.view.container, '.cc-send'));
   await flush();
   expect(conversationApi.sendAgentConversationMessage).toHaveBeenCalledTimes(2);
   expect(conversationApi.queryAgentConversationSubmission).toHaveBeenCalledTimes(3);
   return;
  }
  expect(composer.value).toBe('');
 });
 it.each(['.input-text', '.cc-text'])('keeps the iPhone PWA %s dock at the visual bottom while WebKit pans', async selector => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }));
  const height = window.innerHeight;
  const vv = Object.assign(new EventTarget(), { width: 390, height, offsetTop: 0 });
  vi.stubGlobal('visualViewport', vv);
  const {view} = await terminalFixture({savedChat: selector === '.cc-text', conversation: true});
  await flush(5_000);
  const app = requiredElement<HTMLElement>(view.container, '.app');
  const editor = requiredElement<HTMLTextAreaElement>(app, selector);
  // DOM rects are layout-relative. A real document scroll already moves them, a visual pan doesn't.
  vi.spyOn(app, 'getBoundingClientRect').mockImplementation(() => {
    const lift = Number(app.style.transform.match(/-([0-9]+)px/)?.[1] ?? 0);
    const dy = parseFloat(app.style.translate.split(' ')[1] ?? '0');
    return new DOMRect(0, dy - lift - window.scrollY, 390, height);
  });
  const check = () => {
    expect(app.style.transform).toBe('translateY(-368px)');
    expect(app.getBoundingClientRect().bottom - vv.offsetTop).toBe(vv.height);
    expect(document.activeElement).toBe(editor);
  };
  act(() => {
    editor.focus();
    vv.height -= 368;
    vv.offsetTop = 368;
    vv.dispatchEvent(new Event('resize'));
  });
  check();
  fireEvent.change(editor, {target: {value: 'a'}});
  vv.offsetTop = 160;
  act(() => vv.dispatchEvent(new Event('scroll')));
  await flush(40);
  check();
  vi.stubGlobal('scrollY', 40);
  act(() => window.dispatchEvent(new Event('scroll')));
  await flush(40);
  check();
  // When present, WebKit's pageTop already includes both pan components.
  Object.assign(vv, { pageTop: 220 });
  act(() => vv.dispatchEvent(new Event('scroll')));
  expect(app.style.translate).toBe('0 220px');
  Object.assign(vv, { pageTop: 200 });
  act(() => vv.dispatchEvent(new Event('scroll')));
  await flush(40);
  check();
  act(() => editor.blur());
  expect(app.style.translate).toBe('');
  act(() => vv.dispatchEvent(new Event('scroll')));
  expect(app.style.translate).toBe('');
  act(() => editor.focus());
  check();
  act(() => { vv.height = height; vv.dispatchEvent(new Event('resize')); });
  expect(app.style.transform).toBe('');
  expect(app.style.translate).toBe('');
  expect(editor.value).toBe('a');

  // A subsequent opening can report the new height before the focus pan is
  // visible to JavaScript. WebKit need not send another scroll event.
  const record = vi.spyOn(diagnostics, 'recordKeyboardLayout').mockImplementation(() => {});
  vi.stubGlobal('scrollY', 0);
  Object.assign(vv, { height: height - 368, pageTop: 0, offsetTop: 0 });
  act(() => vv.dispatchEvent(new Event('resize')));
  await flush(50);
  Object.assign(vv, { pageTop: 310, offsetTop: 310 });
  await flush(450);
  check();
  expect(record).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(editor, 368);

  // Scroll can also be dispatched just before the offset becomes readable.
  act(() => vv.dispatchEvent(new Event('scroll')));
  Object.assign(vv, { pageTop: 110, offsetTop: 110 });
  await flush(40);
  check();
  expect(record).toHaveBeenCalledOnce();

  // A scroll alone can precede the final pan by several frames.
  act(() => vv.dispatchEvent(new Event('scroll')));
  await flush(50);
  Object.assign(vv, { pageTop: 270, offsetTop: 270 });
  await flush(450);
  check();
  expect(record).toHaveBeenCalledTimes(2);
  act(() => vv.dispatchEvent(new Event('resize')));
  await flush(50);
  vv.height = height - 418;
  await flush(450);
  expect(app.style.transform).toBe('translateY(-418px)');
  expect(app.getBoundingClientRect().bottom - vv.offsetTop).toBe(vv.height);
  record.mockClear();
  act(() => vv.dispatchEvent(new Event('scroll')));
  act(() => { vv.height = height; vv.dispatchEvent(new Event('resize')); });
  await flush(500);
  expect(app.style.translate).toBe('');
  expect(app.style.transform).toBe('');
  expect(record).not.toHaveBeenCalled();
 });
 it.each([['iPhone', false], ['Android', true]] as const)('leaves %s standalone=%s keyboard layout unchanged', async (ua, standalone) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }));
  const vv = Object.assign(new EventTarget(), { width: 390, height: window.innerHeight, offsetTop: 0 });
  vi.stubGlobal('visualViewport', vv);
  const {view} = await terminalFixture();
  const app = requiredElement<HTMLElement>(view.container, '.app');
  act(() => {
    requiredElement<HTMLElement>(app, '.input-text').focus();
    vv.height -= 368;
    vv.offsetTop = 160;
    vv.dispatchEvent(new Event('resize'));
  });
  act(() => vv.dispatchEvent(new Event('scroll')));
  expect(app.style.transform).toBe('translateY(-368px)');
  expect(app.style.translate).toBe('');
  vv.height -= 50;
  await flush(500);
  expect(app.style.transform).toBe('translateY(-368px)');
  expect(app.style.translate).toBe('');
 });
 it.each(['overlapping', 'resized'])('keeps the %s keyboard and draft and shows runtime failures only in the conversation', async (mode) => {
  const fullHeight = window.innerHeight;
  const viewport = Object.assign(new EventTarget(), { width: 390, height: fullHeight, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  const resizeKeyboardViewport = (height: number) => {
    viewport.height = height;
    if (mode === 'resized') vi.stubGlobal('innerHeight', height);
    viewport.dispatchEvent(new Event('resize'));
  };
  const keyboardTransform = mode === 'overlapping' ? 'translateY(-300px)' : '';
  const f = await terminalFixture({savedChat:true, conversation:true});
  await flush(5_000);
  const app = requiredElement<HTMLElement>(f.view.container,'.app');
  const composer = requiredElement<HTMLTextAreaElement>(f.view.container,'.cc-text');
  const sendButton = () => requiredElement<HTMLButtonElement>(f.view.container,'.cc-send');
  fireEvent.change(composer,{target:{value:'Keep this draft'}});
  act(() => {
    composer.focus();
    resizeKeyboardViewport(fullHeight - 300);
  });
  const blur = vi.spyOn(composer, 'blur');
  expect(app.style.transform).toBe(keyboardTransform);
  expect(sendButton().disabled).toBe(false);

  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Bad Gateway', 502));
  await flush(2_000);
  expect(windowBarProps().lens).toBe('chat');
  expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
  expect(f.view.container.querySelector('.cc-text')).toBe(composer);
  expect(document.activeElement).toBe(composer);
  expect(composer.value).toBe('Keep this draft');
  expect(sendButton().disabled).toBe(false);
  fireEvent.click(sendButton());
  expect(conversationApi.sendAgentConversationMessage).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(composer);
  expect(composer.value).toBe('Keep this draft');
  expect(f.view.container.querySelector('.cc-notice')?.textContent).toBe('正在重连…');
  expect(f.view.container.querySelector('.workspace-toast')).toBeNull();

  await flush(4_100);
  fireEvent.change(composer,{target:{value:'Keep this draft and keep typing'}});
  expect(document.activeElement).toBe(composer);
  expect(blur).not.toHaveBeenCalled();
  expect(app.style.transform).toBe(keyboardTransform);
  expect(f.view.container.querySelector('.workspace-toast')).toBeNull();

  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(document.activeElement).toBe(composer);
  expect(app.style.transform).toBe(keyboardTransform);
  expect(sendButton().disabled).toBe(false);

  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Bad Gateway', 502));
  await flush(2_000);
  act(() => composer.blur());
  expect(f.view.container.querySelector('.workspace-toast')).toBeNull();
  act(() => resizeKeyboardViewport(fullHeight));
  expect(screen.getByText('正在重连…')).toBeTruthy();
  expect(f.view.container.querySelector('.workspace-toast')).toBeNull();

  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(f.view.container.querySelector('.cc-text')).toBe(composer);
  expect(composer.value).toBe('Keep this draft and keep typing');
  expect(sendButton().disabled).toBe(false);
 });
 it('keeps project list failures out of an already open conversation', async () => {
  const f = await terminalFixture({savedChat:true, conversation:true});
  await flush(5_000);
  const composer = requiredElement<HTMLTextAreaElement>(f.view.container,'.cc-text');
  fireEvent.change(composer,{target:{value:'Keep this draft'}});
  expect(requiredElement<HTMLButtonElement>(f.view.container,'.cc-send').disabled).toBe(false);

  fireEvent.click(requiredElement(f.view.container,'.hamburger'));
  await flush();
  expect(roleEntry.drawer!.open).toBe(true);
  projectRoleApi.listProjectAgents.mockRejectedValue(new ApiError('Bad Gateway', 502));
  projectTerminalApi.listProjectTerminals.mockRejectedValue(new Error('request timeout'));
  act(() => roleEntry.drawer!.onClose());
  await flush();

  expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
  expect(requiredElement<HTMLButtonElement>(f.view.container,'.cc-send').disabled).toBe(false);
  expect(f.view.container.querySelector('.workspace-toast')).toBeNull();
 });
 it('still reports an unconfirmed terminal command while its conversation is connected', async () => {
  const f = await terminalFixture({savedChat:true, conversation:true});
  await flush(5_000);
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot, runtime:{...f.snapshot.runtime, commandUnconfirmed:true}});
  await flush(2_000);
  expect(screen.getByText('Existing terminal conversation')).toBeTruthy();
  expect(within(requiredElement(f.view.container,'.workspace-toast'))
    .getByText('启动命令结果未确认，请在终端检查。')).toBeTruthy();
 });
 it('retains the same model, permission and context controls while the conversation reconnects', async () => {
  const snapshot = {
    models: [
      { id: 'pi/one', label: 'Model One', efforts: [{ id: 'low' }] },
      { id: 'pi/two', label: 'Model Two', efforts: [{ id: 'low' }] },
    ],
    selected: { model: 'pi/one', effort: 'low' },
    canUpdate: true,
  };
  const readModel = vi.mocked(readAgentModelControl);
  const updateModel = vi.mocked(updateAgentModelControl);
  readModel.mockClear().mockResolvedValueOnce(snapshot);
  updateModel.mockClear();
  const actions = {
    context: {activity:'idle', usedTokens:25, totalTokens:100},
    permission: {mode:'default', options:['default', 'auto-review']},
    permissionCanUpdate: true,
    commands: ['compact'],
  };
  controlsApi.readConversationControls.mockResolvedValue(parseConversationControls(actions));
  const f = await terminalFixture({savedChat:true, conversation:true, sessionControl:true, actionControls:true});
  await flush(5_000);
  const trigger = screen.getByRole('button', {name:'设置模型、服务等级和思考强度'});
  const permission = screen.getByRole('button', {name:'权限模式'});
  const context = screen.getByRole('button', {name:'对话状态，上下文占用 25%'});
  expect(trigger.textContent).toContain('Model One');
  const reads = readModel.mock.calls.length;

  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('Gateway Timeout', 504));
  await flush(2_000);
  expect(screen.getByRole('button', {name:'设置模型、服务等级和思考强度'})).toBe(trigger);
  expect(trigger.textContent).toContain('Model One');
  fireEvent.click(trigger);
  const menu = within(screen.getByRole('dialog', {name:'模型设置'}));
  const otherModel = menu.getByRole<HTMLButtonElement>('button', {name:'Model Two'});
  expect(otherModel.disabled).toBe(false);
  fireEvent.click(otherModel);
  expect(menu.getByRole('status').textContent).toContain('模型设置暂时不可用');
  expect(updateModel).not.toHaveBeenCalled();
  expect(readModel).toHaveBeenCalledTimes(reads);
  expect(screen.getByRole('button', {name:'权限模式'})).toBe(permission);
  expect(screen.getByRole('button', {name:'对话状态，上下文占用 25%'})).toBe(context);
  fireEvent.click(requiredElement(document,'.conversation-popover-layer .agent-model-backdrop'));
  fireEvent.click(permission);
  const permissionMenu = within(screen.getByRole('dialog', {name:'权限模式'}));
  const auto = permissionMenu.getByRole<HTMLButtonElement>('radio', {name:/^自动/});
  expect(auto.disabled).toBe(false);
  await act(async () => { fireEvent.click(auto); });
  expect(permissionMenu.getByRole('status').textContent).toContain('设置没有更新成功');
  fireEvent.click(requiredElement(document,'.conversation-popover-layer .cc-context-backdrop'));
  fireEvent.click(context);
  expect(screen.getByRole('dialog', {name:'对话状态'})).toBeTruthy();
  expect(screen.getByRole('button', {name:'压缩上下文'})).toBeTruthy();

  readModel.mockResolvedValueOnce({...snapshot, selected:{model:'pi/two', effort:'low'}});
  controlsApi.readConversationControls.mockResolvedValue(parseConversationControls({
    slotErrors:{permission:'unavailable', context:'unavailable'},
  }));
  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);
  await flush(2_000);
  expect(screen.getByRole('button', {name:'权限模式'})).toBe(permission);
  expect(screen.getByRole('button', {name:'对话状态，上下文占用 25%'})).toBe(context);

  controlsApi.readConversationControls.mockResolvedValue(parseConversationControls({
    ...actions, context:{...actions.context, usedTokens:40}, permission:{...actions.permission, mode:'auto-review'},
  }));
  await flush(5_000);
  expect(screen.getByRole('button', {name:'设置模型、服务等级和思考强度'})).toBe(trigger);
  expect(trigger.textContent).toContain('Model Two');
  expect(screen.getByRole('button', {name:'权限模式'})).toBe(permission);
  expect(permission.textContent).toContain('自动');
  expect(screen.getByRole('button', {name:'对话状态，上下文占用 40%'})).toBe(context);
 });
 it('keeps the old terminal owned until a replacement is prepared and cancels a stale terminal notification',async()=>{
  const f=await terminalFixture();const next={...f.terminalResource,id:'terminal-other',name:'other'};const pending=deferred();
  projectTerminalApi.getProjectTerminal.mockReturnValueOnce(pending.promise);
  act(()=>{(roleEntry.drawer as any).onSelectProjectTerminal(f.project,{terminal:next,runtime:{status:'unavailable',operationId:'other-op'}})});await flush();
  expect(terminalProps().pane).toBe(f.pane.id);expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);
  act(()=>{windowBarProps().onSelectWindow({id:f.terminalResource.id,name:'debug',panes:0})});
  await act(async()=>{pending.resolve({...f.snapshot,terminal:next})});await flush();expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);expect(terminalProps().pane).toBe(f.pane.id);
 });
 it('creates from the existing plus menu using the project directory and shell defaults',async()=>{
  const f=await terminalFixture();act(()=>windowBarProps().onNewWindow());fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button',{name:'添加终端'}));
  expect(screen.getByRole('dialog',{name:'新建终端'})).toBeTruthy();expect(screen.getByRole('dialog',{name:'新建终端'}).textContent).toContain('/work');
  const next={...f.snapshot,terminal:{...f.terminalResource,id:'created-terminal',name:'Terminal'}};projectTerminalApi.createProjectTerminal.mockResolvedValue(next);projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
  fireEvent.click(screen.getByRole('button',{name:'新建'}));await flush();await flush();
  expect(projectTerminalApi.createProjectTerminal).toHaveBeenCalledWith(f.project.id,expect.objectContaining({name:'',cwd:'/work',requestId:expect.any(String)}));expect(windowBarProps().currentWindowId).toBe(next.terminal.id);
 });
 it.each([true,false])('resumes a new role only when the pending selection still matches=%s',async(matches)=>{
  const f=await terminalFixture();
  const role={id:'created-role',projectId:f.project.id,name:'Builder',agentId:'codex',version:1};
  const history={agentId:'codex',sessionId:'native'};
  api.getAgentCatalog.mockResolvedValue([{id:'codex',label:'Codex',capabilities:{cliLaunch:true,sessionHistory:true}}]);
  vi.stubGlobal('fetch',async()=>({status:200,ok:true,json:async()=>({sessions:[
    {sessionId:history.sessionId,title:role.name,cwd:'/work',updatedAt:1000,state:'available'},
  ]})}));
  projectRoleApi.createProjectAgent.mockResolvedValue(role);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'interrupted',canStart:false,canResume:true,
   operationId:'previous',agentId:'codex',roleVersion:1,continuity:'existing',pendingHistory:matches?history:{...history,sessionId:'different'}});
  projectRoleApi.startProjectAgent.mockReturnValue(deferred().promise);
  act(()=>windowBarProps().onNewWindow());
  fireEvent.click(screen.getByRole('button',{name:'新建 Agent'}));await flush();
  const sheet=within(screen.getByRole('dialog',{name:'添加 Agent'}));
  fireEvent.click(sheet.getByRole('button',{name:'Agent 类型'}));
  fireEvent.click(screen.getByRole('option',{name:'Codex'}));
  fireEvent.click(sheet.getByRole('button',{name:/选历史/}));await flush();
  fireEvent.click(sheet.getByRole('button',{name:/Builder/}));
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  fireEvent.click(sheet.getByRole('button',{name:'继续对话'}));await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(role.id);
  expect(projectRoleApi.startProjectAgent).toHaveBeenCalledTimes(matches?1:0);
  if(!matches){
    expect(screen.getByText('将继续创建时选中的对话。')).toBeTruthy();
    expect(screen.getByRole('button',{name:'重试启动'})).toBeTruthy();
    expect(screen.queryByRole('button',{name:'新对话'})).toBeNull();
  }
  if(matches)expect(projectRoleApi.startProjectAgent).toHaveBeenCalledWith(f.project.id,role.id,expect.objectContaining({
    expectedVersion:1,requestId:expect.any(String),mode:'resume',expectedOperationId:'previous',
  }));
 });
 it('opens a newly saved Agent without starting it',async()=>{
  const f=await terminalFixture();
  const role={id:'created-role',projectId:f.project.id,name:'Builder',agentId:'codex',version:1};
  api.getAgentCatalog.mockResolvedValue([{id:'codex',label:'Codex',capabilities:{cliLaunch:true}}]);
  projectRoleApi.createProjectAgent.mockResolvedValue(role);
  projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'stopped',canStart:true,agentId:'codex',roleVersion:1,continuity:'new'});
  act(()=>windowBarProps().onNewWindow());
  fireEvent.click(screen.getByRole('button',{name:'新建 Agent'}));await flush();
  fireEvent.change(requiredElement(document,'#project-agent-name'),{target:{value:role.name}});
  fireEvent.click(screen.getByRole('button',{name:'Agent 类型'}));
  fireEvent.click(screen.getByRole('option',{name:'Codex'}));
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);
  fireEvent.click(within(screen.getByRole('dialog',{name:'添加 Agent'})).getByRole('button',{name:'保存'}));await flush();
  expect(windowBarProps().currentWindowId).toBe(role.id);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('opens a terminal created from another bound project in the drawer',async()=>{
  const f=await terminalFixture(),other={...f.project,id:'other-project',name:'Other project'};
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([f.project.id,other.id]));
  act(()=>{roleEntry.drawer!.onAddProjectItem!(other)});
  fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button',{name:'添加终端'}));
  const created={...f.snapshot,terminal:{...f.terminalResource,id:'created',projectId:other.id}};
  projectTerminalApi.createProjectTerminal.mockResolvedValue(created);
  projectTerminalApi.getProjectTerminal.mockResolvedValue(created);
  projectTerminalApi.listProjectTerminals.mockResolvedValue([created]);
  fireEvent.click(screen.getByRole('button',{name:'新建'}));await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(created.terminal.id);
 });
 it.each(['unbound','late'])('does not let $0 project terminal creation steal the visible selection',async(mode)=>{
  const f=await terminalFixture(),other={...f.project,id:'other-project',name:'Other project'};const created=deferred();
  act(()=>{roleEntry.drawer!.onAddProjectItem!(mode==='unbound'?other:f.project)});fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button',{name:'添加终端'}));projectTerminalApi.createProjectTerminal.mockReturnValue(created.promise);
  fireEvent.click(screen.getByRole('button',{name:'新建'}));await flush();
  if(mode==='late'){act(()=>{windowBarProps().onSelectWindow({id:f.terminalResource.id,name:'debug',panes:0})});await flush();}
  await act(async()=>{created.resolve({...f.snapshot,terminal:{...f.terminalResource,id:'created',projectId:mode==='unbound'?other.id:f.project.id,name:'created'}})});await flush();
  expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);expect(terminalProps().pane).toBe(f.pane.id);
 });
 it('keeps the exact terminal disabled during close and returns to the project empty state after confirmation',async()=>{
  const f=await terminalFixture(),closed=deferred();projectTerminalApi.closeProjectTerminal.mockReturnValue(closed.promise);
  act(()=>windowBarProps().onManageWindow({id:f.terminalResource.id,name:'debug',panes:0}));
  const action=requiredElement(document,'.sheet-action.danger');fireEvent.click(action);await flush();fireEvent.click(screen.getByRole('button',{name:'确认关闭此终端？终端内正在运行的程序将结束。'}));await flush();
  expect(terminalProps().writeEnabled).toBe(false);expect(projectTerminalApi.closeProjectTerminal).toHaveBeenCalledWith(f.project.id,f.terminalResource.id,1);
  await act(async()=>{closed.resolve(undefined)});await flush();expect(screen.queryByTestId('terminal-pane')).toBeNull();expectClosedOnProjectPage(f.terminalResource);expect(within(projectResourcePanel()).getByText('尚无终端')).toBeTruthy();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it('preserves the terminal input surface while switching through a project role and back',async()=>{
  const f=await terminalFixture(),role={id:'role-between',projectId:f.project.id,name:'Builder',agentId:'codex',version:1} as ProjectAgentRole;
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'running',operationId:'role-op',agentId:'codex',roleVersion:1,canStart:false,continuity:'existing',target:f.snapshot.runtime.target});
  localStorage.setItem('tw_lens_'+f.pane.id,'terminal');await act(async()=>{roleEntry.drawer!.onSelectProjectAgent!(f.project,role)});await flush();expect(windowBarProps().currentWindowId).toBe(role.id);
  await act(async()=>{roleEntry.drawer!.onSelectProjectTerminal!(f.project,f.snapshot as any)});await flush();expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);expect(terminalProps().writeEnabled).toBe(true);expect(projectGuideProbe.render).not.toHaveBeenCalled();
 });
 it.each([false,true])('cancels a bound terminal selection through unbind/rebind=%s',async(rebind)=>{
  const f=await terminalFixture(),pending=deferred();projectTerminalApi.getProjectTerminal.mockReturnValueOnce(pending.promise);
  const next={...f.snapshot,terminal:{...f.terminalResource,id:'pending-terminal',name:'pending'}};
  act(()=>{roleEntry.drawer!.onSelectProjectTerminal!(f.project,next as any)});await flush();
  act(()=>{localStorage.setItem('handmux.drawer.bound-projects','[]');roleEntry.drawer!.onUnbindProject!(f.project.id);if(rebind)localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([f.project.id]));});
  await act(async()=>{pending.resolve(next)});await flush();expectUnboundProjectEmpty();
 });
 it('allows real Agent conversation capabilities inside a terminal but revokes them when its carrier is dead',async()=>{
  const f=await terminalFixture();const run={agentId:'pi',paneId:f.pane.id,runId:'pi-run',sessionId:'pi-session'};
  api.getPanes.mockResolvedValue([{...f.pane,agent:'pi',command:'pi'}]);api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:'pi',label:'Pi',capabilities:{conversation:true}}],runs:[run],health:[]});
  conversationApi.discoverAgentConversation.mockResolvedValue({session:{agentId:'pi',sessionId:'pi-session'},run,viewId:'pi',historyVersion:'1',capabilities:{history:true,live:'poll',send:['prompt']}});conversationApi.readAgentConversationPage.mockResolvedValue({status:'ok',page:{sessionId:'pi-session',viewId:'pi',historyVersion:'1',hasMore:false,items:[]}});
  await flush(5000);expect(windowBarProps().chatLensEnabled).toBe(true);act(()=>windowBarProps().onLensChange!('chat'));await flush();expect(conversation.controller?.descriptor?.session.sessionId).toBe('pi-session');
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot,runtime:{...f.snapshot.runtime,status:'dead'}});await flush(2000);
  expect(conversation.controller?.descriptor).toBeNull();expect(projectGuideProbe.render).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it.each(['warm','cold','inbox'])('opens a stable project terminal $0 notification and marks the canonical event read',async(entry)=>{
  const f=await terminalFixture();const next={...f.snapshot,terminal:{...f.terminalResource,id:'notification-terminal',name:'notified'}};projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
  const target={projectId:f.project.id,terminalId:next.terminal.id,terminalNotificationId:'terminal-read'};
  if(entry==='inbox')await act(async()=>{roleEntry.inbox!.onSelectRow({pane:f.pane.id,session:'hm-t-hidden',window:f.win.id,windowName:'hidden-window',view:'needs',msg:'Review',ts:1,agent:'pi',projectTerminal:{...target,projectName:f.project.name,terminalName:'notified'},terminalNotificationId:'terminal-read'})});
  else if(entry==='cold'){cleanup();history.replaceState(null,'',`#/project/${f.project.id}/terminal/${next.terminal.id}?notification=terminal-read`);await renderApp();}
  else{await act(async()=>{navigator.serviceWorker?.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-terminal',...target}}))})}
  await flush();await flush();expect(windowBarProps().currentWindowId).toBe(next.terminal.id);expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledWith(['terminal-read']);expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });

 it('opens the same terminal after an initially unknown create becomes authoritatively owned',async()=>{
  const project={id:'unknown-project',name:'Unknown project',rootPath:'/work',version:1} as Project;
  const resource={id:'unknown-terminal',projectId:project.id,name:'debug',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'};
  const unknown={terminal:resource,runtime:{status:'unavailable',operationId:'unknown-op',error:'terminal-unknown'}};
  projectRoleApi.getProject.mockResolvedValue(project);projectTerminalApi.listProjectTerminals.mockResolvedValue([unknown]);projectTerminalApi.getProjectTerminal.mockResolvedValue(unknown);
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null,terminalId:resource.id}));
  await renderApp();expect(screen.queryByTestId('terminal-pane')).toBeNull();expect(windowBarProps().currentWindowId).toBe(resource.id);
  const session={id:'$701',name:'hm-t-unknown',projectOwned:true},pane={id:'%701',agent:null,active:true,width:80,height:24},win={id:'@701',name:'hidden',panes:1,active:true,paneList:[pane]};
  projectTerminalApi.getProjectTerminal.mockResolvedValue({terminal:resource,runtime:{status:'running',operationId:'unknown-op',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id}}});api.getSessionTopology.mockResolvedValue([{session,windows:[win]}]);api.getPanes.mockResolvedValue([pane]);api.getWindows.mockResolvedValue([win]);
  await flush(2000);expect(terminalProps()).toMatchObject({pane:pane.id,readEnabled:true,writeEnabled:true});expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });

 it.each([
   [502, '暂时无法连接服务，请重试。'],
   [404, '要打开的内容暂时不可用。'],
 ])('localizes a %s failure and retries the explicit terminal target',async(status,message)=>{
  const f=await terminalFixture();const next={...f.snapshot,terminal:{...f.terminalResource,id:'retry-notification',name:'retry-target'}};
  const surface=screen.getByTestId('terminal-pane');
  projectTerminalApi.getProjectTerminal.mockRejectedValueOnce(new ApiError('/api/private -> '+status,status,'<html>internal failure</html>'));
  await act(async()=>{navigator.serviceWorker?.dispatchEvent(new MessageEvent('message',{data:{type:'navigate-project-terminal',projectId:f.project.id,terminalId:next.terminal.id}}))});await flush();
  const toast=requiredElement(f.view.container,'.doc-toast');
  expect(toast.textContent).toContain(message);
  expect(f.view.container.textContent).not.toMatch(/\/api\/private|internal failure/);
  expect(f.view.container.querySelector('.workspace-load-error')).toBeNull();
  expect(screen.getByTestId('terminal-pane')).toBe(surface);
  projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
  fireEvent.click(within(toast).getByRole('button',{name:'重试'}));await flush();await flush();
  expect(windowBarProps().currentWindowId).toBe(next.terminal.id);
 });

 it('bypasses shared project topology on explicit retry and returns to periodic sharing', async () => {
  const f = await terminalFixture();
  api.getPanes.mockRejectedValueOnce(new Error('topology unavailable'));
  await flush(5_000);
  expect(api.getPanes).toHaveBeenLastCalledWith(f.win.id, expect.objectContaining({fresh: false}));
  await flush();
  const notice = requiredElement(f.view.container, '.doc-toast');
  expect(notice.textContent).toContain('无法读取项目窗口');
  fireEvent.click(within(notice).getByRole('button', {name: '重试'}));
  await flush();
  expect(api.getPanes).toHaveBeenLastCalledWith(f.win.id, expect.objectContaining({fresh: true}));
  expect(api.getWindows).toHaveBeenLastCalledWith(f.session.id, {fresh: true});
  await flush(5_000);
  expect(api.getPanes).toHaveBeenLastCalledWith(f.win.id, expect.objectContaining({fresh: false}));
  expect(api.getWindows).toHaveBeenLastCalledWith(f.session.id, {fresh: false});
 });

 it('shows one transient workspace notice while repeated terminal and project list reads fail',async()=>{
  const f=await terminalFixture();const surface=screen.getByTestId('terminal-pane');
  projectTerminalApi.getProjectTerminal.mockRejectedValue(new ApiError('/api/private/runtime -> 502',502,'internal runtime'));
  projectRoleApi.listProjectAgents.mockRejectedValue(new Error('/api/private/agents -> 502'));
  projectTerminalApi.listProjectTerminals.mockRejectedValue(new Error('/api/private/terminals -> 502'));
  act(()=>roleEntry.drawer!.onClose());await flush();
  await flush(2_000);
  expect(f.view.container.querySelectorAll('.doc-toast')).toHaveLength(1);
  expect(f.view.container.querySelector('.workspace-load-error')).toBeNull();
  expect(f.view.container.textContent).not.toContain('/api/private');
  expect(screen.getByTestId('terminal-pane')).toBe(surface);
  await flush(4_100);
  expect(f.view.container.querySelector('.doc-toast')).toBeNull();
  projectTerminalApi.getProjectTerminal.mockResolvedValue(f.snapshot);await flush(2_000);
  projectTerminalApi.getProjectTerminal.mockRejectedValue(new Error('/api/private/runtime -> timeout'));await flush(2_000);
  expect(requiredElement(f.view.container,'.doc-toast').textContent).toContain('暂时无法确认终端状态');
  fireEvent.click(within(requiredElement(f.view.container,'.doc-toast')).getByRole('button',{name:'重试'}));await flush();
  expect(requiredElement(f.view.container,'.doc-toast').textContent).toContain('暂时无法确认终端状态');
 });

 it('keeps one recoverable state when neither project resource list has loaded',async()=>{
  const project={id:'empty-resource-read',name:'Project',rootPath:'/work',version:1};
  localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));
  projectRoleApi.getProject.mockResolvedValue(project);
  projectRoleApi.listProjectAgents.mockRejectedValue(new Error('/api/private/agents -> 502'));
  projectTerminalApi.listProjectTerminals.mockRejectedValue(new Error('/api/private/terminals -> 502'));
  const {container}=await renderApp();
  const panel=within(projectResourcePanel());
  expect(panel.getByText('无法加载项目 Agent 和终端。')).toBeTruthy();
  expect(container.querySelector('.doc-toast, .workspace-load-error')).toBeNull();
  await flush(4_100);
  projectRoleApi.listProjectAgents.mockResolvedValue([]);
  projectTerminalApi.listProjectTerminals.mockResolvedValue([]);
  fireEvent.click(panel.getByRole('button',{name:'重试'}));await flush();
  expect(panel.queryByRole('button',{name:'重试'})).toBeNull();
  expect(panel.getByText('尚无终端')).toBeTruthy();
 });

 it('selects the adjacent mixed Agent item after closing the current terminal without starting it',async()=>{
  const f=await terminalFixture();const role={id:'adjacent-role',projectId:f.project.id,name:'Reviewer',agentId:'pi',version:1} as ProjectAgentRole;
  const session={id:'$802',name:'hm-a-adjacent',projectOwned:true},pane={...f.pane,id:'%802'},win={...f.win,id:'@802',paneList:[pane]};localStorage.setItem('tw_lens_'+pane.id,'terminal');
  projectRoleApi.listProjectAgents.mockResolvedValue([role]);projectRoleApi.getProjectAgentRuntime.mockResolvedValue({status:'running',operationId:'adjacent-op',agentId:'pi',roleVersion:1,canStart:false,continuity:'existing',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id}});
  api.getSessionTopology.mockResolvedValue([{session,windows:[win]}]);api.getPanes.mockResolvedValue([pane]);api.getWindows.mockResolvedValue([win]);projectTerminalApi.closeProjectTerminal.mockResolvedValue(undefined);
  act(()=>roleEntry.drawer!.onManageProjectTerminal!(f.project,f.snapshot as any,[{kind:'terminal',id:f.terminalResource.id,name:'debug',snapshot:f.snapshot as any},{kind:'agent',id:role.id,name:role.name,role}]));
  fireEvent.click(requiredElement(document,'.sheet-action.danger'));fireEvent.click(screen.getByRole('button',{name:'确认关闭此终端？终端内正在运行的程序将结束。'}));await flush();await flush();
  expect(document.querySelector('.action-toast.is-success')?.textContent).toBe('终端已关闭');
  expect(windowBarProps().currentWindowId).toBe(role.id);expect(terminalProps().pane).toBe(pane.id);expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(projectTerminalApi.closeProjectTerminal).toHaveBeenCalledWith(f.project.id,f.terminalResource.id,1);
 });

 it.each(['default', 'LAN HTTP', 'throwing randomUUID'])('creates and opens a terminal from a selected empty project without an Agent role (%s)',async mode=>{
  if (mode === 'LAN HTTP') vi.stubGlobal('crypto', {});
  if (mode === 'throwing randomUUID') vi.stubGlobal('crypto', { randomUUID() { throw new Error('randomUUID unavailable'); } });
  const project={id:'empty-terminal-project',name:'Empty project',rootPath:'/work',version:1} as Project;
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.listProjectAgents.mockResolvedValue([]);projectTerminalApi.listProjectTerminals.mockResolvedValue([]);
  localStorage.setItem('hm_root_view','project');localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:null}));await renderApp();expect(within(projectResourcePanel()).getByText('尚无终端')).toBeTruthy();
  const session={id:'$811',name:'hm-t-empty',projectOwned:true},pane={id:'%811',agent:null,active:true,width:80,height:24},win={id:'@811',name:'private',panes:1,active:true,paneList:[pane]};
  const snapshot={terminal:{id:'empty-terminal',projectId:project.id,name:'Terminal',cwd:'/work',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'empty-op',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id}}};
  api.getSessionTopology.mockResolvedValue([{session,windows:[win]}]);api.getPanes.mockResolvedValue([pane]);api.getWindows.mockResolvedValue([win]);projectTerminalApi.createProjectTerminal.mockResolvedValue(snapshot);projectTerminalApi.getProjectTerminal.mockResolvedValue(snapshot);
  fireEvent.click(within(projectResourcePanel()).getByRole('button',{name:'添加终端'}));fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button',{name:'添加终端'}));expect(screen.getByRole('dialog',{name:'新建终端'}).textContent).toContain('/work');fireEvent.click(screen.getByRole('button',{name:'新建'}));await flush();await flush();expect(projectTerminalApi.createProjectTerminal).toHaveBeenCalledWith(project.id,expect.objectContaining({name:'',cwd:'/work',requestId:expect.stringMatching(/\S/)}));expect(windowBarProps().currentWindowId).toBe(snapshot.terminal.id);expect(terminalProps()).toMatchObject({pane:pane.id,readEnabled:true,writeEnabled:true});expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });

 function openTerminalRename(f: Awaited<ReturnType<typeof terminalFixture>>, snapshot = f.snapshot) {
  act(() => roleEntry.drawer!.onManageProjectTerminal!(f.project, snapshot as any, [{kind: 'terminal', id: snapshot.terminal.id, name: snapshot.terminal.name, snapshot: snapshot as any}]));
  fireEvent.click(screen.getByRole('button', {name: '终端配置'}));
 }
 function confirmTerminalClose() {
  fireEvent.click(requiredElement(document, '.sheet-action.danger'));
  fireEvent.click(screen.getByRole('button', {name: '确认关闭此终端？终端内正在运行的程序将结束。'}));
 }
 it.each(['dead', 'unavailable'])('keeps terminal and conversation writes revoked after %s and a saved running broadcast', async status => {
  const f = await terminalFixture();
  const run = {agentId: 'pi', paneId: f.pane.id, runId: 'pi-run', sessionId: 'pi-session'};
  api.getPanes.mockResolvedValue([{...f.pane, agent: 'pi', command: 'pi'}]);
  api.getAgentDiscovery.mockResolvedValue({descriptors: [{id: 'pi', label: 'Pi', capabilities: {conversation: true}}], runs: [run], health: []});
  conversationApi.discoverAgentConversation.mockResolvedValue({session: {agentId: 'pi', sessionId: 'pi-session'}, run, viewId: 'pi', historyVersion: '1', capabilities: {history: true, live: 'poll', send: ['prompt']}});
  conversationApi.readAgentConversationPage.mockResolvedValue({status: 'ok', page: {sessionId: 'pi-session', viewId: 'pi', historyVersion: '1', hasMore: false, items: []}});
  await flush(5000);
  act(() => windowBarProps().onLensChange!('chat'));
  await flush();
  expect(conversation.controller?.descriptor).not.toBeNull();
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot, runtime: {status, operationId: 'terminal-op', ...(status === 'dead' ? {target: f.snapshot.runtime.target} : {error: 'identity-mismatch'})}});
  await flush(2000);
  act(() => recordProjectTerminal({...f.snapshot, terminal: {...f.terminalResource, version: status === 'dead' ? 1 : 2, name: 'new-name'}} as any));
  await flush();
  expect(conversation.controller?.descriptor).toBeNull();
 });
 it.each(['dead', 'unavailable'])('keeps mounted terminal input revoked after %s and a saved running broadcast', async status => {
  const f = await terminalFixture();
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot, runtime: {
   status, operationId: 'terminal-op', ...(status === 'dead' ? {target: f.snapshot.runtime.target} : {error: 'identity-mismatch'}),
  }});
  await flush(2000);
  act(() => recordProjectTerminal({...f.snapshot, terminal: {...f.terminalResource, version: status === 'dead' ? 1 : 2, name: 'new-name'}} as any));
  await flush();
  expect(screen.queryByTestId('terminal-pane')).not.toBeNull();
  expect(terminalProps().writeEnabled).toBe(false);
 });
 it.each([false, true])('keeps late create in the list without opening after unbind/rebind=%s', async rebind => {
  const f = await terminalFixture(), pending = deferred();
  act(() => windowBarProps().onNewWindow());
  fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button', {name: '添加终端'}));
  projectTerminalApi.createProjectTerminal.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', {name: '新建'}));
  await flush();
  fireEvent.click(requiredElement(document, '.settings-card .settings-close'));
  act(() => {
   localStorage.setItem('handmux.drawer.bound-projects', '[]');
   roleEntry.drawer!.onUnbindProject!(f.project.id);
   if (rebind) localStorage.setItem('handmux.drawer.bound-projects', JSON.stringify([f.project.id]));
  });
  const created = {...f.snapshot, terminal: {...f.terminalResource, id: 'late-created', name: 'created'}};
  projectTerminalApi.getProjectTerminal.mockResolvedValue(created);
  await act(async () => pending.resolve(created));
  await flush();
  expectUnboundProjectEmpty();
  // The shared list contains the successful creation, but only explicit project entry may reveal it.
  projectTerminalApi.listProjectTerminals.mockResolvedValue([f.snapshot,created]);
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([f.project.id]));
  await act(async()=>roleEntry.drawer!.onSelectProject!(f.project));await flush();
  const resources=projectResourcePanel();
  expect(within(resources).getByText(created.terminal.name,{selector:'.project-resource-name'})).toBeTruthy();
  expect(within(resources).getByText(f.terminalResource.name,{selector:'.project-resource-name'})).toBeTruthy();
  expect(roleEntry.drawer!.currentProjectTerminalId).toBeNull();expect(screen.queryByTestId('terminal-pane')).toBeNull();
 });
 it.each(['get', 'prepare'])('settles a successful close even when adjacent terminal %s fails', async failure => {
  const f = await terminalFixture();
  const next = {...f.snapshot, terminal: {...f.terminalResource, id: 'adjacent-terminal', name: 'next'}, runtime: {...f.snapshot.runtime, target: {...f.snapshot.runtime.target, sessionId: '$602', sessionName: 'hm-t-next', windowId: '@602', paneId: '%602'}}};
  projectTerminalApi.closeProjectTerminal.mockResolvedValue(undefined);
  if (failure === 'get') projectTerminalApi.getProjectTerminal.mockRejectedValue(Error('adjacent unavailable'));
  else {
   projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
   api.getSessionTopology.mockRejectedValue(Error('adjacent unavailable'));
   api.getWindows.mockRejectedValue(Error('adjacent unavailable'));
  }
  act(() => roleEntry.drawer!.onManageProjectTerminal!(f.project, f.snapshot as any, [f.snapshot, next].map(snapshot => ({kind: 'terminal', id: snapshot.terminal.id, name: snapshot.terminal.name, snapshot: snapshot as any}))));
  confirmTerminalClose();
  await flush(); await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  expectClosedOnProjectPage(f.terminalResource);
  expect(requiredElement(f.view.container,'.doc-toast').textContent).toContain('暂时无法打开项目');
  expect(f.view.container.querySelector('.session-name')?.textContent).toBe(f.project.name);
 });
 it('clears the closed selection while preserving a newer pending navigation and its retry', async () => {
  const f = await terminalFixture(), closing = deferred(), opening = deferred();
  const next = {...f.snapshot, terminal: {...f.terminalResource, id: 'new-intent', name: 'next'}};
  projectTerminalApi.closeProjectTerminal.mockReturnValue(closing.promise);
  act(() => windowBarProps().onManageWindow({id: f.terminalResource.id, name: 'debug', panes: 0}));
  confirmTerminalClose();
  projectTerminalApi.getProjectTerminal.mockReturnValueOnce(opening.promise);
  act(() => roleEntry.drawer!.onSelectProjectTerminal!(f.project, next as any));
  await flush();
  await act(async () => closing.resolve(undefined));
  await act(async () => opening.reject(Error('new intent unavailable')));
  await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  expectClosedOnProjectPage(f.terminalResource);
  const toast=requiredElement(f.view.container,'.doc-toast');
  expect(toast.textContent).toContain('暂时无法打开项目');
  projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
  fireEvent.click(within(toast).getByRole('button',{name:'重试'}));
  await flush(); await flush();
  expect(windowBarProps().currentWindowId).toBe(next.terminal.id);
 });
 it('rejects re-entry and saved snapshots of an already closed terminal', async () => {
  const f = await terminalFixture(), closing = deferred(), opening = deferred();
  projectTerminalApi.closeProjectTerminal.mockReturnValue(closing.promise);
  act(() => windowBarProps().onManageWindow({id: f.terminalResource.id, name: 'debug', panes: 0}));
  confirmTerminalClose();
  // Explicit re-entry while the held terminal still owns display must not re-authorize it.
  act(() => recordProjectTerminal(f.snapshot as any));
  await act(async () => closing.resolve(undefined));
  await flush();
  act(() => recordProjectTerminal(f.snapshot as any));
  projectTerminalApi.getProjectTerminal.mockReturnValueOnce(opening.promise);
  act(() => roleEntry.drawer!.onSelectProjectTerminal!(f.project, f.snapshot as any));
  await act(async () => opening.resolve(f.snapshot));
  await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  expectClosedOnProjectPage(f.terminalResource);expect(within(projectResourcePanel()).getByText('尚无终端')).toBeTruthy();
 });
 it('discards a terminal GET that was pending when its background close succeeded', async () => {
  const f = await terminalFixture(), closing = deferred(), opening = deferred();
  const next = {...f.snapshot, terminal: {...f.terminalResource, id: 'visible-next', name: 'next'}};
  projectTerminalApi.getProjectTerminal.mockResolvedValue(next);
  projectTerminalApi.listProjectTerminals.mockResolvedValue([f.snapshot, next]);
  await act(async () => roleEntry.drawer!.onSelectProjectTerminal!(f.project, next as any));
  await flush();
  expect(windowBarProps().currentWindowId).toBe(next.terminal.id);
  projectTerminalApi.closeProjectTerminal.mockReturnValue(closing.promise);
  act(() => roleEntry.drawer!.onManageProjectTerminal!(f.project, f.snapshot as any, [f.snapshot, next].map(snapshot => ({kind: 'terminal', id: snapshot.terminal.id, name: snapshot.terminal.name, snapshot: snapshot as any}))));
  confirmTerminalClose();
  projectTerminalApi.getProjectTerminal.mockReturnValueOnce(opening.promise);
  act(() => roleEntry.drawer!.onSelectProjectTerminal!(f.project, f.snapshot as any));
  await flush();
  await act(async () => closing.resolve(undefined));
  await act(async () => opening.resolve(f.snapshot));
  await flush();
  expect(windowBarProps().currentWindowId).toBe(next.terminal.id);
  expect(windowBarProps().windows.some(row => row.id === f.terminalResource.id)).toBe(false);
 });
 it('settles an external exit before attempting an unavailable neighbor', async () => {
  const f = await terminalFixture();
  const next = {...f.snapshot, terminal: {...f.terminalResource, id: 'external-neighbor', name: 'next'}};
  act(() => recordProjectTerminal(next as any));
  projectTerminalApi.getProjectTerminal.mockImplementation(async (_projectId, id) => {
   if (id === f.terminalResource.id) return {...f.snapshot, runtime: {status: 'exited', operationId: 'terminal-op'}};
   throw Error('external neighbor offline');
  });
  await flush(2000); await flush();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  expectClosedOnProjectPage(f.terminalResource);
  expect(requiredElement(f.view.container,'.doc-toast').textContent).toContain('暂时无法打开项目');
 });
 it('keeps a newer rename form and its draft when an older save completes', async () => {
  const f = await terminalFixture(), saving = deferred();
  projectTerminalApi.renameProjectTerminal.mockReturnValueOnce(saving.promise);
  openTerminalRename(f);
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'rename-a'}});
  fireEvent.click(screen.getByRole('button', {name: '保存'}));
  fireEvent.click(requiredElement(document, '.settings-card .settings-close'));
  const other = {...f.snapshot, terminal: {...f.terminalResource, id: 'rename-b', name: 'other'}};
  openTerminalRename(f, other);
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'draft-b'}});
  await act(async () => saving.resolve({...f.terminalResource, name: 'rename-a', version: 2}));
  await flush();
  expect(requiredElement<HTMLInputElement>(document, '.settings-card .bind-input').value).toBe('draft-b');
 });
 it('accepts saved metadata when PATCH succeeds despite a failed follow-up GET', async () => {
  const f = await terminalFixture();
  openTerminalRename(f);
  projectTerminalApi.renameProjectTerminal.mockResolvedValue({...f.terminalResource, name: 'saved', version: 2});
  projectTerminalApi.getProjectTerminal.mockRejectedValue(Error('read offline'));
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'saved'}});
  fireEvent.click(screen.getByRole('button', {name: '保存'}));
  await flush();
  expect(screen.queryByRole('dialog', {name: '终端配置'})).toBeNull();
  expect(windowBarProps().windows.find(row => row.id === f.terminalResource.id)?.name).toBe('saved');
  openTerminalRename(f, {...f.snapshot, terminal: {...f.terminalResource, name: 'saved', version: 2}});
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'saved-again'}});
  projectTerminalApi.renameProjectTerminal.mockResolvedValue({...f.terminalResource, name: 'saved-again', version: 3});
  fireEvent.click(screen.getByRole('button', {name: '保存'}));
  await flush();
  expect(projectTerminalApi.renameProjectTerminal).toHaveBeenLastCalledWith(f.project.id, f.terminalResource.id, 'saved-again', 2, '');
 });
 it('refreshes conflict version without replacing the rename draft, then retries only on explicit save', async () => {
  const f = await terminalFixture();
  openTerminalRename(f);
  projectTerminalApi.renameProjectTerminal.mockRejectedValueOnce(new ApiError('changed elsewhere', 409, null, 'VERSION_CONFLICT'));
  projectTerminalApi.getProjectTerminal.mockResolvedValue({...f.snapshot, terminal: {...f.terminalResource, name: 'remote-name', version: 3}});
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'keep-draft'}});
  fireEvent.click(screen.getByRole('button', {name: '保存'}));
  await flush();
  expect(requiredElement<HTMLInputElement>(document, '.settings-card .bind-input').value).toBe('keep-draft');
  expect(projectTerminalApi.renameProjectTerminal).toHaveBeenCalledTimes(1);
  projectTerminalApi.renameProjectTerminal.mockResolvedValue({...f.terminalResource, name: 'keep-draft', version: 4});
  fireEvent.click(screen.getByRole('button', {name: '保存'}));
  await flush();
  expect(projectTerminalApi.renameProjectTerminal).toHaveBeenLastCalledWith(f.project.id, f.terminalResource.id, 'keep-draft', 3, '');
  expect(screen.queryByRole('dialog', {name: '终端配置'})).toBeNull();
 });
 it.each(['tab', 'drawer'])('closes only the top terminal rename layer on Back from %s', async entry => {
  localStorage.setItem('tw_keyboard_mode','mobile');
  const f = await terminalFixture();
  if (entry === 'drawer') {
   fireEvent.click(requiredElement(document, '.session-name'));
   await flush();
   expect(roleEntry.drawer!.open).toBe(true);
  }
  openTerminalRename(f);
  // Stable Back registrations survive this metadata-only rerender.
  fireEvent.change(requiredElement(document, '.settings-card .bind-input'), {target: {value: 'back-draft'}});
  // Force an App render without adding another layer so the mock records the currently active stack.
  act(() => recordProjectTerminal({...f.snapshot, terminal: {...f.terminalResource, version: 2}} as any));
  act(() => backButtons.entries.at(-1)?.close?.());
  await flush();
  expect(screen.queryByRole('dialog', {name: '终端配置'})).toBeNull();
  expect(roleEntry.drawer!.open).toBe(entry === 'drawer');
  expect(windowBarProps().currentWindowId).toBe(f.terminalResource.id);
 });
 it('reports terminal reorder storage failure without showing a false order', async () => {
  const f = await terminalFixture(), other = {...f.snapshot, terminal: {...f.terminalResource, id: 'other-order', name: 'other'}};
  act(() => roleEntry.drawer!.onManageProjectTerminal!(f.project, f.snapshot as any, [f.snapshot, other].map(snapshot => ({kind: 'terminal', id: snapshot.terminal.id, name: snapshot.terminal.name, snapshot: snapshot as any}))));
  await flush();
  const original = Storage.prototype.setItem;
  const storageFailure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key, value) {
   if (key === 'handmux.project-agent-order.' + f.project.id) throw Error('storage full');
   original.call(this, key, value);
  });
  try {
   fireEvent.click(screen.getByRole('button', {name: '后移'}));
   expect(document.querySelector('.sheet-error')).not.toBeNull();
   expect(localStorage.getItem('handmux.project-agent-order.' + f.project.id)).toBeNull();
  } finally { storageFailure.mockRestore(); }
 });

});


describe('project existing Agent adoption composition',()=>{
 function confirmMove(name:RegExp){
  fireEvent.click(within(screen.getByRole('region',{name:'desktop'})).getByRole('button',{name}));
  const confirm=within(screen.getByRole('alertdialog',{name:'移入项目「Product」？'}));
  fireEvent.click(confirm.getByRole('button',{name:'移入项目'}));
 }
 async function fixture(conversationEnabled=true){
  const project={id:'adoption-project',name:'Product',rootPath:'/repo',description:'',version:1,createdAt:'now',updatedAt:'now',archivedAt:null,repositoryRoot:null,defaultAgent:null,executionMode:'project-root'} satisfies Project;
  const initial={id:'initial-role',projectId:project.id,name:'Builder',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'};
  const adopted={...initial,id:'adopted-role',name:'代码审查'};
  const session={id:'$701',name:'hm-a-adopted',projectOwned:true};
  const pane={id:'%701',active:true,width:80,height:24,command:'agent',agent:'new-provider',cwd:'/original-agent-directory'};
  const win={id:'@701',name:'private',panes:1,active:true,paneList:[pane]};
  const run={agentId:adopted.agentId,paneId:pane.id,runId:'existing-run',sessionId:'existing-native-session'};
  const candidate={paneId:pane.id,runId:run.runId,sourceToken:'source-token',agentId:adopted.agentId,sessionName:'desktop',windowName:adopted.name,windowIndex:2,paneIndex:1};
  localStorage.setItem('hm_project_task_beta','1');localStorage.setItem('hm_root_view','project');
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify([project.id]));
  localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:project.id,roleId:initial.id}));
  projectRoleApi.getProject.mockResolvedValue(project);projectRoleApi.listProjectAgents.mockResolvedValue([initial]);
  projectRoleApi.getProjectAgentRuntime.mockImplementation(async(_projectId,roleId)=>roleId===adopted.id
   ?{status:'running',canStart:false,agentId:adopted.agentId,roleVersion:1,continuity:'existing',operationId:'adopt-op',target:{sessionId:session.id,sessionName:session.name,windowId:win.id,paneId:pane.id},run}
   :{status:'stopped',canStart:false,agentId:initial.agentId,roleVersion:1,continuity:'new'});
  projectRoleApi.listProjectAgentCandidates.mockResolvedValue([candidate]);
  projectRoleApi.adoptProjectAgent.mockImplementation(async()=>{projectRoleApi.listProjectAgents.mockResolvedValue([initial,adopted]);return adopted;});
  projectRoleApi.updateProjectAgent.mockImplementation(async(_projectId,_roleId,input)=>{const saved={...adopted,name:input.name,agentId:input.agentId??adopted.agentId,responsibilities:input.responsibilities,version:2};projectRoleApi.listProjectAgents.mockResolvedValue([initial,saved]);return saved;});
  api.getAgentCatalog.mockResolvedValue([{id:adopted.agentId,label:'New Provider',capabilities:{conversation:conversationEnabled,inbox:true,interaction:false,subscriptionUsage:false}}]);
  api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
  api.getAgentDiscovery.mockResolvedValue({descriptors:[{id:adopted.agentId,label:'New Provider',capabilities:{conversation:conversationEnabled}}],runs:[run],health:[]});
  conversationApi.discoverAgentConversation.mockResolvedValue({session:{agentId:run.agentId,sessionId:run.sessionId},run,viewId:'existing-view',historyVersion:'1',capabilities:{history:true,live:'poll',send:['prompt']}});
  conversationApi.readAgentConversationPage.mockResolvedValue({status:'ok',page:{sessionId:run.sessionId,viewId:'existing-view',historyVersion:'1',hasMore:false,items:[{id:'old-answer',kind:'message',role:'assistant',content:[{type:'text',text:'Original Agent answer'}]}]}});
  Object.defineProperty(navigator,'serviceWorker',{value:new EventTarget(),configurable:true});
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
   if(url==='/api/projects?archived=false')return {ok:true,status:200,json:async()=>[project]};
   throw new Error('Unexpected request: '+url);
  }));
  const view=await renderApp();await flush();
  if(!roleEntry.drawer!.open){fireEvent.click(requiredElement(document,'.hamburger'));await flush();}
  fireEvent.click(screen.getByRole('button',{name:'Product 添加'}));await flush();
  fireEvent.click(screen.getByRole('button',{name:'移入已有 Agent'}));await flush();
  return {view,project,initial,adopted,run,pane,candidate,session,win};
 }
 async function terminalFixture(entry:'project'|'group'='project'){
  const f=await fixture();fireEvent.click(within(screen.getByRole('dialog',{name:'移入已有 Agent'})).getByRole('button',{name:'关闭'}));
  const candidate={paneId:f.pane.id,sourceToken:'terminal-source',sessionName:'desktop',windowName:'开发 服务',windowIndex:3,paneIndex:1,currentCommand:'zsh'};
  const terminal={id:'adopted-terminal',projectId:f.project.id,name:candidate.windowName,description:'',cwd:'/actual/terminal/cwd',version:1,createdAt:'now',updatedAt:'now'};
  const snapshot={terminal,runtime:{status:'running' as const,operationId:'terminal-adopt-op',target:{sessionId:f.session.id,sessionName:f.session.name,windowId:f.win.id,paneId:f.pane.id}}};
  let current=snapshot;
  projectTerminalApi.listProjectTerminalCandidates.mockResolvedValue([candidate]);
  projectTerminalApi.adoptProjectTerminal.mockImplementation(async()=>{projectTerminalApi.listProjectTerminals.mockResolvedValue([current]);return current;});
  projectTerminalApi.getProjectTerminal.mockImplementation(async()=>current);
  projectTerminalApi.renameProjectTerminal.mockImplementation(async(_projectId,_id,name,version,description)=>{
   current={...current,terminal:{...current.terminal,name,description,version:version+1}};projectTerminalApi.listProjectTerminals.mockResolvedValue([current]);return current.terminal;
  });
  api.getPanes.mockResolvedValue([{...f.pane,agent:null,command:'zsh'}]);api.getAgentDiscovery.mockResolvedValue({descriptors:[],runs:[],health:[]});
  if(entry==='group'){
   fireEvent.click(screen.getByRole('button',{name:'Product 打开项目主页'}));await flush();
   fireEvent.click(within(screen.getByRole('region',{name:'项目'})).getByRole('button',{name:'添加终端'}));await flush();
  }else{fireEvent.click(screen.getByRole('button',{name:'Product 添加'}));await flush();}
  fireEvent.click(screen.getByRole('button',{name:'移入已有终端'}));await flush();
  return {...f,terminalCandidate:candidate,snapshot,terminal};
 }
 it.each([true,false])('uses the project plus picker and enters the original Agent with conversation=%s',async enabled=>{
  const f=await fixture(enabled);expect(screen.getByRole('dialog',{name:'移入已有 Agent'})).toBeTruthy();
  confirmMove(/New Provider.*分屏 1/);await flush();await flush();
  expect(projectRoleApi.adoptProjectAgent).toHaveBeenCalledWith(f.project.id,expect.objectContaining({paneId:f.pane.id,runId:f.run.runId,sourceToken:f.candidate.sourceToken,requestId:expect.any(String)}));
  expect(screen.queryByRole('dialog',{name:'移入已有 Agent'})).toBeNull();expect(roleEntry.drawer!.open).toBe(true);
  const editor=screen.getByRole('dialog',{name:'Agent 配置'});expect((within(editor).getByRole('textbox',{name:'名称'}) as HTMLInputElement).value).toBe(f.candidate.windowName);
  expect(roleEntry.drawer!.currentProjectRoleId).toBe(f.initial.id);expect(projectRoleApi.updateProjectAgent).not.toHaveBeenCalled();
  fireEvent.change(within(editor).getByRole('textbox',{name:'名称'}),{target:{value:'评审负责人'}});fireEvent.change(within(editor).getByRole('textbox',{name:'描述'}),{target:{value:'检查改动和测试'}});
  fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();await flush();
  expect(projectRoleApi.updateProjectAgent).toHaveBeenCalledWith(f.project.id,f.adopted.id,expect.objectContaining({name:'评审负责人',responsibilities:'检查改动和测试',expectedVersion:1}));
  expect(roleEntry.drawer!.open).toBe(false);expect(windowBarProps().currentWindowId).toBe(f.adopted.id);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();expect(projectTerminalApi.createProjectTerminal).not.toHaveBeenCalled();
  if(enabled){expect(screen.getByText('Original Agent answer')).toBeTruthy();expect(conversationApi.discoverAgentConversation).toHaveBeenCalledWith(expect.objectContaining(f.run));}
  else {expect(terminalProps()).toMatchObject({pane:f.pane.id,readEnabled:true,writeEnabled:true});expect(windowBarProps().chatLensEnabled).toBe(false);expect(conversationApi.discoverAgentConversation).not.toHaveBeenCalled();}

  api.fetchPaneCwd.mockRejectedValue(Error('original Agent cwd unavailable'));
  api.gitWorktree.mockResolvedValue({path:f.project.rootPath});
  const toolbar = within(requiredElement(document,'.topbar'));
  fireEvent.click(toolbar.getByRole('button',{name:'文件'}));
  await flush();
  expect(api.fetchDir).toHaveBeenLastCalledWith(f.project.rootPath);
  fireEvent.click(screen.getByRole('button',{name:'最小化'}));
  await flush();
  fireEvent.click(toolbar.getByRole('button',{name:'Git'}));
  await flush();
  expect(api.gitWorktree).toHaveBeenLastCalledWith(f.project.rootPath);
  expect(api.gitStatus).toHaveBeenLastCalledWith(f.project.rootPath);
  expect(api.fetchPaneCwd).not.toHaveBeenCalled();
 });
 it('offers class-specific new or existing resources from each project resource plus',async()=>{
  const f=await fixture();fireEvent.click(within(screen.getByRole('dialog',{name:'移入已有 Agent'})).getByRole('button',{name:'关闭'}));
  fireEvent.click(screen.getByRole('button',{name:'Product 打开项目主页'}));await flush();
  const panel=screen.getByRole('region',{name:'项目'});fireEvent.click(within(panel).getByRole('button',{name:'添加 Agent'}));await flush();
  expect(screen.getByRole('button',{name:'新建 Agent'})).toBeTruthy();expect(screen.getByRole('button',{name:'移入已有 Agent'})).toBeTruthy();
  expect(screen.queryByRole('dialog',{name:'添加 Agent'})).toBeNull();
  expect(document.querySelector('.action-sheet')?.textContent).not.toContain('添加终端');
  fireEvent.click(screen.getByRole('button',{name:'移入已有 Agent'}));await flush();expect(projectRoleApi.listProjectAgentCandidates).toHaveBeenCalledTimes(2);
  fireEvent.click(within(screen.getByRole('dialog',{name:'移入已有 Agent'})).getByRole('button',{name:'关闭'}));
  fireEvent.click(within(panel).getByRole('button',{name:'添加终端'}));await flush();
  expect(screen.getByRole('button',{name:'移入已有终端'})).toBeTruthy();expect(screen.queryByRole('button',{name:'移入已有 Agent'})).toBeNull();
  fireEvent.click(within(requiredElement(document,'.action-sheet')).getByRole('button',{name:'添加终端'}));await flush();expect(screen.getByRole('dialog',{name:'新建终端'})).toBeTruthy();
 });
 it.each(['missing', 'blocked getter'])('opens and selects an existing Agent without crypto.randomUUID (%s)',async mode=>{
  vi.stubGlobal('crypto',mode === 'missing' ? {} : { get randomUUID() { throw new Error('randomUUID blocked'); } });
  await fixture();confirmMove(/New Provider.*分屏 1/);await flush();
  expect(projectRoleApi.adoptProjectAgent).toHaveBeenCalledWith('adoption-project',expect.objectContaining({requestId:expect.stringMatching(/^adopt-/)}));
 });
 it('records a late successful adoption after Back without changing the visible role',async()=>{
  const f=await fixture(),pending=deferred<ProjectAgentRole>();projectRoleApi.adoptProjectAgent.mockReturnValueOnce(pending.promise);
  confirmMove(/New Provider.*分屏 1/);await flush();
  act(()=>backButtons.entries.at(-1)?.close());await flush();expect(screen.queryByRole('dialog',{name:'移入已有 Agent'})).toBeNull();
  await act(async()=>pending.resolve(f.adopted));await flush();
  expect(roleEntry.drawer!.open).toBe(true);expect(roleEntry.drawer!.currentProjectRoleId).toBe(f.initial.id);
  expect(within(requiredElement(document,'#session-drawer')).getByText(f.adopted.name)).toBeTruthy();
  expect(projectRoleApi.getProjectAgentRuntime.mock.calls.some(([,roleId])=>roleId===f.adopted.id)).toBe(false);
 });
 it.each(['cancel','back','close'] as const)('keeps the adopted Agent and original name after editor %s',async action=>{
  const f=await fixture();confirmMove(/New Provider.*分屏 1/);await flush();
  const editor=screen.getByRole('dialog',{name:'Agent 配置'});fireEvent.change(within(editor).getByRole('textbox',{name:'名称'}),{target:{value:'未保存名称'}});
  if(action==='back')act(()=>backButtons.entries.at(-1)?.close());else fireEvent.click(within(editor).getByRole('button',{name:action==='cancel'?'取消':'关闭'}));
  await flush();expect(screen.queryByRole('dialog',{name:'Agent 配置'})).toBeNull();expect(roleEntry.drawer!.currentProjectRoleId).toBe(f.initial.id);
  expect(within(requiredElement(document,'#session-drawer')).getByText(f.adopted.name)).toBeTruthy();expect(projectRoleApi.updateProjectAgent).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
 });
 it.each(['project','group'] as const)('adopts a plain terminal from %s, confirms Chinese metadata, then enters the original pane',async entry=>{
  const f=await terminalFixture(entry);confirmMove(/zsh.*开发 服务.*分屏 1/);await flush();
  expect(projectTerminalApi.adoptProjectTerminal).toHaveBeenCalledWith(f.project.id,expect.objectContaining({paneId:f.pane.id,sourceToken:f.terminalCandidate.sourceToken,requestId:expect.any(String)}));
  const editor=screen.getByRole('dialog',{name:'终端配置'});expect((within(editor).getByRole('textbox',{name:'名称'}) as HTMLInputElement).value).toBe(f.terminalCandidate.windowName);expect(within(editor).getByText(f.terminal.cwd)).toBeTruthy();
  expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(f.terminal.id);expect(projectTerminalApi.renameProjectTerminal).not.toHaveBeenCalled();
  fireEvent.change(within(editor).getByRole('textbox',{name:'名称'}),{target:{value:'前端服务'}});fireEvent.change(within(editor).getByRole('textbox',{name:'描述'}),{target:{value:'运行开发服务器'}});
  fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();await flush();
  expect(projectTerminalApi.renameProjectTerminal).toHaveBeenCalledWith(f.project.id,f.terminal.id,'前端服务',1,'运行开发服务器');
  expect(windowBarProps().currentWindowId).toBe(f.terminal.id);expect(terminalProps()).toMatchObject({pane:f.pane.id,readEnabled:true,writeEnabled:true});expect(projectTerminalApi.createProjectTerminal).not.toHaveBeenCalled();expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  act(()=>windowBarProps().onManageWindow({id:f.terminal.id,name:'前端服务',panes:0}));await flush();fireEvent.click(screen.getByRole('button',{name:'终端配置'}));await flush();
  const editAgain=screen.getByRole('dialog',{name:'终端配置'});expect((within(editAgain).getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement).value).toBe('运行开发服务器');
 });
 it.each(['cancel','back','close'] as const)('keeps the adopted plain terminal and original name after editor %s',async action=>{
  const f=await terminalFixture();confirmMove(/zsh.*分屏 1/);await flush();
  const editor=screen.getByRole('dialog',{name:'终端配置'});fireEvent.change(within(editor).getByRole('textbox',{name:'名称'}),{target:{value:'未保存名称'}});
  if(action==='back')act(()=>backButtons.entries.at(-1)?.close());else fireEvent.click(within(editor).getByRole('button',{name:action==='cancel'?'取消':'关闭'}));
  await flush();expect(screen.queryByRole('dialog',{name:'终端配置'})).toBeNull();expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(f.terminal.id);
  expect(within(requiredElement(document,'#session-drawer')).getByText(f.terminal.name)).toBeTruthy();expect(projectTerminalApi.renameProjectTerminal).not.toHaveBeenCalled();expect(projectTerminalApi.closeProjectTerminal).not.toHaveBeenCalled();
 });
 it('keeps both terminal drafts after a conflict and retries with the refreshed version',async()=>{
  const f=await terminalFixture();confirmMove(/zsh.*分屏 1/);await flush();
  const editor=screen.getByRole('dialog',{name:'终端配置'});fireEvent.change(within(editor).getByRole('textbox',{name:'名称'}),{target:{value:'我的终端'}});fireEvent.change(within(editor).getByRole('textbox',{name:'描述'}),{target:{value:'我的描述'}});
  projectTerminalApi.renameProjectTerminal.mockRejectedValueOnce(new ApiError('Changed elsewhere',409,null,'VERSION_CONFLICT'));
  projectTerminalApi.getProjectTerminal.mockResolvedValueOnce({...f.snapshot,terminal:{...f.terminal,name:'其他名称',description:'其他描述',version:3}});
  fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();
  expect((within(editor).getByRole('textbox',{name:'名称'}) as HTMLInputElement).value).toBe('我的终端');expect((within(editor).getByRole('textbox',{name:'描述'}) as HTMLTextAreaElement).value).toBe('我的描述');
  fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();await flush();expect(projectTerminalApi.renameProjectTerminal).toHaveBeenLastCalledWith(f.project.id,f.terminal.id,'我的终端',3,'我的描述');
 });
 it.each(['before','during'] as const)('dismisses an adoption editor whose terminal was closed elsewhere %s saving without navigating',async timing=>{
  const f=await terminalFixture();confirmMove(/zsh.*分屏 1/);await flush();
  const editor=screen.getByRole('dialog',{name:'终端配置'}),pending=deferred<typeof f.terminal>();
  if(timing==='during'){projectTerminalApi.renameProjectTerminal.mockReturnValueOnce(pending.promise);fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();}
  act(()=>removeProjectTerminal(f.project.id,f.terminal.id));await flush();
  if(timing==='before')fireEvent.click(within(editor).getByRole('button',{name:'保存'}));else await act(async()=>pending.resolve({...f.terminal,version:2}));await flush();
  expect(screen.queryByRole('dialog',{name:'终端配置'})).toBeNull();expect(projectTerminalApi.renameProjectTerminal).toHaveBeenCalledTimes(timing==='before'?0:1);expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(f.terminal.id);
 });
 it.each(['close','navigate','unbind','logout'] as const)('does not open a terminal editor from a late adoption after %s',async action=>{
  const f=await terminalFixture(),pending=deferred<typeof f.snapshot>();projectTerminalApi.adoptProjectTerminal.mockReturnValueOnce(pending.promise);
  confirmMove(/zsh.*分屏 1/);await flush();
  if(action==='close')fireEvent.click(within(screen.getByRole('dialog',{name:'移入已有终端'})).getByRole('button',{name:'关闭'}));
  else if(action==='navigate')act(()=>roleEntry.drawer!.onSelectProject!({...f.project,id:'another-project',name:'Another'}));
  else if(action==='unbind')act(()=>roleEntry.drawer!.onUnbindProject!(f.project.id));else await triggerLogout();
  await flush();await act(async()=>pending.resolve(f.snapshot));await flush();expect(screen.queryByRole('dialog',{name:'终端配置'})).toBeNull();expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(f.terminal.id);expect(projectTerminalApi.renameProjectTerminal).not.toHaveBeenCalled();
 });
 it.each(['close','navigate','unbind'] as const)('does not navigate on a late terminal save after %s',async action=>{
  const f=await terminalFixture(),pending=deferred<typeof f.terminal>();confirmMove(/zsh.*分屏 1/);await flush();
  projectTerminalApi.renameProjectTerminal.mockReturnValueOnce(pending.promise);const editor=screen.getByRole('dialog',{name:'终端配置'});fireEvent.click(within(editor).getByRole('button',{name:'保存'}));await flush();
  if(action==='close')fireEvent.click(within(editor).getByRole('button',{name:'关闭'}));else if(action==='navigate')act(()=>roleEntry.drawer!.onSelectProject!({...f.project,id:'another-project',name:'Another'}));else act(()=>roleEntry.drawer!.onUnbindProject!(f.project.id));
  await flush();await act(async()=>pending.resolve({...f.terminal,name:'保存成功',description:'晚到结果',version:2}));await flush();expect(roleEntry.drawer!.currentProjectTerminalId).not.toBe(f.terminal.id);expect(screen.queryByRole('dialog',{name:'终端配置'})).toBeNull();
 });
 it.each(['close','navigate','unbind','removed','logout'] as const)('ignores navigation from a pending adoption after %s',async action=>{
  const f=await fixture(),pending=deferred<ProjectAgentRole>();projectRoleApi.adoptProjectAgent.mockReturnValueOnce(pending.promise);
  const changes=vi.fn();window.addEventListener(PROJECT_AGENT_CHANGE_EVENT,changes);
  confirmMove(/New Provider.*分屏 1/);await flush();
  if(action==='close')fireEvent.click(within(screen.getByRole('dialog',{name:'移入已有 Agent'})).getByRole('button',{name:'关闭'}));
  else if(action==='navigate')act(()=>roleEntry.drawer!.onSelectProject!({...f.project,id:'another-project',name:'Another'}));
  else if(action==='unbind')act(()=>roleEntry.drawer!.onUnbindProject!(f.project.id));
  else if(action==='removed')act(()=>removeProjectAgentRecord(f.project.id,f.adopted.id));
  else await triggerLogout();
  await flush();await act(async()=>pending.resolve(f.adopted));await flush();await flush();
  expect(roleEntry.drawer!.currentProjectRoleId).not.toBe(f.adopted.id);
  expect(projectRoleApi.getProjectAgentRuntime.mock.calls.some(([,roleId])=>roleId===f.adopted.id)).toBe(false);
  expect(projectRoleApi.startProjectAgent).not.toHaveBeenCalled();
  if(['unbind','removed','logout'].includes(action))expect(changes.mock.calls.some(([event])=>(event as CustomEvent).detail.kind==='saved')).toBe(false);
  window.removeEventListener(PROJECT_AGENT_CHANGE_EVENT,changes);
 });
});


describe('project drawer Inbox status composition',()=>{
 it.each(['project','session'] as const)('projects the shared filtered Inbox onto multiple bound projects after booting in %s view',async initialView=>{
  const ids=['inbox-project-a','inbox-project-b'];
  const projects=ids.map(id=>({id,name:'Same project',description:'',rootPath:'/repo',repositoryRoot:null,defaultAgent:null,executionMode:'project-root',version:1,archivedAt:null,createdAt:'now',updatedAt:'now'}));
  const roles=projects.map(project=>({id:'same-role',projectId:project.id,name:'Same member',agentId:'new-provider',responsibilities:'',version:1,createdAt:'now',updatedAt:'now'}));
  const terminals=projects.map(project=>({terminal:{id:'same-terminal',projectId:project.id,name:'Same member',cwd:'/repo',description:'',version:1,createdAt:'now',updatedAt:'now'},runtime:{status:'running',operationId:'op-'+project.id}}));
  const session={id:'$901',name:'ordinary'},pane={id:'%901',active:true,width:80,height:24,agent:null},win={id:'@901',name:'Same member',active:true,panes:1,paneList:[pane]};
  const identity=(index:number)=>({projectId:ids[index],projectName:'Same project'});
  api.getStates.mockResolvedValue({
   '%911':{kind:'error',terminalUnread:true,terminalNotificationId:'project-error',projectAgent:{...identity(0),roleId:'same-role',roleName:'Same member'}},
   '%912':{kind:'done',terminalUnread:true,terminalNotificationId:'project-done',projectTerminal:{...identity(0),terminalId:'same-terminal',terminalName:'Same member'}},
   '%921':{kind:'permission',projectAgent:{...identity(1),roleId:'same-role',roleName:'Same member'}},
   '%922':{kind:'working',projectTerminal:{...identity(1),terminalId:'same-terminal',terminalName:'Same member'}},
   '%999':{kind:'error',terminalUnread:true,session:'Same project',windowName:'Same member'},
  });
  localStorage.setItem('hm_project_task_beta','1');localStorage.setItem('hm_root_view',initialView);localStorage.setItem('tw_bound',JSON.stringify([session.name]));
  localStorage.setItem('handmux.drawer.bound-projects',JSON.stringify(ids));localStorage.setItem('handmux.project-agent-selection',JSON.stringify({projectId:ids[0],roleId:null}));
  projectRoleApi.getProject.mockImplementation(async id=>projects.find(project=>project.id===id));
  projectRoleApi.listProjectAgents.mockImplementation(async id=>roles.filter(role=>role.projectId===id));
  projectTerminalApi.listProjectTerminals.mockImplementation(async id=>terminals.filter(row=>row.terminal.projectId===id));
  api.getSessions.mockResolvedValue([session]);api.getWindows.mockResolvedValue([win]);api.getPanes.mockResolvedValue([pane]);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{if(url==='/api/projects?archived=false')return {ok:true,status:200,json:async()=>projects};throw new Error('Unexpected request: '+url);}));
  await renderApp();await flush();expect(api.getStates).toHaveBeenCalledWith([session.name],ids);
  if(!roleEntry.drawer!.open){fireEvent.click(requiredElement(document,'.hamburger'));await flush();}
  const first=requiredElement(document,'[data-project-id="inbox-project-a"]'),second=requiredElement(document,'[data-project-id="inbox-project-b"]');
  expect(first.querySelector('.session-section-icon .session-inbox-dot.error')).toBeTruthy();expect(second.querySelector('.session-section-icon .session-inbox-dot.needs')).toBeTruthy();
  expect(first.querySelector('[data-project-agent-id="same-role"] .session-window-inbox-dot.error')).toBeTruthy();expect(first.querySelector('[data-project-terminal-id="same-terminal"] .session-window-inbox-dot.done')).toBeTruthy();
  expect(second.querySelector('[data-project-agent-id="same-role"] .session-window-inbox-dot.needs')).toBeTruthy();expect(second.querySelector('[data-project-terminal-id="same-terminal"] .session-window-inbox-dot.working')).toBeTruthy();
  const reads=api.getStates.mock.calls.length;fireEvent.click(first.querySelector('.session-section-title')!);await flush();expect(first.querySelector('.session-section-icon .session-inbox-dot.error')).toBeTruthy();expect(api.getStates).toHaveBeenCalledTimes(reads);
  act(()=>roleEntry.inbox!.onMarkAllRead());await flush();
  expect(api.markAgentTerminalNotificationsRead).toHaveBeenCalledWith(expect.arrayContaining(['project-error','project-done']));
  expect(first.querySelector('.session-inbox-dot')).toBeNull();expect(first.querySelector('.session-window-inbox-dot')).toBeNull();expect(second.querySelector('.session-inbox-dot.needs')).toBeTruthy();expect(second.querySelector('.session-window-inbox-dot.working')).toBeTruthy();
 });
});

it('reorders adjacent visible Drawer sessions while keeping hidden Rex bindings in their slots', async () => {
  const main = { id: '$30', name: 'main' };
  const server = { id: '$31', name: 'server' };
  const hiddenFirst = 'rex:session:11c2d5c6-7c5d-4855-bd06-066c61f1bfe0';
  const hiddenMiddle = 'rex:session:21c2d5c6-7c5d-4855-bd06-066c61f1bfe0';
  const hiddenLast = 'rex:session:31c2d5c6-7c5d-4855-bd06-066c61f1bfe0';
  localStorage.setItem('tw_bound', JSON.stringify([hiddenFirst, main.name, hiddenMiddle, server.name, hiddenLast]));
  localStorage.setItem('hm_root_view', 'session');
  window.history.replaceState({}, '', '#main');
  api.getSessions.mockResolvedValue([main, server]);
  api.getSessionTopology.mockResolvedValue([{ session: main, windows: [] }, { session: server, windows: [] }]);
  await renderApp();
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();

  const drawer = requiredElement(document, '#session-drawer');
  const visibleNames = () => Array.from(drawer.querySelectorAll<HTMLElement>('.session-section'), (row) => row.dataset.sessionName);
  expect(visibleNames()).toEqual([main.name, server.name]);
  fireEvent.click(within(drawer).getByRole('button', { name: 'main 更多操作' }));
  expect(screen.getByRole('button', { name: '前移' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '后移' }));
  await flush();

  expect(getBoundSessions()).toEqual([hiddenFirst, server.name, hiddenMiddle, main.name, hiddenLast]);
  expect(visibleNames()).toEqual([server.name, main.name]);
  expect(screen.getByRole('button', { name: '后移' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '前移' }));
  await flush();
  expect(getBoundSessions()).toEqual([hiddenFirst, main.name, hiddenMiddle, server.name, hiddenLast]);
});

it('opens same-named tmux and Rex bindings in the shared terminal with their own transport capabilities', async () => {
  const tmuxSession = { id: '$17', name: 'shared' };
  const binding = 'rex:session:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const rexSession = { id: 'rex:s:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f', name: binding, backend: 'rex',
    displayName: 'shared', capabilities: { snapshot: true, live: false, input: true, cwd: true, manage: false } };
  const tmuxPane = { id: '%17', agent: null };
  const rexPane = { id: 'rex:p:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe:975efde3-0fa4-45df-bea1-364dc6d4b0e0', agent: null };
  const tmuxWindow = { id: '@17', name: 'tmux window', panes: 1, paneList: [tmuxPane] };
  const rexWindow = { id: 'rex:w:fixture:9f3e281d-81b1-4dbd-bc89-dba19bbdf43f:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe', name: 'Rex window', panes: 1, paneList: [rexPane] };
  localStorage.setItem('tw_bound', JSON.stringify([tmuxSession.name]));
  localStorage.setItem('hm_root_view', 'session');
  window.history.replaceState({}, '', '#shared');
  api.getSessions.mockResolvedValue([tmuxSession, rexSession]);
  api.getSessionTopology.mockResolvedValue([{ session: tmuxSession, windows: [tmuxWindow] }, { session: rexSession, windows: [rexWindow] }]);
  api.getPanes.mockImplementation(async (id: string) => id === rexWindow.id ? [rexPane] : [tmuxPane]);
  await renderApp();
  expect(terminalProps()).toMatchObject({ pane: tmuxPane.id, stream: true, writeEnabled: true });
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  fireEvent.click(requiredElement(document, '.drawer-add-session'));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'shared Rex' }));
  await flush();
  expect(terminalProps()).toMatchObject({ pane: rexPane.id, stream: false, writeEnabled: true });
  expect(windowBarProps()).toMatchObject({ currentWindowId: rexWindow.id, managementEnabled: false });
  expect(decodeURIComponent(location.hash)).toContain(binding);
  expect(getBoundSessions()).toEqual([tmuxSession.name, binding]);
  const title = within(requiredElement(document, '.topbar-title')).getByRole('button', { name: 'shared · Rex' });
  expect(within(title).getByText('Rex').previousElementSibling?.textContent).toBe('shared');
  const previousInput = terminalProps().onInputData;
  act(() => previousInput?.(rexPane.id, 'a'));
  await flush();
  expect(api.sendInput).toHaveBeenCalledWith(rexPane.id, '61');
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  const drawer = within(requiredElement(document, '#session-drawer'));
  const rexHeading = drawer.getByRole('button', { name: 'shared · Rex' });
  expect(within(rexHeading).getByText('Rex').previousElementSibling?.textContent).toBe('shared');
  expect(within(drawer.getByRole('button', { name: 'shared' })).queryByText('Rex')).toBeNull();
  fireEvent.click(drawer.getByRole('button',{name:'tmux window'}));
  await flush();
  expect(terminalProps()).toMatchObject({ pane: tmuxPane.id, stream: true, writeEnabled: true });
  expect(location.hash).toBe('#shared');
  act(() => previousInput?.(rexPane.id, 'b'));
  await flush();
  expect(api.sendInput).toHaveBeenCalledTimes(1);
});

it.each([true, false])('creates a Rex session in the original binding sheet and opens its returned binding (startupUnconfirmed %s)', async startupUnconfirmed => {
  const tmuxSession = { id: '$17', name: 'shared' };
  const sessionRef = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const binding = `rex:session:${sessionRef}`;
  const rexSession = {
    id: `rex:s:fixture:${sessionRef}`, name: binding, backend: 'rex', displayName: 'shared',
    capabilities: { snapshot: true, live: true, input: true, cwd: true, manage: false },
  };
  const rexPane = { id: `rex:p:fixture:${sessionRef}:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe:975efde3-0fa4-45df-bea1-364dc6d4b0e0`, agent: null };
  const rexWindow = {
    id: `rex:w:fixture:${sessionRef}:ab39f690-43db-4cbe-a0a4-f8a7472b6fbe`,
    name: 'Rex window', panes: 1, paneList: [rexPane],
  };
  const tmuxPane = { id: '%17', agent: null };
  const tmuxWindow = { id: '@17', name: 'tmux window', panes: 1, paneList: [tmuxPane] };
  localStorage.setItem('tw_bound', JSON.stringify([tmuxSession.name]));
  localStorage.setItem('hm_root_view', 'session');
  window.history.replaceState({}, '', '#shared');
  api.getSessions.mockResolvedValue([tmuxSession]);
  api.getSessionTopology.mockResolvedValue([{ session: tmuxSession, windows: [tmuxWindow] }]);
  api.getPanes.mockImplementation(async (id: string) => id === rexWindow.id ? [rexPane] : [tmuxPane]);
  const createRequests: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/config') return Response.json({ sessionCreateBackends: ['tmux', 'rex'] });
    if (url === '/api/sessions' && init?.method === 'POST') {
      createRequests.push(JSON.parse(String(init.body)));
      api.getSessions.mockResolvedValue([tmuxSession, rexSession]);
      api.getSessionTopology.mockResolvedValue([
        { session: tmuxSession, windows: [tmuxWindow] }, { session: rexSession, windows: [rexWindow] },
      ]);
      return Response.json({ ...rexSession, name: 'shared', binding, startupUnconfirmed }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${url}`);
  }));

  await renderApp();
  expect(terminalProps()).toMatchObject({ pane: tmuxPane.id });
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  fireEvent.click(requiredElement(document, '.drawer-add-session'));
  await flush();
  const binder = within(screen.getByRole('dialog', { name: '添加终端会话' }));
  fireEvent.click(binder.getByRole('button', { name: '新建终端' }));
  fireEvent.click(binder.getByRole('button', { name: 'Rex' }));
  fireEvent.change(binder.getByLabelText('终端名称'), { target: { value: 'shared' } });
  fireEvent.click(binder.getByRole('button', { name: '新建并打开' }));

  await flush();
  expect(createRequests).toEqual([{ name: 'shared', backend: 'rex' }]);
  if (startupUnconfirmed) expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('启动命令');
  else expect(document.querySelector('.action-toast.is-warning')).toBeNull();
  expect(terminalProps().pane).toBe(rexPane.id);
  expect(terminalProps().writeEnabled).toBe(true);
  expect(getBoundSessions()).toEqual(['shared', binding]);
  expect(decodeURIComponent(location.hash)).toContain(binding);
  expect(screen.queryByRole('dialog', { name: '添加终端会话' })).toBeNull();
});

it('refreshes Rex availability when reopening the existing binding sheet', async () => {
  let reachable = false;
  const getConfig = vi.fn(async () => Response.json({ sessionCreateBackends: reachable ? ['tmux', 'rex'] : ['tmux'] }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/config') return getConfig();
    throw new Error(`Unexpected request: ${url}`);
  }));

  await renderApp();
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  const openNewSessionForm = async () => {
    fireEvent.click(requiredElement(document, '.drawer-add-session'));
    await flush();
    const binder = within(screen.getByRole('dialog', { name: '添加终端会话' }));
    fireEvent.click(binder.getByRole('button', { name: '新建终端' }));
    return binder;
  };

  const first = await openNewSessionForm();
  expect(first.queryByRole('button', { name: 'Rex' })).toBeNull();
  fireEvent.click(first.getByRole('button', { name: '关闭' }));
  reachable = true;
  const second = await openNewSessionForm();
  expect(second.getByRole('button', { name: 'Rex' })).toBeTruthy();
  expect(second.getByRole('button', { name: 'Tmux' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(second.getByRole('button', { name: '关闭' }));
  reachable = false;
  const third = await openNewSessionForm();
  expect(third.queryByRole('button', { name: 'Rex' })).toBeNull();
  expect(getConfig).toHaveBeenCalledTimes(4);
});

function rexManagementWorkspace() {
  const sid = '9f3e281d-81b1-4dbd-bc89-dba19bbdf43f';
  const binding = `rex:session:${sid}`;
  const address = `fixture:${sid}`;
  const wid = 'ab39f690-43db-4cbe-a0a4-f8a7472b6fbe';
  const second = 'ab39f690-43db-4cbe-a0a4-f8a7472b6fba';
  const session = { id: `rex:s:${address}`, name: binding, backend: 'rex' as const, displayName: 'shared',
    capabilities: { snapshot: true, live: true, input: true, cwd: true, manage: true } };
  const shell = { id: `rex:p:${address}:${wid}:975efde3-0fa4-45df-bea1-364dc6d4b0e0`, name: 'Shell',
    renderable: true, active: true, agent: null };
  const placeholder = { id: `rex:p:${address}:${wid}:975efde3-0fa4-45df-bea1-364dc6d4b0e1`, name: 'Files',
    paneType: 'com.superlogical.fs', renderable: false, agent: null };
  const otherPane = { ...placeholder, id: `rex:p:${address}:${second}:975efde3-0fa4-45df-bea1-364dc6d4b0e2`, name: 'Help', active: true };
  const mixed = { id: `rex:w:${address}:${wid}`, name: 'Mixed', active: true, panes: 2, paneList: [shell, placeholder] };
  const only = { id: `rex:w:${address}:${second}`, name: 'Help only', panes: 1, paneList: [otherPane] };
  const roster = [{ id: '$17', name: 'shared' }, session];
  const windows = [mixed, only];
  localStorage.setItem('tw_bound', JSON.stringify(roster.map(row => row.name)));
  localStorage.setItem('hm_root_view', 'session');
  window.history.replaceState({}, '', `#${encodeURIComponent(binding)}`);
  api.getSessions.mockResolvedValue(roster);
  api.getSessionTopology.mockResolvedValue([{ session, windows }]);
  api.getWindows.mockResolvedValue(windows);
  api.getPanes.mockImplementation(async id => windows.find(row => row.id === id)?.paneList ?? []);
  return { session, shell, placeholder, otherPane, mixed, only, roster };
}

it('includes the existing Rex binding in the shared inbox and keeps its stable pane target', async () => {
  const { session, shell, mixed } = rexManagementWorkspace();
  api.getStates.mockResolvedValue({
    [shell.id]: {
      session: session.name, sessionLabel: session.displayName, window: mixed.id, windowName: mixed.name,
      agent: 'codex', kind: 'permission', msg: 'Need approval', ts: 10,
    },
  });
  await renderApp();
  await flush(5_000);

  expect(api.getStates).toHaveBeenCalledWith(['shared', session.name], []);
  expect(roleEntry.inbox?.rows).toEqual([expect.objectContaining({
    agent: 'codex', pane: shell.id, session: session.name, sessionLabel: session.displayName,
    window: mixed.id, view: 'needs',
  })]);
});

it('opens Conversation from the existing terminal lens switch for a discovered Rex run', async () => {
    localStorage.setItem('tw_keyboard_mode','mobile');
  const { session, shell, placeholder, mixed, only } = rexManagementWorkspace();
  const { agent: _agent, ...renderablePane } = shell;
  const windows = [{ ...mixed, paneList: [renderablePane, placeholder] }, only];
  api.getSessionTopology.mockResolvedValue([{ session, windows }]);
  api.getWindows.mockResolvedValue(windows);
  api.getPanes.mockResolvedValue([renderablePane, placeholder]);
  windowBar.renderNavigation = true;
  await renderApp();
  expect(screen.queryByRole('button', { name: '切换到对话视图' })).toBeNull();

  const run = { agentId: 'codex', paneId: shell.id, runId: 'rex-run', sessionId: 'rex-codex-session' };
  api.getStates.mockResolvedValue({ [shell.id]: { agent: 'codex', session: session.name, window: mixed.id } });
  api.getAgentDiscovery.mockResolvedValue({
    descriptors: [{ id: 'codex', label: 'Codex', capabilities: { conversation: true } }], runs: [run], health: [],
  });
  conversationApi.discoverAgentConversation.mockResolvedValue({
    session: { agentId: run.agentId, sessionId: run.sessionId }, run, viewId: 'rex-conversation', historyVersion: '1',
    capabilities: { history: true, live: 'poll', send: ['prompt'] },
  });
  conversationApi.readAgentConversationPage.mockResolvedValue({
    status: 'ok', page: { sessionId: run.sessionId, viewId: 'rex-conversation', historyVersion: '1',
      hasMore: false, items: [{ id: 'rex-reply', kind: 'message', role: 'assistant',
        content: [{ type: 'text', text: 'Reply in the Rex conversation' }] }] },
  });
  await flush(5_000);
  fireEvent.click(screen.getByRole('button', { name: '切换到对话视图' }));
  await flush();
  expect(screen.getByText('Reply in the Rex conversation')).toBeTruthy();
  expect(conversationApi.discoverAgentConversation.mock.calls[0]?.[0]).toEqual(run);

  fireEvent.click(screen.getByRole('button', { name: '切换到终端视图' }));
  await flush();
  expect(terminalProps().pane).toBe(shell.id);
  act(() => windowBarProps().onSelectPane(placeholder.id));
  await flush();
  expect(screen.getByRole('status', { name: '暂不可显示' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '切换到对话视图' })).toBeNull();
});

it('selects an unsupported Rex pane in the current window and suppresses terminal and cwd requests', async () => {
    localStorage.setItem('tw_keyboard_mode','mobile');
  const { shell, placeholder, only, otherPane } = rexManagementWorkspace();
  await renderApp();
  const previousInput = terminalProps().onInputData;
  expect(terminalProps()).toMatchObject({ pane: shell.id, readEnabled: true });
  act(() => windowBarProps().onSelectPane(placeholder.id));
  await flush();
  const state = within(screen.getByRole('status', { name: '暂不可显示' }));
  expect(state.getByText(placeholder.name)).toBeTruthy();
  expect(state.getByText('文件系统')).toBeTruthy();
  expect(screen.queryByTestId('terminal-pane')).toBeNull();
  act(() => previousInput?.(placeholder.id, 'a'));
  await flush();
  expect(api.sendInput).not.toHaveBeenCalled();
  await act(async () => { await windowBarProps().onSelectWindow(only); });
  expect(within(screen.getByRole('status', { name: '暂不可显示' })).getByText(otherPane.name)).toBeTruthy();
  act(() => windowBarProps().onNewWindow());
  await flush();
  expect(screen.getByRole('dialog', { name: '新建窗口' })).toBeTruthy();
  expect(api.fetchPaneCwd).not.toHaveBeenCalledWith(otherPane.id);
});

it('prefills the Rex display name and preserves its binding, history, and deep link on rename', async () => {
  const { session, roster, mixed, only } = rexManagementWorkspace();
  localStorage.setItem('tw_recent', JSON.stringify({ [session.name]: ['pwd'], shared: ['ls'] }));
  api.renameSession.mockImplementation(async (_id, displayName) => {
    const updated = { ...session, displayName };
    api.getSessions.mockResolvedValue([roster[0], updated]);
    api.getSessionTopology.mockResolvedValue([{ session: updated, windows: [mixed, only] }]);
  });
  await renderApp();
  await act(async () => { await roleEntry.drawer!.onRenameSession!(session); });
  const input = requiredElement<HTMLInputElement>(document, '.settings-card .bind-input');
  expect(input.value).toBe('shared');
  fireEvent.change(input, { target: { value: 'renamed' } });
  fireEvent.click(requiredElement(document, '.settings-card .bind-confirm'));
  await flush();
  expect(api.renameSession).toHaveBeenCalledWith(session.id, 'renamed');
  expect(getBoundSessions()).toEqual(['shared', session.name]);
  expect(decodeURIComponent(location.hash)).toContain(session.name);
  expect(JSON.parse(localStorage.getItem('tw_recent')!)).toEqual({ [session.name]: ['pwd'], shared: ['ls'] });
  expect(within(requiredElement(document, '.topbar-title')).getByRole('button', { name: 'renamed · Rex' })).toBeTruthy();
});

it('updates the open mobile drawer when the selected Rex session gains a second window', async () => {
  localStorage.setItem('tw_keyboard_mode','mobile');
  const { session, mixed, only } = rexManagementWorkspace();
  api.getSessionTopology.mockResolvedValue([{ session, windows: [mixed] }]);
  api.getWindows.mockResolvedValue([mixed]);
  await renderApp();
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  const section = requiredElement(document, `#session-drawer section[data-session-name="${session.name}"]`);
  const header = requiredElement(section, '.session-section-header');
  expect(header.textContent).toContain('shared');
  expect(section.querySelector('.session-window-label')?.textContent).toBe('Mixed');
  expect(section.querySelector('.session-window-pane-trigger')).toBeTruthy();

  api.getSessionTopology.mockResolvedValue([{ session, windows: [mixed, only] }]);
  await flush(5_100);
  expect(windowBarProps().windows).toHaveLength(2);
  expect(section.querySelectorAll('.session-window-row')).toHaveLength(2);
  expect(section.querySelector('.session-section-header')).toBe(header);
});

it('shows Rex automatic names in the drawer and management sheet without pre-filling the rename form', async () => {
  const { session, mixed, only, shell } = rexManagementWorkspace();
  const generated = { ...mixed, name: 'Window 472b6fbe', autoName: 'node' };
  const deliberate = { ...only, name: 'Window notes' };
  api.getSessionTopology.mockResolvedValue([{ session, windows: [generated, deliberate] }]);
  api.getWindows.mockResolvedValue([generated, deliberate]);
  await renderApp();
  expect(terminalProps().pane).toBe(shell.id);
  expect(windowBarProps().windows[0]).toMatchObject({ id: generated.id, name: generated.name, autoName: 'node' });
  fireEvent.click(requiredElement(document, '.hamburger'));
  await flush();
  const row = requiredElement(document, `#session-drawer [data-window-id="${generated.id}"]`);
  expect(within(row).getByText('node')).toBeTruthy();
  expect(within(row).getByRole('button', { name: 'node 更多操作' })).toBeTruthy();
  expect(screen.getByText('Window notes')).toBeTruthy();

  await act(async () => { await windowBarProps().onManageWindow(generated); });
  const menu = within(screen.getByRole('dialog', { name: '窗口管理，node' }));
  fireEvent.click(menu.getByRole('button', { name: '重命名' }));
  const editor = within(screen.getByRole('dialog', { name: '重命名窗口' }));
  expect(editor.getByRole('textbox')).toHaveProperty('value', '');
  fireEvent.change(editor.getByRole('textbox'), { target: { value: 'dev' } });
  fireEvent.click(editor.getByRole('button', { name: '保存' }));
  await flush();
  expect(api.renameWindow).toHaveBeenCalledWith(generated.id, 'dev');
});

it.each(['mutation','readback','stale'])('distinguishes a failed window delete from a failed refresh (%s)', async failure => {
  const { only } = rexManagementWorkspace();
  await renderApp();
  await act(async () => { await windowBarProps().onManageWindow(only); });
  if (failure === 'mutation') api.deleteWindow.mockRejectedValueOnce(Error('offline'));
  else if (failure === 'readback') api.deleteWindow.mockImplementationOnce(async () => { api.getWindows.mockRejectedValueOnce(Error('offline')); });
  else api.deleteWindow.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除?再点一次' }));
  await flush();
  expect(api.deleteWindow).toHaveBeenCalledOnce();
  expect(requiredElement(document,'.action-toast').textContent).toContain(failure === 'mutation' ? '删除失败' : '操作已完成');
});

it('refreshes Rex window scope after a conflict and requires a fresh whole-session confirmation', async () => {
  const { session, mixed, only } = rexManagementWorkspace();
  api.deleteWindow.mockImplementationOnce(async () => {
    api.getWindows.mockResolvedValue([only]);
    api.getSessionTopology.mockResolvedValue([{ session, windows: [only] }]);
    throw new ApiError('layout changed', 409, null, 'REX_TOPOLOGY_CHANGED');
  }).mockResolvedValue(undefined);
  await renderApp();
  await act(async () => { await windowBarProps().onManageWindow(only); });
  fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除?再点一次' }));
  await flush();
  expect(api.deleteWindow.mock.calls).toEqual([[only.id, 'window']]);
  expect(document.querySelector('.action-toast.is-success')).toBeNull();
  expect(api.getWindows).toHaveBeenCalledWith(session.id, {fresh: true});
  fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
  expect(api.deleteWindow).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '删除最后一个窗口会关闭终端会话，结束所有分屏中的程序。再点一次删除' }));
  await flush();
  expect(api.deleteWindow).toHaveBeenLastCalledWith(only.id, 'session');
  expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('最后一个窗口已删除，终端会话已关闭');
  expect(getBoundSessions()).toEqual(['shared']);
  expect(screen.queryByRole('button', { name: mixed.name })).toBeNull();
});

it('retains known terminal marks for other Rex windows when the current window closes', async () => {
  const { session, mixed, only, otherPane } = rexManagementWorkspace();
  const backgroundPane = { id: otherPane.id, name: 'Shell', renderable: true };
  const background = { ...only, name: 'Background', activePaneId: backgroundPane.id, paneList: [backgroundPane] };
  const survivorId = mixed.id.slice(0, -1) + 'c';
  const survivor = { ...mixed, id: survivorId, name: 'Survivor', active: false,
    paneList: mixed.paneList.map(pane => ({ ...pane, id: pane.id.replace(mixed.id.slice(-36), survivorId.slice(-36)) })) };
  const { paneList: _mixedPanes, ...mixedSummary } = mixed;
  const { paneList: _survivorPanes, ...survivorSummary } = survivor;
  const { paneList: _backgroundPanes, ...backgroundSummary } = background;
  api.getSessionTopology.mockResolvedValue([{ session, windows: [mixed, survivor, background] }]);
  api.getWindows.mockResolvedValue([mixedSummary, survivorSummary, backgroundSummary]);
  api.getPanes.mockImplementation(async id => [mixed, survivor, background].find(row => row.id === id)?.paneList ?? []);
  api.deleteWindow.mockImplementationOnce(async () => {
    api.getWindows.mockResolvedValue([{ ...survivorSummary, active: true }, backgroundSummary]);
  });
  await renderApp();
  expect(windowBarProps().windowAgents?.[background.id]).toBeNull();

  await act(async () => { await windowBarProps().onManageWindow(mixed); });
  expect(windowBarProps().windowAgents?.[background.id]).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '删除窗口' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除?再点一次' }));
  await flush();

  expect(windowBarProps().currentWindowId).toBe(survivor.id);
  expect(requiredElement(document, '.action-toast.is-success').textContent).toBe('窗口已删除');
  expect(windowBarProps().windowAgents?.[background.id]).toBeNull();
});

it('ignores a late create failure while a reopened window form is submitting', async () => {
  rexManagementWorkspace();
  const first = deferred<{ id: string }>();
  const second = deferred<{ id: string }>();
  api.fetchPaneCwd.mockResolvedValue({ cwd: '/shell' });
  api.createWindow.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await renderApp();
  const form = () => within(screen.getByRole('dialog', { name: '新建窗口' }));
  await act(async () => windowBarProps().onNewWindow());
  fireEvent.click(form().getByRole('button', { name: '新建' }));
  await flush();
  fireEvent.click(form().getByRole('button', { name: '关闭' }));
  await act(async () => windowBarProps().onNewWindow());
  fireEvent.change(form().getByRole('textbox', { name: /窗口名称/ }), { target: { value: 'new-draft' } });
  fireEvent.click(form().getByRole('button', { name: '新建' }));
  await flush();
  expect(api.createWindow).toHaveBeenCalledTimes(2);
  await act(async () => first.reject(Error('stale failure')));
  expect(document.querySelector('.bind-error')).toBeNull();
  expect(form().getByRole('textbox', { name: /窗口名称/ })).toHaveProperty('value', 'new-draft');
  expect(requiredElement(document, '.bind-confirm')).toHaveProperty('disabled', true);
  await act(async () => second.reject(Error('current failure')));
  expect(form().getByText('current failure')).toBeTruthy();
  expect(requiredElement(document, '.bind-confirm')).toHaveProperty('disabled', false);
});

it.each([true, false])('keeps a newer Rex window form open when an older create finishes (startupUnconfirmed %s)', async startupUnconfirmed => {
  const { mixed, only } = rexManagementWorkspace();
  const creating = deferred<{ id: string; startupUnconfirmed: boolean }>();
  api.fetchPaneCwd.mockResolvedValue({ cwd: '/shell' });
  api.createWindow.mockReturnValueOnce(creating.promise);
  await renderApp();
  await act(async () => windowBarProps().onNewWindow());
  fireEvent.click(within(screen.getByRole('dialog', { name: '新建窗口' })).getByRole('button', { name: '新建' }));
  await flush();
  fireEvent.click(within(screen.getByRole('dialog', { name: '新建窗口' })).getByRole('button', { name: '关闭' }));
  await act(async () => { await windowBarProps().onSelectWindow(only); });
  await act(async () => windowBarProps().onNewWindow());
  const draft = within(screen.getByRole('dialog', { name: '新建窗口' })).getByRole('textbox', { name: /窗口名称/ });
  fireEvent.change(draft, { target: { value: 'new-draft' } });
  await act(async () => creating.resolve({ id: mixed.id, startupUnconfirmed }));
  await flush();
  expect(within(screen.getByRole('dialog', { name: '新建窗口' })).getByRole('textbox', { name: /窗口名称/ })).toHaveProperty('value', 'new-draft');
  expect(windowBarProps().currentWindowId).toBe(only.id);
  if (startupUnconfirmed) expect(requiredElement(document,'.action-toast.is-warning').textContent).toContain('启动命令');
  else expect(document.querySelector('.action-toast.is-warning')).toBeNull();
});

it('opens the selectable Rex window while retaining an empty window in navigation', async () => {
  const { session, mixed, shell, only } = rexManagementWorkspace();
  const empty = { ...only, panes: 0, active: true, paneList: [] };
  const visible = { ...mixed, active: false };
  api.getSessionTopology.mockResolvedValue([{ session, windows: [empty, visible] }]);
  api.getWindows.mockResolvedValue([empty, visible]);
  api.getPanes.mockResolvedValueOnce([]);
  await renderApp();
  expect(terminalProps().pane).toBe(shell.id);
  expect(windowBarProps().windows.map(row => row.id)).toEqual([empty.id, mixed.id]);
});

it.each([{ label: 'Mixed', oldKey: 'Mixed' }, { label: '', oldKey: '终端' }])(
  'preserves legacy ideas for duplicate Rex window names under $oldKey', async ({ label, oldKey }) => {
  const { session, mixed, only } = rexManagementWorkspace();
  const first = { ...mixed, name: label };
  const sameName = { ...only, name: label };
  const firstKey = `rex:window:${mixed.id.split(':').at(-1)}`;
  const secondKey = `rex:window:${only.id.split(':').at(-1)}`;
  const legacy = [{ id: 'legacy', text: 'Legacy idea' }];
  const existing = [{ id: 'existing', text: 'Existing idea' }];
  setIdeas(session.name, oldKey, legacy);
  setIdeas(session.name, secondKey, existing);
  api.getSessionTopology.mockResolvedValue([{ session, windows: [first, sameName] }]);
  api.getWindows.mockResolvedValue([first, sameName]);
  await renderApp();
  expect(getIdeas(session.name, firstKey)).toEqual(legacy);
  expect(getIdeas(session.name, secondKey)).toEqual(existing);
});

it('migrates an unnamed background Rex window’s legacy ideas when it is renamed', async () => {
  const { session, mixed, only } = rexManagementWorkspace();
  const unnamed = { ...only, name: '' };
  const windowKey = `rex:window:${unnamed.id.split(':').at(-1)}`;
  const legacy = [{ id: 'legacy', text: 'Legacy idea' }];
  setIdeas(session.name, '终端', legacy);
  api.getSessionTopology.mockResolvedValue([{ session, windows: [mixed, unnamed] }]);
  api.getWindows.mockResolvedValue([mixed, unnamed]);
  api.renameWindow.mockImplementation(async (_id, name) => {
    api.getWindows.mockResolvedValue([mixed, { ...unnamed, name }]);
  });

  await renderApp();
  await act(async () => { await windowBarProps().onManageWindow(unnamed); });
  fireEvent.click(within(screen.getByRole('dialog', { name: '窗口管理，终端' })).getByRole('button', { name: '重命名' }));
  const editor = within(screen.getByRole('dialog', { name: '重命名窗口' }));
  fireEvent.change(editor.getByRole('textbox'), { target: { value: 'dev' } });
  fireEvent.click(editor.getByRole('button', { name: '保存' }));
  await flush();
  expect(getIdeas(session.name, windowKey)).toEqual(legacy);
});

it('keeps the other Rex window selected after a pending pane close and reconciles its source window', async () => {
  const { mixed, only, shell, placeholder, otherPane } = rexManagementWorkspace();
  const closing = deferred<void>();
  api.closePane.mockReturnValue(closing.promise);
  await renderApp();
  await act(async () => { await windowBarProps().onManagePane(shell.id); });
  fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
  fireEvent.click(screen.getByRole('button', { name: '确认关闭此分屏？再点一次' }));
  await act(async () => { await windowBarProps().onSelectWindow(only); });
  api.getPanes.mockImplementation(async id => id === mixed.id ? [placeholder] : [otherPane]);
  localStorage.setItem(`tw_chat_agent_${shell.id}`, 'codex');
  await act(async () => closing.resolve());
  await flush();
  expect(localStorage.getItem(`tw_chat_agent_${shell.id}`)).toBeNull();
  expect(windowBarProps()).toMatchObject({ currentWindowId: only.id, currentPaneId: otherPane.id });
  expect(windowBarProps().windows.find(row => row.id === mixed.id)).toMatchObject({ panes: 1, paneList: [placeholder] });
});

it('requires independent confirmation after the Rex pane menu changes target', async () => {
  const { mixed, shell, placeholder } = rexManagementWorkspace();
  api.closePane.mockImplementation(async () => {
    api.getPanes.mockResolvedValueOnce([shell]);
  });
  await renderApp();
  await act(async () => { await windowBarProps().onManagePane(shell.id); });
  fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
  await act(async () => { await windowBarProps().onManagePane(placeholder.id); });
  fireEvent.click(screen.getByRole('button', { name: '关闭此分屏' }));
  expect(api.closePane).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认关闭此分屏？再点一次' }));
  await flush();
  expect(api.closePane.mock.calls).toEqual([[placeholder.id]]);
  expect(windowBarProps()).toMatchObject({ currentWindowId: mixed.id, currentPaneId: shell.id });
});
