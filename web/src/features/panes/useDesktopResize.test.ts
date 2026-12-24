import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,renderHook} from '@testing-library/react';
import {useDesktopResize} from './useDesktopResize.js';

const api = vi.hoisted(() => ({getPanes:vi.fn(),resizeRexGrid:vi.fn(),resizePane:vi.fn()}));
const toast = vi.hoisted(() => ({warning:vi.fn(),error:vi.fn()}));
vi.mock('../../api.js',() => ({ ...api, ApiError:Error }));
vi.mock('../../overlays/Toast.js',() => ({useToast:()=>toast}));

function panes(width:number) {
  const beforeRatio = width/160;
  return ['a','b'].map((id,i)=>({id,width:i?160-width:width,
    splitRatios:{width:{id:'divider',ratio:i?1-beforeRatio:beforeRatio,beforeRatio}}}));
}
function setup() {
  const window = {id:'w',name:'w',panes:2};
  const current = {window,windows:[window],session:{id:'s',name:'s'},paneId:'a',panes:panes(80)};
  const refresh = vi.fn();
  const revisions = new Map<string,number>();
  const {result} = renderHook(()=>useDesktopResize(current,revisions,refresh,()=>false));
  const resize = ()=>act(async()=>result.current.resize({axis:'width',pane:'a',id:'divider',delta:16}));
  return {refresh,resize};
}
beforeEach(()=>{
  vi.resetAllMocks();
  api.getPanes.mockResolvedValueOnce(panes(80));
  api.resizeRexGrid.mockResolvedValue({dividers:[{id:'divider',expectedRatio:90/160}]});
});
afterEach(cleanup);

describe('desktop divider writes',()=>{
  it('validates each Rex batch and reads back actual dimensions',async()=>{
    const {refresh,resize} = setup();
    api.getPanes.mockResolvedValueOnce(panes(90)).mockResolvedValueOnce(panes(96));
    await resize();
    expect(api.resizeRexGrid.mock.calls.map(([,change])=>change.delta)).toEqual([10,6]);
    expect(refresh).toHaveBeenCalledWith('w',panes(96));
  });
  it.each(['member','ratio','owner'])('stops if %s changes before the next batch',async kind=>{
    const {refresh,resize} = setup();
    const next = panes(kind==='ratio'?94:90);
    if(kind==='member')next.pop();
    if(kind==='owner')Object.assign(next[0]!,{splitSizeOwner:{dividerIds:['divider']}});
    api.getPanes.mockResolvedValueOnce(next);
    await resize();
    expect(api.resizeRexGrid).toHaveBeenCalledOnce();
    expect(api.getPanes).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledWith('w',next);
    expect(toast.warning).toHaveBeenCalledOnce();
  });
  it('rejects stale geometry before the first write',async()=>{
    api.getPanes.mockReset().mockResolvedValue(panes(84));
    const {refresh,resize} = setup();
    await resize();
    expect(api.resizeRexGrid).not.toHaveBeenCalled();
    expect(api.getPanes).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith('w',panes(84));
  });
});
