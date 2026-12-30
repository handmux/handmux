import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ShareDestination } from '../src/features/files/ShareDestination.js';
import { getIdeas } from '../src/storage.js';
import { takeShare } from '../src/shareIntake.js';

vi.mock('../src/shareIntake.js', () => ({clearShareFlag:vi.fn(), takeShare:vi.fn()}));
let finish: () => void;
vi.mock('../src/hooks/useUpload.js', () => ({
  useUpload: ({onPaths}:{onPaths(paths:string[]):void}) => ({
    uploadFiles: () => new Promise<void>(resolve => { finish = () => { onPaths(['/upload/report.txt']); resolve(); }; }),
  }),
}));

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null,'','/'); });
function setup() {
  history.replaceState(null,'','/?share=abc');
  const insert = vi.fn(() => true);
  const close = vi.fn();
  const props = {
    current:{session:{name:'test',id:'1'},window:{name:'work',id:'@1'},panes:[{id:'%1'}],paneId:'%1'},
    handles:{agentComposerRef:{current:{insert}},dockRef:{current:null}},
    ideas:{ideaSession:'test',ideaWin:'work',setIdeaCount:vi.fn(),setIdeaOpen:close},
    directory:{pending:false,minimize:null,resume:null,open:vi.fn()},openDrawer:vi.fn(),onAuthFail:vi.fn(),
  };
  render(<ShareDestination {...(props as unknown as ComponentProps<typeof ShareDestination>)} />);
  return {props,close,insert};
}

it('only inserts after a choice and closes a stale open ideas panel after saving the next item', async () => {
  vi.mocked(takeShare).mockResolvedValueOnce([{text:'message'},{text:'idea'}]);
  const {insert,close} = setup();
  await screen.findByText('message');
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('填入输入框'));
  expect(insert).toHaveBeenCalledWith('message');
  fireEvent.click(screen.getByText('保存为想法'));
  expect(close).toHaveBeenCalledWith(false);
  expect(getIdeas('test','work')[0]?.text).toBe('idea');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('retains a received file path if the same pane changed conversations during upload', async () => {
  vi.mocked(takeShare).mockResolvedValueOnce([{name:'report.txt',file:new File(['a'],'report.txt')}]);
  const {props,insert} = setup();
  fireEvent.click(await screen.findByText('上传并填入输入框'));
  const replacement = vi.fn(() => true);
  props.handles.agentComposerRef.current = {insert:replacement};
  await act(async () => finish());
  expect(insert).not.toHaveBeenCalled();
  expect(replacement).not.toHaveBeenCalled();
  expect(screen.getByText('/upload/report.txt')).toBeTruthy();
  fireEvent.click(screen.getByText('上传并填入输入框'));
  expect(replacement).toHaveBeenCalledWith('/upload/report.txt');
});
