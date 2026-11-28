import {createOwnedProjectTmux} from './ownedProjectTmux.js';
import {createPaneAdoption} from './adoptPane.js';
import type {ProjectAgentCarrier} from '../projectTask/agentLaunch.js';
import type {ProjectAgentLaunchIntent} from '../projectTask/agentLaunchStore.js';
export function createOwnedAgentTmux(run:(args:string[])=>Promise<string>):ProjectAgentCarrier {
 const shared=createOwnedProjectTmux(run,'HANDMUX_PROJECT_ROLE','hm-a-');
 const owned=(intent:ProjectAgentLaunchIntent)=>({...intent,identityId:intent.roleId});
 return {
  async read(intent){
   const result=await shared.read(owned(intent));
   const source=intent.adoption?.operationId===intent.operationId ? intent.adoption.source : undefined;
   if(source && result.kind==='owned' && (source.paneId!==result.target.paneId || source.epoch!==result.target.epoch || source.runnerPid!==result.target.runnerPid))return {kind:'unknown'};
   return result;
  },
  adoption:createPaneAdoption(run,shared),
  destroy:(intent,before)=>shared.destroy(owned(intent),before),create:(intent,launch,before)=>shared.create(owned(intent),before,launch),
 };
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
