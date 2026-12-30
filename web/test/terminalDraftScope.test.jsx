import React from 'react';
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TerminalDock } from '../src/features/terminal/TerminalDock.js';
import { useDesktopGridMode } from '../src/features/panes/DesktopGrid.js';
import { terminalDraftKey } from '../src/storage.js';

vi.mock('../src/features/terminal/TerminalPane.js', () => ({TerminalPane:vi.fn()}));

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const tmux = { session: { id: '$0', name: 'work', epoch: '10:12' }, window: { id: '@0' }, paneId: '%0' };
const restarted = { ...tmux, session: { ...tmux.session, epoch: '20:34' } };
const legacyKey = ({session, window, paneId}) => terminalDraftKey(JSON.stringify([session.id, window.id]), paneId);

function dock(current, { project = false, desktopInput = true, writable = true, inputFailed, serverShortcuts } = {}) {
  const target = {sessionId: current.session.id, windowId: current.window.id, paneId: current.paneId};
  return <TerminalDock projects={{projectAgent:{selection:project ? {} : null}}}
    surface={{displayWorkspace:current, liveProjectTarget:project && writable ? target : undefined,
      projectCarrierWritable:writable, projectCarrierReady:writable}}
    handles={{dockRef:{current:null},termRef:{current:{inputFailed}}}} keys={{}} authentication={{}}
    terminalInputQueue={{}} toolsHost={{}} chatRecovery={{}} workspace={{current:writable ? current : null}}
    commandHistory={{recent:[],favorites:[],onCommandSent:vi.fn()}} viewport={{}} settings={{serverShortcuts}}
    preferences={{desktopInput}} input={{}} />;
}

it('binds both desktop submissions and direct sends to the displayed tmux target and keeps rejected text', async () => {
  const inputFailed = vi.fn();
  const serverShortcuts = {command:[],chat:[{type:'text',text:'direct',enter:true}]};
  const fetch = vi.fn(async () => new Response(JSON.stringify({error:'Changed',code:'TMUX_TOPOLOGY_CHANGED'}),{status:409}));
  vi.stubGlobal('fetch',fetch);
  const view = render(dock(tmux,{project:true,inputFailed,serverShortcuts}));
  const editor = view.container.querySelector('textarea.input-text');
  fireEvent.change(editor,{target:{value:'typed'}});
  await act(async () => { fireEvent.keyDown(editor,{key:'Enter'}); });
  const chip = view.getByText('direct');
  await act(async () => { fireEvent.pointerDown(chip); fireEvent.pointerUp(chip); });
  expect(fetch.mock.calls.map(([url,options]) => [url,JSON.parse(options.body)])).toEqual(
    ['typed','direct'].map(text => ['/api/send',{pane:'%0',text,enter:true,expected:{epoch:'10:12',session:'$0',window:'@0'}}]));
  expect(inputFailed).toHaveBeenCalledWith(expect.objectContaining({code:'TMUX_TOPOLOGY_CHANGED'}));
  expect(editor.value).toBe('typed');
});

it('keeps a retained project draft through revalidation but isolates reused tmux IDs after restart', () => {
  const view = render(dock(tmux, {project:true}));
  const editor = () => view.container.querySelector('textarea.input-text');
  const original = editor();
  fireEvent.change(original, {target:{value:'old command'}});
  view.rerender(dock(tmux, {project:true, writable:false}));
  expect(editor()).toBe(original);
  view.rerender(dock({...tmux,session:{...tmux.session,name:'renamed'}}));
  expect(editor()).toBe(original);
  view.rerender(dock(restarted));
  expect(editor().value).toBe('');
  fireEvent.change(editor(), {target:{value:'new command'}});
  view.rerender(dock(tmux));
  expect(editor().value).toBe('old command');
  view.rerender(dock(restarted));
  expect(editor().value).toBe('new command');
});

it('keeps an unverified draft out of known instances and refuses unguarded desktop sends', async () => {
  const inputFailed = vi.fn();
  const fetch = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch',fetch);
  localStorage.setItem(legacyKey(tmux), 'unverified');
  const view = render(dock({...tmux,session:{id:'$0',name:'work'}},{inputFailed}));
  const editor = () => view.container.querySelector('textarea.input-text');
  expect(editor().value).toBe('');
  fireEvent.change(editor(),{target:{value:'unconfirmed'}});
  await act(async () => { fireEvent.keyDown(editor(),{key:'Enter'}); });
  expect(fetch).not.toHaveBeenCalled();
  expect(inputFailed).toHaveBeenCalledWith(expect.objectContaining({code:'TMUX_TOPOLOGY_CHANGED'}));
  expect(editor().value).toBe('unconfirmed');
  view.rerender(dock(tmux));
  expect(editor().value).toBe('');
  expect(localStorage.getItem(legacyKey(tmux))).toBe('unverified');
});

it('keeps existing Rex and touch draft keys and send payloads', async () => {
  const fetch = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch',fetch);
  const rex = {session:{id:'rex:s:h:s',name:'rex',backend:'rex'},window:{id:'rex:w:h:s:w'},paneId:'rex:p:h:s:w:b'};
  localStorage.setItem(legacyKey(rex), 'rex command');
  localStorage.setItem('tw_chat_draft', 'touch command');
  const view = render(dock(rex));
  const editor = () => view.container.querySelector('textarea.input-text');
  expect(editor().value).toBe('rex command');
  await act(async () => { fireEvent.keyDown(editor(),{key:'Enter'}); });
  view.rerender(dock(tmux,{desktopInput:false}));
  expect(editor().value).toBe('touch command');
  const send = view.container.querySelector('.input-send');
  await act(async () => { fireEvent.pointerDown(send); fireEvent.pointerUp(send); });
  expect(fetch.mock.calls.map(([,options]) => JSON.parse(options.body))).toEqual([
    {pane:rex.paneId,text:'rex command',enter:true},
    {pane:tmux.paneId,text:'touch command',enter:true},
  ]);
});

it('retains a collapsed split only for the same tmux instance', () => {
  const {result,rerender} = renderHook(current => useDesktopGridMode(current,true),
    {initialProps:{...tmux,panes:[{},{}]}});
  rerender({...tmux,panes:[{}]});
  expect(result.current).toBe(true);
  rerender({...restarted,panes:[{}]});
  expect(result.current).toBe(false);
});
