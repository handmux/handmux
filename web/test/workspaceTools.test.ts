import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBrowser } from '../src/hooks/useBrowser.js';
import { useWorkspaceTools } from '../src/layout/useWorkspaceTools.js';
import { workspaceToolPresentation } from '../src/layout/workspaceToolPresentation.js';

const initial = {
  enabled: true, docked: true, settingsOpen: false, projectSettingsOpen: false, guidelineLinkOpen: false,
  filesOpen: false, gitOpen: false,
  browserOpen: false, consentOpen: false, guideline: false, expanded: false,
};

describe('workspace tool presentation', () => {
  it.each(['files', 'git', 'browser'] as const)('gives %s a history layer only on an unobscured phone', kind => {
    const requested = { ...initial, [kind + 'Open']: true, expanded: true };
    const split = workspaceToolPresentation(requested);
    expect(split.activeTool).toBe(kind);
    expect(split[kind]).toMatchObject({open: true, docked: true, ownsHistory: false});
    expect(split.toolExpanded).toBe(true);
    const phone = workspaceToolPresentation({ ...requested, docked: false });
    expect(phone.activeTool).toBeUndefined();
    expect(phone.toolExpanded).toBe(false);
    expect(phone[kind]).toMatchObject({open: true, docked: false, ownsHistory: true});
    const hidden = workspaceToolPresentation({ ...requested, docked: false, settingsOpen: true });
    expect(hidden[kind]).toMatchObject({open: false, ownsHistory: false});
  });

  it('does not let a hidden workspace retain keyboard or navigation ownership during authentication', () => {
    const request = { ...initial, enabled: false, browserOpen: true, expanded: true };
    expect(workspaceToolPresentation(request).toolExpanded).toBe(false);
    expect(workspaceToolPresentation({...request, docked: false}).browser.ownsHistory).toBe(false);
  });

  it('lets a guideline own the sheet above a docked tool without stealing its toolbar button', () => {
    const state = workspaceToolPresentation({...initial, filesOpen: true, guideline: true, gitOpen: true});
    expect(state.activeTool).toBe('git');
    expect(state.files).toEqual({open: true, docked: false, ownsHistory: true});
    expect(state.git).toEqual({open: true, docked: true, ownsHistory: false});
  });

  it('gives consent the dock without prematurely registering a browser page in history', () => {
    const request = {...initial, filesOpen: true, gitOpen: true, consentOpen: true};
    const split = workspaceToolPresentation(request);
    expect(split.activeTool).toBe('browser');
    expect(split.files.open || split.git.open).toBe(false);
    expect(split.browser).toMatchObject({consentOpen: true, open: false, ownsHistory: false});
    const phone = workspaceToolPresentation({...request, docked: false, settingsOpen: true});
    expect(phone.browser).toMatchObject({consentOpen: false, open: false, ownsHistory: false});
  });
});

describe('workspace tool coordination', () => {
  afterEach(cleanup);
  function renderTools() {
    const activateHome = vi.fn();
    const invalidateDocumentOpen = vi.fn();
    const setOpen = vi.fn(async () => true);
    const props = { owner: 'one', docked: true, browserOpen: false, navigation: 'home' };
    const view = renderHook(({owner, docked, browserOpen, navigation}) => {
      const browser = useBrowser({enabled: false});
      return useWorkspaceTools({
        enabled: true, owner, docked, navigation, projectSettingsOpen: false, visibleProjectPageId: owner, rootPath: '/' + owner, message: null,
        browser: {...browser, setOpen, open: browserOpen}, settingsOpen: false,
        invalidateDocumentOpen, activateHome, refreshDocument: vi.fn(),
      });
    }, { initialProps: props });
    return { ...view, activateHome, invalidateDocumentOpen, setOpen, props };
  }

  it('waits for browser readiness before replacing the active tool and restores split on close', () => {
    const {result, rerender, props, setOpen} = renderTools();
    act(() => result.current.openTool('git'));
    act(() => result.current.toggleExpanded());
    act(() => result.current.openTool('browser', true));
    expect(setOpen).toHaveBeenLastCalledWith(true);
    expect(result.current.activeTool).toBe('git');
    rerender({...props, browserOpen: true});
    expect(result.current.activeTool).toBe('browser');
    expect(result.current.toolExpanded).toBe(true);
    act(() => result.current.openTool('browser', true));
    expect(setOpen).toHaveBeenLastCalledWith(false);
    rerender(props);
    expect(result.current.activeTool).toBeUndefined();
    act(() => result.current.openTool('files'));
    expect(result.current.toolExpanded).toBe(false);
  });

  it('restores per-project directory choices while closing an incoming share sheet on project change', () => {
    const {result, rerender, props, activateHome, invalidateDocumentOpen} = renderTools();
    act(() => result.current.openTool('files'));
    rerender({...props, owner: 'two'});
    expect(result.current.activeTool).toBeUndefined();
    act(() => result.current.openTool('git'));
    rerender(props);
    expect(result.current.activeTool).toBe('files');
    expect(result.current.projectFiles?.path).toBe('/one');
    expect(activateHome).toHaveBeenCalledTimes(2);
    act(() => result.current.openShare());
    invalidateDocumentOpen.mockClear();
    rerender({...props, owner: 'two'});
    expect(invalidateDocumentOpen).toHaveBeenCalledOnce();
    expect(result.current.activeTool).toBe('git');
    expect(result.current.projectGit?.path).toBe('/two');
  });

  it('keeps a guideline modal scoped to its project and restores the underlying directory', () => {
    const {result, rerender, props} = renderTools();
    act(() => result.current.openTool('files'));
    act(() => {
      result.current.beginGuideline();
      expect(result.current.prepareDocument()).toBe(false);
      result.current.setFileManagerOpen(true);
    });
    expect(result.current.files.ownsHistory).toBe(true);
    act(() => result.current.closeFiles());
    expect(result.current.files).toEqual({open: true, docked: true, ownsHistory: false});
    rerender({...props, docked: false});
    expect(result.current.files.ownsHistory).toBe(true);
    rerender({...props, docked: false, navigation: 'another item'});
    expect(result.current.files.open).toBe(false);
  });
});
