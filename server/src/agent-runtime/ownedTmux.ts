import {stat} from 'node:fs/promises';
import {AgentLaunchNotCreatedError} from './cliLaunch.js';
import { assertRequestAuthority } from '../requestAuthority.js';
import { parseTmuxRows, tmuxFormat } from '../tmux/format.js';
import type { ProjectAgentCarrier, CarrierObservation } from '../projectTask/agentLaunch.js';
import type { ProjectAgentLaunchIntent } from '../projectTask/agentLaunchStore.js';
import type { PreparedAgentLaunch } from './cliLaunch.js';
export function createOwnedAgentTmux(run:(args:string[])=>Promise<string>):ProjectAgentCarrier {
 async function read(intent:ProjectAgentLaunchIntent):Promise<CarrierObservation>{
  try {
   // pid/start_time are server-scoped tmux facts, independent of workspace's lazy logical UUID.
   const epoch=(await run(['display-message','-p','#{pid}:#{start_time}'])).trim();
   if(!/^\d+:\d+$/.test(epoch))return {kind:'unknown'};
   if(intent.target && intent.target.epoch!==epoch)return {kind:'mismatch'};
   const sessions=parseTmuxRows(await run(['list-sessions','-F',tmuxFormat(['session_id','session_name'])]),2,'owned session');
   const rows=sessions.filter(row=>row[1]===intent.sessionName);
   if(!rows.length)return {kind:'missing'};
   if(rows.length!==1 || !/^\$\d+$/.test(rows[0]![0]!))return {kind:'mismatch'};
   const sessionId=rows[0]![0]!;
   for(const [key,value] of [['HANDMUX_PROJECT_OWNER',intent.ownerToken],['HANDMUX_PROJECT_ROLE',intent.roleId],['HANDMUX_PROJECT_OPERATION',intent.operationId]]) {
    const env=(await run(['show-environment','-t',sessionId,key!])).trim();
    if(env!==`${key}=${value}`)return {kind:'mismatch'};
   }
   const panes=parseTmuxRows(await run(['list-panes','-s','-t',sessionId,'-F',tmuxFormat(['window_id','pane_id','pane_dead','pane_pid'])]),4,'owned pane');
   if(panes.length!==1)return {kind:'mismatch'};
   const [windowId,paneId,dead,pid]=panes[0]!;
   if(!windowId || !/^@\d+$/.test(windowId) || !paneId || !/^%\d+$/.test(paneId) || !pid || !/^\d+$/.test(pid))return {kind:'unknown'};
   const target={epoch,sessionId,sessionName:intent.sessionName,windowId,paneId,runnerPid:Number(pid)};
   if(intent.target && (intent.target.sessionId!==sessionId || intent.target.windowId!==windowId || intent.target.paneId!==paneId || intent.target.runnerPid!==target.runnerPid))return {kind:'mismatch'};
   return {kind:'owned',target,dead:dead==='1'};
  }catch(error){
   // A missing server is definite absence only for an already observed carrier. Other errors are unknown.
   const message=error instanceof Error?error.message:'';
   if(intent.target && /no server running|no sessions|error connecting to .*No such file/.test(message))return {kind:'missing'};
   return {kind:'unknown'};
  }
 }
 return {read,async create(intent:ProjectAgentLaunchIntent,launch:PreparedAgentLaunch,beforeCreate?:()=>Promise<void>){
  assertRequestAuthority();
  try { if (!(await stat(intent.cwd)).isDirectory()) throw new Error('not directory'); }
  catch { throw new AgentLaunchNotCreatedError('Project directory is unavailable'); }
  await beforeCreate?.();
  assertRequestAuthority();
  await run(['new-session','-d','-s',intent.sessionName,'-c',intent.cwd,
   '-e',`HANDMUX_PROJECT_OWNER=${intent.ownerToken}`,'-e',`HANDMUX_PROJECT_ROLE=${intent.roleId}`,
   '-e',`HANDMUX_PROJECT_OPERATION=${intent.operationId}`,launch.executable,...launch.args]);
  return read(intent);
 }};
}

/** Executed by the fixed runner before native startup. A failed child remains inspectable/retryable. */
export async function retainOwnedAgentPane(env:NodeJS.ProcessEnv,run:(args:string[])=>Promise<string>):Promise<void> {
 const pane=env.TMUX_PANE;const owner=env.HANDMUX_PROJECT_OWNER;
 if(!pane || !/^%\d+$/.test(pane) || !owner || !env.HANDMUX_PROJECT_OPERATION || !env.HANDMUX_PROJECT_ROLE)throw new Error('Owned carrier identity unavailable');
 const session=(await run(['display-message','-p','-t',pane,'#{session_id}'])).trim();
 if(!/^\$\d+$/.test(session))throw new Error('Owned carrier identity unavailable');
 for(const key of ['HANDMUX_PROJECT_OWNER','HANDMUX_PROJECT_OPERATION','HANDMUX_PROJECT_ROLE']) {
  if((await run(['show-environment','-t',session,key])).trim()!==`${key}=${env[key]}`)throw new Error('Owned carrier identity changed');
 }
 await run(['set-option','-w','-t',pane,'remain-on-exit','on']);
}
