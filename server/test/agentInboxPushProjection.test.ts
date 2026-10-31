import {createProjectTaskRuntime} from '../src/projectTask/runtime.js';
import {createProjectAgentLaunchService} from '../src/projectTask/agentLaunch.js';
import {tmpHome} from './tmphome.js';
import { describe, expect, it, vi } from 'vitest';
import { InboxPushProjection } from '../src/agent-runtime/inboxPushProjection.js';
import type { InboxUserNotificationEvent } from '../src/agent-runtime/inboxTypes.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';

async function setup(projectLocation?:ConstructorParameters<typeof InboxPushProjection>[0]['projectLocation']) {
  const runs = new AgentRunRuntime({ newRunId: () => 'run-1' });
  const lease = await runs.controller('pi', async () => true).attach({
    paneId: '%1', attachmentId: 'pi-extension', sessionId: 'session-1', process: { pid: 101 },
  });
  let listener: ((event: InboxUserNotificationEvent) => void | Promise<void>) | undefined;
  const unsubscribe = vi.fn();
  const inbox = {
    subscribeNotifications: vi.fn((next: typeof listener) => { listener = next; return unsubscribe; }),
  };
  const panes = { list: vi.fn(async () => [{
    paneId: '%1', sessionName: 'main', windowId: '@1', windowName: 'Agent', currentCommand: 'pi',
  }]) };
  const push = { sendToProject:vi.fn(async()=>({})), sendToSession: vi.fn(async () => ({})) };
  const projection = new InboxPushProjection({ inbox, runs, panes, push,...(projectLocation?{projectLocation}:{}) });
  projection.start();
  return { runs, lease, listener: () => listener!, unsubscribe, panes, push, projection };
}

describe('InboxPushProjection', () => {
  it('projects a canonical current-run notification to the tmux session device scope', async () => {
    const h = await setup();
    await h.listener()({
      run: h.lease.ref, state: 'waiting', eventId: 'approval-1', message: 'Allow command?',
      correlationId: 'tool-1', acceptedAt: 1_000,
    });
    expect(h.push.sendToSession).toHaveBeenCalledWith('main', {
      title: '需要你 · main', body: 'Allow command?', tag: 'pane-%1',
      data: {
        session: 'main', window: '@1', pane: '%1', agentId: 'pi', runId: 'run-1',
        sessionId: 'session-1',
      },
    }, { topic: 'pane-%1', ttl: 14_400, urgency: 'high' });
  });

  it('does not route a revoked or replaced run through the pane current location', async () => {
    const h = await setup();
    const old = h.lease.ref;
    await h.runs.revokePane('%1', 'session_replaced');
    await h.listener()({
      run: old, state: 'done', eventId: 'done-1', acceptedAt: 2_000,
      terminalNotificationId: 'notification-1',
    });
    expect(h.push.sendToSession).not.toHaveBeenCalled();
  });

  it('uses the state label instead of a provider reason when the notification has no message', async () => {
    const h = await setup();
    await h.listener()({
      run: h.lease.ref, state: 'error', eventId: 'error-1', reason: 'agent_end_idle',
      acceptedAt: 2_000, terminalNotificationId: 'notification-1',
    });

    expect(h.push.sendToSession).toHaveBeenCalledWith('main', expect.objectContaining({
      title: '出错 · main', body: '出错',
    }), expect.any(Object));
    expect(JSON.stringify(h.push.sendToSession.mock.calls)).not.toContain('agent_end_idle');
  });

  it('rechecks the exact lease after the asynchronous pane lookup and unsubscribes cleanly', async () => {
    const h = await setup();
    h.panes.list.mockImplementationOnce(async () => {
      await h.runs.revokePane('%1', 'process_exit');
      return [{
        paneId: '%1', sessionName: 'main', windowId: '@1', windowName: 'Agent', currentCommand: 'pi',
      }];
    });
    await h.listener()({
      run: h.lease.ref, state: 'error', eventId: 'error-1', reason: 'Provider failed', acceptedAt: 3_000,
      terminalNotificationId: 'notification-1',
    });
    expect(h.push.sendToSession).not.toHaveBeenCalled();
    h.projection.close();
    expect(h.unsubscribe).toHaveBeenCalledOnce();
  });
});

it('uses only stable project role identity for project push display and navigation',async()=>{
 const identity={projectId:'project-1',roleId:'role-1',projectName:'Product',roleName:'Builder'};
 const h=await setup(async()=>identity);
 await h.listener()({run:h.lease.ref,state:'done',eventId:'done',acceptedAt:1000,terminalNotificationId:'read-id'});
 expect(h.push.sendToSession).not.toHaveBeenCalled();
 expect(h.push.sendToProject).toHaveBeenCalledWith('project-1',expect.objectContaining({title:'已完成 · Product · Builder',data:{projectAgent:identity,pane:'%1',agentId:'pi',runId:'run-1',sessionId:'session-1',terminalNotificationId:'read-id'}}),expect.any(Object));
 expect(JSON.stringify(h.push.sendToProject.mock.calls)).not.toContain('"session":');
});
it('does not deliver a known but unverified role or a run revoked during role lookup',async()=>{
 const h=await setup(async()=>null);await h.listener()({run:h.lease.ref,state:'done',eventId:'done',acceptedAt:1});
 expect(h.push.sendToSession).not.toHaveBeenCalled();expect(h.push.sendToProject).not.toHaveBeenCalled();
 const j=await setup(async()=>{await j.runs.revokePane('%1','process_exit');return {projectId:'p',roleId:'r',projectName:'P',roleName:'R'}});
 await j.listener()({run:j.lease.ref,state:'done',eventId:'done',acceptedAt:1});expect(j.push.sendToProject).not.toHaveBeenCalled();
});

it('keeps ordinary terminal push delivery when an old role pane ID is reused in a different session',async()=>{
 const home=tmpHome('hm-role-push-reuse-');const runtime=await createProjectTaskRuntime({home});
 try {
  const project=await runtime.requireStore().createProject({name:'Project',rootPath:home});
  const role=await runtime.requireStore().createProjectAgent(project.id,{name:'Builder',agentId:'pi'});
  let observed:any={kind:'missing'};
  const launch=createProjectAgentLaunchService({runtime,lock:{withLock:async(_owner,fn)=>fn()},launchFor:()=>({apiVersion:1,prepare:async()=>({executable:'/fixed',args:[]})}),currentRun:()=>null,
   carrier:{destroy:async()=>({kind:'unknown' as const}),read:async()=>observed,create:async intent=>observed={kind:'owned' as const,target:{epoch:'old',sessionId:'$1',sessionName:intent.sessionName,windowId:'@1',paneId:'%1'}}}});
  const old=await launch.start(project.id,role.id,{expectedVersion:1,requestId:'first'});observed={kind:'mismatch'};
  const h=await setup(pane=>launch.notificationLocation(pane.paneId,pane.sessionName));
  const event={run:h.lease.ref,state:'done' as const,eventId:'done',acceptedAt:1};
  await h.listener()(event);
  expect(h.push.sendToSession).toHaveBeenCalledWith('main',expect.objectContaining({title:'已完成 · main'}),expect.any(Object));
  expect(h.push.sendToProject).not.toHaveBeenCalled();
  h.push.sendToSession.mockClear();
  h.panes.list.mockResolvedValue([{paneId:'%1',sessionName:old.target!.sessionName,windowId:'@1',windowName:'Agent',currentCommand:'pi'}]);
  await h.listener()(event);
  expect(h.push.sendToSession).not.toHaveBeenCalled();expect(h.push.sendToProject).not.toHaveBeenCalled();
 }finally{await runtime.close()}
});
it('routes a terminal-owned Agent through stable project terminal identity without carrier or role leakage',async()=>{
 const identity={projectId:'project-1',terminalId:'terminal-1',projectName:'Product',terminalName:'debug'};
 const h=await setup(async()=>identity);
 await h.listener()({run:h.lease.ref,state:'done',eventId:'done',acceptedAt:1000,terminalNotificationId:'read-id'});
 expect(h.push.sendToSession).not.toHaveBeenCalled();expect(h.push.sendToProject).toHaveBeenCalledWith('project-1',expect.objectContaining({title:'已完成 · Product · debug',data:{projectTerminal:identity,pane:'%1',agentId:'pi',runId:'run-1',sessionId:'session-1',terminalNotificationId:'read-id'}}),expect.any(Object));
 expect(JSON.stringify(h.push.sendToProject.mock.calls)).not.toMatch(/roleId|roleName|hm-t-/);
});
