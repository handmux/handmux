// Fixed internal entrypoint for an atomically owned tmux carrier. Do not route through the public CLI:
// its legacy hook migration is a user-config mutation and is not part of launching a project role.
import {runProjectCodex} from './codexCliLaunch.js';
import {retainOwnedAgentPane} from '../agent-runtime/ownedTmux.js';
import {runTmux} from '../tmux/commands.js';
const encoded=process.argv[2];
if(!process.env.TMUX_PANE || !process.env.HANDMUX_PROJECT_OWNER || !encoded || process.argv.length!==3){
 process.exitCode=1;
}else{
 try{
  const instructions=Buffer.from(encoded,'base64').toString('utf8');
  await retainOwnedAgentPane(process.env,runTmux);
  const result=await runProjectCodex(instructions);
  process.exitCode=result.code??1;
 }catch{console.error('Agent could not start. Check the native installation and sign-in, then retry from the project.');process.exitCode=1}
}
