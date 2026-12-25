import { useEffect, useRef, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { sameOrder } from './desktopNavigationOrder.js';

import type { TmuxSession, TmuxWindow } from '../api.js';
import { acceptsWindow, type WindowTransfer } from '../features/terminal/windowTransfer.js';

interface WindowDrop {
  session: TmuxSession;
  window?: TmuxWindow;
  expand?: () => void;
}
type Source = { group: string; id: string; order: string[]; entry: WindowDrop | undefined };
const targetSelector = '.drawer-section-heading button,.session-section-title,.session-window-row[role=button]';

function navigate(event: KeyboardEvent) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const row = event.target;
  if (!(row instanceof HTMLElement) || !row.matches(targetSelector)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(targetSelector)]
    .filter(node => node.tabIndex >= 0 && !node.closest('[inert]'));
  const index = rows.indexOf(row);
  if (index < 0) return;
  const expanded = row.getAttribute('aria-expanded');
  switch (event.key) {
    case 'ArrowUp': rows[index-1]?.focus(); break;
    case 'ArrowDown': rows[index+1]?.focus(); break;
    case 'ArrowRight':
      if (expanded === 'false') row.click();
      else if (expanded === 'true') rows[index+1]?.focus();
      break;
    case 'ArrowLeft':
      if (expanded === 'true') row.click();
      else if (!expanded) row.closest('section')?.querySelector<HTMLButtonElement>('.session-section-title')?.focus();
      else row.closest('[role=tree]')?.previousElementSibling?.querySelector('button')?.focus();
      break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
}

function menu(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest('.session-section-header,.session-window-row');
  const button = row?.querySelector<HTMLButtonElement>('.session-section-menu,.session-window-menu');
  if (!button || button.disabled) return;
  event.preventDefault();
  button.click();
}

export function useDesktopNavigation(active: boolean, transfer?: (move: WindowTransfer, last: boolean) => void) {
  const source = useRef<Source | null>(null);
  const actionPressed = useRef(false);
  const marker = useRef<HTMLElement | null>(null);
  const expandTimer = useRef<ReturnType<typeof setTimeout>>();
  const clear = () => {
    clearTimeout(expandTimer.current);
    expandTimer.current = undefined;
    marker.current?.removeAttribute('data-insert');
    marker.current = null;
  };
  const finish = () => { source.current = null; clear(); };
  useEffect(() => finish, [active]);
  const bind = (group: string, id: string, order: string[], move: ((id: string, to: number) => void) | undefined,
    entry?: WindowDrop) => {
    if (!active) return {};
    const target = (event: DragEvent<HTMLElement>) => {
      const from = source.current;
      if (!from) return;
      if (transfer && from.entry?.window && entry && acceptsWindow(from.entry.session, entry.session)) {
        const rect = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= rect.top + rect.height / 2;
        const before = entry.window ? order[order.indexOf(id) + (after ? 1 : 0)] : undefined;
        const request = {source:from.entry.session, window:from.entry.window, target:entry.session, before};
        return {
          edge: !entry.window ? 'append' : after ? 'after' : 'before',
          commit: () => transfer(request, from.order.length === 1),
        };
      }
      if (!move || from.group !== group || from.id === id || !sameOrder(from.order, order)) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientY < rect.top + rect.height / 2 ? 0 : 1;
      const start = order.indexOf(from.id);
      const end = order.indexOf(id);
      const index = end + after - (start < end ? 1 : 0);
      if (start < 0 || end < 0 || start === index) return;
      return {edge: after ? 'after' : 'before', commit: () => move(from.id, index)};
    };
    return {
      draggable: !!move || !!entry?.window,
      onPointerDownCapture(event: PointerEvent<HTMLElement>) {
        actionPressed.current = event.target instanceof Element && !!event.target.closest('.session-window-actions');
      },
      onDragStart(event: DragEvent<HTMLElement>) {
        if (actionPressed.current || (event.target instanceof Element && event.target.closest('.session-window-actions'))) {
          event.preventDefault(); return;
        }
        source.current = {group,id,order,entry};
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-handmux-navigation', 'move');
        }
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        const drop = target(event);
        if (!drop) { clear(); return; }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        if (marker.current !== event.currentTarget) {
          clear();
          marker.current = event.currentTarget;
          if (drop.edge === 'append' && entry?.expand) expandTimer.current = setTimeout(entry.expand, 500);
        }
        event.currentTarget.dataset.insert = drop.edge;
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (marker.current === event.currentTarget && !(event.relatedTarget instanceof Node
          && event.currentTarget.contains(event.relatedTarget))) clear();
      },
      onDrop(event: DragEvent<HTMLElement>) {
        const drop = target(event);
        finish();
        if (!drop) return;
        event.preventDefault();
        drop.commit();
      },
      onDragEnd: finish,
    };
  };
  return {bind, controls: active ? {onKeyDown:navigate, onContextMenu:menu} : {}};
}
