import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {expect,it,vi} from 'vitest';
import {tmpHome} from './tmphome.js';
import {createCodexCliLaunch,readCodexDeveloperInstructions,tomlInstructionString,runProjectCodex} from '../src/agents/codexCliLaunch.js';

it.each(['wrong-id','subagent','relative','missing','file','symlink'])('rejects unverified or unavailable directories before adoption: %s',async(mode)=>{
 const home=realpathSync(tmpHome('hm-native-'));
 const sessionId='925aaabf-e71f-41c5-8d4c-6d26a0765b86';
 const candidate=join(home,'original');
 if(mode==='file')writeFileSync(candidate,'test');
 else if(mode==='symlink')symlinkSync(home,candidate);
 else if(mode!=='missing')mkdirSync(candidate,{recursive:true});
 const thread={id:mode==='wrong-id'?'other':sessionId,sessionId,cwd:mode==='relative'?'original':candidate,threadSource:'user',ephemeral:false,
  parentThreadId:mode==='subagent'?'parent':null};
 writeFileSync(join(home,'codex'),`#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id}=JSON.parse(line);
 if(id)console.log(JSON.stringify({id,result:{thread:${JSON.stringify(thread)}}}));
});`,{mode:0o700});
 const resolve=createCodexCliLaunch().resolveAdoptionCwd!;
 const result=resolve({sessionId},new AbortController().signal,async()=>({HOME:home,PATH:home}));
 if(mode==='missing')await expect(result).rejects.toMatchObject({code:'ENOENT'});
 else await expect(result).rejects.toMatchObject({stage:'thread-identity'});
});

it('resumes an adopted thread by its exact ID without supplying project instructions', async () => {
  const sessionId = '925aaabf-e71f-41c5-8d4c-6d26a0765b86';
  const cwd = '/original worktree';
  const signal = new AbortController().signal;
  const binding = createCodexCliLaunch();
  const launch = await binding.prepareResume!({cwd, sessionId, instructions:''}, signal);
  expect(launch.args.slice(1)).toEqual(['', sessionId]);
  const readInstructions = vi.fn(async () => 'current project configuration');
  const run = vi.fn(async () => ({code: 0, signal: null}));
  await runProjectCodex('', {cwd, sessionId, readInstructions, run, signal});
  expect(readInstructions).toHaveBeenCalledWith(cwd, signal, {sessionId});
  expect(run).toHaveBeenCalledWith(['resume', sessionId], {cwd, signal});
  run.mockClear();
  readInstructions.mockRejectedValueOnce(new Error('Native conversation cannot be restored'));
  await expect(runProjectCodex('', {cwd, sessionId, readInstructions, run, signal})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it('preserves configured instructions, encodes control characters, and prepares only the fixed runner',async()=>{
 const input={cwd:'/repo with spaces',instructions:'role "quoted"\nline\u0000\u007f'};
 const read=vi.fn(async()=> 'Baseline');const run=vi.fn(async()=>({code:0,signal:null}));const binding=createCodexCliLaunch();
 const prepared=await binding.prepare(input,new AbortController().signal);
 await runProjectCodex(input.instructions,{cwd:input.cwd,readInstructions:read,run});
 expect(read).toHaveBeenCalledWith(input.cwd,expect.any(AbortSignal));expect(run).toHaveBeenCalledWith([],{cwd:input.cwd,signal:expect.any(AbortSignal),appServerArgs:['-c',`developer_instructions=${tomlInstructionString('Baseline\n\n'+input.instructions)}`]});
 expect(prepared.executable).toBe(process.execPath);
 expect(prepared.args[0]).toMatch(/codexProjectRunner\.js$/);
 const merged=Buffer.from(prepared.args[1]!,'base64').toString();expect(merged).toBe(input.instructions);
 expect(tomlInstructionString(merged)).toContain('\\u0000');expect(tomlInstructionString(merged)).toContain('\\u007f');
 expect(prepared.args.join(' ')).not.toContain('--dangerously');
});
it('reads config via bounded stdio RPC without a turn or environment overrides',async()=>{
 const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdin:new PassThrough(),stdout:new PassThrough(),kill:vi.fn(()=>{queueMicrotask(()=>child.emit('exit',0));return true})});
 const calls:any[]=[];child.stdin.on('data',raw=>{const msg=JSON.parse(String(raw));calls.push(msg);if(msg.id===1)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:1,result:{}})+'\n'));if(msg.id===2)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:2,result:{config:{developer_instructions:'Existing'}}})+'\n'))});
 const spawn=vi.fn(()=>child);
 expect(await readCodexDeveloperInstructions('/repo',new AbortController().signal,{spawn:spawn as any})).toBe('Existing');
 expect(spawn).toHaveBeenCalledWith('codex',['app-server'],expect.objectContaining({cwd:'/repo',env:process.env,stdio:['pipe','pipe','ignore']}));
 expect(calls.map(row=>row.method)).toEqual(['initialize','initialized','config/read']);expect(child.kill).toHaveBeenCalled();
});

it.each(['split-utf8','null','array-config','string-config','late-message'])('validates streamed native config and cleans up: %s',async(mode)=>{
 const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdin:new PassThrough(),stdout:new PassThrough(),kill:vi.fn(()=>{queueMicrotask(()=>child.emit('exit',0));return true})});
 const baseline='原有职责 🧑‍💻 "quoted"';const methods:string[]=[];
 child.stdin.on('data',raw=>{const msg=JSON.parse(String(raw));methods.push(msg.method);
  if(msg.id===1)queueMicrotask(()=>child.stdout.write('{"id":1,"result":{}}\n'));
  if(msg.id===2)queueMicrotask(()=>{
   if(mode==='null'){child.stdout.write('null\n');return}
   if(mode==='array-config'||mode==='string-config'){child.stdout.write(JSON.stringify({id:2,result:{config:mode==='array-config'?[]:'bad'}})+'\n');return}
   const bytes=Buffer.from(JSON.stringify({id:2,result:{config:{developer_instructions:baseline}}})+'\n');
   if(mode==='split-utf8'){for(const byte of bytes)child.stdout.write(Buffer.from([byte]));}
   else child.stdout.write(Buffer.concat([bytes,Buffer.from('{"id":1,"result":{}}\n')]));
  });
 });
 const result=readCodexDeveloperInstructions('/repo',new AbortController().signal,{spawn:vi.fn(()=>child) as any});
 if(['null','array-config','string-config'].includes(mode))await expect(result).rejects.toThrow('Native configuration unavailable');
 else expect(await result).toBe(baseline);
 expect(child.kill).toHaveBeenCalledWith('SIGTERM');expect(methods).toEqual(['initialize','initialized','config/read']);
});

it.each(['tmux', 'probe-spawn', 'thread-read', 'thread-exit', 'thread-identity', 'app-server'])('retains a safe project runner failure stage: %s', (stage) => {
 const home = mkdtempSync(join(tmpdir(), 'hm-project-launch-'));
 const sessionId = '925aaabf-e71f-41c5-8d4c-6d26a0765b86';
 try {
  writeFileSync(join(home, 'tmux'), `#!/bin/sh
case "$2" in
 display-message) echo '$1' ;;
 show-environment) echo "$5=secret" ;;
esac
`, {mode: 0o700});
  if(stage !== 'probe-spawn') writeFileSync(join(home, 'codex'), `#!${process.execPath}
if (process.argv.includes('--listen')) process.exit(1);
const input = require('node:readline').createInterface({input: process.stdin});
input.on('line', line => {
 const {id} = JSON.parse(line);
 if (!id) return;
 if (id === 3 && '${stage}' === 'thread-exit') process.exit(1);
 if (id === 3 && '${stage}' === 'thread-read') return console.log(JSON.stringify({id, error: {message:'secret'}}));
 console.log(JSON.stringify({id, result: {config:{}, thread:{id:'wrong'}}}));
});
`, {mode:0o700});
  const args = [fileURLToPath(new URL('../dist/src/agents/codexProjectRunner.js', import.meta.url)), stage==='thread-read'?'':Buffer.from('secret').toString('base64')];
  if (stage.startsWith('thread-')) args.push(sessionId);
  const result = spawnSync(process.execPath, args, {cwd:home, encoding:'utf8', timeout:5000, env:{
   PATH:home, HOME:home, TMUX_PANE:'%1', HANDMUX_PROJECT_OWNER:stage==='tmux'?'different':'secret',
   HANDMUX_PROJECT_OPERATION:'secret', HANDMUX_PROJECT_ROLE:'secret',
  }});
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(`[${stage==='thread-exit'?'thread-read':stage}]`);
  if(stage==='probe-spawn')expect(result.stderr).toContain('(ENOENT)');
  expect(result.stderr).not.toContain('secret');
  expect(result.stderr).not.toContain(sessionId);
  expect(result.stderr).not.toContain(home);
 } finally {rmSync(home,{recursive:true,force:true})}
});

it('requires a matching project process family and independent resume evidence for lost associations', async () => {
 const home='/home/test',paneId='%21',tty='/dev/ttys028';
 const sessionId='925aaabf-e71f-41c5-8d4c-6d26a0765b86';
 const socket='unix://'+home+'/.handmux/codex-app/21.sock';
 const runner=fileURLToPath(new URL('../src/agents/codexProjectRunner.js',import.meta.url));
 const wrapper={pid:14475,ppid:4160,tty,startedAt:100,executable:'/bin/node',commandLine:'node '+runner+'  '+sessionId};
 const previous={...wrapper,pid:14508,ppid:14475,executable:'/bin/codex',commandLine:'codex app-server --listen '+socket};
 const current={...previous,pid:14513,commandLine:'codex --remote '+socket+' --cd /work resume '+sessionId};
 const input={paneId,sessionId,runnerPid:wrapper.pid,previous,current,requireResume:true};
 const discover=vi.fn(async()=>({managed:true,threadId:sessionId}));
 const group=vi.fn(async()=>[wrapper,previous,current]);
 const adapter=createCodexCliLaunch({home,app:{discover},process:{inspectForeground:async()=>null,inspectForegroundGroupFresh:group}});
 const verify=(args=input)=>adapter.verifyProcessHandoff!(args,new AbortController().signal);
 expect(await verify()).toBe(true);
 expect(await verify({...input,previous:{...previous,startedAt:90}})).toBe(false);
 expect(await verify({...input,current:{...current,pid:9}})).toBe(false);
 discover.mockResolvedValueOnce({managed:true,threadId:'other'});
 expect(await verify()).toBe(false);
 group.mockResolvedValueOnce([{...wrapper,commandLine:'node '+runner+' other'},previous,current]);
 expect(await verify()).toBe(false);
 group.mockResolvedValueOnce([wrapper,previous,{...current,commandLine:'codex --remote '+socket}]);
 expect(await verify()).toBe(false);
 group.mockResolvedValueOnce([wrapper,previous,{...current,commandLine:'codex --remote '+socket}]);
 expect(await verify({...input,requireResume:false})).toBe(true);
});
