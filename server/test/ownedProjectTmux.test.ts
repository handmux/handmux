import {expect,it,vi} from 'vitest';
import {createOwnedAgentTmux} from '../src/agent-runtime/ownedTmux.js';
import type {ProjectAgentLaunchIntent} from '../src/projectTask/agentLaunchStore.js';
const intent:ProjectAgentLaunchIntent={roleId:'role',operationId:'operation',ownerToken:'secret',requestId:'request',agentId:'any',roleVersion:1,cwd:'/tmp',instructions:'',sessionName:'hm-a-operation',phase:'dispatched'};
it.each([['2','1','0'],['1','2','0'],['1','1','1']])('rejects carrier structure %s/%s/%s during reads',async(windows,panes,linked)=>{
 const run=vi.fn(async(args:string[])=>{
  if(args[0]==='display-message')return '12:100';
  if(args[0]==='list-sessions')return '\\$1|hm-a-operation';
  if(args[0]==='show-environment')return `${args[3]}=${args[3]!.endsWith('OWNER')?'secret':args[3]!.endsWith('ROLE')?'role':'operation'}`;
  if(args[0]==='list-panes')return args.at(-1)!.includes('session_windows')?`12|100|\\$1|hm-a-operation|@1|\\%1|0|20|${windows}|${panes}|${linked}|secret|role|operation`:'@1|\\%1|0|20';return '';
 });
 expect((await createOwnedAgentTmux(run).read(intent)).kind).toBe('mismatch');
 expect(run.mock.calls.some(([args])=>args[0]==='if-shell')).toBe(false);
});

it('uses terminal ownership without a fake role and reads an entire list in one observation',async()=>{
 const {createProjectTerminalTmux}=await import('../src/projectTask/terminalTmux.js');
 const row='12|100|\\$2|hm-t-operation|@2|\\%2|0|40|1|1|0|token|terminal|operation';
 const run=vi.fn(async(args:string[])=>args[0]==='list-panes'?row:'');const carrier=createProjectTerminalTmux(run);
 const record:any={terminal:{id:'terminal',name:'debug'},operationId:'operation',ownerToken:'token',sessionName:'hm-t-operation',cwd:'/tmp',phase:'dispatched'};
 const snapshot=await carrier.readMany([record,record]);expect(snapshot.map(value=>value.kind)).toEqual(['owned','owned']);expect(run).toHaveBeenCalledTimes(1);
 expect(run.mock.calls[0]![0].at(-1)).toContain('HANDMUX_PROJECT_TERMINAL');expect(run.mock.calls[0]![0].at(-1)).not.toContain('HANDMUX_PROJECT_ROLE');
});
it('checks ownership before both startup command writes and refuses a changed target',async()=>{
 const {createProjectTerminalTmux}=await import('../src/projectTask/terminalTmux.js');
 let owner='token';let writes=0;
 const run=vi.fn(async(args:string[])=>args[0]==='display-message'?'0':`12|100|\\$2|hm-t-operation|@2|\\%2|0|40|1|1|0|${owner}|terminal|operation`);
 const carrier=createProjectTerminalTmux(run,async(_pane,_cmd,before)=>{await before?.();writes++;owner='other';await before?.();writes++;});
 const record:any={terminal:{id:'terminal',name:'debug'},operationId:'operation',ownerToken:'token',sessionName:'hm-t-operation',cwd:'/tmp',phase:'observed',target:{epoch:'12:100',sessionId:'$2',sessionName:'hm-t-operation',windowId:'@2',paneId:'%2',runnerPid:40}};
 await expect(carrier.command(record,'echo hi',async()=>{})).rejects.toThrow('identity changed');expect(writes).toBe(1);
});
it('destroys only the exact terminal after the atomic structure and ownership guard succeeds',async()=>{
 const {createProjectTerminalTmux}=await import('../src/projectTask/terminalTmux.js');
 let owner='token',alive=true;const killed:string[]=[];
 const run=vi.fn(async(args:string[])=>{
  if(args[0]==='list-panes')return alive?`12|100|\\$2|hm-t-operation|@2|\\%2|0|40|1|1|0|${owner}|terminal|operation`:'';
  if(args[0]==='if-shell'){expect(args[4]).toContain('#{==:#{HANDMUX_PROJECT_TERMINAL},terminal}');expect(args[4]).toContain('#{==:#{session_windows},1}');expect(args[4]).toContain('#{==:#{window_panes},1}');expect(args[4]).toContain('#{==:#{window_linked},0}');expect(args[4]).toContain('#{==:#{pane_pid},40}');if(owner==='token'){killed.push(args[5]!);alive=false;}return '';}
  throw Error('unexpected tmux command');
 });
 const carrier=createProjectTerminalTmux(run),intent:any={terminal:{id:'terminal',name:'debug'},operationId:'operation',ownerToken:'token',sessionName:'hm-t-operation',cwd:'/tmp',phase:'observed',target:{epoch:'12:100',sessionId:'$2',sessionName:'hm-t-operation',windowId:'@2',paneId:'%2',runnerPid:40}};
 expect((await carrier.destroy(intent,async()=>{owner='other'})).kind).toBe('mismatch');expect(killed).toEqual([]);owner='token';expect((await carrier.destroy(intent,async()=>{})).kind).toBe('missing');expect(killed).toEqual(['kill-session -t $2']);
});
it('does not claim a rename succeeded when tmux rejected the final atomic guard',async()=>{
 const {createProjectTerminalTmux}=await import('../src/projectTask/terminalTmux.js');const run=vi.fn(async(args:string[])=>args[0]==='if-shell'?'handmux-owned-identity-mismatch':'12|100|\\$2|hm-t-operation|@2|\\%2|0|40|1|1|0|token|terminal|operation');
 const carrier=createProjectTerminalTmux(run),intent:any={terminal:{id:'terminal',name:'debug'},operationId:'operation',ownerToken:'token',sessionName:'hm-t-operation',cwd:'/tmp',phase:'observed'};
 await expect(carrier.rename(intent,'renamed',async()=>{})).rejects.toThrow();
});

const observedIntent:ProjectAgentLaunchIntent={...intent,phase:'observed',target:{epoch:'12:100',sessionId:'$1',sessionName:'hm-a-operation',windowId:'@1',paneId:'%1',runnerPid:20}};
const deadRow='12|100|$1|hm-a-operation|@1|%1|1||1|1|0|secret|role|operation';
it.each([
 ['unobserved',intent,deadRow,'unknown'],
 ['incomplete target',{...observedIntent,target:{...observedIntent.target!,runnerPid:0}},deadRow,'unknown'],
 ['live pane',observedIntent,deadRow.replace('|1||','|0||'),'unknown'],
 ['invalid PID',observedIntent,deadRow.replace('|1||','|1|-1|'),'unknown'],
 ['different PID',observedIntent,deadRow.replace('|1||','|1|21|'),'mismatch'],
 ['different epoch',observedIntent,deadRow.replace('12|100','15|100'),'mismatch'],
 ['different pane',observedIntent,deadRow.replace('%1','%2'),'mismatch'],
 ['different owner',observedIntent,deadRow.replace('secret','other'),'mismatch'],
 ['different operation',observedIntent,deadRow.replace('role|operation','role|other'),'mismatch'],
] as const)('does not authorize a dead pane with an absent or mismatched PID: %s',async(_case,record,row,kind)=>{
 const run=vi.fn(async(_args:string[])=>row);
 const carrier=createOwnedAgentTmux(run);
 expect(await carrier.destroy(record,async()=>{throw Error('must not mutate')})).toEqual({kind});
 expect(run.mock.calls.every(([args])=>args[0]==='list-panes')).toBe(true);
});
it('checks dead state and missing PID atomically without granting live stop authority',async()=>{
 let row=deadRow;
 const run=vi.fn(async(args:string[])=>{
  if(args[0]==='list-panes')return row;
  expect(args[0]).toBe('if-shell');
  expect(args[4]).toContain('#{==:#{pane_dead},1}');
  expect(args[4]).toContain('#{==:#{pane_pid},}');
  expect(args[4]).toContain('#{==:#{HANDMUX_PROJECT_OWNER},secret}');
  expect(args[4]).toContain('#{==:#{HANDMUX_PROJECT_ROLE},role}');
  expect(args[4]).toContain('#{==:#{HANDMUX_PROJECT_OPERATION},operation}');
  expect(args[5]).toBe('kill-session -t $1');
  row='';return '';
 });
 const carrier=createOwnedAgentTmux(run);
 expect(await carrier.destroy(observedIntent,async()=>{throw Error('must not stop')},true)).toMatchObject({kind:'owned',dead:true});
 expect(run).toHaveBeenCalledTimes(1);
 expect(await carrier.destroy(observedIntent,async()=>{})).toEqual({kind:'missing'});
});
it('permits guarded rename of a retained project terminal but still denies command writes',async()=>{
 const {createProjectTerminalTmux}=await import('../src/projectTask/terminalTmux.js');
 const row=deadRow.replace('hm-a-','hm-t-');
 const run=vi.fn(async(args:string[])=>args[0]==='list-panes'?row:'0');
 const record:any={...observedIntent,terminal:{id:'role'},sessionName:'hm-t-operation',target:{...observedIntent.target!,sessionName:'hm-t-operation'}};
 const carrier=createProjectTerminalTmux(run,async(_pane,_cmd,before)=>{await before?.();throw Error('must not write')});
 await carrier.rename(record,'renamed',async()=>{});
 const guard=run.mock.calls.find(([args])=>args[0]==='if-shell')![0][4];
 expect(guard).toContain('#{==:#{pane_dead},1}');
 expect(guard).toContain('#{==:#{pane_pid},}');
 await expect(carrier.command(record,'echo hi',async()=>{})).rejects.toThrow('identity changed');
});
it.each([
 ['new IDs','30|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation'],
 ['reused IDs','30|200|$1|unrelated|@1|%1|0|20|1|1|0|other|other-role|other-operation'],
])('proves an observed carrier disappeared after an epoch change with %s without granting an old target',async(_label,row)=>{
 const run=vi.fn(async(_args:string[])=>row);const carrier=createOwnedAgentTmux(run);
 expect(await carrier.read(observedIntent)).toEqual({kind:'missing',reason:'epoch-changed'});
 expect(await carrier.destroy(observedIntent,async()=>{throw Error('must not mutate')})).toEqual({kind:'missing',reason:'epoch-changed'});
 expect(run.mock.calls.every(([args])=>args[0]==='list-panes')).toBe(true);
});
it.each([
 ['same epoch reused IDs','12|100|$1|unrelated|@1|%1|0|20|1|1|0|other|other-role|other-operation','mismatch'],
 ['new epoch same name','30|200|$9|hm-a-operation|@9|%9|0|90|1|1|0|secret|role|operation','mismatch'],
 ['same epoch changed owner','12|100|$1|hm-a-operation|@1|%1|0|20|1|1|0|other|role|operation','mismatch'],
 ['invalid epoch','invalid|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation','unknown'],
 ['zero epoch PID','0|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation','unknown'],
 ['zero epoch start','30|0|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation','unknown'],
 ['unsafe epoch','9007199254740992|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation','unknown'],
 ['inconsistent epochs','30|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation\n12|100|$2|other|@2|%2|0|40|1|1|0|other|other-role|other-operation','unknown'],
])('keeps %s fail closed instead of classifying the carrier as lost',async(_label,row,kind)=>{
 const run=vi.fn(async(_args:string[])=>row);const carrier=createOwnedAgentTmux(run);
 expect(await carrier.read(observedIntent)).toEqual({kind});
 expect(await carrier.destroy(observedIntent,async()=>{throw Error('must not mutate')})).toEqual({kind});
 expect(run.mock.calls.every(([args])=>args[0]==='list-panes')).toBe(true);
});
it.each([
 {epoch:'invalid'}, {epoch:'0:100'}, {epoch:'12:0'}, {epoch:'12:9007199254740992'},
 {sessionName:'different'}, {sessionId:'1'}, {windowId:'1'}, {paneId:'1'},
 {sessionId:'$9007199254740992'}, {runnerPid:undefined}, {runnerPid:0}, {runnerPid:-1}, {runnerPid:9007199254740992},
])('does not infer an epoch change from an incomplete or invalid saved target %j',async(change)=>{
 const run=vi.fn(async(_args:string[])=>'30|200|$9|unrelated|@9|%9|0|90|1|1|0|other|other-role|other-operation');
 const carrier=createOwnedAgentTmux(run);
 const invalidRecord={...observedIntent,target:{...observedIntent.target!,...change}} as ProjectAgentLaunchIntent;
 expect(await carrier.read(invalidRecord)).toEqual({kind:'unknown'});
});

it('gets the next detached launch environment from named variables only',async()=>{
 const run=vi.fn(async(args:string[])=>{
  if(args[0]==='show-options')return 'DISPLAY\n';
  if(args.join(' ')==='show-environment -g HOME')return 'HOME=/tmux/home\n';
  if(args.join(' ')==='show-environment -g CODEX_HOME')throw Error('unknown variable: CODEX_HOME\n');
  throw Error('unexpected environment read');
 });
 const env=await createOwnedAgentTmux(run).readLaunchEnvironment!(['HOME','PATH','CODEX_HOME']);
 expect(env).toEqual({HOME:'/tmux/home',PATH:process.env.PATH,CODEX_HOME:undefined});
});
it('uses the client environment only for a confirmed absent server on a new launch',async()=>{
 const run=vi.fn(async()=>{throw Error('no server running on /tmp/example\n')});
 const read=createOwnedAgentTmux(run).readLaunchEnvironment!;
 await expect(read(['HOME'])).rejects.toThrow('no server running');
 expect(await read(['HOME','PATH'],{allowAbsentServer:true})).toEqual({HOME:process.env.HOME,PATH:process.env.PATH});
 await expect(read(['bad-name'],{allowAbsentServer:true})).rejects.toThrow('Invalid launch');
 run.mockRejectedValueOnce(Error('permission denied'));
 await expect(read(['HOME'],{allowAbsentServer:true})).rejects.toThrow('permission denied');
});
it('rejects unverified environment reads and ambiguous update patterns',async()=>{
 for(const setting of ['H*','DISPLAY']){
  const run=async(args:string[])=>{if(args[0]==='show-options')return setting+'\n';
   if(setting==='DISPLAY')throw Error('could not connect');return 'HOME=/tmux/home\n'};
  await expect(createOwnedAgentTmux(run).readLaunchEnvironment!(['HOME'])).rejects.toThrow();
 }
});
it('reads an existing window destination environment before global values, respecting explicit unsets',async()=>{
 const run=vi.fn(async(args:string[])=>{
  if(args[1]==='-t' && args[2]==='$7'){
   if(args[3]==='CODEX_HOME')return 'CODEX_HOME=/session';
   if(args[3]==='CODEX_SQLITE_HOME')return '-CODEX_SQLITE_HOME';
   throw Error('unknown variable: HOME');
  }
  if(args.join(' ')==='show-environment -g HOME')return 'HOME=/global';
  throw Error('unexpected command');
 });
 const read=createOwnedAgentTmux(run).readLaunchEnvironment!;
 expect(await read(['HOME','CODEX_HOME','CODEX_SQLITE_HOME'],{tmuxSession:'$7'}))
  .toStrictEqual({HOME:'/global',CODEX_HOME:'/session',CODEX_SQLITE_HOME:undefined});
});
