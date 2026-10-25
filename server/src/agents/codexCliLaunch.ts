import {runManagedCodexProcess} from '../cli/codexManaged.js';
import {StringDecoder} from 'node:string_decoder';
import {spawn as spawnChild} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {AgentCliLaunchAdapterV1} from '../agent-runtime/cliLaunch.js';

/** TOML basic string, not shell quoting. JSON escapes overlap TOML; DEL needs an explicit escape. */
export function tomlInstructionString(value:string):string {return JSON.stringify(value).replace(/\x7f/g,'\\u007f')}

/** Read effective native config in the project cwd without mutating it or creating a thread/turn. */
export function readCodexDeveloperInstructions(cwd:string,signal:AbortSignal,{
 spawn=spawnChild,timeoutMs=8_000,
}:{spawn?:typeof spawnChild;timeoutMs?:number}={}):Promise<string|null>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new Error('Launch cancelled'));return}
  let settled=false;let buffer='';const decoder=new StringDecoder('utf8');let child:ReturnType<typeof spawnChild>;
  const finish=(error:Error|null,value:string|null=null)=>{
   if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);
   // The short-lived probe owns no TUI. Only kill the process this call created.
   const complete=()=>{if(error)reject(error);else resolve(value)};
   if(!child || child.exitCode!==null || child.signalCode!==null){complete();return}
   const cleanupTimer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{};complete()},250);
   child.once('exit',()=>{clearTimeout(cleanupTimer);complete()});
   try{child.kill('SIGTERM')}catch{clearTimeout(cleanupTimer);complete()}
  };
  const cancel=()=>finish(new Error('Launch cancelled'));
  const timer=setTimeout(()=>finish(new Error('Native configuration unavailable')),timeoutMs);
  signal.addEventListener('abort',cancel,{once:true});
  try{child=spawn('codex',['app-server'],{cwd,env:process.env,stdio:['pipe','pipe','ignore']})}catch{finish(new Error('Native configuration unavailable'));return}
  const send=(value:unknown)=>child.stdin?.write(JSON.stringify(value)+'\n');
  child.on('error',()=>finish(new Error('Native configuration unavailable')));
  child.on('exit',()=>finish(new Error('Native configuration unavailable')));
  child.stdin?.on('error',()=>finish(new Error('Native configuration unavailable')));
  child.stdout?.on('data',(data:Buffer|string)=>{
   if(settled)return;
   buffer+=typeof data==='string'?data:decoder.write(data);if(buffer.length>1024*1024){finish(new Error('Native configuration unavailable'));return}
   let newline:number;
   while(!settled && (newline=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let message:Record<string,unknown>;
    try{const parsed:unknown=JSON.parse(line);if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)){finish(new Error('Native configuration unavailable'));return}message=parsed as Record<string,unknown>}catch{finish(new Error('Native configuration unavailable'));return}
    if(message.id===1){if(message.error){finish(new Error('Native configuration unavailable'));return}
     send({method:'initialized',params:{}});send({id:2,method:'config/read',params:{cwd,includeLayers:false}});
    }else if(message.id===2){
     const result=message.result as {config?:{developer_instructions?:unknown}}|undefined;
     const config=result?.config;const instructions=config?.developer_instructions;
     if(message.error || !config || typeof config!=='object' || Array.isArray(config) || (instructions!==undefined && instructions!==null && typeof instructions!=='string')){finish(new Error('Native configuration unavailable'));return}
     finish(null,typeof instructions==='string'?instructions:null);
    }
   }
  });
  send({id:1,method:'initialize',params:{clientInfo:{name:'handmux',title:'handmux',version:'1'},capabilities:{experimentalApi:true}}});
 });
}
export function createCodexCliLaunch():AgentCliLaunchAdapterV1 {
 return {apiVersion:1,async prepare({instructions},signal){
  signal.throwIfAborted();
  return {executable:process.execPath,args:[fileURLToPath(new URL('./codexProjectRunner.js',import.meta.url)),Buffer.from(instructions).toString('base64')]};
 }};
}

// This runs inside the owned carrier: native config probe and final children inherit exactly the same
// tmux environment and project cwd, including the user's existing PATH / HOME / CODEX_HOME.
export async function runProjectCodex(instructions:string,{
 readInstructions=readCodexDeveloperInstructions,run=runManagedCodexProcess,cwd=process.cwd(),signal=new AbortController().signal,
}:{readInstructions?:typeof readCodexDeveloperInstructions;run?:typeof runManagedCodexProcess;cwd?:string;signal?:AbortSignal}={}) {
 const baseline=await readInstructions(cwd,signal);signal.throwIfAborted();
 const combined=baseline ? `${baseline}\n\n${instructions}` : instructions;
 return run([],{cwd,signal,appServerArgs:['-c',`developer_instructions=${tomlInstructionString(combined)}`]});
}
