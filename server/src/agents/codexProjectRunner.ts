// Fixed internal entrypoint for an atomically owned tmux carrier. Do not route through the public CLI:
// its legacy hook migration is a user-config mutation and is not part of launching a project role.
import {NATIVE_RESUME_ARG,runProjectCodex} from './codexCliLaunch.js';
import {retainOwnedAgentPane} from '../agent-runtime/ownedTmux.js';
import {runTmux} from '../tmux/commands.js';
import {isSessionUuid} from './scanUtils.js';
const encoded=process.argv[2];
const sessionId=process.argv[3];
if(!process.env.TMUX_PANE || !process.env.HANDMUX_PROJECT_OWNER || !encoded || (encoded===NATIVE_RESUME_ARG && !sessionId)
 || (process.argv.length!==3 && process.argv.length!==4) || (sessionId!==undefined && !isSessionUuid(sessionId))){
 process.exitCode=1;
}else{
 const controller=new AbortController();
 const stop=()=>controller.abort();
 for(const signal of ['SIGHUP','SIGTERM','SIGINT'] as const)process.on(signal,stop);
 try{
  const instructions=encoded===NATIVE_RESUME_ARG ? null : Buffer.from(encoded,'base64').toString('utf8');
  await retainOwnedAgentPane(process.env,runTmux);
  const result=await runProjectCodex(instructions,{signal:controller.signal,...(sessionId?{sessionId}:{})});
  process.exitCode=result.code??1;
 }catch{if(!controller.signal.aborted)console.error('Agent could not start. Check the native installation and sign-in, then retry from the project.');process.exitCode=1}
 finally{for(const signal of ['SIGHUP','SIGTERM','SIGINT'] as const)process.off(signal,stop);}
}
