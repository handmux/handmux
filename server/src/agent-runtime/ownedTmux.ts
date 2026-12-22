import type { TmuxPaneSnapshot } from '../tmux/paneSnapshot.js';
import {createOwnedProjectTmux} from './ownedProjectTmux.js';
import {createPaneAdoption,originalPaneObservation} from './adoptPane.js';
import {isTmuxServerAbsent} from '../tmux/format.js';
import type {ProjectAgentCarrier} from '../projectTask/agentLaunch.js';
import type {ProjectAgentLaunchIntent} from '../projectTask/agentLaunchStore.js';
export function createOwnedAgentTmux(run:(args:string[], signal?: AbortSignal)=>Promise<string>,snapshot?:TmuxPaneSnapshot):ProjectAgentCarrier {
 const shared=createOwnedProjectTmux(run,'HANDMUX_PROJECT_ROLE','hm-a-',snapshot);
 const owned=(intent:ProjectAgentLaunchIntent)=>({...intent,identityId:intent.roleId,source:intent.adoption?.operationId===intent.operationId ? intent.adoption.source : undefined});
 return {
  async readLaunchEnvironment(keys,options){
   // A detached new-session inherits global values, with update-environment overrides
   // from this tmux client. Read only the names requested by the provider.
   if(keys.some(key=>!/^[A-Z_][A-Z0-9_]*$/.test(key)))throw Error('Invalid launch environment name');
   const session=options && 'tmuxSession' in options ? options.tmuxSession : undefined;
   if(session!==undefined && !/^\$\d+$/.test(session))throw Error('Invalid launch session');
   const read = (args: string[]) => {
    options?.signal?.throwIfAborted();
    return options?.signal ? run(args, options.signal) : run(args);
   };
   let updated:string[];
   try{updated=session ? [] : (await read(['show-options','-gv','update-environment'])).trim().split(/\s+/);}
   catch(error){
    // A new tmux server starts with its client's environment. Never assume this for stop checks.
    const stderr=error instanceof Error && 'stderr' in error ? error.stderr : undefined;
    if(!options || !('allowAbsentServer' in options) || !(error instanceof Error) || !isTmuxServerAbsent(String(stderr || error.message)))throw error;
    return Object.fromEntries(keys.map(key=>[key,process.env[key]]));
   }
   const env:NodeJS.ProcessEnv={};
   for(const key of keys){
    // tmux spawn gives an unattached new-session client its own PATH after
    // merging global/session variables, even when update-environment omits PATH.
    if((key==='PATH' && process.env.PATH!==undefined) || updated.includes(key)){
     env[key]=process.env[key];continue;
    }
    // Existing sessions override global variables, including explicit removals.
    let line='';
    for(const scope of session ? [['-t',session],['-g']] : [['-g']]){
     try{line=(await read(['show-environment',...scope,key])).replace(/\n$/,'');break;}
     catch(error){
      if(!(error instanceof Error) || error.message.trim()!==`unknown variable: ${key}`)throw error;
     }
    }
    if(!line || line===`-${key}`)env[key]=undefined;
    else if(line.startsWith(key+'=') && !/[\r\n]/.test(line))env[key]=line.slice(key.length+1);
    else throw Error('Invalid launch environment value');
    if(env[key]!==process.env[key] && updated.some(pattern=>{
     // A literal prefix rules out unrelated wildcards. For possible matches use
     // neither source unless they agree, across tmux versions and pattern dialects.
     return !/^[A-Za-z0-9_]*$/.test(pattern) && key.startsWith(pattern.match(/^[A-Za-z0-9_]*/)?.[0]??'');
    }))throw Error('Launch environment is ambiguous');
   }
   return env;
  },
  read:async (intent,includeActivity)=>originalPaneObservation(owned(intent).source,await shared.read(owned(intent),includeActivity)),
  readMany:async (intents,options)=>{
   const carriers=intents.map(owned);
   return (await shared.readMany(carriers,options)).observations.map((observed,index)=>originalPaneObservation(carriers[index]?.source,observed));
  },
  adoption:createPaneAdoption(run,shared,owned),
  destroy:(intent,before,liveOnly)=>shared.destroy(owned(intent),before,liveOnly),create:(intent,launch,before)=>shared.create(owned(intent),before,launch),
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
