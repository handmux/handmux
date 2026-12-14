// Fixed internal entrypoint for an atomically owned tmux carrier. Do not route through the public CLI:
// its legacy hook migration is a user-config mutation and is not part of launching a project role.
import {CodexProbeError,NATIVE_RESUME_ARG,runProjectCodex} from './codexCliLaunch.js';
import {retainOwnedAgentPane} from '../agent-runtime/ownedTmux.js';
import {runTmux} from '../tmux/commands.js';
import {isSessionUuid} from './scanUtils.js';
import type {ManagedCodexStage} from '../cli/codexManaged.js';

// The pane survives failure. Never print native errors, RPC responses or command arguments here.
const failures = {
 tmux:'Could not verify or retain the project pane. Check tmux.',
 probe:'Could not read Codex configuration. Check Codex in the project directory.',
 'probe-spawn':'Could not start Codex. Check the installation and working directory.',
 'probe-timeout':'Codex configuration check timed out. Retry from the project.',
 'thread-timeout':'Reading the saved conversation timed out. Retry from the project.',
 'thread-read':'Could not read the saved conversation. Check local Codex history.',
 'thread-identity':'Saved conversation identity or working directory did not match. Verify the original project.',
 pane:'Could not verify the terminal for Codex. Check the terminal environment.',
 daemon:'Could not verify the saved conversation with the Codex daemon. Check the daemon.',
 socket:'Could not access the Codex socket. Check access to the Handmux directory.',
 relay:'Could not start the Codex relay. Check the shared Codex daemon.',
 'app-server':'Codex App Server did not start. Check the Codex installation and configuration.',
 tui:'Could not run the Codex terminal client. Check the Codex installation.',
};
const encoded=process.argv[2];
const sessionId=process.argv[3];
if(!process.env.TMUX_PANE || !process.env.HANDMUX_PROJECT_OWNER || !encoded || (encoded===NATIVE_RESUME_ARG && !sessionId)
 || (process.argv.length!==3 && process.argv.length!==4) || (sessionId!==undefined && !isSessionUuid(sessionId))){
 process.exitCode=1;
}else{
 let stage:'tmux'|'probe'|ManagedCodexStage='tmux';
 const controller=new AbortController();
 const stop=()=>controller.abort();
 for(const signal of ['SIGHUP','SIGTERM','SIGINT'] as const)process.on(signal,stop);
 try{
  const instructions=encoded===NATIVE_RESUME_ARG ? null : Buffer.from(encoded,'base64').toString('utf8');
  await retainOwnedAgentPane(process.env,runTmux);
  stage='probe';
  const result=await runProjectCodex(instructions,{onStage:value=>{stage=value},signal:controller.signal,...(sessionId?{sessionId}:{})});
  process.exitCode=result.code??1;
 }catch(error){
  if(!controller.signal.aborted){
   const key=error instanceof CodexProbeError?error.stage:stage;
   const cause=error instanceof CodexProbeError?error.cause:error;
   const code=cause instanceof Error && 'code' in cause ? cause.code : null;
   const suffix=typeof code==='string' && ['ENOENT','EACCES','EPERM','E2BIG','EAGAIN','ENOMEM','EMFILE','ENFILE','ENOSPC','ETIMEDOUT','ECONNREFUSED'].includes(code)?' ('+code+')':'';
   console.error(`[${key}]${suffix} ${failures[key]}`);
  }
  process.exitCode=1;
 }
 finally{for(const signal of ['SIGHUP','SIGTERM','SIGINT'] as const)process.off(signal,stop);}
}
