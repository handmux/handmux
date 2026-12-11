import {beforeEach,expect,it,vi} from 'vitest';
const tmux=vi.hoisted(()=>({commands:[] as string[][],output:'',afterLoad:()=>{}}));
vi.mock('node:child_process',()=>({execFile:(_bin:string,[flag,...args]:string[],_options:unknown,callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
 expect(flag).toBe('-u');
 tmux.commands.push(args);const stdin={on:()=>{},end:()=>{tmux.afterLoad();queueMicrotask(()=>callback(null,'',''));}};
 if(args[0]!=='load-buffer')queueMicrotask(()=>callback(null,tmux.output,''));return {stdin};
}}));
import {listSessions,runPaneCommand,sendEnter,sendText} from '../src/tmux/commands.js';
import {serializePaneInput} from '../src/paneInput.js';
import {createProjectTerminalTmux} from '../src/projectTask/terminalTmux.js';
import type {ProjectTerminalIntent} from '../src/projectTask/terminals.js';
beforeEach(()=>{tmux.commands=[];tmux.output='';tmux.afterLoad=()=>{}});
it('marks terminal and Agent owned sessions without inventing a role for terminals',async()=>{
 tmux.output='\\$1|ordinary|||||\n\\$2|hm-a-op|role||||\n\\$3|hm-t-op||terminal|||\n';
 expect(await listSessions()).toEqual([{id:'$1',name:'ordinary'},{id:'$2',name:'hm-a-op',projectOwned:true},{id:'$3',name:'hm-t-op',projectOwned:true}]);
});
it('rechecks owned authority after loading text and never pastes it into a replaced terminal',async()=>{
 let authorized=true;tmux.afterLoad=()=>{authorized=false};
 await expect(runPaneCommand('%1','echo hi',async()=>{if(!authorized)throw Error('ownership changed')})).rejects.toThrow('ownership changed');
 expect(tmux.commands.some(args=>args[0]==='paste-buffer'||args[0]==='send-keys')).toBe(false);
});
const now = new Date(0).toISOString();
const startupIntent: ProjectTerminalIntent = {
  terminal: {id:'terminal',projectId:'project',name:'debug',description:'',cwd:'/tmp',version:1,createdAt:now,updatedAt:now},
  requestId:'request',operationId:'operation',ownerToken:'owner',sessionName:'hm-t-operation',cwd:'/tmp',cmd:'echo startup',phase:'observed',cmdPhase:'dispatched',
  target: {epoch:'12:100',sessionId:'$2',sessionName:'hm-t-operation',windowId:'@2',paneId:'%2',runnerPid:40},
};

function createStartupCarrier(readMode: () => string) {
 return createProjectTerminalTmux(async args => {
  if (args[0] === 'list-panes') return '12|100|\\$2|hm-t-operation|@2|\\%2|0|40|1|1|0|owner|terminal|operation';
  if (args.join(' ') === 'display-message -p -t %2 #{pane_in_mode}') return readMode();
  throw new Error(`Unexpected tmux command: ${args.join(' ')}`);
 });
}

it('keeps startup command input behind an interactive paste and its Enter on the same pane', async () => {
 const operations = createStartupCarrier(() => '0');
 let markPasted!: () => void;
 let releaseEnter!: () => void;
 const pasted = new Promise<void>(resolve => { markPasted = resolve; });
 const allowEnter = new Promise<void>(resolve => { releaseEnter = resolve; });
 const interactive = serializePaneInput('%2', async () => {
  await sendText('%2', 'echo interactive');
  markPasted();
  await allowEnter;
  await sendEnter('%2');
 });
 await pasted;
 const startup = operations.command(startupIntent, 'echo startup', async () => {});
 await new Promise<void>(resolve => setImmediate(resolve));
 releaseEnter();
 await Promise.all([interactive, startup]);
 expect(tmux.commands.map(args => args[0]).filter(op => op === 'paste-buffer' || op === 'send-keys'))
  .toEqual(['paste-buffer', 'send-keys', 'paste-buffer', 'send-keys']);
});

it('preserves copy mode opened while loading a project startup command', async () => {
 let mode = '0';
 const carrier = createStartupCarrier(() => mode);
 tmux.afterLoad = () => { mode = '1'; };
 await expect(carrier.command(startupIntent, 'echo startup', async () => {})).rejects.toThrow('Terminal pane input mode could not be confirmed');
 expect(tmux.commands.map(args => args[0])).toEqual(['load-buffer', 'delete-buffer']);
});
