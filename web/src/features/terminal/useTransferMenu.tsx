import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { getSessionTopology, type TmuxSession } from '../../api.js';
import { sameOwner, siblingLabels } from '../../components/desktopNavigationOrder.js';
import { ChevronRightIcon } from '../../components/icons.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { wrapModalTab } from '../../hooks/useModalFocusTrap.js';
import { t } from '../../i18n';
import { terminalSessionLabel } from '../../terminalSessions.js';
import type { HostWindow } from '../../workspace/types.js';
import { acceptsWindow, LastWindowConfirmation, type WindowTransfer } from './windowTransfer.js';
import type { useTerminalManagement } from './useTerminalManagement.js';

type Windows = ReturnType<typeof useTerminalManagement>['windowManagement'];

export function useTransferMenu(managed: HostWindow | null, windows: Windows, close: () => void) {
  const { bound, desktop, transferDrawerWindow } = windows;
  const owner = managed?.managementOwner;
  const source = managed?.manageSession;
  const sessions = managed?.transferSessions;
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState<WindowTransfer | null>(null);
  const opener = useRef<HTMLSpanElement>(null);
  const [counts, setCounts] = useState<Map<string, number> | null>(null);

  // Freeze the displayed owners before showing any actions. Loading counts later
  // must never move the menu buttons around or replace a same-named session.
  const targets = useMemo(() => {
    if (!source || !sessions || !bound.includes(source.name) || !sessions.some(row => sameOwner(row, source))) return [];
    const byName = new Map(sessions.map(session => [session.name, session]));
    return bound.flatMap(name => {
      const target = byName.get(name);
      return target && acceptsWindow(source, target) ? [target] : [];
    });
  }, [source, sessions, bound]);
  useEffect(() => {
    setChoosing(false);
    setPending(null);
  }, [owner, targets]);

  const open = choosing && !!managed && !!source && targets.length > 0;
  const back = () => setChoosing(false);
  useBackButton(open, back);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void getSessionTopology(targets.map(session => session.id)).then(rows => {
      if (!live) return;
      const result = new Map<string,number>();
      for (const target of targets) {
        const row = rows.find(item => sameOwner(item.session,target));
        if (row) result.set(target.id,row.windows.length);
      }
      setCounts(result);
    }).catch(() => { if (live) setCounts(new Map()); });
    return () => { live = false; };
  }, [open, targets]);

  const commit = (move: WindowTransfer, last: boolean) => {
    setPending(null);
    setChoosing(false);
    close();
    void transferDrawerWindow(move.source, move.target, move.window, undefined, last);
  };
  const select = (target: TmuxSession) => {
    if (!source || !managed) return;
    const { id, name, panes } = managed;
    const move = {source, target, window:{id, name, panes}, before:undefined};
    if (managed.manageSessionWindows?.length === 1) setPending(move);
    else commit(move, false);
  };
  const available = targets.filter(session => counts?.has(session.id));
  const labels = siblingLabels(available,terminalSessionLabel);
  const list = !counts ? <p className="settings-hint" role="status">{t('common.loading')}</p>
    : !available.length ? <p className="settings-hint" role="alert">{t('app.transferUnavailable')}</p>
    : available.map(target => <button key={target.id} type="button" className="sheet-action window-transfer-target"
        onClick={() => select(target)}>
        <span>{labels.get(target.id)}</span><small>{counts.get(target.id)}</small>
      </button>);
  const title = t('app.transferTo');
  return {
    actions: targets.length ? [{
      key:'transfer',
      ...(desktop && {submenuOpen:open}),
      label:<span className="window-transfer-open" ref={opener}>{title}<ChevronRightIcon /></span>,
      onClick:() => { setCounts(null); setChoosing(true); },
    }] : [],
    mobile: open && !desktop ? {title, list, back} : null,
    overlays: <>
      {open && desktop && <TransferSubmenu opener={opener} back={back}>{list}</TransferSubmenu>}
      {open && pending && <LastWindowConfirmation move={pending} onCancel={() => setPending(null)}
        onMove={() => commit(pending,true)} />}
    </>,
  };
}

function TransferSubmenu({opener, back, children}: {
  opener: RefObject<HTMLSpanElement>;
  back: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const trigger = opener.current?.closest('button');
    const parent = trigger?.closest('.action-sheet');
    const menu = panel.current;
    if (!menu || !trigger || !parent) return;
    const place = () => {
      const { left, right } = parent.getBoundingClientRect();
      const top = trigger.getBoundingClientRect().top;
      const x = right + menu.offsetWidth + 12 <= window.innerWidth ? right + 4 : left - menu.offsetWidth - 4;
      menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(top, window.innerHeight - menu.offsetHeight - 8)) + 'px';
    };
    place();
    menu.focus({preventScroll:true});
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    observer?.observe(menu);
    window.addEventListener('resize',place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize',place);
      trigger.focus({preventScroll:true});
    };
  }, [opener]);
  useLayoutEffect(() => {
    const menu = panel.current;
    if (menu && document.activeElement === menu) menu.querySelector('button')?.focus({preventScroll:true});
  }, [children]);
  return <div className="window-transfer-layer" onClick={event => { if (event.currentTarget === event.target) back(); }}>
    <div role="dialog" aria-modal="true" aria-label={t('app.transferTo')} className="window-transfer-submenu"
      ref={panel} tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Tab') wrapModalTab(event.currentTarget,event);
        if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); back(); }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        const rows = [...event.currentTarget.querySelectorAll('button')];
        if (!rows.length) return;
        const index = rows.findIndex(button => button === event.target);
        rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
      }}>
      {children}
    </div>
  </div>;
}
