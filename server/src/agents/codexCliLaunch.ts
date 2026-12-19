import type { ProcessContext, ForegroundProcessIdentity } from '../agent-runtime/adapter.js';
import {verifyProjectCodexProcessFamily} from './codexProcessFamily.js';
import {codexAppSocketPath,runManagedCodexProcess,type ManagedCodexStage} from '../cli/codexManaged.js';
import {StringDecoder} from 'node:string_decoder';
import {spawn as spawnChild} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {access,constants,realpath,stat} from 'node:fs/promises';
import type {AgentCliLaunchAdapterV1,ReadLaunchEnvironment} from '../agent-runtime/cliLaunch.js';
import {isSessionUuid} from './scanUtils.js';
import {isCodexRootThread} from './codexEmptyRoot.js';

/** TOML basic string, not shell quoting. JSON escapes overlap TOML; DEL needs an explicit escape. */
export function tomlInstructionString(value:string):string {return JSON.stringify(value).replace(/\x7f/g,'\\u007f')}

export class CodexProbeError extends Error {
 constructor(readonly stage:'probe-spawn'|'probe-timeout'|'thread-timeout'|'thread-read'|'thread-identity',cause?:unknown){
  super(stage.startsWith('thread-')?'Native conversation cannot be restored':'Native configuration unavailable',{cause});
 }
}

interface ProbeOptions {spawn?:typeof spawnChild;timeoutMs?:number;sessionId?:string;env?:NodeJS.ProcessEnv}
/** Read effective native config in the project cwd without mutating it or creating a thread/turn. */
export async function readCodexDeveloperInstructions(cwd:string,signal:AbortSignal,options:ProbeOptions={}):Promise<string|null>{
 return (await readCodexProbe(cwd,signal,options)).instructions;
}
/** One request-scoped App Server. Exact selections must not depend on the first list page. */
export async function readCodexHistoryThreads(cwd:string,signal:AbortSignal,options:ProbeOptions):Promise<unknown[]>{
 const history:unknown[]=[];
 await readCodexProbe(cwd,signal,{...options,history});
 return history;
}
function readCodexProbe(cwd:string,signal:AbortSignal,{
 spawn=spawnChild,timeoutMs=8_000,sessionId,env=process.env,directoryOnly=false,history,
}:ProbeOptions & {directoryOnly?:boolean;history?:unknown[]}):Promise<{instructions:string|null;threadCwd?:string}>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new Error('Launch cancelled'));return}
  if(sessionId!==undefined && !isSessionUuid(sessionId)){reject(new Error('Invalid native session'));return}
  let settled=false;let buffer='';const decoder=new StringDecoder('utf8');let child:ReturnType<typeof spawnChild>;
  let baseline:string|null=null;let readingThread=false;
  const finish=(error:Error|null,threadCwd?:string)=>{
   if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);
   // The short-lived probe owns no TUI. Only kill the process this call created.
   const complete=()=>{if(error)reject(error);else resolve({instructions:baseline,...(threadCwd?{threadCwd}:{})})};
   if(!child || child.exitCode!==null || child.signalCode!==null){complete();return}
   const cleanupTimer=setTimeout(()=>{try{child.kill('SIGKILL')}catch{};complete()},250);
   child.once('exit',()=>{clearTimeout(cleanupTimer);complete()});
   try{child.kill('SIGTERM')}catch{clearTimeout(cleanupTimer);complete()}
  };
  const readFailed=()=>finish(readingThread?new CodexProbeError('thread-read'):new Error('Native configuration unavailable'));
  const cancel=()=>finish(new Error('Launch cancelled'));
  const timer=setTimeout(()=>finish(new CodexProbeError(readingThread?'thread-timeout':'probe-timeout')),timeoutMs);
  signal.addEventListener('abort',cancel,{once:true});
  try{child=spawn('codex',['app-server'],{cwd,env,stdio:['pipe','pipe','ignore']})}catch(error){finish(new CodexProbeError('probe-spawn',error));return}
  const send=(value:unknown)=>child.stdin?.write(JSON.stringify(value)+'\n');
  const readThread=()=>{readingThread=true;send({id:3,method:'thread/read',params:{threadId:sessionId,includeTurns:false}})};
  child.on('error',error=>readingThread?readFailed():finish(new CodexProbeError('probe-spawn',error)));
  child.on('exit',readFailed);
  child.stdin?.on('error',readFailed);
  child.stdout?.on('error',readFailed);
  child.stdout?.on('data',(data:Buffer|string)=>{
   if(settled)return;
   buffer+=typeof data==='string'?data:decoder.write(data);if(buffer.length>1024*1024){readFailed();return}
   let newline:number;
   while(!settled && (newline=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let message:Record<string,unknown>;
    try{const parsed:unknown=JSON.parse(line);if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)){readFailed();return}message=parsed as Record<string,unknown>}catch{readFailed();return}
    if(message.id===1){if(message.error){readFailed();return}
     send({method:'initialized',params:{}});
     if(history && !sessionId){
      readingThread=true;
      // Omitting modelProviders silently hides the same directory's sessions after a provider switch.
      send({id:4,method:'thread/list',params:{cwd,archived:false,modelProviders:[],limit:100,sortKey:'updated_at',sortDirection:'desc'}});
     }else if(directoryOnly || history)readThread();
     else send({id:2,method:'config/read',params:{cwd,includeLayers:false}});
    }else if(message.id===4 && history && !sessionId && readingThread){
     const data=(message.result as {data?:unknown}|undefined)?.data;
     if(message.error || !Array.isArray(data)){readFailed();return}
     history.push(...data.slice(0,100));
     finish(null);
    }else if(message.id===2){
     const result=message.result as {config?:{developer_instructions?:unknown}}|undefined;
     const config=result?.config;const instructions=config?.developer_instructions;
     if(message.error || !config || typeof config!=='object' || Array.isArray(config) || (instructions!==undefined && instructions!==null && typeof instructions!=='string')){readFailed();return}
     baseline=typeof instructions==='string'?instructions:null;
     if(sessionId)readThread();else finish(null);
    }else if(message.id===3 && sessionId && readingThread){
     const result=message.result as {thread?:unknown}|undefined;
     if(message.error || !isCodexRootThread(result?.thread,sessionId,directoryOnly?undefined:cwd)){finish(new CodexProbeError(message.error?'thread-read':'thread-identity'));return}
     history?.push(result.thread);
     finish(null,result.thread.cwd);
    }
   }
  });
  send({id:1,method:'initialize',params:{clientInfo:{name:'handmux',title:'handmux',version:'1'},capabilities:{experimentalApi:true}}});
 });
}

async function codexLaunchEnvironment(read:ReadLaunchEnvironment){
 const paths=await read(['HOME','CODEX_HOME','CODEX_SQLITE_HOME','PATH']);
 if(!paths.HOME || !paths.PATH)throw new Error('Native conversation environment unavailable');
 return {...process.env,...paths,HOME:paths.HOME};
}

export function createCodexCliLaunch(runtime?: {
 process: ProcessContext; home: string | undefined;
 app: { discover(paneId:string): Promise<{managed?:boolean|null;threadId?:string|null}|null|undefined> };
}):AgentCliLaunchAdapterV1 {
 const prepare=(instructions:string,signal:AbortSignal,sessionId?:string)=>{
  signal.throwIfAborted();
  if((!instructions && !sessionId) || (sessionId!==undefined && !isSessionUuid(sessionId)))throw new Error('Invalid native session');
  const promptArg = Buffer.from(instructions).toString('base64');
  return {executable:process.execPath,args:[fileURLToPath(new URL('./codexProjectRunner.js',import.meta.url)),promptArg,...(sessionId?[sessionId]:[])]};
 };
 return {apiVersion:1,
 async verifyProcessHandoff({paneId,runnerPid,previous,current,sessionId,requireResume},signal){
  if(!runtime?.process.inspectForegroundGroupFresh || !previous.tty || previous.tty!==current.tty
   || !previous.startedAt || !current.startedAt || !isSessionUuid(sessionId))return false;
  const live=await runtime.app.discover(paneId);
  if(signal.aborted || !live?.managed || live.threadId!==sessionId)return false;
  const group=await runtime.process.inspectForegroundGroupFresh({tty:previous.tty});
  const family=verifyProjectCodexProcessFamily(group,codexAppSocketPath(paneId,runtime.home),runnerPid);
  const matches=(row:ForegroundProcessIdentity,expected:typeof previous)=>
   row.pid===expected.pid && row.startedAt===expected.startedAt && row.tty===expected.tty;
  // Legacy foreground discovery could select a Codex binary, never a Node relay.
  if(signal.aborted || !family || !/(?:^|\/)codex(?:\.exe)?$/i.test(family.appServer.executable ?? '')
   || !matches(family.appServer,previous) || !matches(family.tui,current))return false;
  // With no saved thread, both the fixed runner and its TUI must corroborate the resume.
  return !requireResume || (family.wrapper.commandLine?.trim().split(/\s+/).at(-1)===sessionId
   && family.tui.commandLine?.trim().split(/\s+/).slice(-2).join(' ')==='resume '+sessionId);
 },
 async prepare({instructions},signal){
  return prepare(instructions,signal);
 },async prepareResume({instructions,sessionId},signal){
  return prepare(instructions,signal,sessionId);
 },async resolveAdoptionCwd({sessionId},signal,readLaunchEnvironment){
  const env=await codexLaunchEnvironment(readLaunchEnvironment);
  const {threadCwd}=await readCodexProbe(env.HOME,signal,{sessionId,env,directoryOnly:true});
  if(!threadCwd || await realpath(threadCwd)!==threadCwd || !(await stat(threadCwd)).isDirectory())throw new CodexProbeError('thread-identity');
  await access(threadCwd,constants.R_OK|constants.X_OK);
  signal.throwIfAborted();
  return threadCwd;
 },async verifyStopRecovery({cwd,sessionId},signal,readLaunchEnvironment){
  const env=await codexLaunchEnvironment(readLaunchEnvironment);
  await readCodexDeveloperInstructions(cwd,signal,{sessionId,env});
 }};
}

// This runs inside the owned carrier: native config probe and final children inherit exactly the same
// tmux environment and project cwd, including the user's existing PATH / HOME / CODEX_HOME.
export async function runProjectCodex(instructions:string,{
 onStage,readInstructions=readCodexDeveloperInstructions,run=runManagedCodexProcess,cwd=process.cwd(),signal=new AbortController().signal,sessionId,
}:{onStage?:(stage:ManagedCodexStage)=>void;readInstructions?:typeof readCodexDeveloperInstructions;run?:typeof runManagedCodexProcess;cwd?:string;signal?:AbortSignal;sessionId?:string}={}) {
 if((!instructions && !sessionId) || (sessionId!==undefined && !isSessionUuid(sessionId)))throw new Error('Invalid native session');
 const baseline=sessionId ? await readInstructions(cwd,signal,{sessionId}) : await readInstructions(cwd,signal);signal.throwIfAborted();
 const args = sessionId ? ['resume', sessionId] : [];
 const options={cwd,signal,...(onStage?{onStage}:{})};
 if(!instructions)return run(args,options);
 const combined=baseline ? `${baseline}\n\n${instructions}` : instructions;
 return run(args,{...options,appServerArgs:['-c',`developer_instructions=${tomlInstructionString(combined)}`]});
}
