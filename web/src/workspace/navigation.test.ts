import { describe, expect, it } from 'vitest';
import { pickSelectionPane, selectionNavigationPanes, withNavigationWindows } from './navigation.js';
import { rememberRexGrid } from './paneGrid.js';

describe('workspace navigation', () => {
  it('prefers explicit selection, then the remembered pane, then the first available pane', () => {
    const panes = [{id:'a'}, {id:'b'}, {id:'c', active:true}];
    expect(pickSelectionPane(panes, 'b', 'c')).toBe('c');
    expect(pickSelectionPane(panes, 'b', 'missing')).toBe('b');
    expect(pickSelectionPane(panes, 'missing')).toBe('a');
  });

  it('keeps confirmed marks during a structure refresh only for the same command', () => {
    const previous = [{id:'p', command:'one', agent:'A'}];
    const pending = {id:'p', command:'one', agentIdentityPending:true};
    expect(selectionNavigationPanes(previous, [pending])[0]?.agent).toBe('A');
    expect(selectionNavigationPanes(previous, [{...pending, command:'two'}])[0]?.agent).toBeUndefined();
    const window = {id:'w', name:'demo', panes:1};
    const current = {session:{id:'s',name:'demo'}, window, windows:[{...window,paneList:previous}], panes:previous, paneId:'p'};
    expect(withNavigationWindows(current, [window]).window.paneList).toEqual(previous);
    expect(withNavigationWindows(current, [{...window, paneList:[{...pending,agent:null}]}]).window.paneList?.[0]?.agent).toBeNull();
  });

  it('retains the first grid size across adjustments and resets it on layout replacement', () => {
    const step = (size: number, signature: string) => ({
      dividers: [{id:'d', ratio:size / 100, expectedRatio:(size + 1) / 100}],
      layout: [{id:'d', ratio:(size + 1) / 100, signature}],
      sizes: [{block:'block:b', axis:'width' as const, size, expectedSize:size + 1}],
    });
    const first = rememberRexGrid(null, step(45,'old'));
    expect(rememberRexGrid(first, step(46,'old'))?.sizes[0]?.size).toBe(45);
    expect(rememberRexGrid(first, step(46,'new'))?.sizes[0]?.size).toBe(46);
  });
});
