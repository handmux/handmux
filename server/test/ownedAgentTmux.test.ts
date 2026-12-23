import {tmpHome} from './tmphome.js';
import {expect,it,vi} from 'vitest';
import {createOwnedAgentTmux} from '../src/agent-runtime/ownedTmux.js';
import {AgentLaunchNotCreatedError} from '../src/agent-runtime/cliLaunch.js';
import type {ProjectAgentLaunchIntent} from '../src/projectTask/agentLaunchStore.js';
const intent:ProjectAgentLaunchIntent={roleId:'role',operationId:'operation',ownerToken:'secret',requestId:'request',agentId:'any',roleVersion:1,cwd:'/tmp',instructions:'untrusted "\n\u0000',sessionName:'carrier',phase:'dispatched'};
function fake(){let token='secret',epoch='12:100',pid='20';const run=vi.fn(async(args:string[])=>{
 if(args[0]==='display-message')return epoch;
 if(args[0]==='list-sessions')return '\\$1|carrier\n';
 if(args[0]==='show-environment'){const key=args[3]!;return `${key}=${key.endsWith('OWNER')?token:key.endsWith('ROLE')?'role':'operation'}\n`}
 if(args[0]==='list-panes')return `12|100|\\$1|carrier|@1|\\%1|0|${pid}|1|1|0|${token}|role|operation\n`.replace('12|100',epoch.replace(':','|'));return '';
});return {run,setToken:(v:string)=>token=v,setEpoch:(v:string)=>epoch=v,setPid:(v:string)=>pid=v,carrier:createOwnedAgentTmux(run)}}
it('atomically tags creation and uses direct structured argv without send-keys or shell text',async()=>{
 const f=fake();const args=['/fixed/runner.js','encoded-payload'];const observed=await f.carrier.create(intent,{executable:'/node',args});
 expect(observed.kind).toBe('owned');expect(f.run.mock.calls[0]?.[0]).toEqual(['new-session','-d','-s','carrier','-c','/tmp','-e','HANDMUX_PROJECT_OWNER=secret','-e','HANDMUX_PROJECT_ROLE=role','-e','HANDMUX_PROJECT_OPERATION=operation','/node',...args]);
 expect(f.run.mock.calls.flat(2)).not.toContain('send-keys');
});
it('rejects owner, epoch and respawned runner without mutating the user process',async()=>{
 const f=fake();const first=await f.carrier.read(intent);if(first.kind!=='owned')throw Error('fixture');const saved={...intent,target:first.target};
 f.setToken('other');expect((await f.carrier.read(saved)).kind).toBe('mismatch');f.setToken('secret');f.setEpoch('13:100');expect((await f.carrier.read(saved)).kind).toBe('mismatch');f.setEpoch('12:100');f.setPid('21');expect((await f.carrier.read(saved)).kind).toBe('mismatch');
 expect(f.run.mock.calls.every(([args])=>!args.some(arg=>/kill|send-keys|respawn/.test(arg)))).toBe(true);
});
it('keeps unreadable probes unknown and marks definite preflight failure as not-created',async()=>{
 const f=fake();f.run.mockRejectedValueOnce(new Error('timeout'));expect((await f.carrier.read(intent)).kind).toBe('unknown');
 await expect(f.carrier.create({...intent,cwd:'/definitely/missing/project'},{executable:'/node',args:[]})).rejects.toBeInstanceOf(AgentLaunchNotCreatedError);
 expect(f.run).toHaveBeenCalledTimes(1);
});
it('retains only the exact owned carrier before native startup, never a mismatched owner',async()=>{
 const {retainOwnedAgentPane}=await import('../src/agent-runtime/ownedTmux.js');
 const env={TMUX_PANE:'%1',HANDMUX_PROJECT_OWNER:'secret',HANDMUX_PROJECT_OPERATION:'op',HANDMUX_PROJECT_ROLE:'role'};
 const run=vi.fn(async(args:string[])=>args[0]==='display-message'?'$1':args[0]==='show-environment'?`${args[3]}=${env[args[3] as keyof typeof env]}`:'');
 await retainOwnedAgentPane(env,run);expect(run).toHaveBeenLastCalledWith(['set-option','-w','-t','%1','remain-on-exit','on']);
 run.mockClear();run.mockImplementation(async args=>args[0]==='display-message'?'$1':'HANDMUX_PROJECT_OWNER=other');
 await expect(retainOwnedAgentPane(env,run)).rejects.toThrow();expect(run.mock.calls.some(([args])=>args[0]==='set-option')).toBe(false);
});

it('treats the verified project directory as a literal tmux path', async () => {
  const cwd = tmpHome('hm-#S-');
  const f = fake();
  await f.carrier.create({...intent, cwd}, {executable:'/node', args:[]});
  const create = f.run.mock.calls[0]![0];
  expect(create[create.indexOf('-c') + 1]).toBe(cwd.replace('#S', '##S'));
});
