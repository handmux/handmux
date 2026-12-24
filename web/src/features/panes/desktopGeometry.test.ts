import { describe, expect, it } from 'vitest';
import { desktopGeometry, resizeIntent } from './desktopGeometry.js';

describe('desktop window geometry', () => {
  it('keeps real unequal positions and nested divider spans, converting pixels to columns or rows', () => {
    const panes = [
      { id: '%1', left: 0, top: 0, width: 60, height: 41 },
      { id: '%2', left: 61, top: 0, width: 40, height: 15 },
      { id: '%3', left: 61, top: 16, width: 40, height: 25 },
    ];
    const { cells, dividers } = desktopGeometry(panes);
    expect(cells[0]?.width).toBeCloseTo(60.5 / 101);
    expect(cells[1]?.x).toBeCloseTo(60.5 / 101);
    expect(dividers).toHaveLength(2);
    const horizontal = dividers.find(d => d.axis === 'height')!;
    expect(horizontal.start).toBeCloseTo(60.5 / 101);
    expect(resizeIntent(horizontal, 0.5)).toEqual({ pane: '%2', axis: 'height', size: 20 });
    expect(resizeIntent(dividers.find(d => d.axis === 'width')!, 0.5)).toEqual({pane:'%1',axis:'width',size:50});
  });
  it('uses normalized Rex geometry and the divider owner, respecting client-owned grid locks', () => {
    const panes = [
      { id: 'rex:p:1', width: 90, layout: {x:0,y:0,width:.6,height:1,layer:0}, splitRatios:{width:{ id:'s',beforeRatio:.6,ratio:.6 }} },
      { id: 'rex:p:2', width: 100, layout: {x:.6,y:0,width:.4,height:1,layer:0}, splitRatios:{width:{ id:'s',beforeRatio:.6,ratio:.4 }} },
    ];
    const result = desktopGeometry(panes);
    expect(result.cells[1]?.x).toBe(.6);
    expect(resizeIntent(result.dividers[0]!, .5)).toEqual({ pane:'rex:p:1',axis:'width',id:'s',delta:-15 });
    expect(desktopGeometry([panes[0]!, {...panes[1]!,splitSizeOwner:{dividerIds:['s']}}]).dividers[0]?.locked).toBe(true);
  });
  it('attributes nested same-axis edges to the actual Rex divider, separately for each layer', () => {
    const panes = [0,1].flatMap(layer=>[0,.5,.75].map((x,i)=>({
      id:layer+'-'+i,width:i?40:80,layout:{x,y:0,width:i?.25:.5,height:1,layer},
      splitRatios:{width:{id:layer+(i?'inner':'outer'),ratio:.5,beforeRatio:.5}},
    })));
    expect(desktopGeometry(panes).dividers.map(row=>row.id)).toEqual(['0outer','0inner','1outer','1inner']);
  });
  it('does not invent a writable split when coordinates are missing', () => {
    const result = desktopGeometry([{id:'%1'},{id:'%2'}]);
    expect(result.dividers).toEqual([]);
    expect(result.cells.map(c => c.x)).toEqual([0,.5]);
  });
  it('keeps two independent aligned dividers across stacked tmux rows separate', () => {
    const panes = [0,1,2,3].map(i => ({id:'%'+i,left:i%2*51,top:i<2?0:21,width:50,height:20}));
    const splits = desktopGeometry(panes).dividers;
    expect(splits.filter(d => d.axis === 'width')).toHaveLength(2);
    expect(splits.filter(d => d.axis === 'height')).toHaveLength(2);
  });
});
