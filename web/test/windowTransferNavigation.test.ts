import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useManagementState } from '../src/features/terminal/useManagementState.js';
import { useWindowManagement } from '../src/features/terminal/useWindowManagement.js';
import { useSessionLoader } from '../src/features/session/useSessionLoader.js';
import { executeTransfer } from '../src/features/terminal/executeWindowTransfer.js';
import { addBoundSession } from '../src/storage.js';

vi.mock('../src/features/terminal/executeWindowTransfer.js',async importActual=>({
  ...await importActual<object>(),executeTransfer:vi.fn(),
}));
afterEach(()=>{vi.unstubAllGlobals();cleanup();localStorage.clear();vi.clearAllMocks();});

const source={id:'$1',name:'from'},target={id:'$2',name:'to'};
const panes=[{id:'%3'},{id:'%4'}];
const win={id:'@1',name:'dev',panes:2,paneList:panes};
const destination={session:target,windows:[win]};

it.each(['pane','window','session','background'])('respects newer navigation while moving a window (%s)',async kind=>{
  addBoundSession(target.name);
  const current={session:source,window:win,windows:[win],paneId:'%3',panes};
  const currentRef={current:kind==='background'?{...current,session:target}:current};
  const sessionSelectionRef={current:1},windowSwitchRef={current:1};
  const openSession=vi.fn().mockResolvedValue(true);
  const forgetDeletedSession=vi.fn();
  const {result}=renderHook(()=>useWindowManagement({
    management:useManagementState(),current,currentRef,sessionSelectionRef,windowSwitchRef,
    perspectiveRef:{current:'session'},pendingWindowPaneRef:{current:null},setCurrent:vi.fn(),
    openSession,forgetDeletedSession,setDrawerWindowOrderVersion:vi.fn(),handledAuth:()=>false,
  }));
  vi.mocked(executeTransfer).mockResolvedValueOnce({destination,window:win,remaining:undefined,sourceGone:true,localFailed:false});
  await act(async()=>{
    const moving=result.current.transferDrawerWindow(source,target,win,undefined,true);
    const duplicate=result.current.transferDrawerWindow(source,target,win,undefined,true);
    if (kind==='pane') { windowSwitchRef.current++; currentRef.current={...current,paneId:'%4'}; }
    if (kind==='window') { windowSwitchRef.current++; currentRef.current={...current,window:{...win,id:'@8'}}; }
    if (kind==='session') sessionSelectionRef.current++;
    expect(await moving).toBe(true);
    expect(await duplicate).toBe(false);
  });
  expect(executeTransfer).toHaveBeenCalledOnce();
  expect(forgetDeletedSession).toHaveBeenCalledOnce();
  if(kind==='pane')expect(openSession).toHaveBeenCalledWith(target,{window:win.id,pane:'%4'},expect.anything());
  else expect(openSession).not.toHaveBeenCalled();
});

it('only signals an empty Rex session for a fresh, matching roster entry',async()=>{
  const session={id:'rex:s:h:1',name:'rex:session:1',backend:'rex' as const};
  const {result}=renderHook(()=>useSessionLoader({
    workspace:{windowSwitchRef:{current:0},sessionSelectionRef:{current:1},currentRef:{current:null},
      setControlsRevision:vi.fn(),setCurrent:vi.fn()},paneRequests:{prefetchedPanesRef:{current:new WeakSet()}},
  }));
  const onEmptyRexSession=vi.fn();
  vi.stubGlobal('fetch',vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('[]')));
  await expect(result.current.openSession(session,null,{onEmptyRexSession,
    freshTopology:{sessionId:session.id,navigationEpoch:1,rows:[{session,windows:[]}]}})).rejects.toThrow('offline');
  expect(onEmptyRexSession).not.toHaveBeenCalled();
  for(const rows of [[],[{session,windows:[]}]]){
    expect(await result.current.openSession(session,null,{onEmptyRexSession,
      freshTopology:{sessionId:session.id,navigationEpoch:1,rows}})).toBe(false);
    expect(onEmptyRexSession).toHaveBeenCalledTimes(rows.length);
  }
});

it('keeps the verified tmux epoch for a private project target', async () => {
  const {result}=renderHook(()=>useSessionLoader({
    workspace:{windowSwitchRef:{current:0},sessionSelectionRef:{current:1},currentRef:{current:null},
      setControlsRevision:vi.fn(),setCurrent:vi.fn()},paneRequests:{prefetchedPanesRef:{current:new WeakSet()}},
  }));
  const session = {...source, epoch:'123:456', projectOwned:true};
  const prepared = await result.current.prepareSession(source,{window:win.id,pane:'%4'},{
    privateTarget:true, freshTopology:{sessionId:source.id,navigationEpoch:1,rows:[{session,windows:[win]}]},
  });
  expect(prepared?.workspace.session).toMatchObject(session);
});
