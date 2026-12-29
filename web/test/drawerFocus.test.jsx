import {act, cleanup, fireEvent, render, renderHook} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {useDrawerFocus} from '../src/interaction/useDrawerFocus.js';

afterEach(cleanup);

function setup(options = {}) {
  render(<div className="app"><div className="pane-surface-page terminal-page" /></div>);
  const focusTerminal = vi.fn();
  const props = {desktop:true, drawerOpen:false, blocked:false, paneId:'%1', writable:true, focusTerminal, ...options};
  const {result,rerender} = renderHook(useDrawerFocus, {initialProps:props});
  return {focusTerminal, select:promise=>result.current(promise), update:next=>rerender({...props,...next})};
}

it('waits for the temporary drawer to close and consumes the request once', async () => {
  const {focusTerminal,select,update} = setup({drawerOpen:true});
  await act(async()=>{await select(Promise.resolve(true));});
  expect(focusTerminal).not.toHaveBeenCalled();
  update({drawerOpen:false});
  update({drawerOpen:false,paneId:'%2'});
  expect(focusTerminal).toHaveBeenCalledTimes(1);
});

it('ignores late completions after a newer selection or user interaction', async () => {
  const {focusTerminal,select} = setup();
  let finish;
  const first = select(new Promise(resolve=>{finish=resolve;}));
  await act(async()=>{await select(Promise.resolve(true));});
  await act(async()=>{finish(true);await first;});
  for (const interrupt of [fireEvent.pointerDown,fireEvent.keyDown]) {
    await act(async()=>{
      const next = select(Promise.resolve(true));
      interrupt(document.body);
      await next;
    });
  }
  expect(focusTerminal).toHaveBeenCalledTimes(1);
});

it.each([{desktop:false},{blocked:true},{writable:false},{paneId:undefined}])(
  'does not replay a blocked request on a later refresh (%j)', async options => {
    const {focusTerminal,select,update} = setup(options);
    await act(async()=>{await select(Promise.resolve(true));});
    update({desktop:true,blocked:false,writable:true,paneId:'%1'});
    await act(async()=>{await select(Promise.resolve(false));});
    expect(focusTerminal).not.toHaveBeenCalled();
  });
