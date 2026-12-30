import { expect, it, vi } from 'vitest';
import { insertAt, reorderWindows } from '../src/components/desktopNavigationOrder.js';
import type { TmuxSession } from '../src/api.js';

const session: TmuxSession = {name:'main', id:'$1', epoch:'a'};
const ids=['@1','@2','@3'];
const rows=(order: string[], owner = session) => [{session:owner, windows:order.map(id=>({id,name:id,panes:1}))}];
it('moves only visible siblings by insertion',()=>{
 expect(insertAt(['a','hidden','b','c'],['a','b','c'],'a',2)).toEqual(['b','hidden','c','a']);
 expect(insertAt(['b','a'],['a','b'],'a',1)).toBeNull();
});
it.each([session,{name:'rex:main',id:'rx:main',backend:'rex' as const}])('rechecks and swaps adjacent windows only for $id',async owner=>{
 const read=vi.fn().mockResolvedValueOnce(rows(ids,owner)).mockResolvedValueOnce(rows(['@2','@1','@3'],owner)).mockResolvedValueOnce(rows(['@2','@3','@1'],owner));
 const swap=vi.fn().mockResolvedValue(undefined);
 const result=await reorderWindows(owner,ids,'@1',2,{read,swap});
 expect(swap.mock.calls).toEqual([['@1','@2',owner],['@1','@3',owner]]);
 expect(result.map(w=>w.id)).toEqual(['@2','@3','@1']);
 expect(read).toHaveBeenCalledTimes(3);
});
it.each([session,{name:'rex:main',id:'rx:main',backend:'rex' as const}])('sends tmux neighbors in current order but moves the Rex source first for $id',async owner=>{
 const read=vi.fn().mockResolvedValueOnce(rows(ids,owner)).mockResolvedValueOnce(rows(['@2','@1','@3'],owner));
 const swap=vi.fn();
 await reorderWindows(owner,ids,'@2',0,{read,swap});
 expect(swap.mock.calls).toEqual([owner.backend==='rex'?['@2','@1',owner]:['@1','@2',owner]]);
});
it('stops before swapping stale windows or applying a second swap after remote closure',async()=>{
 for(const changed of [rows(ids,{...session,epoch:'new'}),rows(['@1','@2']),rows(['@2','@1','@3'])]){
   const swap=vi.fn(); const read=vi.fn().mockResolvedValueOnce(changed);
   await expect(reorderWindows(session,ids,'@1',2,{read,swap})).rejects.toThrow();
   expect(swap).not.toHaveBeenCalled();
 }
 const swap=vi.fn(); const read=vi.fn().mockResolvedValueOnce(rows(ids)).mockResolvedValueOnce(rows(['@2','@1']));
 await expect(reorderWindows(session,ids,'@1',2,{read,swap})).rejects.toThrow();
 expect(swap).toHaveBeenCalledOnce();
});
