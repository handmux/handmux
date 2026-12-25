import { siblingLabels } from './desktopNavigationOrder.js';
import { useEscapeLayer } from '../hooks/useEscapeLayer.js';
import { createPortal } from 'react-dom';
import './desktopWindowBar.css';
import { isRexPaneAddress, terminalPaneNavigationLabel, terminalWindowLabel } from '../terminalSessions.js';
import type { WorkspacePane, WorkspaceWindow } from '../workspace/types.js';
export type { WorkspacePane, WorkspaceWindow } from '../workspace/types.js';
import type {ReactNode} from 'react';
// One-row nav strip below the topbar: the current session's windows scroll horizontally. A window
// with a single pane is just a plain tab; the ACTIVE window with >1 panes expands inline into a
// combined "name │ ① cmd ▾" control whose tap opens a themed pane menu (reusing the .dd-menu styles
// from Dropdown). So the old always-on right-side pane <select> is gone — no pane picker clutters a
// single-pane window. Tap a tab to switch; long-press a tab to manage it (rename / delete) — that
// long-press still works on the expanded pane tab (its tap opens the menu instead of switching, since
// the window is already active). Selecting a window picks its remembered pane.
import { useRef, useLayoutEffect, useState, useEffect } from 'react';
import { useLongPress } from '../hooks/useLongPress.js';
import { NavigationMark, ChevronDownIcon, HomeIcon, CheckIcon } from './icons.jsx';
import { navigationPaneAgent } from '../paneAgents.js';
import { VIEW_LABEL } from '../inbox.js';
import type { InboxView } from '../inbox.js';
import { paneLayout, cellFit, MAP_W, MAP_H, MAP_PAD } from '../paneLayout.js';
import { t } from '../i18n';
import LensSwitch from './LensSwitch.jsx';
import { useBackButton } from '../hooks/useBackButton.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import type { PaneLayoutCell } from '../paneLayout.js';
import type { WorkspaceLens } from './LensSwitch.jsx';

type AgentMap = Readonly<Record<string, string | null | undefined>>;
type PaneInboxMap = Readonly<Record<string, InboxView | null | undefined>>;

export interface WindowBarProps {
  desktop?: boolean;
  leading?: ReactNode;
  projectHome?: {active: boolean; select: () => void};
  windows: readonly WorkspaceWindow[];
  windowsLoading?: boolean;
  windowAgents?: AgentMap;
  windowIcons?:Readonly<Record<string,ReactNode>>;
  paneAgents?: AgentMap;
  paneInboxViews?: PaneInboxMap;
  currentAgent?: string | null;
  currentWindowId: string;
  panes: readonly WorkspacePane[];
  currentPaneId: string;
  onSelectWindow: (window: WorkspaceWindow) => void;
  onSelectPane: (paneId: string) => void;
  onNewWindow: () => void;
  newWindowLabel?: string;
  newWindowDisabled?: boolean;
  managementEnabled?: boolean;
  onManageWindow: (window: WorkspaceWindow) => void;
  onManagePane?: (paneId: string) => void;
  onBeforePaneMapOpen?: (windowId: string) => void | Promise<void>;
  paneSheetOpen?: boolean;
  openMapFor?: string | null;
  onMapOpened?: () => void;
  onPaneMapOpenChange?: (open: boolean) => void;
  trackWindowId?: string | null;
  lens?: WorkspaceLens;
  onLensChange?: (lens: WorkspaceLens) => void;
  chatLensEnabled?: boolean;
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨';
const seq = (index: number): string => CIRCLED[index] ?? String(index + 1);
const paneLabel = (pane: WorkspacePane | undefined, index: number): string => `${seq(index)} ${pane ? terminalPaneNavigationLabel(pane) : ''}`;

// `agent` is the agent id running in this window; when set, its logo prefixes the tab name.
interface WindowTabProps {
  label?: string | undefined;
  window: WorkspaceWindow;
  active: boolean;
  agent?: string | null | undefined;
  icon?:ReactNode;
  onSelect: (window: WorkspaceWindow) => void;
  onManage?: ((window: WorkspaceWindow) => void) | undefined;
}

function WindowTab({ window: win, active, agent, icon, label, onSelect, onManage }: WindowTabProps) {
  const lp = useLongPress<HTMLButtonElement>(onManage ? () => onManage(win) : undefined, { onClick: () => onSelect(win) });
  return (
    <button data-win={win.id} aria-current={active || undefined} className={`win-tab ${active ? 'active' : ''}${win.panes > 1 ? ' win-multi' : ''}`} {...(onManage ? lp : { onClick: () => onSelect(win) })}
      onPointerDown={event => {
        // Selecting a tab must not hand the current terminal input's focus to a button.
        if (event.cancelable) event.preventDefault();
        if (onManage) lp.onPointerDown(event);
      }}>
      <span className="win-title">
        {icon ?? <NavigationMark agent={agent} />}
        <span className={win.panes > 1 ? 'wt-name' : undefined}>{label ?? terminalWindowLabel(win)}</span>
      </span>
      {win.panes > 1 && <span className="win-panes">{win.panes}</span>}
      {active && label !== undefined && <CheckIcon />}
    </button>
  );
}

// Active window with >1 pane: the tab carries the current pane inline and taps open the pane menu.
// Long-press = manage the window. The menu reuses Dropdown's .dd-menu / .dd-option visuals; the
// current pane is pre-selected (✓), so opening it is just "confirm or switch".
// A picked tile flashes to the selected state for this long before the switch lands + the map closes,
// so you SEE which pane you chose (an instant close gives no feedback that anything happened).
const PICK_MS = 200;
const DIMENSIONS_MIN_W = 90; // below this, dimensions would compete with seq / Agent in the top row

// One map tile. Tap = switch (onChoose); long-press = manage this pane (onManage). Its own component
// so useLongPress is a valid per-tile hook. `releasing` drives the blue-handoff on the outgoing tile.
interface PaneMapCellProps {
  cell: PaneLayoutCell;
  pane: WorkspacePane;
  cur: boolean;
  releasing: boolean;
  picking: boolean;
  agent?: string | null | undefined;
  inboxView?: InboxView | null;
  onChoose: (paneId: string) => void;
  onManage?: (paneId: string) => void;
}

function PaneMapCell({ cell, pane, cur, releasing, picking, agent, inboxView, onChoose, onManage }: PaneMapCellProps) {
  const fit = cellFit(cell); // '' | 'flat' | 'narrow' | 'tiny'
  const cmd = terminalPaneNavigationLabel(pane);
  const rex = isRexPaneAddress(pane.id);
  const columns = rex ? pane.width : cell.cols;
  const rows = rex ? pane.height : cell.rows;
  const dimensions = pane.renderable !== false && columns !== undefined && rows !== undefined ? `${columns}×${rows}` : '';
  const showDimensions = fit === '' && cell.width >= DIMENSIONS_MIN_W && dimensions;
  const lp = useLongPress<HTMLButtonElement>(() => onManage?.(cell.id), { onClick: () => onChoose(cell.id) });
  return (
    <button
      type="button"
      role="option"
      aria-selected={cur}
      aria-label={dimensions ? `${cmd}, ${dimensions}` : cmd}
      className={`pane-map-cell${pane.renderable === false ? ' is-unavailable' : ''}${cur ? ' is-current' : ''}${releasing ? ' is-releasing' : ''}${fit ? ` is-${fit}` : ''}${picking ? ' is-picking' : ''}`}
      style={{ left: `${cell.left + MAP_PAD}px`, top: `${cell.top + MAP_PAD}px`, width: `${cell.width}px`, height: `${cell.height}px`, zIndex: cell.layer }}
      {...lp}
    >
      <span className="pmc-surf">
        {fit === 'narrow' || fit === 'tiny' ? (
          <span className="pmc-seq-line">
            <span className="pmc-seq" aria-hidden="true">{seq(cell.seq)}</span>
            {inboxView && <span className={`pane-map-inbox-dot ${inboxView}`} role="img"
              aria-label={VIEW_LABEL[inboxView]} />}
          </span>
        ) : fit === 'flat' ? (
          <>
            <span className="pmc-seq" aria-hidden="true">{seq(cell.seq)}</span>
            <span className="pmc-cmd"><span className="pmc-cmd-label">{cmd}</span>{inboxView && <span className={`pane-map-inbox-dot ${inboxView}`} role="img"
              aria-label={VIEW_LABEL[inboxView]} />}</span>
          </>
        ) : (
          <>
            <span className="pmc-row">
              <span className="pmc-seq" aria-hidden="true">{seq(cell.seq)}</span>
              <NavigationMark agent={agent} />
              {showDimensions && <span className="pmc-dims" aria-hidden="true">{dimensions}</span>}
            </span>
            <span className="pmc-cmd"><span className="pmc-cmd-label">{cmd}</span>{inboxView && <span className={`pane-map-inbox-dot ${inboxView}`} role="img"
              aria-label={VIEW_LABEL[inboxView]} />}</span>
          </>
        )}
      </span>
    </button>
  );
}

function PaneListOption({ pane, index, current, agent, inboxView, onChoose, onManage }: {
  pane: WorkspacePane; index: number; current: boolean; agent?: string | null | undefined;
  inboxView?: InboxView | null | undefined; onChoose: (paneId: string) => void; onManage?: (paneId: string) => void;
}) {
  const press = useLongPress<HTMLButtonElement>(onManage ? () => onManage(pane.id) : undefined,
    { onClick: () => onChoose(pane.id) });
  return (
    <button type="button" role="option" aria-selected={current}
      className={`dd-option${current ? ' is-selected' : ''}`} {...press}>
      <span className="dd-option-label">
        <span className="dd-pane-seq" aria-hidden="true">{seq(index)}</span>
        <NavigationMark agent={navigationPaneAgent(pane, agent)} />
        <span className="dd-pane-cmd">{terminalPaneNavigationLabel(pane)}{inboxView && (
          <span className={`pane-menu-inbox-dot ${inboxView}`} role="img" aria-label={VIEW_LABEL[inboxView]} />
        )}</span>
      </span>
      {current && <span className="dd-check" aria-hidden="true">✓</span>}
    </button>
  );
}

interface PaneTabProps {
  window: WorkspaceWindow;
  icon?: ReactNode;
  panes: readonly WorkspacePane[];
  paneAgents?: AgentMap;
  paneInboxViews?: PaneInboxMap;
  currentPaneId: string;
  agent?: string | null | undefined;
  onManage?: ((window: WorkspaceWindow) => void) | undefined;
  onManagePane?: (paneId: string) => void;
  onSelectPane: (paneId: string) => void;
  onBeforePaneMapOpen?: (windowId: string) => void | Promise<void>;
  paneSheetOpen?: boolean;
  openMapFor?: string | null;
  closeMapRequest: number;
  onMapOpened?: () => void;
  onPaneMapOpenChange?: (open: boolean) => void;
}

function PaneTab({
  window: win,
  icon,
  panes,
  paneAgents = {},
  paneInboxViews = {},
  currentPaneId,
  agent,
  onManage,
  onManagePane,
  onSelectPane,
  onBeforePaneMapOpen,
  paneSheetOpen = false,
  openMapFor = null,
  closeMapRequest,
  onMapOpened,
  onPaneMapOpenChange,
}: PaneTabProps) {
  const [open, setOpen] = useState(false);
  useBackButton(open, () => setOpen(false));
  const openRef = useRef(open);
  const onPaneMapOpenChangeRef = useRef(onPaneMapOpenChange);
  openRef.current = open;
  onPaneMapOpenChangeRef.current = onPaneMapOpenChange;
  useEffect(() => {
    onPaneMapOpenChange?.(open);
  }, [open, onPaneMapOpenChange]);
  useEffect(() => {
    if (closeMapRequest > 0) setOpen(false);
  }, [closeMapRequest]);
  useEffect(() => () => {
    if (openRef.current) onPaneMapOpenChangeRef.current?.(false);
  }, []);
  // Id of the tile mid-selection (drives the .is-picking flash) until the switch commits.
  const [picking, setPicking] = useState<string | null>(null);
  const pickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pickTimer.current !== null) clearTimeout(pickTimer.current); }, []);
  // Tap a tile: give a nudge of haptic (Android; iOS Safari has no web haptic → silently ignored),
  // flash the tile selected, then commit the switch. Under reduced-motion, skip the flash and switch now.
  const choose = (id: string): void => {
    try { navigator.vibrate?.(10); } catch { /* unsupported */ }
    // If the pane-manage sheet is already open, tapping another tile re-points that sheet at the tapped
    // pane too — its title and its split/close target follow your selection, not just the viewed pane.
    if (paneSheetOpen) onManagePane?.(id);
    const reduce = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { onSelectPane(id); return; } // map stays open — outside tap closes it
    setPicking(id);
    if (pickTimer.current !== null) clearTimeout(pickTimer.current);
    pickTimer.current = setTimeout(() => {
      setPicking(null);
      onSelectPane(id); // no setOpen(false): dwell in the map to split/close next
    }, PICK_MS);
  };
  // The popup is position:fixed (anchored by measured rect), not absolute: its anchor sits inside the
  // horizontally-scrolling .windowbar-scroll, whose overflow would otherwise CLIP a normal dropdown.
  // The geometry-backed map is also portalled to <body>, because iOS WebKit can still clip a fixed
  // descendant of an overflow scroller. Recompute its viewport coordinates on scroll/resize.
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  // The pixel-accurate mosaic (null → no geometry → flat-list fallback). Its own size can grow a little
  // past the base box when a tiny pane is padded to a minimum, so the viewport clamp below uses the
  // real dims, not the base constants.
  const layout = paneLayout(panes);
  // A floating layer can cover a tiled pane completely. Keep every pane reachable through the picker.
  const layered = layout?.cells.some(cell => (cell.layer ?? 0) > 0) ?? false;
  const mapW = layout?.w ?? MAP_W;
  const mapH = (layout?.h ?? MAP_H) + (layered ? Math.min(132, panes.length * 44) : 0);
  // Anchor under the tab, then CLAMP inside the viewport so a tab near the right/bottom edge can't
  // push the fixed-position popover off-screen: pin its right edge in when it would overflow right,
  // and flip it above the tab when it would overflow the bottom. MARGIN keeps it off the very edge.
  const place = (): void => {
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    const MARGIN = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(MARGIN, Math.min(r.left, vw - mapW - MARGIN));
    let top = r.bottom + 6;
    if (top + mapH + MARGIN > vh) {
      const above = r.top - 6 - mapH;
      top = above >= MARGIN ? above : Math.max(MARGIN, vh - mapH - MARGIN);
    }
    setPos({ top, left });
  };
  // Pane metadata may refresh after the map is already visible. Re-anchor only when its outer
  // dimensions change so a freshly discovered layout cannot push the popup off-screen.
  useLayoutEffect(() => {
    if (open) place();
    // `place` intentionally reads the current render's map dimensions and anchor ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mapW, mapH]);
  const toggle = () => {
    if (open) { setOpen(false); return; }
    place(); setOpen(true);
    // Cached panes are already enough to draw a useful picker. Refresh in the background.
    if (onBeforePaneMapOpen) {
      try { void Promise.resolve(onBeforePaneMapOpen(win.id)).catch(() => {}); } catch { /* optional refresh */ }
    }
  };
  const lp = useLongPress<HTMLButtonElement>(onManage ? () => onManage(win) : undefined, { onClick: toggle });

  // "管理分屏" in the window sheet asks (by our window id) to open the map: anchor + show it, then clear
  // the request so it fires once. Only the active window mounts a PaneTab, so App switches to us first.
  useEffect(() => {
    if (openMapFor && openMapFor === win.id) {
      place();
      setOpen(true);
      onMapOpened?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openMapFor, win.id]);

  // Close on an outside tap (capture phase, beats other handlers); reposition while open — same as Dropdown.
  // EXCEPT while a pane-manage sheet is open (split/close): that sheet renders on <body>, so tapping its
  // actions/backdrop is "outside" this tab and would slam the map shut BEFORE the split/close even runs —
  // and the whole point is to keep the map open so it live-refreshes to the new layout and re-highlights
  // the pane now on screen. So suppress the outside-close entirely while the sheet is up; the sheet owns
  // its own dismissal, and normal outside-close resumes once it closes.
  useEffect(() => {
    if (!open) return undefined;
    const onDocDown = (event: PointerEvent): void => {
      if (paneSheetOpen) return;
      if (!(event.target instanceof Node)
        || (!rootRef.current?.contains(event.target) && !popupRef.current?.contains(event.target))) setOpen(false);
    };
    const reflow = (): void => place();
    document.addEventListener('pointerdown', onDocDown, true);
    window.addEventListener('scroll', reflow, true);
    window.addEventListener('resize', reflow);
    return () => {
      document.removeEventListener('pointerdown', onDocDown, true);
      window.removeEventListener('scroll', reflow, true);
      window.removeEventListener('resize', reflow);
    };
  }, [open, paneSheetOpen]);

  const options = (closeOnPick: boolean) => panes.map((pane, index) => (
    <PaneListOption key={pane.id} pane={pane} index={index} current={pane.id === currentPaneId}
      agent={paneAgents[pane.id]} inboxView={paneInboxViews[pane.id]}
      onChoose={id => {
        if (paneSheetOpen) onManagePane?.(id);
        onSelectPane(id);
        if (closeOnPick && !paneSheetOpen) setOpen(false);
      }}
      {...(onManagePane ? { onManage: onManagePane } : {})} />
  ));

  const idx = Math.max(0, panes.findIndex((p) => p.id === currentPaneId));
  const cur = panes[idx];

  return (
    <div className="wt-dd active" data-win={win.id} ref={rootRef}>
      <button
        className="win-tab active wt-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        {...(onManage ? lp : { onClick: toggle })}
      >
        <span className="win-title">
          {icon ?? <NavigationMark agent={agent} />}
          <span className="wt-name">{terminalWindowLabel(win)}</span>
        </span>
        <span className="wt-sep" aria-hidden="true">│</span>
        <span className="wt-pane">{paneLabel(cur, idx)}</span>
        <span className={`wt-caret${open ? ' open' : ''}`} aria-hidden="true"><ChevronDownIcon /></span>
      </button>
      {open && pos && (
        layout ? (
          <OverlayPortal>
            <div ref={popupRef} className="pane-map" style={{ top: pos.top, left: pos.left, width: mapW, height: mapH }}>
              <div className="pane-map-geometry" role="listbox" style={{ height: layout.h }}>
              {layout.cells.map((c) => {
                const isCur = c.id === currentPaneId;
                return (
                  <PaneMapCell
                    key={c.id}
                    cell={c}
                    pane={panes[c.seq]!}
                    cur={isCur}
                    releasing={isCur && !!picking && picking !== currentPaneId}
                    picking={picking === c.id}
                    agent={navigationPaneAgent(panes[c.seq], paneAgents[c.id])}
                    inboxView={paneInboxViews[c.id] ?? null}
                    onChoose={choose}
                    {...(onManagePane ? { onManage: onManagePane } : {})}
                  />
                );
              })}
              </div>
              {layered && <div className="pane-map-layer-options" role="listbox"
                style={{ maxHeight: mapH - layout.h }}>{options(false)}</div>}
            </div>
          </OverlayPortal>
        ) : (
          <div className="dd-menu wt-menu" role="listbox" style={{ top: pos.top, left: pos.left }}>
            {options(true)}
          </div>
        )
      )}
    </div>
  );
}

// The desktop picker stays in the title, including narrow desktop windows.
function useDesktopSlot(desktop: boolean) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setTarget(desktop ? document.getElementById('desktop-window-slot') : null);
  }, [desktop]);
  return desktop ? target : null;
}

function WindowPicker({ current, children }: { current: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<'first' | 'last' | null>(null);
  function close() {
    pendingFocus.current = null;
    setOpen(false);
  }
  function options() {
    return [...(picker.current?.querySelectorAll<HTMLButtonElement>('[data-project-home], [data-win]') ?? [])];
  }
  useEscapeLayer(open, () => {
    if (picker.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
    close();
  });
  useLayoutEffect(() => {
    const anchor = picker.current;
    const menu = anchor?.querySelector<HTMLElement>('.dd-menu');
    if (!open || !anchor || !menu) return;
    const place = () => {
      const left = anchor.getBoundingClientRect().left;
      const rightLimit = window.innerWidth - menu.offsetWidth - 8;
      menu.style.left = Math.max(8 - left, Math.min(0, rightLimit - left)) + 'px';
    };
    place();
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    resize?.observe(anchor.closest('#desktop-window-slot') ?? anchor);
    window.addEventListener('resize', place);
    return () => {
      resize?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !pendingFocus.current) return;
    const items = options();
    items[pendingFocus.current === 'last' ? items.length-1 : 0]?.focus();
    pendingFocus.current = null;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [open]);
  return (
    <div className="window-picker" ref={picker}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
        event.preventDefault();
        event.stopPropagation();
        const down = event.key === 'ArrowDown';
        if (!open) {
          pendingFocus.current = down ? 'first' : 'last';
          setOpen(true);
          return;
        }
        const items = options();
        const index = items.findIndex(item => item === event.target);
        items[index < 0 ? (down ? 0 : items.length-1) : (index + (down ? 1 : -1) + items.length) % items.length]?.focus();
      }}>
      <button type="button" ref={trigger} aria-expanded={open} className="window-picker-trigger"
        onPointerDown={event => event.preventDefault()} onClick={() => setOpen(value => !value)}>
        {current}<span className={`dd-caret${open ? ' open' : ''}`}><ChevronDownIcon /></span>
      </button>
      {open && <div className="dd-menu" onClick={event => {
        if (event.target instanceof Element && event.target.closest('button')) close();
      }}>{children}</div>}
    </div>
  );
}

export default function WindowBar({
  desktop = false,
  windowsLoading = false,
  leading, projectHome,
  windows, windowAgents = {},windowIcons={}, paneAgents = {}, paneInboxViews = {}, currentAgent, currentWindowId, panes, currentPaneId, onSelectWindow, onSelectPane, onNewWindow, onManageWindow,
  onManagePane, onBeforePaneMapOpen, paneSheetOpen = false, openMapFor = null, onMapOpened, onPaneMapOpenChange, trackWindowId,
  lens = 'terminal', onLensChange = () => {}, chatLensEnabled = false,
  newWindowLabel = t('windowbar.newWindow'), newWindowDisabled = false, managementEnabled = true,
}: WindowBarProps) {
  const slot = useDesktopSlot(desktop);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [closeMapRequest, setCloseMapRequest] = useState(0);
  const manageWindow = (window: WorkspaceWindow): void => {
    setCloseMapRequest((request) => request + 1);
    onManageWindow(window);
  };
  const previousWindowIdRef = useRef<string | null>(null);
  // While a window is being managed (its long-press menu open), keep its tab in view as the order
  // shifts underneath — a reorder can push it out of the scroll strip, and then you can't see it
  // move. No-op when nothing is tracked, so normal manual scrolling isn't hijacked.
  useLayoutEffect(() => {
    const strip = scrollRef.current;
    const previousWindowId = previousWindowIdRef.current;
    if (!strip) { previousWindowIdRef.current = null; return; }

    // Management/reorder tracking has priority over selection reveal. Both effects used to run
    // independently, which let the later current-tab reveal undo the tab position requested by
    // the management sheet.
    const targetId = trackWindowId || (
      previousWindowId !== currentWindowId ? currentWindowId : null
    );
    if (!targetId) return;
    const tab = Array.from(strip.querySelectorAll<HTMLElement>('[data-win]'))
      .find((node) => node.dataset.win === targetId);
    if (!tab) return;
    previousWindowIdRef.current = currentWindowId;
    tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: trackWindowId || previousWindowId === null ? 'auto' : 'smooth' });
  }, [currentWindowId, trackWindowId, windows, slot]);

  const agentFor = (w: WorkspaceWindow) => {
    const active = w.id === currentWindowId;
    const mappedAgent = Object.hasOwn(windowAgents, w.id) ? windowAgents[w.id]
      : active ? currentAgent || undefined : undefined;
    return active ? navigationPaneAgent(panes.find(pane => pane.id === currentPaneId), mappedAgent) : mappedAgent;
  };
  const current = windows.find(w => w.id === currentWindowId);
  const paneTab = current && panes.length > 1 ? (
    <PaneTab key={current.id} window={current} icon={windowIcons[current.id]}
      panes={panes} paneAgents={paneAgents} paneInboxViews={paneInboxViews}
      currentPaneId={currentPaneId} agent={agentFor(current)}
      onManage={managementEnabled ? manageWindow : undefined}
      {...(onManagePane ? { onManagePane } : {})}
      onSelectPane={onSelectPane}
      {...(onBeforePaneMapOpen ? { onBeforePaneMapOpen } : {})}
      paneSheetOpen={paneSheetOpen} openMapFor={openMapFor} closeMapRequest={closeMapRequest}
      {...(onMapOpened ? { onMapOpened } : {})}
      {...(onPaneMapOpenChange ? { onPaneMapOpenChange } : {})}
    />
  ) : null;
  const labels = slot ? siblingLabels(windows, terminalWindowLabel) : undefined;
  // Inline menu rows have a dedicated management button, so holding one must not
  // open a second modal while the window picker is still active.
  const tab = (w: WorkspaceWindow) => (
    <WindowTab key={w.id} label={labels?.get(w.id)} icon={windowIcons[w.id]} window={w} active={w === current}
      agent={agentFor(w)} onSelect={onSelectWindow} onManage={!slot && managementEnabled ? manageWindow : undefined} />
  );
  const add = managementEnabled && (
    <button className="win-tab win-new" onClick={onNewWindow} disabled={newWindowDisabled}
      aria-label={newWindowLabel} title={newWindowLabel}>＋</button>
  );
  if (slot) {
    const homeLabel = <><HomeIcon /><span className="window-picker-name">{t('project.page.home')}</span></>;
    return createPortal(
      <div className="windowbar" aria-busy={windowsLoading || undefined}>
        <span aria-hidden="true" className="window-path-divider">/</span>
        {windowsLoading && !projectHome ? <span>{t('common.loading')}</span> : (projectHome || windows.length > 0) && (
          <WindowPicker key={`picker-${currentWindowId}`} current={projectHome?.active ? homeLabel : current ? <>
            {windowIcons[current.id] ?? <NavigationMark agent={agentFor(current)} />}
            <span className="window-picker-name" title={labels?.get(current.id)}>{labels?.get(current.id)}</span>
          </> : t(windowsLoading ? 'common.loading' : 'drawer.sessionWindowTitle')}>
            {projectHome && <div className="window-picker-row">
              <button type="button" data-project-home="" aria-current={projectHome.active || undefined}
                className={`win-tab${projectHome.active ? ' active' : ''}`}
                onClick={() => { if (!projectHome.active) projectHome.select(); }}>
                <span className="win-title">{homeLabel}</span>
                {projectHome.active && <CheckIcon />}
              </button>
            </div>}
            {projectHome && windows.length > 0 && <hr />}
            {windowsLoading && <span>{t('common.loading')}</span>}
            {windows.map(w => (
              <div className="window-picker-row" key={w.id}>
                {tab(w)}
                {managementEnabled && <button type="button" className="window-picker-manage"
                  aria-label={`${t('app.manageWindow')} ${labels?.get(w.id)}`} title={t('app.manageWindow')}
                  onClick={() => manageWindow(w)}>⋯</button>}
              </div>
            ))}
          </WindowPicker>
        )}
      </div>, slot,
    );
  }

  return (
    <div className="windowbar">
      {leading != null && <div className="windowbar-leading">{leading}</div>}
      <div className="windowbar-scroll" ref={scrollRef} aria-busy={windowsLoading || undefined}>
        {windowsLoading && <span className="win-tab">{t('common.loading')}</span>}
        {windows.map(w => w === current && paneTab ? paneTab : tab(w))}
        {add}
      </div>
      {/* The 对话 lens is experimental (Settings opt-in): no switch until it's enabled. */}
      {chatLensEnabled && <LensSwitch value={lens} onChange={onLensChange} />}
    </div>
  );
}
