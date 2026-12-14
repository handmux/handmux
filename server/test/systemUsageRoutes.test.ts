import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { systemRoutes } from '../src/routes/system.js';
import { DEFAULT_SHORTCUTS } from '../src/shortcutConfig.js';

function app(deprecatedSubscriptionUsage: { snapshot(): Promise<unknown> } | null) {
  const value = express();
  value.use(systemRoutes({
    commands: {} as never,
    claudeEvents: { getStates: async () => [] },
    agentRuntime: deprecatedSubscriptionUsage ? {
      deprecatedSubscriptionUsage, activeRuns: () => [], inbox: { read: () => ({ revision: 0 }) },
    } as never : null,
    asrEnv: {}, shortcuts: DEFAULT_SHORTCUTS,
    home: '/tmp/handmux-system-usage-test', stateFile: '/tmp/state',
  }));
  return value;
}

describe('legacy /api/usage compatibility route', () => {
  it('returns unsupported without the Runtime capability', async () => {
    await request(app(null)).get('/usage').expect(503, {
      error: 'subscription usage unsupported', code: 'unsupported',
    });
  });

  it('projects one Runtime snapshot call and never performs a second provider read', async () => {
    const snapshot = vi.fn(async () => ({
      claude: { updatedAt: 2_000, rateLimits: { fiveHour: { usedPercent: 20 } } }, codex: null,
    }));
    const response = await request(app({ snapshot })).get('/usage').expect(200);
    expect(response.body).toMatchObject({
      claude: { updatedAt: 2_000, rateLimits: { fiveHour: { usedPercent: 20 } } },
      codex: null,
    });
    expect(snapshot).toHaveBeenCalledOnce();
  });
});
it('includes terminal-owned Agent states only through the subscribed stable project mapping',async()=>{
 const projectTerminal={projectId:'p',terminalId:'t',projectName:'Product',terminalName:'debug'};
 const pane={id:'%1',session:'hm-t-hidden',window:'@1',windowName:'private',cmd:'pi',tty:'/dev/test'};
 const getStates=vi.fn(async(allowed:string[]|null)=>allowed?.includes(pane.session)?{'%1':{session:pane.session,window:pane.window,windowName:pane.windowName,kind:'working',agent:'pi'}}:{});
 const value=express();value.use(systemRoutes({commands:{} as never,claudeEvents:{getStates},projectTerminals:{roster:async (ids:readonly string[])=>ids.includes('p')?[{paneId:'%1',sessionName:pane.session,projectTerminal}]:[]} as never,asrEnv:{},shortcuts:DEFAULT_SHORTCUTS,home:'/tmp/project-terminal-system',stateFile:'/tmp/state'}));
 await request(value).get('/states?sessions=&projects=').expect(200,{});
 const response=await request(value).get('/states?sessions=&projects=p').expect(200);expect(response.body['%1']).toMatchObject({projectTerminal,agent:'pi'});expect(response.body['%1'].projectAgent).toBeUndefined();
});

it('does not annotate a reused pane ID with the previous session’s project', async () => {
  const value = express();
  const state = { session: 'new', window: '@1', kind: 'working', agent: 'pi' };
  const old = { paneId: '%1', sessionName: 'previous' };
  value.use(systemRoutes({
    commands: {} as never,
    claudeEvents: { getStates: async () => ({ '%1': state }) },
    projectAgentLaunch: { roster: async () => [{ ...old, projectAgent: { roleId: 'a' } }] } as never,
    projectTerminals: { roster: async () => [{ ...old, projectTerminal: { terminalId: 't' } }] } as never,
    asrEnv: {}, shortcuts: DEFAULT_SHORTCUTS, home: '/tmp/project-terminal-system', stateFile: '/tmp/state',
  }));
  await request(value).get('/states?sessions=new&projects=p').expect(200, { '%1': state });
});
