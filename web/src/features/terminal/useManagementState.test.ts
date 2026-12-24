import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useManagementState } from './useManagementState.js';

it('keeps pending pane edits independent of window updates and discards undo on close', () => {
  const { result } = renderHook(useManagementState);
  const window = { id: '@1', name: 'main', panes: 2, width: 100 };
  const snapshot = { sessionId: '$1', windowId: '@1', panes: [{ id: '%1', width: 50, height: 22 }] };
  act(() => {
    const state = result.current;
    state.setManageWindow(window);
    state.managePaneWindowRef.current = window.id;
    state.setManagePane('%1');
    state.setManagedPaneWidth(60);
    state.savedLayoutsRef.current.set(window.id, 'saved');
    state.setPaneResizePending(1);
  });
  act(() => result.current.applyGeometry(snapshot, [{ ...window, width: 120 }], '$1'));
  expect(result.current.managedPaneWidth).toBe(60);
  expect(result.current.manageWindow?.width).toBe(120);
  act(() => result.current.setPaneResizePending(0));
  act(() => result.current.applyGeometry(snapshot, null, '$1'));
  expect(result.current.managedPaneWidth).toBe(50);
  act(() => result.current.closePaneManagement());
  expect(result.current.savedLayoutsRef.current.has(window.id)).toBe(false);
  expect(result.current.managedPaneWidth).toBeNull();
  expect(result.current.managePane).toBeNull();
});

it('does not open a window menu for project size controls or accept another session’s geometry', () => {
  const { result } = renderHook(useManagementState);
  const window = { id: '@1', name: 'main', panes: 1, width: 80,
    manageSession: {id:'$2',name:'test'}, projectSizeOwner: { epoch: 1, menu: Symbol() } };
  act(() => result.current.setManageWindow(window));
  act(() => result.current.applyGeometry({ sessionId: '$1', windowId: '@1', panes: [] }, [{ ...window, width: 140 }], '$1'));
  expect(result.current.manageWindow).toBeNull();
  expect(result.current.windowInManagement?.width).toBe(80);
});
