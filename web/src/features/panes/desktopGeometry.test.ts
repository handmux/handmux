import { describe, expect, it } from 'vitest';
import { desktopGeometry, resizeIntent } from './desktopGeometry.js';

function staggeredLeadingGroup(axis: 'width' | 'height', extra?: 'before' | 'after') {
  const offset = extra === 'before' ? 41 : 0;
  const panes = [
    { id: '%1', left: offset + 41, top: 0, width: 60, height: 41 },
    { id: '%2', left: offset + 15, top: 0, width: 25, height: 20 },
    { id: '%3', left: offset, top: 0, width: 14, height: 20 },
    { id: '%4', left: offset + 20, top: 21, width: 20, height: 20 },
    { id: '%5', left: offset, top: 21, width: 19, height: 20 },
  ];
  if (extra) panes.push({ id: '%6', left: extra === 'before' ? 0 : 102, top: 0, width: 40, height: 41 });
  return panes.map(p => axis === 'width' ? p : { id: p.id, left: p.top, top: p.left, width: p.height, height: p.width });
}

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
  it.each(['width', 'height'] as const)('equalizes the whole nested tmux group on the %s axis regardless of pane order', axis => {
    const panes = [
      { id: '%1', left: 0, top: 0, width: 60, height: 41 },
      { id: '%2', left: 61, top: 0, width: 40, height: 20 },
      { id: '%3', left: 61, top: 21, width: 20, height: 20 },
      { id: '%4', left: 82, top: 21, width: 19, height: 20 },
    ].map(p => axis === 'width' ? p : { id: p.id, left: p.top, top: p.left, width: p.height, height: p.width });
    for (const order of [panes, [...panes].reverse()]) {
      const outer = desktopGeometry(order).dividers.filter(d => d.pane === '%1' && d.axis === axis);
      expect(outer.map(d => resizeIntent(d, d.center))).toEqual([{ pane: '%1', axis, size: 50 }]);
      expect(outer[0]).toMatchObject({ start: 0, end: 1 });
      expect(resizeIntent(outer[0]!, 70.5 / 101)).toEqual({ pane: '%1', axis, size: 70 });
      expect(resizeIntent(outer[0]!, 55.5 / 101)).toEqual({ pane: '%1', axis, size: 55 });
    }
  });
  it.each(['width', 'height'] as const)('resizes a nested leading tmux group via the pane spanning its full %s', axis => {
    const panes = [
      { id: '%1', left: 41, top: 0, width: 60, height: 41 },
      { id: '%2', left: 0, top: 0, width: 40, height: 20 },
      { id: '%3', left: 20, top: 21, width: 20, height: 20 },
      { id: '%4', left: 0, top: 21, width: 19, height: 20 },
    ].map(p => axis === 'width' ? p : { id: p.id, left: p.top, top: p.left, width: p.height, height: p.width });
    for (const order of [panes, [...panes].reverse()]) {
      const splits = desktopGeometry(order).dividers.filter(d => d.axis === axis);
      const outer = splits.filter(d => Math.abs(d.position - 40.5 / 101) < 1e-8);
      expect(outer.map(d => resizeIntent(d, d.center))).toEqual([{ pane: '%2', axis, size: 50 }]);
      expect(outer[0]).toMatchObject({ start: 0, end: 1 });
      expect(resizeIntent(outer[0]!, 35.5 / 101)).toEqual({ pane: '%2', axis, size: 35 });
      expect(resizeIntent(outer[0]!, 45.5 / 101)).toEqual({ pane: '%2', axis, size: 45 });
      expect(splits.find(d => d.pane === '%4')?.start).toBeCloseTo(20.5 / 41);
    }
  });
  it('stops at the next full tmux boundary when both neighboring rows have staggered splits', () => {
    const panes = [
      { id: '%1', left: 0, top: 0, width: 60, height: 41 },
      { id: '%2', left: 61, top: 0, width: 25, height: 20 },
      { id: '%3', left: 87, top: 0, width: 14, height: 20 },
      { id: '%4', left: 61, top: 21, width: 20, height: 20 },
      { id: '%5', left: 82, top: 21, width: 19, height: 20 },
      { id: '%6', left: 102, top: 0, width: 40, height: 41 },
    ];
    const outer = desktopGeometry(panes).dividers.filter(d => d.pane === '%1' && d.axis === 'width');
    expect(outer.map(d => resizeIntent(d, d.center))).toEqual([{ pane: '%1', axis: 'width', size: 50 }]);
  });
  it.each(['width', 'height'] as const)('resizes staggered tmux splits via the final pane on the %s axis', axis => {
    const panes = staggeredLeadingGroup(axis);
    for (const order of [panes, [...panes].reverse()]) {
      const outer = desktopGeometry(order).dividers.filter(d => d.axis === axis && Math.abs(d.position - 40.5 / 101) < 1e-8);
      expect(outer.map(d => resizeIntent(d, d.center))).toEqual([{ pane: '%1', axis, size: 50 }]);
      expect(outer[0]).toMatchObject({ start: 0, end: 1 });
      expect(resizeIntent(outer[0]!, 35.5 / 101)).toEqual({ pane: '%1', axis, size: 65 });
      expect(resizeIntent(outer[0]!, 45.5 / 101)).toEqual({ pane: '%1', axis, size: 55 });
    }
    const shifted = desktopGeometry(staggeredLeadingGroup(axis, 'before')).dividers;
    const outer = shifted.filter(d => d.axis === axis && Math.abs(d.position - 81.5 / 142) < 1e-8);
    expect(outer.map(d => resizeIntent(d, d.center))).toEqual([{ pane: '%1', axis, size: 50 }]);
  });
  it.each(['width', 'height'] as const)('omits an unsafe tmux %s handle when reverse resizing would move the next edge', axis => {
    const splits = desktopGeometry(staggeredLeadingGroup(axis, 'after')).dividers.filter(d => d.axis === axis);
    expect(splits.some(d => Math.abs(d.position - 40.5 / 142) < 1e-8)).toBe(false);
    expect(splits.find(d => d.pane === '%1')?.position).toBeCloseTo(101.5 / 142);
    expect(splits.filter(d => d.pane === '%3' || d.pane === '%5')).toHaveLength(2);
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
