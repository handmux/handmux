import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DeviceKind } from '../desktopInput.js';
import { useWorkspaceLayout } from './useWorkspaceLayout.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('changes the available space without overwriting the pin preference or device', () => {
  let width = 734;
  const queries: { min: number; media: EventTarget & {matches: boolean} }[] = [];
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = Number(query.match(/min-width: (\d+)px/)?.[1]);
    const media = Object.assign(new EventTarget(), { matches: width >= min });
    queries.push({min, media});
    return media;
  });
  const resize = (value: number) => act(() => {
    width = value;
    for (const {min, media} of queries) {
      if (media.matches === (width >= min)) continue;
      media.matches = width >= min;
      media.dispatchEvent(new Event('change'));
    }
  });
  const { result, rerender } = renderHook((device: DeviceKind) => useWorkspaceLayout(device),
    {initialProps: 'tablet' as DeviceKind});
  expect(result.current).toMatchObject({tools:false, wide:false});
  resize(735);
  expect(result.current).toMatchObject({tools:true, wide:false});
  resize(1023);
  expect(result.current.wide).toBe(false);
  resize(1024);
  expect(result.current.mode).toBe('closed');
  act(() => result.current.toggle());
  expect(result.current.drawerVisible).toBe(true);
  resize(734);
  expect(result.current).toMatchObject({tools:false, drawerVisible:false});
  resize(1024);
  expect(result.current.mode).toBe('pinned');
  rerender('mobile');
  expect(result.current).toMatchObject({tools:false, wide:false, drawerVisible:false});
  rerender('tablet');
  expect(result.current.mode).toBe('pinned');
});
