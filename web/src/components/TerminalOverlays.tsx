import { PaneToolButton } from '../features/panes/PaneToolButton.js';
import { createPortal } from 'react-dom';
import { PaneToolHosts } from '../features/panes/PaneToolHosts.js';
import { useContext, useEffect, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent } from 'react';
import { shouldKeepKeyboard } from '../dockKeyboard.js';
import { expandToLines, expandToParagraph } from '../terminalSelection.js';
import type {
  TerminalSelectionActions,
  TerminalSelectionUI,
} from '../terminalSelectionController.js';
import type { ConnectionTelemetryState } from '../connectionTelemetry.js';
import type { TerminalTransport } from '../terminalTransport.js';
import { t } from '../i18n';
import LensBoot from './LensBoot.jsx';

const PAGER_STORAGE_KEY = 'tw_terminal_pager';
interface PagerPreference { expanded: boolean; position: number }
interface PagerDrag {
  pointerId: number;
  target: HTMLButtonElement;
  startX: number;
  startY: number;
  startTop: number;
  startPosition: number;
  moved: boolean;
}
function readPagerPreference(): PagerPreference {
  const fallback = { expanded: false, position: 0.5 };
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PAGER_STORAGE_KEY) || 'null');
    if (!value || typeof value !== 'object') return fallback;
    const { expanded, position } = value as Record<string, unknown>;
    return {
      expanded: typeof expanded === 'boolean' ? expanded : false,
      position: typeof position === 'number' && Number.isFinite(position) && position >= 0 && position <= 1
        ? position : 0.5,
    };
  } catch { return fallback; }
}
function savePagerPreference(value: PagerPreference): void {
  try { localStorage.setItem(PAGER_STORAGE_KEY, JSON.stringify(value)); } catch { /* optional local preference */ }
}

interface SelectionTerminal {
  cols: number;
  buffer: { active: { length: number } };
}

export interface TerminalOverlaysProps {
  desktop?: boolean;
  statusAction?: {label: string; actionLabel?: string; onAction?: () => void};
  ready: boolean;
  connectionInfo: ConnectionTelemetryState | null;
  configuredTransport: TerminalTransport;
  transportFallback: 'network' | 'unavailable' | null;
  transportOpen: boolean;
  transportNow: number;
  onTransportToggle: () => void;
  connected: boolean;
  inputFailure: 'pane-missing' | 'disconnected' | null;
  inputNotice?: string | null;
  dbgVisible: boolean;
  dbg: string;
  scrollInfo: string;
  selInfo: string;
  onResume: () => void;
  altScreen: boolean;
  clipHint: { paneRows: number; visibleRows: number } | null;
  onDismissClipHint: () => void;
  onPageScroll: (direction: 'up' | 'down') => void;
  onFitScreen: () => void;
  locateOn: boolean;
  onToggleLocate: () => void;
  selUI: TerminalSelectionUI | null;
  onCopy: () => void;
  selActionsRef: MutableRefObject<TerminalSelectionActions | null>;
  termRef: MutableRefObject<SelectionTerminal | null>;
}

function PaneStatus({ready, connected, connectionInfo, transportOpen, onTransportToggle,
  selInfo, scrollInfo, statusAction, inputNotice, inputFailure, transportFallback}: TerminalOverlaysProps) {
  const activity = selInfo || (connected && !statusAction && !inputNotice && scrollInfo);
  if (activity) return <span className="pane-activity" title={activity}>{activity}</span>;
  if (statusAction || inputNotice || inputFailure === 'pane-missing') return null;
  if (!connected) return <span className="pane-reconnecting" role="status">{t('terminal.reconnecting')}</span>;
  if (!ready || !connectionInfo) return null;
  const {mode, quality, rttMs} = connectionInfo;
  const latency = rttMs == null ? '— ms' : rttMs + ' ms';
  const label = [t(`terminal.transport_${mode}`), t(`terminal.connection_${quality}`), latency].join(' · ');
  return <PaneToolButton type="button" className="pane-connection" data-mode={mode} data-quality={quality}
    data-fallback={!!transportFallback || undefined} aria-label={label} hint={t('terminal.transport_detail_title') + ' · ' + label}
    aria-expanded={transportOpen} aria-haspopup="dialog" onClick={onTransportToggle}>
    <span aria-hidden="true" className="pane-connection-dot"/>
    <span>{mode === 'snapshot' ? t('terminal.transport_snapshot') : latency}</span>
  </PaneToolButton>;
}

export default function TerminalOverlays(props: TerminalOverlaysProps) {
  const statusHost = useContext(PaneToolHosts).status;
  const {
    desktop = false,
    statusAction,
    ready,
    connectionInfo,
    configuredTransport,
    transportFallback,
    transportOpen,
    transportNow,
    onTransportToggle,
    connected,
    inputFailure,
    inputNotice,
    dbgVisible,
    dbg,
    scrollInfo,
    selInfo,
    onResume,
    altScreen,
    clipHint,
    onDismissClipHint,
    onPageScroll,
    onFitScreen,
    locateOn,
    onToggleLocate,
    selUI,
    onCopy,
    selActionsRef,
    termRef,
  } = props;
  const [pagerPreference, setPagerPreference] = useState(readPagerPreference);
  const pagerPreferenceRef = useRef(pagerPreference);
  const pagerDragRef = useRef<PagerDrag | null>(null);
  const suppressPagerClick = useRef(false);
  const pagerExpanded = pagerPreference.expanded;
  const changePagerPreference = (next: PagerPreference, save = false) => {
    pagerPreferenceRef.current = next;
    setPagerPreference(next);
    if (save) savePagerPreference(next);
  };
  const finishPagerDrag = (commit: boolean, pointerId?: number) => {
    const drag = pagerDragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return;
    pagerDragRef.current = null; // release may synchronously emit lostpointercapture
    suppressPagerClick.current = drag.moved || !commit;
    if (!commit) changePagerPreference({ ...pagerPreferenceRef.current, position: drag.startPosition });
    else if (drag.moved) savePagerPreference(pagerPreferenceRef.current);
    try {
      if (drag.target.hasPointerCapture?.(drag.pointerId)) drag.target.releasePointerCapture(drag.pointerId);
    } catch { /* capture may already have been released by the browser */ }
  };
  useEffect(() => () => finishPagerDrag(false), [altScreen]);
  const movePager = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = pagerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && (Math.abs(dy) < 8 || Math.abs(dy) <= Math.abs(event.clientX - drag.startX))) return;
    drag.moved = true;
    event.preventDefault();
    event.stopPropagation();
    const pager = drag.target.closest<HTMLElement>('.term-pager')!;
    const groups = pager.querySelectorAll<HTMLElement>('.term-pager-grp');
    const first = groups[0]!.getBoundingClientRect();
    const last = groups[groups.length - 1]!.getBoundingClientRect();
    const bounds = pager.getBoundingClientRect();
    const style = getComputedStyle(pager);
    const padding = parseFloat(style.paddingTop || style.paddingBlock) || 0;
    const endPadding = parseFloat(style.paddingBottom || style.paddingBlock) || 0;
    const range = bounds.height - padding - endPadding - (last.bottom - first.top);
    if (!(range > 0)) return; // short viewports keep the remembered ratio; CSS pins the handle at the top
    const position = Math.max(0, Math.min(1, (drag.startTop + dy - bounds.top - padding) / range));
    changePagerPreference({ ...pagerPreferenceRef.current, position });
  };
  const pagerToggleLabel = pagerExpanded ? t('terminal.collapseTools') : t('terminal.expandTools');
  const recoverySeconds = connectionInfo?.recoveryAt
    ? Math.max(0, Math.ceil((connectionInfo.recoveryAt - transportNow) / 1000))
    : null;
  const transportMessage = configuredTransport === 'snapshot'
    ? t('terminal.transport_detail_manual')
    : connectionInfo?.mode === 'live'
      ? t('terminal.transport_detail_live')
      : transportFallback === 'unavailable'
        ? t('terminal.transport_detail_unavailable')
        : t('terminal.transport_detail_fallback');
  return (
    <>
      {!ready && <LensBoot hint={t('boot.loading')} />}
      {statusHost && createPortal(<PaneStatus {...props}/>,statusHost)}
      {!statusHost && ready && connected && !scrollInfo && !selInfo && !statusAction && connectionInfo && (
        <div className={`terminal-connection is-${connectionInfo.quality}`}>
          <button type="button"
            className={`terminal-connection__tag terminal-connection__summary is-${connectionInfo.mode}`}
            aria-expanded={transportOpen}
            aria-haspopup="dialog"
            onClick={onTransportToggle}>
            <span className={`terminal-connection__mode is-${connectionInfo.mode}`}>
              {t(`terminal.transport_${connectionInfo.mode}`)}
            </span>
            <span className="terminal-connection__separator" aria-hidden="true">·</span>
            <span className="terminal-connection__latency">
              {connectionInfo.rttMs == null ? '-- ms' : `${connectionInfo.rttMs} ms`}
            </span>
          </button>
        </div>
      )}
      {transportOpen && connectionInfo && (!statusHost || connected) && (
        <div className="terminal-transport-popover" role="dialog"
          aria-label={t('terminal.transport_detail_title')}>
          <div className="terminal-transport-popover__title">{t('terminal.transport_detail_title')}</div>
          <div className="terminal-transport-popover__row">
            <span>{t('terminal.transport_detail_configured')}</span>
            <b className={`terminal-transport-popover__value is-${configuredTransport}`}>
              {t(`settings.terminal_transport_${configuredTransport}`)}
            </b>
          </div>
          <div className="terminal-transport-popover__row">
            <span>{t('terminal.transport_detail_current')}</span>
            <b className={`terminal-transport-popover__value is-${connectionInfo.mode}`}>
              {t(`settings.terminal_transport_${connectionInfo.mode}`)}
            </b>
          </div>
          <div className="terminal-transport-popover__row">
            <span>{t('terminal.transport_detail_connection')}</span>
            <b className={`terminal-transport-popover__connection is-${connectionInfo.quality}`}>
              {t(`terminal.connection_${connectionInfo.quality}`)}
              {' · '}
              {connectionInfo.rttMs == null ? '-- ms' : `${connectionInfo.rttMs} ms`}
            </b>
          </div>
          <p>{transportMessage}</p>
          {configuredTransport === 'live' && connectionInfo.mode === 'snapshot' && (
            <p className="terminal-transport-popover__recovery">
              {recoverySeconds == null
                ? t('terminal.transport_detail_waiting')
                : t('terminal.transport_detail_retry', { seconds: recoverySeconds })}
            </p>
          )}
        </div>
      )}
      {(inputNotice || (!connected && (!statusHost || inputFailure === 'pane-missing'))) && !statusAction && !selInfo && (
        <div className="term-banner term-banner--err" role={inputNotice ? 'status' : undefined}>
          ⚠ {t(inputNotice ?? (inputFailure === 'pane-missing' ? 'terminal.paneMissing' : 'terminal.disconnected'))}
        </div>
      )}
      {dbgVisible && <div className="dbg">{dbg}</div>}
      {!selInfo && statusAction && (statusAction.onAction?<button type="button"
        className="term-banner term-banner--hist term-banner--action" onClick={statusAction.onAction}>
        {statusAction.label}{' · '}{statusAction.actionLabel}
      </button>:<div className="term-banner term-banner--hist">{statusAction.label}</div>)}
      {!statusHost && connected && !inputNotice && scrollInfo && !selInfo && !statusAction && <div className="term-banner term-banner--hist">{scrollInfo}</div>}
      {!statusHost && selInfo && <div className="term-banner term-banner--sel">{selInfo}</div>}
      {clipHint && !inputNotice && !selInfo && !statusAction && !scrollInfo && (
        // Full-screen app taller than this grid: one non-blocking strip that names the numbers and the
        // existing 「适配高度」 escape hatch. Dismissable; the pager underneath is what actually fits it.
        <div className="term-banner term-banner--clip" role="status">
          {t('terminal.clipHint', { paneRows: clipHint.paneRows, visibleRows: clipHint.visibleRows })}
          <button type="button" className="term-banner__close" aria-label={t('terminal.clipHintDismiss')}
            onClick={onDismissClipHint}>×</button>
        </div>
      )}
      {scrollInfo && (
        <button type="button" className="new-output" onPointerDown={(event) => {
          if (shouldKeepKeyboard(document.activeElement)) event.preventDefault();
        }} onClick={onResume}>↓ {t('terminal.backToBottom')}</button>
      )}
      {altScreen && (
        <div
          className="term-pager"
          style={{ '--pager-position': pagerPreference.position } as CSSProperties}
          role="group"
          aria-label={t('terminal.pager')}
          onPointerDown={(event) => {
            if (shouldKeepKeyboard(document.activeElement) && event.cancelable) event.preventDefault();
          }}
        >
          <div className="term-pager-grp">
            <button type="button" className="term-pager-btn term-pager-handle" aria-label={pagerToggleLabel}
              title={pagerToggleLabel} aria-expanded={pagerExpanded}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.isPrimary === false || pagerDragRef.current) return;
                event.preventDefault();
                event.stopPropagation();
                suppressPagerClick.current = false;
                const group = event.currentTarget.parentElement!;
                pagerDragRef.current = {
                  pointerId: event.pointerId, target: event.currentTarget,
                  startX: event.clientX, startY: event.clientY, startTop: group.getBoundingClientRect().top,
                  startPosition: pagerPreferenceRef.current.position, moved: false,
                };
                try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* unsupported capture */ }
              }}
              onPointerMove={movePager}
              onPointerUp={(event) => { movePager(event); finishPagerDrag(true, event.pointerId); }}
              onPointerCancel={(event) => finishPagerDrag(false, event.pointerId)}
              onLostPointerCapture={(event) => finishPagerDrag(false, event.pointerId)}
              onKeyDown={() => { suppressPagerClick.current = false; }}
              onClick={(event) => {
                if (suppressPagerClick.current) {
                  suppressPagerClick.current = false;
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                changePagerPreference({ ...pagerPreferenceRef.current, expanded: !pagerPreferenceRef.current.expanded }, true);
              }}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                {pagerExpanded
                  ? <path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                  : <><circle cx="6" cy="12" r="1.5" fill="currentColor" /><circle cx="12" cy="12" r="1.5" fill="currentColor" /><circle cx="18" cy="12" r="1.5" fill="currentColor" /></>}
              </svg>
            </button>
          </div>
          <div className="term-pager-grp" aria-hidden={!pagerExpanded}>
            <button type="button" className="term-pager-btn" aria-label={t('terminal.pageUp')} tabIndex={pagerExpanded ? 0 : -1} onClick={() => onPageScroll('up')}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                <path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="term-pager-div" aria-hidden="true" />
            <button type="button" className="term-pager-btn" aria-label={t('terminal.pageDown')} tabIndex={pagerExpanded ? 0 : -1} onClick={() => onPageScroll('down')}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                <path d="M6 9.5l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <div className="term-pager-grp" aria-hidden={!pagerExpanded}>
            <button type="button" className="term-pager-btn" aria-label={t('terminal.fitScreen')} title={t('terminal.fitScreen')} tabIndex={pagerExpanded ? 0 : -1} onClick={onFitScreen}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                <path d="M5 4.5h14M5 19.5h14" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M12 8.5v7M9.8 10.8L12 8.5l2.2 2.3M9.8 13.2L12 15.5l2.2-2.3" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="term-pager-div" aria-hidden="true" />
            <button type="button" className="term-pager-btn" aria-label={t('terminal.locateLine')} title={t('terminal.locateLine')} aria-pressed={locateOn} tabIndex={pagerExpanded ? 0 : -1} onClick={onToggleLocate}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                <path d="M5 7h14M5 17h14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.7" />
                <rect x="4" y="10.5" width="16" height="3" rx="1.5" fill="currentColor" />
              </svg>
            </button>
          </div>
        </div>
      )}
      {selUI && (() => {
        const minX = Math.min(selUI.start.x, selUI.end.x);
        const minY = Math.min(selUI.start.y, selUI.end.y);
        const maxY = Math.max(selUI.start.y, selUI.end.y);
        const calloutLeft = Math.max(8, minX);
        // Translate only the overflow. The menu's intrinsic width varies with the language.
        const remaining = selUI.wrapW - calloutLeft - 8;
        const aboveY = minY - (desktop ? 52 : 44);
        const belowY = maxY + (selUI.start.ch || 0) + 8;
        const calloutTop = aboveY < 4 ? belowY : aboveY;
        return (
          <>
            <div className="sel-handle sel-handle--start"
                 style={{ left: selUI.start.x, top: selUI.start.y, '--h': `${selUI.start.ch}px` } as CSSProperties}
                 data-end="start" />
            <div className="sel-handle sel-handle--end"
                 style={{ left: selUI.end.x, top: selUI.end.y, '--h': `${selUI.end.ch}px` } as CSSProperties}
                 data-end="end" />
            <div className="sel-callout term-selection-callout" style={{ left: calloutLeft, top: calloutTop,
              maxWidth: Math.max(0, selUI.wrapW - 16), transform: `translateX(min(0px, calc(${remaining}px - 100%)))` }}>
              <button type="button" onClick={onCopy}>{t('terminal.copySelection')}</button>
              <button type="button" onClick={() => {
                const actions = selActionsRef.current;
                const term = termRef.current;
                const range = actions?.currentRange();
                if (actions && term && range) actions.selectRange(expandToLines(range, term.cols));
              }}>{t('terminal.wholeLine')}</button>
              <button type="button" onClick={() => {
                const actions = selActionsRef.current;
                const term = termRef.current;
                const range = actions?.currentRange();
                if (!actions || !term || !range) return;
                const buffer = term.buffer.active;
                actions.selectRange(expandToParagraph(
                  range,
                  term.cols,
                  actions.paraLineText,
                  0,
                  buffer.length - 1,
                ));
              }}>{t('terminal.paragraph')}</button>
            </div>
          </>
        );
      })()}
    </>
  );
}
