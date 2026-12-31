import { afterEach, expect, it, vi } from 'vitest';
import { executeTransfer, movedPaneAddress } from '../src/features/terminal/executeWindowTransfer.js';
import {
  getIdeas, setIdeas, getLastPane, remember, pushRecent, getRecent,
  addGitDir, addGitRepos, getGitDirs, getGitRepos, getBrowseDir, setBrowseDir, getPreviewDir, setPreviewDir,
  getDockMode, setDockMode, getPaneBase, setPaneBase, getInboxSeen, markInboxSeen,
} from '../src/storage.js';
import { cmdScope, loadFavs, saveFavs } from '../src/favStore.js';
import { tmuxIdeaKey, windowIdeaKey } from '../src/features/ideas/windowIdentity.js';
import type { TmuxSessionTopology } from '../src/api.js';

const source = { id:'$1',name:'src',epoch:'one' };
const target = { id:'$2',name:'dst',epoch:source.epoch };
const win = { id:'@1',name:'dev',panes:1,paneList:[{id:'%5'}] };
const other = { id:'@2',name:'dev',panes:1 };
const first = [{session:source,windows:[win]},{session:target,windows:[other]}];
const final = [{session:target,windows:[other,win]}];
const idea = [{id:'1',text:'note'}];
const draft = (s:string,w:string,p:string,epoch:string|null=source.epoch) =>
  'tw_terminal_draft:'+JSON.stringify([JSON.stringify(epoch ? [s,w,epoch] : [s,w]),p]);
const mockRead = (start:TmuxSessionTopology[],end:TmuxSessionTopology[]) =>
  vi.fn().mockResolvedValueOnce(start).mockResolvedValueOnce(end);
afterEach(()=>{ vi.restoreAllMocks(); localStorage.clear(); });

it.each([true,false])('isolates same-name ideas when moving an older window, notes present = %s', async notes=>{
  if(notes)setIdeas('src','dev',idea);
  setIdeas('dst','dev',[{id:'2',text:'other'}]);
  pushRecent('src',win.id,'pwd');
  localStorage.setItem(draft(source.id,win.id,'%5'),'typed');
  localStorage.setItem(draft(source.id,win.id,'%5',null),'legacy');
  localStorage.setItem(draft(source.id,win.id,'%5','older'),'previous instance');
  const send = vi.fn().mockResolvedValue(win.id);
  const result = await executeTransfer(source,target,win,undefined,true,mockRead(first,final),send);
  expect(send).toHaveBeenCalledOnce();
  expect(result.sourceGone).toBe(true);
  expect(getIdeas('dst',tmuxIdeaKey('dst',win,[win,other]))).toEqual(notes?idea:[]);
  expect(getIdeas('dst',tmuxIdeaKey('dst',other,[win,other]))[0]?.text).toBe('other');
  expect(getIdeas('src','dev')).toEqual([]);
  expect(localStorage.getItem(draft(source.id,win.id,'%5'))).toBeNull();
  expect(localStorage.getItem(draft(source.id,win.id,'%5',null))).toBe('legacy');
  expect(localStorage.getItem(draft(source.id,win.id,'%5','older'))).toBe('previous instance');
  expect(localStorage.getItem(draft(target.id,win.id,'%5'))).toBe('typed');
  expect(getRecent('dst',win.id)).toEqual(['pwd']);
});
it('refuses a stale last-window choice or missing insertion point', async()=>{
  const send=vi.fn();
  await expect(executeTransfer(source,target,win,undefined,false,mockRead(first,final),send)).rejects.toThrow();
  await expect(executeTransfer(source,target,win,'@unknown',true,mockRead(first,final),send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it('refuses to transfer a draft across tmux instances',async()=>{
  const replaced = {...target,epoch:'restarted'};
  const read = mockRead([{session:source,windows:[win]},{session:replaced,windows:[]}],[{session:replaced,windows:[win]}]);
  const send = vi.fn().mockResolvedValue(win.id);
  await expect(executeTransfer(source,replaced,win,undefined,true,read,send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it('verifies a lost response once and keeps Rex block identity across session addresses', async()=>{
  const a={...source,id:'rex:s:host:one',backend:'rex' as const};
  const b={...target,id:'rex:s:host:two',backend:'rex' as const};
  const p='rex:p:host:one:w:block',q='rex:p:host:two:w:block';
  const old={...win,id:'rex:w:host:one:w',paneList:[{id:p}]};
  const moved={...win,id:'rex:w:host:two:w',paneList:[{id:q}]};
  const read=mockRead([{session:a,windows:[old]},{session:b,windows:[]}],[{session:a,windows:[]},{session:b,windows:[]}])
    .mockResolvedValueOnce([{session:a,windows:[]},{session:b,windows:[moved]}]);
  const send=vi.fn().mockRejectedValue(new Error('timeout'));
  localStorage.setItem(draft(a.id,old.id,p,null),'draft');
  localStorage.setItem('tw_lens_'+p,'chat');
  setIdeas(a.name,windowIdeaKey(old),idea);
  remember({windowId:old.id,paneId:p});
  const result=await executeTransfer(a,b,old,undefined,true,read,send);
  expect(result.sourceGone).toBe(false);
  expect(result.window.id).toBe(moved.id);
  expect(send).toHaveBeenCalledOnce();
  expect(movedPaneAddress(p,moved.id)).toBe(q);
  expect(getLastPane(moved.id)).toBe(q);
  expect(localStorage.getItem('tw_lens_'+q)).toBe('chat');
  expect(localStorage.getItem(draft(b.id,moved.id,q,null))).toBe('draft');
  expect(getIdeas(b.name,windowIdeaKey(moved))).toEqual(idea);
});

function rexWindow(owner: string) {
  const session = { id: 'rex:s:host:' + owner, name: owner, backend: 'rex' as const };
  const id = 'rex:w:host:' + owner + ':win';
  const pane = 'rex:p:host:' + owner + ':win:editor';
  const shell = 'rex:p:host:' + owner + ':win:shell';
  return { session, id, pane, shell, window: { ...win, id, panes: 2, paneList: [{ id: pane }, { id: shell }] } };
}
const original = rexWindow('one'), destination = rexWindow('two');
function moveRex(from = original, to = destination) {
  const roster = (owner: typeof original) => [from, to].map(row => ({
    session: row.session, windows: owner === row ? [row.window] : [],
  }));
  return executeTransfer(from.session, to.session, from.window, undefined, true,
    mockRead(roster(from), roster(to)), vi.fn().mockResolvedValue(to.id));
}
const commands = [{ kind: 'cmd' as const, text: 'ls', enter: true }, { kind: 'cmd' as const, text: 'ls', enter: false }];

it('moves local Rex window and pane preferences in both directions, leaving unrelated contexts alone', async () => {
  const sibling = 'rex:w:host:two:other';
  saveFavs('command', [commands[0]!]);
  saveFavs(cmdScope(original.id), commands);
  setDockMode(original.pane, 'agent');
  setDockMode(original.shell, 'command');
  setPaneBase(original.shell, '/work');
  addGitRepos(original.id, ['/first', '/second']);
  addGitDir(original.id, '/repos');
  setBrowseDir(original.id, '/docs');
  setBrowseDir(sibling, '/elsewhere');
  setPreviewDir(original.id, '/dist');
  markInboxSeen(original.pane, 123);

  expect((await moveRex()).localFailed).toBe(false);
  expect(getDockMode(destination.pane)).toBe('agent');
  expect(getDockMode(destination.shell)).toBe('command');
  expect(getPaneBase(destination.shell)).toBe('/work');
  expect(getGitRepos(destination.id)).toEqual(['/first', '/second']);
  expect(getGitDirs(destination.id)).toEqual(['/repos']);
  expect(getBrowseDir(destination.id)).toBe('/docs');
  expect(getPreviewDir(destination.id)).toBe('/dist');
  expect(loadFavs(cmdScope(destination.id))).toEqual(commands);
  expect(getInboxSeen()).toEqual({ [original.pane]: 123 });
  expect(loadFavs(cmdScope(original.id))).toEqual([]);

  setDockMode(destination.shell, 'agent');
  setBrowseDir(destination.id, '/updated');
  saveFavs(cmdScope(destination.id), []);
  expect((await moveRex(destination, original)).localFailed).toBe(false);
  expect(getDockMode(original.shell)).toBe('agent');
  expect(getBrowseDir(original.id)).toBe('/updated');
  expect(loadFavs(cmdScope(original.id))).toEqual([]);
  expect(getBrowseDir(sibling)).toBe('/elsewhere');
  expect(loadFavs('command')).toEqual([commands[0]]);
});

it('preserves legacy window shortcuts and never resurrects v6 after the user emptied v7', async () => {
  localStorage.setItem('hm_favs6_' + cmdScope(original.id), JSON.stringify([{ text: 'ls', enter: true }]));
  expect((await moveRex()).localFailed).toBe(false);
  expect(loadFavs(cmdScope(destination.id))).toEqual([commands[0]]);
  saveFavs(cmdScope(destination.id), []);
  expect((await moveRex(destination, original)).localFailed).toBe(false);
  expect(loadFavs(cmdScope(destination.id))).toEqual([]);
  expect(localStorage.getItem('hm_favs7_' + cmdScope(original.id))).toBe('[]');
});

it('retains conflicting preferences and still moves unrelated settings and drafts', async () => {
  setBrowseDir(original.id, '/a');
  setBrowseDir(destination.id, '/b');
  setPreviewDir(original.id, '/dist');
  setDockMode(original.shell, 'command');
  setDockMode(destination.shell, 'agent');
  setDockMode(original.pane, 'agent');
  saveFavs(cmdScope(original.id), commands);
  saveFavs(cmdScope(destination.id), []);
  localStorage.setItem(draft(original.session.id, original.id, original.pane, null), 'note');
  expect((await moveRex()).localFailed).toBe(true);
  expect(getBrowseDir(original.id)).toBe('/a');
  expect(getBrowseDir(destination.id)).toBe('/b');
  expect(getPreviewDir(destination.id)).toBe('/dist');
  expect(getDockMode(original.shell)).toBe('command');
  expect(getDockMode(destination.shell)).toBe('agent');
  expect(getDockMode(destination.pane)).toBe('agent');
  expect(loadFavs(cmdScope(original.id))).toEqual(commands);
  expect(loadFavs(cmdScope(destination.id))).toEqual([]);
  expect(localStorage.getItem(draft(destination.session.id, destination.id, destination.pane, null))).toBe('note');
});

it('keeps source commands when saving at the new Rex address fails', async () => {
  saveFavs(cmdScope(original.id), commands);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });
  expect((await moveRex()).localFailed).toBe(true);
  expect(loadFavs(cmdScope(original.id))).toEqual(commands);
  expect(loadFavs(cmdScope(destination.id))).toEqual([]);
});

it('leaves window preferences in place when tmux keeps its runtime IDs', async () => {
  saveFavs(cmdScope(win.id), commands);
  setDockMode('%5', 'agent');
  const result = await executeTransfer(source, target, win, undefined, true, mockRead(first, final), vi.fn().mockResolvedValue(win.id));
  expect(result.localFailed).toBe(false);
  expect(loadFavs(cmdScope(win.id))).toEqual(commands);
  expect(getDockMode('%5')).toBe('agent');
});

it('does not migrate anything if a lost response cannot be verified', async()=>{
  const send=vi.fn().mockRejectedValue(new Error('timeout'));
  setIdeas('src','dev',idea);
  await expect(executeTransfer(source,target,win,undefined,true,mockRead(first,first).mockResolvedValueOnce(first),send)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(getIdeas('src','dev')).toEqual(idea);
});
it('retries only the fresh read on a transient failure after commit', async()=>{
  const read=vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(final);
  const send=vi.fn().mockResolvedValue(win.id);
  expect((await executeTransfer(source,target,win,undefined,true,read,send)).sourceGone).toBe(true);
  expect(read).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledOnce();
});
it('preserves the committed window draft even if both refresh attempts fail', async()=>{
  const read=vi.fn().mockResolvedValueOnce(first).mockRejectedValue(new Error('offline'));
  const send=vi.fn().mockResolvedValue(win.id);
  localStorage.setItem(draft(source.id,win.id,'%5'),'note');
  await expect(executeTransfer(source,target,win,undefined,true,read,send)).rejects.toThrow();
  expect(localStorage.getItem(draft(target.id,win.id,'%5'))).toBe('note');
  expect(send).toHaveBeenCalledOnce();
});

it('sends Rex bindings independently of display labels through the real API parser', async()=>{
  const instance = 'fixture';
  const ids=['9f3e281d-81b1-4dbd-bc89-dba19bbdf43f','9f3e281d-81b1-4dbd-bc89-dba19bbdf440'];
  const [a,b]=ids.map(id=>({id:'rex:s:'+instance+':'+id,backend:'rex',binding:'rex:session:'+id,name:'shared',
    capabilities:{snapshot:true,live:true,input:true,cwd:true,manage:true}}));
  const window = {...win,id:'rex:w:'+instance+':'+ids[0]+':window',paneList:[]};
  const moved = {...window,id:'rex:w:'+instance+':'+ids[1]+':window'};
  const roster=[{session:a,windows:[window]},{session:b,windows:[]}];
  const reply=(body:unknown)=>new Response(JSON.stringify(body));
  const fetch=vi.fn().mockResolvedValueOnce(reply(roster)).mockResolvedValueOnce(reply(roster))
    .mockResolvedValueOnce(reply({id:moved.id})).mockResolvedValueOnce(reply([{session:a,windows:[]},{session:b,windows:[moved]}]));
  vi.stubGlobal('fetch',fetch);
  try {
    const {getSessionTopology}=await import('../src/api.js');
    const sessions=await getSessionTopology();
    const result=await executeTransfer(sessions[0]!.session,sessions[1]!.session,window,undefined,true);
    expect(result.window.id).toBe(moved.id);
    expect(JSON.parse(fetch.mock.calls[2]![1].body)).toMatchObject({
      source:{name:a!.binding,displayName:'shared'},target:{name:b!.binding,displayName:'shared'},last:true,
    });
  } finally { vi.unstubAllGlobals(); }
});

it('retains both drafts and flags a local collision after a successful native transfer', async()=>{
  localStorage.setItem(draft(source.id,win.id,'%5'),'origin');
  localStorage.setItem(draft(target.id,win.id,'%5'),'already here');
  const result=await executeTransfer(source,target,win,undefined,true,mockRead(first,final),vi.fn().mockResolvedValue(win.id));
  expect(result.localFailed).toBe(true);
  expect(localStorage.getItem(draft(source.id,win.id,'%5'))).toBe('origin');
  expect(localStorage.getItem(draft(target.id,win.id,'%5'))).toBe('already here');
});
