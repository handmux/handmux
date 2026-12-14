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

it('leaves valid or unrelated adopted paths alone and never probes on errors other than ENOENT',async()=>{
 const resolve=createCodexCliLaunch().resolveNativeResumeCwd!;
 const sessionId='925aaabf-e71f-41c5-8d4c-6d26a0765b86';
 const signal=new AbortController().signal,read=vi.fn(async()=>({}));
 const home=tmpHome('hm-native-');
 const original=join(home,'____-JDQ');
 mkdirSync(original);
 for(const cwd of [original,join(home,'missing-JDQ'),join(home,'健康-____-JDQ')]){
  expect(await resolve({cwd,sessionId},signal,read)).toBe(cwd);
 }
 const file=join(home,'file');
 writeFileSync(file,'test');
 await expect(resolve({cwd:join(file,'____-JDQ'),sessionId},signal,read)).rejects.toMatchObject({code:'ENOTDIR'});
 expect(read).not.toHaveBeenCalled();
});

it.each(['wrong-id','subagent','wrong-width','different-parent','missing','file','symlink'])('rejects unsafe adopted cwd repair: %s',async(mode)=>{
 const home=realpathSync(tmpHome('hm-native-'));
 const sessionId='925aaabf-e71f-41c5-8d4c-6d26a0765b86';
 const cwd=join(home,'____-JDQ');
 const candidate=join(home,mode==='different-parent'?'other':'',mode==='wrong-width'?'健-JDQ':'健康-JDQ');
 if(mode==='file')writeFileSync(candidate,'test');
 else if(mode==='symlink')symlinkSync(home,candidate);
 else if(mode!=='missing')mkdirSync(candidate,{recursive:true});
 const thread={id:mode==='wrong-id'?'other':sessionId,sessionId,cwd:candidate,threadSource:'user',ephemeral:false,
  parentThreadId:mode==='subagent'?'parent':null};
 writeFileSync(join(home,'codex'),`#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id}=JSON.parse(line);
 if(id)console.log(JSON.stringify({id,result:{thread:${JSON.stringify(thread)}}}));
});`,{mode:0o700});
 const resolve=createCodexCliLaunch().resolveNativeResumeCwd!;
 const result=resolve({cwd,sessionId},new AbortController().signal,async()=>({HOME:home,PATH:home}));
 if(mode==='missing')await expect(result).rejects.toMatchObject({code:'ENOENT'});
 else await expect(result).rejects.toMatchObject({stage:'thread-identity'});
});

it('resumes an adopted thread by its exact ID without supplying project instructions', async () => {
  const sessionId = '925aaabf-e71f-41c5-8d4c-6d26a0765b86';
  const cwd = '/original worktree';
  const signal = new AbortController().signal;
  const binding = createCodexCliLaunch();
  const launch = await binding.prepareNativeResume!({cwd, sessionId}, signal);
  expect(launch.args.slice(1)).toEqual(['--native-resume', sessionId]);
  const readInstructions = vi.fn(async () => 'current project configuration');
  const run = vi.fn(async () => ({code: 0, signal: null}));
  await runProjectCodex(null, {cwd, sessionId, readInstructions, run, signal});
  expect(readInstructions).toHaveBeenCalledWith(cwd, signal, {sessionId});
  expect(run).toHaveBeenCalledWith(['resume', sessionId], {cwd, signal});
  run.mockClear();
  readInstructions.mockRejectedValueOnce(new Error('Native conversation cannot be restored'));
  await expect(runProjectCodex(null, {cwd, sessionId, readInstructions, run, signal})).rejects.toThrow();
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
  const args = [fileURLToPath(new URL('../dist/src/agents/codexProjectRunner.js', import.meta.url)), Buffer.from('secret').toString('base64')];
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
