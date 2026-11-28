import {beforeEach,expect,it,vi} from 'vitest';
const tmux=vi.hoisted(()=>({commands:[] as string[][],output:'',afterLoad:()=>{}}));
vi.mock('node:child_process',()=>({execFile:(_bin:string,args:string[],_options:unknown,callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
 tmux.commands.push(args);const stdin={on:()=>{},end:()=>{tmux.afterLoad();queueMicrotask(()=>callback(null,'',''));}};
 if(args[0]!=='load-buffer')queueMicrotask(()=>callback(null,tmux.output,''));return {stdin};
}}));
import {listSessions,runPaneCommand} from '../src/tmux/commands.js';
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
