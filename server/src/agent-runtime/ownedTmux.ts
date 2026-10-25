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
   if(!rows.length){
    if(intent.target){
     // A renamed session or a pane moved out of its carrier is not an exited Agent.
     if(sessions.some(row=>row[0]===intent.target!.sessionId))return {kind:'mismatch'};
     const panes=parseTmuxRows(await run(['list-panes','-a','-F',tmuxFormat(['pane_id','pane_pid'])]),2,'owned absence');
     if(panes.some(row=>row[0]===intent.target!.paneId || row[1]===String(intent.target!.runnerPid)))return {kind:'mismatch'};
    }
    return {kind:'missing'};
   }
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
   // A missing server proves absence for an observed carrier or an intent never dispatched.
   const message=error instanceof Error?error.message:'';
   if((intent.target || intent.phase==='prepared') && /no server running|no sessions|error connecting to .*No such file/.test(message))return {kind:'missing'};
   return {kind:'unknown'};
  }
 }
 return {read,async destroy(intent,beforeDestroy){
  const observed=await read(intent);assertRequestAuthority();
  if(observed.kind!=='owned')return observed;
  const target=observed.target;
  // Only internally generated identities enter tmux's format/command grammar. Never quote user text.
  if(!/^[a-zA-Z0-9-]+$/.test(intent.ownerToken) || !/^[a-zA-Z0-9-]+$/.test(intent.roleId)
    || !/^[a-zA-Z0-9-]+$/.test(intent.operationId) || !/^hm-a-[a-zA-Z0-9-]+$/.test(intent.sessionName)
    || !target.runnerPid)return {kind:'mismatch'};
  const facts: Array<[string,string]> = [
   ['pid',target.epoch.split(':')[0]!],['start_time',target.epoch.split(':')[1]!],
   ['session_id',target.sessionId],['session_name',intent.sessionName],
   ['window_id',target.windowId],['pane_id',target.paneId],['pane_pid',String(target.runnerPid)],
   ['session_windows','1'],['window_panes','1'],['window_linked','0'],
   ['HANDMUX_PROJECT_OWNER',intent.ownerToken],['HANDMUX_PROJECT_ROLE',intent.roleId],['HANDMUX_PROJECT_OPERATION',intent.operationId],
  ];
  const guard=facts.map(([key,value])=>`#{==:#{${key}},${value}}`).reduce((left,right)=>`#{&&:${left},${right}}`);
  await beforeDestroy();assertRequestAuthority();
  try {
   // -F runs in tmux's command queue, with no shell or async gap between guard and kill.
   await run(['if-shell','-F','-t',target.paneId,guard,`kill-session -t ${target.sessionId}`,'display-message -p handmux-owned-identity-mismatch']);
  }catch{return {kind:'unknown'}}
  assertRequestAuthority();
  // Success is authoritative absence, not command acceptance. A failed guard leaves config intact.
  return read(intent);
 },async create(intent:ProjectAgentLaunchIntent,launch:PreparedAgentLaunch,beforeCreate?:()=>Promise<void>){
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
