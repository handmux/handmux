import { IdeaButton } from '../features/ideas/IdeaButton.js';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { isDraftSendKey, isImeKey } from '../keyboardEvent.js';
import type {
  ButtonHTMLAttributes,
  Dispatch,
  ForwardedRef,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  SetStateAction,
  FormEvent,
  CompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ApiError, sendText } from '../api.js';
import type { TmuxDraftTarget } from '../../../server/src/terminalBackendProtocol.js';
import { authHandled } from '../authGuard.js';
import KeyBar from './KeyBar.jsx';
import FavDrawer from './FavDrawer.jsx';
import CmdFavEditor from './CmdFavEditor.jsx';
import MicButton from './MicButton.jsx';
import { loadFavs, cmdScope } from '../favStore.js';
import { keyboardSwipeAction, rubberBand, composerAbsorbsScroll } from '../dockKeyboard.js';
import { getChatDraft, getDockMode, setChatDraft, setDockMode } from '../storage.js';
import type { DockMode } from '../storage.js';
import { UPLOAD_ACCEPT } from '../uploadTypes.js';
import { ArrowUpIcon, UploadIcon, ClockIcon, KeyboardIcon, GearIcon } from './icons.jsx';
import { useUpload } from '../hooks/useUpload.js';
import { clipboardImages } from '../clipboard.js';
import { usePushToTalk } from '../voice/usePushToTalk.js';
import type { AsrMode } from '../voice/usePushToTalk.js';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { useDraftInsertion } from '../hooks/useDraftInsertion.js';
import { useToast } from '../overlays/Toast.js';
import { softKeyboardUp } from '../hooks/useKeyboardInset.js';
import { t } from '../i18n';
import { MODIFIERS, modActive, consumeMods, withMods } from '../keybarKeys.js';
import type { ModifierStateMap } from '../keybarKeys.js';
import { refreshChatShortcuts, useChatShortcuts } from '../hooks/useChatShortcuts.js';
import { DEFAULT_SERVER_SHORTCUTS, mergeShortcuts, shortcutIdentity } from '../shortcutMerge.js';
import type { ServerShortcuts, ShortcutItem } from '../shortcutMerge.js';
import { applyShortcutLayout, loadShortcutLayout } from '../shortcutLayout.js';

type OverlayOwner = 'terminal' | 'composer';
type GhostTarget = 'send' | 'mic';

export interface BottomDockProps {
  pane: string;
  access?: { key: string; allowed: boolean };
  onAuthFail?: (error?: unknown) => void;
  onInputError?: (error: unknown) => void;
  onKey: (key: string) => void;
  onText: (text: string) => void;
  cwd?: string | null;
  agent?: string | null;
  windowId?: string | null;
  recent?: string[];
  favorites?: ShortcutItem[];
  onSent?: (text: string, submitted?: boolean) => void;
  onToggleFav?: (item: ShortcutItem) => void;
  onRemoveRecent?: (text: string) => void;
  shortcuts?: ServerShortcuts | null;
  micAvailable?: boolean;
  voiceMode?: AsrMode;
  desktopUnified?: boolean;
  commandEnter?: boolean;
  draftKey?: string;
  draftTarget?: TmuxDraftTarget | null;
  onDraftSubmitting?: (active:boolean) => void;
  onDraftSubmitted?: () => void;
  onDraftDismiss?: () => void;
  terminalFocused?: boolean;
  onReturnToTerminal?: () => void;
  onLeaveTerminal?: () => void;
}

export interface BottomDockHandle {
  fill(text: string): void;
  insert?(text: string): boolean;
  insertOwner?: object;
  keepKeyboardForGesture(): boolean;
  hideKeyboard(): void;
  composerFocused(): boolean;
  focusComposer(): void;
}

interface FilePickerSession {
  owner: OverlayOwner | null;
  focusRestored: boolean;
  phase: 'open' | 'uploading';
  access: { pane: string; key: string | undefined; allowed: boolean };
}

interface DockGesture {
  x: number;
  y: number;
  dx: number;
  dy: number;
  decided: boolean;
  horiz: boolean;
  vert: boolean;
  strip: HTMLElement | null;
  cmp: HTMLTextAreaElement | null;
  kbUp: boolean;
}

// The bottom dock is a two-page pager (swipe the non-key chrome to switch, or TAP the page-dots above;
// two dots show which page is current):
//   • COMMAND page — a fixed 2-row keyboard (KeyBar, inverted-T arrows) plus a quick-bar above it whose
//     展开/收起键盘 text button pops / dismisses the system keyboard and whose right side is the user's own
//     saved-command strip; a hidden capture <input> receives the keystrokes and streams each one straight
//     into the pane (the terminal is the display, there is no visible box). Touches that start on a key
//     never page (so hold-repeating ▲/◀ can't get mistaken for a swipe).
//   • CHAT page — the composer (＋ upload, textarea, ▤/常用, mic, send ↑ — tap = type+Enter, long-press =
//     填入). The mode defaults from whether a coding agent is live in the pane, and sticks per-pane.
// Command mode keeps the system keyboard open via the hidden capture. A quick-bar <button> tap would
// steal focus → the capture blurs → the keyboard collapses. preventDefault on pointer-down keeps focus
// on the capture; onClick still fires. (Same trick the KeyBar keys use.)
const keepFocus = (event: ReactPointerEvent<HTMLElement>): void => {
  if (event.cancelable) event.preventDefault();
};

// One handler on the whole dock: tapping ANYWHERE inside it (keys, chips, buttons, gaps, the composer's
// padding) must NOT blur the focused field and drop the phone keyboard — only a tap on a real text field
// should take focus / move the caret. preventDefault on pointer-down keeps focus where it is; onClick
// still fires so every button works. Skipping inputs/textarea lets the composer be focused + caret-placed.
const keepDockFocus = (event: ReactPointerEvent<HTMLElement>): void => {
  if (event.target instanceof Element
    && event.target.closest('input, textarea, [contenteditable]')) return;
  if (event.cancelable) event.preventDefault();
};

// How far (px) a horizontal drag must travel before releasing commits a page switch. Higher = harder to
// trigger a swap by accident (was 50).
const SWIPE_COMMIT_PX = 80;

// Chat chips are tinted by CATEGORY (three styles, not a per-label rainbow): a slash-command (/compact …)
// = blue, everything else (ok/go on/1/2/3 …) = green. Explicit key items are grey at the call site.
const chipTint = (text: string): 'cmd' | 'reply' => {
  if (text.startsWith('/')) return 'cmd';
  return 'reply';
};

// A quick-command chip that carries TWO actions on one press (pointer events only, no onClick — so it never
// clashes with the pager's tap-vs-swipe gesture): a clean tap fires onTap, holding past CHIP_HOLD_MS fires
// onHold with a haptic tick. A drag past the 8px gate (the strip scrolling under the finger) cancels both,
// so a horizontal scroll never triggers the chip. pointerdown preventDefault keeps the focused field (system
// keyboard / composer) from blurring — the same keepFocus trick the keybar uses. onHold omitted → tap only.
const CHIP_HOLD_MS = 450;
interface HoldButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onPointerLeave'
> {
  onTap: () => void;
  onHold?: () => void;
  children: ReactNode;
}

function HoldButton({ className, onTap, onHold, children, ...rest }: HoldButtonProps) {
  const st = useRef({
    timer: null as ReturnType<typeof setTimeout> | null,
    long: false,
    moved: false,
    x: 0,
    y: 0,
  });
  useLayoutEffect(() => () => { if (st.current.timer !== null) clearTimeout(st.current.timer); }, []);
  const down = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.cancelable) event.preventDefault();
    const s = st.current; s.long = false; s.moved = false; s.x = event.clientX; s.y = event.clientY;
    if (!onHold) return;
    s.timer = setTimeout(() => { s.long = true; navigator.vibrate?.(12); onHold(); }, CHIP_HOLD_MS);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const s = st.current;
    if (s.moved) return;
    if (Math.abs(event.clientX - s.x) > 8 || Math.abs(event.clientY - s.y) > 8) {
      s.moved = true;
      if (s.timer != null) clearTimeout(s.timer);
    }
  };
  const up = () => {
    const s = st.current;
    if (s.timer != null) clearTimeout(s.timer); s.timer = null;
    if (s.moved) { s.moved = false; return; } // was a scroll/drag → no tap
    if (s.long) { s.long = false; return; }   // hold already fired
    onTap();
  };
  const cancel = () => {
    const s = st.current;
    if (s.timer != null) clearTimeout(s.timer);
    s.timer = null; s.long = false; s.moved = false;
  };
  return (
    <button type="button" className={className} {...rest}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onPointerLeave={cancel}>
      {children}</button>
  );
}

// DesktopDraft keys each editor by its own draft address. Touch editors
// share one draft. A failed read must never lead to overwriting unseen text.
function useTerminalDraft(key?: string) {
  const toast = useToast();
  const [draft, setDraft] = useState(() => {
    try { return key ? localStorage.getItem(key) ?? '' : getChatDraft(); }
    catch { return null; }
  });
  const value = draft ?? '';
  const saved = useRef(draft);
  const warning = useRef<string>();
  useEffect(() => {
    if (saved.current !== null && saved.current !== value) {
      try {
        if (!key) setChatDraft(value);
        else if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
        saved.current = value;
      } catch { /* Keep editing in memory and retry on the next change. */ }
    }
    if (saved.current === value) {
      if (warning.current) toast.dismiss();
      warning.current = undefined;
      return;
    }
    const message = value || saved.current === null ? 'dock.input.draftUnavailable' : 'dock.input.draftNotCleared';
    if (warning.current !== message) toast.warning(t(message));
    warning.current = message;
  }, [value, key, toast]);
  return [value, setDraft] as const;
}

function BottomDock({
  pane, access, onAuthFail, onInputError, onKey: onKeyProp, onText: onTextProp, cwd = null, agent = null, windowId = null,
  recent = [], onSent, onRemoveRecent, shortcuts = null, micAvailable = false,
  voiceMode = 'streaming',
  desktopUnified = false, commandEnter = false, draftKey, draftTarget, onDraftSubmitting, onDraftSubmitted, onDraftDismiss, terminalFocused = false, onReturnToTerminal, onLeaveTerminal,
}: BottomDockProps, fwdRef: ForwardedRef<BottomDockHandle>) {
  // Preserve the input DOM while live authority is rechecked. Each revoke/regrant or
  // carrier change invalidates callbacks, native picker returns and queued upload files.
  const accessRef = useRef({ pane, key: access?.key, allowed: access?.allowed !== false });
  if (accessRef.current.pane !== pane || accessRef.current.key !== access?.key
    || accessRef.current.allowed !== (access?.allowed !== false)) {
    accessRef.current = { pane, key: access?.key, allowed: access?.allowed !== false };
  }
  const accessOwner = accessRef.current;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const isAccessCurrent = (owner: typeof accessOwner | null): boolean =>
    mountedRef.current && owner === accessRef.current && owner?.allowed === true;
  const reportInputError = (error: unknown): void => {
    if (!authHandled(error, onAuthFail) && isAccessCurrent(accessOwner)) onInputError?.(error);
  };
  const onKey = (key: string): void => { if (isAccessCurrent(accessOwner)) onKeyProp(key); };
  const onText = (text: string): void => { if (isAccessCurrent(accessOwner)) onTextProp(text); };
  const uploadPickerRef = useRef<typeof accessOwner | null>(null);
  const [value, setValue] = useTerminalDraft(draftKey);
  const [submitting, setSubmitting] = useState(false);
  const submitInFlightRef = useRef(false);
  const [multi, setMulti] = useState(false); // composer grew past one line → full-width text, mic/send overlay bottom-right
  const [crowd, setCrowd] = useState(false); // last text line would run under the overlaid buttons → reserve a bottom strip
  const [panelOpen, setPanelOpen] = useState(false);
  useLayoutEffect(() => { setPanelOpen(false); }, [accessOwner]);
  const serverShortcuts: ServerShortcuts = shortcuts ?? DEFAULT_SERVER_SHORTCUTS;
  const [chatEditOpen, setChatEditOpen] = useState(false);
  const chatShortcuts = useChatShortcuts(serverShortcuts.chat, panelOpen || chatEditOpen);
  // Command mode has its OWN saved commands (separate from the agent list), split into a GLOBAL list
  // (shown first, grey) and a PER-WINDOW list (shown after, green) — both in the command page's quick-bar.
  // `cmdEditOpen` is the ⚙ editor sheet; reload BOTH lists whenever it closes (or the window changes) so
  // add/delete/reorder flow straight into the bar.
  const [cmdFavs, setCmdFavs] = useState<ShortcutItem[]>(() => loadFavs('command'));
  const [winFavs, setWinFavs] = useState(() => ({
    windowId, items: windowId ? loadFavs(cmdScope(windowId)) : [],
  }));
  const [commandLayout, setCommandLayout] = useState(() => loadShortcutLayout('command'));
  const [cmdEditOpen, setCmdEditOpen] = useState(false);
  const refreshCommandShortcuts = () => {
    setCmdFavs(loadFavs('command'));
    setWinFavs({ windowId, items: windowId ? loadFavs(cmdScope(windowId)) : [] });
    setCommandLayout(loadShortcutLayout('command'));
  };
  useEffect(() => {
    if (cmdEditOpen) return;
    refreshCommandShortcuts();
  }, [cmdEditOpen, windowId]);
  const commandShortcuts: ShortcutItem[] = applyShortcutLayout(
    mergeShortcuts(serverShortcuts.command, cmdFavs, 'command'), commandLayout,
  );
  const visibleGlobalCommandIds = new Set(commandShortcuts.map(shortcutIdentity));
  const windowShortcuts: ShortcutItem[] = mergeShortcuts([], winFavs.windowId === windowId ? winFavs.items : [], 'command')
    .filter((item) => !visibleGlobalCommandIds.has(shortcutIdentity(item)));
  // The two terminal pages are an explicit user choice. Agent discovery can lag, disappear during a
  // re-identification, or recover after reconnecting; it must never take the user's keyboard page away.
  // A pane with no saved choice starts on the command page, which is valid for every pane type.
  const [modeOverride, setModeOverride] = useState<Record<string, DockMode>>({}); // pane → 'command' | 'agent'
  const [inputOwner, setInputOwner] = useState<DockMode | null>(null);
  const lastModeRef = useRef<DockMode>(getDockMode(pane) || 'command');
  // A loading target has no saved page yet. A focused input also owns its page until
  // the user leaves it; applying another pane's preference must not hide/blur that input.
  // Neither path overwrites the target pane's explicit saved preference.
  const mode = desktopUnified ? 'agent' : !pane || inputOwner
    ? lastModeRef.current : modeOverride[pane] || getDockMode(pane) || 'command';
  lastModeRef.current = mode;
  // Remember the keyboard-DOWN viewport height. Some mobile browsers resize window.innerHeight together
  // with visualViewport.height, so comparing their current values reads zero even while the keyboard is up.
  // The baseline only grows in one orientation; a real width/orientation change starts a fresh baseline.
  const initialViewport = window.visualViewport;
  const keyboardViewportRef = useRef({
    width: initialViewport?.width ?? window.innerWidth,
    fullHeight: Math.max(window.innerHeight, initialViewport?.height ?? 0),
  });
  const physicalKeyboardUp = () => {
    const vv = window.visualViewport;
    if (!vv) return false;
    const viewport = keyboardViewportRef.current;
    if (Math.abs(vv.width - viewport.width) > 40) {
      viewport.width = vv.width;
      viewport.fullHeight = Math.max(window.innerHeight, vv.height);
    } else {
      viewport.fullHeight = Math.max(viewport.fullHeight, window.innerHeight, vv.height);
    }
    return softKeyboardUp(viewport.fullHeight);
  };
  const setMode = (next: DockMode, carryKeyboard = true): void => {
    // Carry the keyboard across a mode switch. The soft keyboard is held up by whichever field has focus
    // (command capture ⇄ chat composer); a switch used to leave focus on the OLD page's field, so the new
    // box wasn't active, the hide gesture landed on an unfocused field (no-op), and sliding the focused
    // field off-screen could let the OS blur it and drop the keyboard. If a dock field currently holds it
    // up, hand focus to the new page's field synchronously — input→input keeps the keyboard on iOS and
    // re-activates the right box. Only ever when it was already up; never pops it unbidden.
    const kbUp = physicalKeyboardUp()
      || document.activeElement === cmdRef.current
      || document.activeElement === ref.current;
    lastModeRef.current = next;
    setModeOverride((m) => ({ ...m, [pane]: next }));
    if (pane) setDockMode(pane, next);
    // preventScroll: the field is already lifted above the keyboard by translateY(-inset), so DON'T let
    // iOS scroll the page to reveal it — that programmatic scroll-to-focus is the transient "jumps taller
    // then settles" on switch (and what shoved the debug bar off-screen), and its timing race is why the
    // keyboard sync was intermittent.
    if (carryKeyboard && kbUp) (next === 'command' ? cmdRef.current : ref.current)?.focus({ preventScroll: true });
  };
  // Live modifier state, lifted here so the KeyBar and the command-mode capture input can share it.
  const [mods, setMods] = useState<ModifierStateMap>({ ctrl: 'off', shift: 'off', alt: 'off' });
  // Whether the system keyboard is up (the capture input is focused) — lights the ⌨ toggle. Kept in
  // sync by the capture's onFocus/onBlur, so tapping the terminal (which blurs it) also drops the flag.
  const [keyboardUp, setKeyboardUp] = useState(false);

  // ── Swipe carousel ──────────────────────────────────────────────────────────────────────────
  // The dock is a two-page track (command | chat) that follows the finger and snaps with an ease
  // animation on release — both pages stay mounted so you see them slide. pageIndex 0 = command, 1 = chat.
  const pagerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dockLeftRef = useRef<HTMLDivElement | null>(null); // the whole dock top: ONE gesture zone for both axes (see the unified handler)
  const pageIndex = mode === 'command' ? 0 : 1;
  const pageIndexRef = useRef(pageIndex);
  pageIndexRef.current = pageIndex;
  const setModeRef = useRef(setMode); // latest setMode (closes over the current pane)
  setModeRef.current = setMode;
  const draggingRef = useRef(false); // a finger drag owns the transform right now
  // True while a repeat key (arrow / ⌫) is being pressed or auto-repeating — the pager reads it to refuse
  // starting a page swipe out from under a held key. Set/cleared by the KeyBar (see Key in KeyBar.jsx).
  const keyHeldRef = useRef(false);
  const trackW = () => pagerRef.current?.clientWidth || 0;
  // The track's RESTING position is owned by React/CSS: the `.dock-track` gets an `at-chat` class for
  // page 1, which a CSS rule maps to translateX(-50%) with a transition (page 0 = no class = 0). Because
  // rest is class-driven it is ALWAYS exactly page-aligned — the track can NEVER get stuck between pages.
  // A 60fps finger drag can't go through React, so during a drag we override with an imperative inline
  // transform (transition off); on release we CLEAR the inline transform so the class owns rest again and
  // animates the snap. This is the root fix for the old "stuck at half" state, which happened because the
  // rest position used to be imperative too and only re-asserted on a React render (rare in command mode).
  const setDragX = (px: number): void => {
    const t = trackRef.current;
    if (!t) return;
    t.style.transition = 'none';
    t.style.transform = `translate3d(${px}px, 0, 0)`;
  };
  const releaseTrack = () => {
    const t = trackRef.current;
    if (!t || !t.style.transform) return;
    t.style.transition = ''; // fall back to the CSS transition
    t.style.transform = '';  // fall back to the CSS class → page-aligned rest (animated)
  };
  // The handle IS the two page-dots at rest and the keyboard grabber under a vertical drag — one element
  // that morphs between them. A vertical drag drives --morph (0 → 1: the dots slide together, widen and fuse
  // into a single bar) and --drag (the bar follows the finger, resisted by rubberBand; the OS keyboard itself
  // can't be dragged on the web, only slid on focus/blur, so the bar is what carries the motion). Past the
  // commit threshold it arms (turns blue). Cleared on release → the CSS transition springs it back to dots.
  const handleRef = useRef<HTMLButtonElement | null>(null);
  // Deliberately a bit "stiff": a small drag must NOT change the keyboard. A dead zone means a tiny nudge
  // doesn't even start the morph, and the commit needs real travel — so the dots fully fuse into the bar
  // exactly as it arms (DEAD + RANGE = COMMIT), and only a release past that point toggles.
  const KBD_COMMIT_PX = 50;
  const MORPH_DEAD_PX = 12;  // below this the handle stays two dots — a nudge is inert
  const MORPH_RANGE_PX = 38; // 12 + 38 = 50: fully a bar right at the commit point
  const setHandleDrag = (dy: number): void => {
    const g = handleRef.current;
    if (!g) return;
    g.classList.add('dragging');
    g.style.setProperty('--drag', `${rubberBand(dy)}px`);
    g.style.setProperty('--morph', `${Math.min(1, Math.max(0, (Math.abs(dy) - MORPH_DEAD_PX) / MORPH_RANGE_PX))}`);
    g.classList.toggle('armed', Math.abs(dy) >= KBD_COMMIT_PX);
  };
  const releaseHandle = () => {
    const g = handleRef.current;
    if (!g) return;
    g.classList.remove('dragging', 'armed');
    g.style.removeProperty('--drag');
    g.style.removeProperty('--morph');
  };
  // Safety net: on any AT-REST render, drop a lingering inline transform so the class snaps the track to
  // its page. Covers a gesture interrupted so badly that onEnd never fired (browser-hijacked touch,
  // missed touchend) — plus onStart clears it on the next touch, so a stuck track always self-corrects.
  useLayoutEffect(() => { if (!draggingRef.current) releaseTrack(); });
  // Size the pager to the ACTIVE page's natural height. This is genuinely variable: the chat composer
  // grows with its text and can be taller OR shorter than the keyboard. Set it INSTANTLY — the CSS height
  // transition is gone (styles.css): the terminal above is a poll-and-repaint surface, so animating the
  // dock height would resize+repaint it every frame for 280ms → the flicker and the transient blank gap.
  // One instant resize per change = one clean repaint. No React renders fire during a finger drag, so the
  // height holds steady through the whole swipe — the terminal doesn't move until the page actually commits.
  const syncPagerHeight = () => {
    // A floating desktop editor has a single flex page. Mirroring its height
    // while collapsed would pin the newly opened pager to zero.
    if (desktopUnified && draftKey) return;
    const pager = pagerRef.current;
    if (!pager) return;
    const active = pager.querySelector<HTMLElement>(
      mode === 'command' ? '.dock-page.command' : '.dock-page.chat',
    );
    if (active) pager.style.height = `${active.offsetHeight}px`;
  };
  useLayoutEffect(() => {
    if (mode === 'agent') autoGrow(ref.current); // measure multi-line text before sizing (never clipped)
    syncPagerHeight();
  });
  // Keep the LATEST syncPagerHeight reachable from the long-lived ResizeObserver below (it closes over the
  // current `mode`, so the observer must call through a ref, never a stale capture).
  const syncRef = useRef(syncPagerHeight);
  syncRef.current = syncPagerHeight;
  // The invariant the pager height must hold: it always equals the ACTIVE page's real content height. The
  // React-render + single-rAF syncs above can miss an async settle (the composer restoring multi-line text,
  // a web-font/quick-bar reflow, the upload row appearing) — and a dock left too tall strands hidden terminal
  // rows, because the terminal only re-fits when its area GREW (Terminal.jsx). So observe both pages directly
  // and re-sync on ANY content-height change: the dock can never go stale, so the terminal area shrinks/grows
  // to the truth and re-fits. Skipped while a finger drag owns the height (it must hold steady through a swipe).
  useEffect(() => {
    const pager = pagerRef.current;
    if (!pager || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { if (!draggingRef.current) syncRef.current(); });
    pager.querySelectorAll<HTMLElement>('.dock-page').forEach((page) => ro.observe(page));
    return () => ro.disconnect();
  }, []);
  // Entering CHAT restores the composer's grown height for preserved multi-line text — then RE-syncs the
  // pager. The sync above runs BEFORE that async grow settles, so without this the dock (and the terminal
  // sized to fit above it) can be left at a stale height until the next render: the "swiped to chat and the
  // terminal lost its bottom rows, fixed by nudging the composer" bug. The terminal only re-fits when its
  // container GREW (Terminal.jsx), so a too-tall stale dock never self-corrected.
  useEffect(() => {
    if (mode !== 'agent') return undefined;
    const raf = requestAnimationFrame(() => { autoGrow(ref.current); syncPagerHeight(); });
    return () => cancelAnimationFrame(raf);
  }, [mode]);
  // Leaving CHAT for command: the composer's textarea may still hold DOM focus (you were just typing in it).
  // Once the track slides it off-screen (the right half), the browser will scroll-reveal that still-focused
  // field by setting pager.scrollLeft — which drags the chat page back into view and parks the dock "half
  // way" the instant you press ANY command key. Blur it so nothing off-screen keeps focus, and reset any
  // scroll the browser already applied. (The pager is a transform carousel — see the scroll-pin below.)
  useEffect(() => {
    if (mode === 'agent') return;
    if (document.activeElement === ref.current) ref.current?.blur();
    const pager = pagerRef.current;
    if (pager) { pager.scrollLeft = 0; pager.scrollTop = 0; }
  }, [mode]);
  // ONE unified gesture over the WHOLE dock top (grabber, dots, keys, gaps). A single drag is axis-detected
  // and routed by DIRECTION, not by which spot the finger landed on: horizontal → the page carousel,
  // vertical → the keyboard show/hide. So you can start on the grabber and swipe sideways to page, or start
  // on the dots/keys and swipe up/down for the keyboard — the two no longer exclude each other. Native
  // (non-passive) so a claimed drag can preventDefault the page's own scroll.
  useEffect(() => {
    if (desktopUnified) return undefined;
    const zone = dockLeftRef.current;
    const pager = pagerRef.current;
    if (!zone || !pager) return;
    let d: DockGesture | null = null;
    const onStart = (event: TouchEvent): void => {
      releaseTrack(); // drop any inline transform a previous (interrupted) gesture may have left behind
      zone.classList.remove('dock-swiping'); // clear any stale swipe-suppression from an interrupted gesture
      // Remember if the drag began on the horizontally-scrolling quick-command strip: that gesture is
      // normally the strip's own native scroll, but at an EDGE a further drag in the same direction should
      // carry over into a page swipe (decided in onMove once we know the direction). Both pages have a
      // strip: chat's carries LEFT-edge→right-drag to command; command's carries RIGHT-edge→left-drag to chat.
      const target = event.target instanceof Element ? event.target : null;
      const strip = target?.closest<HTMLElement>('.quick-scroll') ?? null;
      // Did the drag begin inside the chat composer's textarea? A vertical drag there scrolls the draft
      // first and only "falls off" into a keyboard toggle at the textarea's top/bottom edge (see onMove).
      const cmp = target?.closest<HTMLTextAreaElement>('.input-text') ?? null;
      // Was the keyboard genuinely up as the gesture BEGAN? The keyboard-down viewport baseline survives
      // focus drift and browsers that resize both viewports; activeElement covers the first opening frame.
      const kbUp = physicalKeyboardUp()
        || document.activeElement === cmdRef.current
        || document.activeElement === ref.current;
      const touch = event.touches[0];
      d = event.touches.length === 1 && touch
        ? { x: touch.clientX, y: touch.clientY, dx: 0, dy: 0, decided: false, horiz: false, vert: false, strip, cmp, kbUp }
        : null;
    };
    const onMove = (event: TouchEvent): void => {
      if (!d || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      // A held / auto-repeating keybar key (▲◀▼▶ ⌫) OWNS the touch — never let its finger-drift, esp. with
      // the system keyboard up, get mistaken for a page swipe (which used to park the track between pages).
      // The key releases this the instant IT decides the gesture is a swipe (moved past its own 8px gate),
      // so a deliberate swipe that happens to start on a key still pages. Only blocks BEFORE we commit.
      if (keyHeldRef.current && !d.horiz) return;
      const dx = touch.clientX - d.x, dy = touch.clientY - d.y;
      if (!d.decided) {
        // Need real travel before deciding, and only lock to a swipe when the drag is CLEARLY horizontal
        // (dominates the vertical by 1.4×). This keeps a press-and-hold on a key — e.g. auto-repeating the
        // ◀ arrow, whose finger jitters a few px — from being mistaken for a page swipe and dragging the
        // track. (A key press stays under the 16px gate; a deliberate swipe blows past it.)
        if (Math.abs(dx) < 16 && Math.abs(dy) < 16) return;
        d.decided = true;
        d.horiz = Math.abs(dx) > Math.abs(dy) * 1.4;
        // This is a drag, not a tap. If the keyboard wasn't up when it began, drop any focus the drag
        // grazed into the composer NOW — the moment we know it's a swipe — not at release. The focus glow
        // fades in over .15s (styles.css), so clearing it ~16px in (a frame or two) means it barely starts
        // to green before it's pulled back: no visible flash, and no stray focus for the switch to carry.
        const active = document.activeElement;
        if (!d.kbUp && active instanceof HTMLElement
          && (active === cmdRef.current || active === ref.current)) {
          active.blur();
        }
        // Belt-and-braces on the green flash: for the whole horizontal swipe (only when the keyboard wasn't
        // already up), suppress the composer's focus glow via a class, so even a graze that focuses it AFTER
        // this point never shows. Removed on release / next gesture. When the keyboard WAS up we leave the
        // glow alone — the input is genuinely active and being carried across.
        if (d.horiz && !d.kbUp) zone.classList.add('dock-swiping');
        // Drag started on the strip: only steal it as a page swipe when the strip can't scroll further
        // in that direction, so a further drag "falls off" toward the neighbouring page. Two symmetric cases:
        //   • chat page (1), strip at LEFT edge, dragging RIGHT → reveal the command page (dx > 0)
        //   • command page (0), strip at RIGHT edge, dragging LEFT → reveal the chat page (dx < 0)
        // Otherwise hand the whole gesture to the strip's native scroll.
        if (d.horiz && d.strip) {
          const s = d.strip, pg = pageIndexRef.current;
          const atLeft = s.scrollLeft <= 0;
          const atRight = s.scrollLeft >= s.scrollWidth - s.clientWidth - 1;
          const toCommand = dx > 0 && atLeft && pg === 1;
          const toChat = dx < 0 && atRight && pg === 0;
          if (!(toCommand || toChat)) d.horiz = false;
        }
        // A clearly-VERTICAL drag ANYWHERE on the dock (either page) is the keyboard show/hide swipe: up pops
        // the system keyboard, down collapses it (committed in onEnd). It owns the gesture from here so a
        // vertical flick can't leak into a page swipe or the strip's native scroll. Works over keys too: a
        // KeyBar key hands the touch off the moment it moves >8px (see KeyBar `move`), so a swipe never also
        // fires a key.
        // …UNLESS the drag started inside the chat composer and the textarea can still scroll that way:
        // then the draft scrolls natively (no d.vert, no preventDefault below) and the keyboard toggle only
        // takes over once we're at the top/bottom edge — iOS nested-scroll fall-off.
        if (!d.horiz && Math.abs(dy) > Math.abs(dx) * 1.4 && !composerAbsorbsScroll(d.cmp, dy)) d.vert = true;
      }
      if (d.vert) { d.dx = dx; d.dy = dy; setHandleDrag(dy); if (event.cancelable) event.preventDefault(); return; }
      if (!d.horiz) return; // a vertical drag (or a strip-scroll we handed off) → leave it to native
      event.preventDefault();
      draggingRef.current = true; // the finger owns the transform now
      d.dx = dx;
      const w = trackW() || 1;
      let vx = dx; // follow the finger, but resist dragging past the ends (only two pages)
      if (pageIndexRef.current === 0) vx = Math.min(0, Math.max(-w, vx));
      else vx = Math.max(0, Math.min(w, vx));
      setDragX(-pageIndexRef.current * w + vx);
    };
    const onEnd = () => {
      draggingRef.current = false; // finger's gone
      zone.classList.remove('dock-swiping'); // swipe over → let the focus glow behave normally again
      // A vertical dock swipe: pop or collapse the system keyboard by direction (focus/blur the capture —
      // onFocus/onBlur keep keyboardUp in sync). Idempotent: a 'show' while already up (or 'hide' while
      // down) is a harmless no-op.
      if (d && d.vert) {
        const action = keyboardSwipeAction(d.dx, d.dy, KBD_COMMIT_PX);
        const pg = pageIndexRef.current;
        d = null;
        releaseTrack();
        releaseHandle();
        if (action === 'show') fieldForPage(pg)?.focus({ preventScroll: true });
        else if (action === 'hide') fieldForPage(pg)?.blur();
        return;
      }
      if (!d || !d.horiz) { d = null; releaseTrack(); return; }
      const cur = pageIndexRef.current, dx = d.dx, wasKbUp = d.kbUp;
      d = null;
      let target = cur;
      if (cur === 0 && dx < -SWIPE_COMMIT_PX) target = 1;      // dragged far left off command → chat
      else if (cur === 1 && dx > SWIPE_COMMIT_PX) target = 0;  // dragged far right off chat → command
      // The keyboard wasn't up when the swipe began, but the drag may have grazed the composer and focused
      // it (green, no keyboard). Undo that stray focus BEFORE switching, so the focus-carry sees nothing
      // focused and the keyboard stays down in the new page too. (When it WAS up, we leave focus alone so
      // setMode carries it across.)
      if (!wasKbUp) { cmdRef.current?.blur(); ref.current?.blur(); }
      // Hand the rest position back to the CSS class: clearing the inline transform lets the class snap
      // the track to a page (animated). If the page changed, flip React state — the class follows it. The
      // track is now ALWAYS class-aligned at rest, so it can't stay stuck between pages.
      releaseTrack();
      if (target !== cur) setModeRef.current(target === 1 ? 'agent' : 'command');
    };
    // The pager is a transform carousel: it must NEVER scroll. But an overflow:hidden box will still be
    // scrolled by the browser to reveal a focused off-screen child (the chat composer, once command mode
    // slides it into the right half). Snap any such scroll straight back to 0 — the hard guarantee that a
    // keypress can't drag the other page into view / park the dock half-way.
    const onScroll = () => { if (pager.scrollLeft || pager.scrollTop) { pager.scrollLeft = 0; pager.scrollTop = 0; } };
    pager.addEventListener('scroll', onScroll, { passive: true }); // scroll-snap stays on the pager itself
    zone.addEventListener('touchstart', onStart, { passive: true });
    zone.addEventListener('touchmove', onMove, { passive: false });
    zone.addEventListener('touchend', onEnd, { passive: true });
    zone.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      pager.removeEventListener('scroll', onScroll);
      zone.removeEventListener('touchstart', onStart);
      zone.removeEventListener('touchmove', onMove);
      zone.removeEventListener('touchend', onEnd);
      zone.removeEventListener('touchcancel', onEnd);
    };
  }, [desktopUnified]);

  const ref = useRef<HTMLTextAreaElement | null>(null);      // agent-mode composer textarea
  const cmdRef = useRef<HTMLInputElement | null>(null);   // command-mode single-line capture (streams to the pane)
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const overlayOwnerRef = useRef<OverlayOwner | null>(null);
  const filePickerPendingRef = useRef(false);
  const filePickerSessionRef = useRef<FilePickerSession | null>(null);

  const leaveTerminalForControl = () => {
    if (desktopUnified) {
      overlayOwnerRef.current = terminalFocused
        ? 'terminal'
        : (document.activeElement === ref.current ? 'composer' : null);
      onLeaveTerminal?.();
      if (document.activeElement === ref.current) ref.current?.blur();
    }
  };
  const openOverlay = (setter: Dispatch<SetStateAction<boolean>>): void => {
    leaveTerminalForControl();
    setter(true);
  };
  const closeOverlay = (
    setter: Dispatch<SetStateAction<boolean>>,
    restore = true,
  ): void => {
    setter(false);
    const owner = overlayOwnerRef.current;
    overlayOwnerRef.current = null;
    if (desktopUnified && restore && owner) {
      queueMicrotask(() => {
        if (owner === 'terminal') onReturnToTerminal?.();
        else ref.current?.focus({ preventScroll: true });
      });
    }
  };
  const restoreFilePickerOwner = (finalize = false): void => {
    const session = filePickerSessionRef.current;
    if (!session) return;
    filePickerPendingRef.current = false;
    if (finalize) filePickerSessionRef.current = null;
    if (!isAccessCurrent(session.access) || !desktopUnified || !session.owner || session.focusRestored) return;
    session.focusRestored = true;
    queueMicrotask(() => {
      if (!isAccessCurrent(session.access)) return;
      if (session.owner === 'terminal') onReturnToTerminal?.();
      else ref.current?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    if (!desktopUnified) return undefined;
    const picker = uploadRef.current;
    let sawWindowBlur = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const onCancel = () => restoreFilePickerOwner(true);
    const onWindowBlur = () => {
      if (filePickerPendingRef.current) sawWindowBlur = true;
    };
    const onWindowFocus = () => {
      if (!filePickerPendingRef.current || !sawWindowBlur) return;
      if (fallbackTimer != null) clearTimeout(fallbackTimer);
      fallbackTimer = setTimeout(restoreFilePickerOwner, 0);
    };
    picker?.addEventListener('cancel', onCancel);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      if (fallbackTimer != null) clearTimeout(fallbackTimer);
      picker?.removeEventListener('cancel', onCancel);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [desktopUnified, onReturnToTerminal]);
  // Hardware Back closes the history panel and follows the same desktop focus restoration as its close
  // button; mobile still takes the identical setPanelOpen(false) path inside closeOverlay.
  useBackButton(panelOpen, () => closeOverlay(setPanelOpen));
  useBackButton(cmdEditOpen || chatEditOpen, () => {
    if (cmdEditOpen) closeOverlay(setCmdEditOpen);
    else closeOverlay(setChatEditOpen);
  });

  // The system can drop the soft keyboard WITHOUT blurring the focused field — e.g. an app-switch gesture
  // aborted mid-way, or Android's Back. Reconcile against the baseline-aware physical height while still
  // ignoring iOS offsetTop churn. Only a real height recovery clears stale focus.
  const kbdWasUpRef = useRef(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const reconcile = () => {
      if (physicalKeyboardUp()) { kbdWasUpRef.current = true; return; }
      if (!kbdWasUpRef.current) return;
      kbdWasUpRef.current = false;
      const active = document.activeElement;
      if ((active === cmdRef.current || active === ref.current) && active instanceof HTMLElement) {
        active.blur();
      }
      setKeyboardUp(false);
    };
    reconcile();
    vv.addEventListener('resize', reconcile);
    return () => vv.removeEventListener('resize', reconcile);
  }, []);

  const anchorRef = useRef<{ head: string; tail: string; owner: typeof accessOwner } | null>(null); // 起录时的光标两侧文本
  const caretRef = useRef<number | null>(null);                    // 程序化改 value 后要落的光标位置
  const suppressVoiceRef = useRef(false);           // 录音中点发送/填入 → 抑制后续 partial/定稿回写

  // 定稿:把整段识别文字插在起录锚点处。录音中已发送过(suppress)则丢弃这次定稿,不再回写。
  const commitVoice = (text: string): boolean => {
    const anchor = anchorRef.current;
    if (!anchor || anchor.owner !== accessOwner || !isAccessCurrent(accessOwner)) return false;
    if (suppressVoiceRef.current) return false;
    const { head, tail } = anchor;
    setValue(head + text + tail);
    caretRef.current = head.length + text.length;
    return true;
  };
  const voice = usePushToTalk({ onText: commitVoice, mode: voiceMode });
  const recording = voice.state === 'recording' || voice.state === 'finalizing';
  const capturing = voice.state === 'recording';
  const recognizing = voice.state === 'finalizing';
  useScreenWakeLock(recording); // 语音激活时屏幕常亮,别中途变暗/锁屏

  // 录音中:partial 实时写进框、插在锚点处,光标跟到插入末尾。已 suppress(发送过)则不再回写。
  useEffect(() => {
    if (voice.state !== 'recording' && voice.state !== 'finalizing') return;
    if (suppressVoiceRef.current) return;
    const anchor = anchorRef.current;
    if (!anchor || !isAccessCurrent(anchor.owner)) return;
    const { head, tail } = anchor;
    setValue(head + voice.partial + tail);
    caretRef.current = head.length + voice.partial.length;
  }, [accessOwner, voice.partial, voice.state]);

  // 程序化更新 value 后,把光标落到 caretRef、并把高度撑开。
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let caretAtEnd = false;
    if (caretRef.current != null) {
      const pos = caretRef.current; caretRef.current = null;
      // iOS 陷阱:对「未聚焦」的 textarea 调 setSelectionRange,会让它变成 document.activeElement 却不弹
      // 键盘 → 之后点它都被当成「已聚焦」无反应,必须点别处失焦再点回来才弹。语音回写时框是未聚焦的
      // (录音中 readOnly、且用户没点过),所以只在框真的聚焦(用户在编辑)时才恢复光标,绝不主动夺焦。
      if (document.activeElement === el) {
        try { el.setSelectionRange(pos, pos); } catch {}
      }
      caretAtEnd = pos >= value.length; // 程序化插入(语音)且光标在末尾
    }
    autoGrow(el);
    // 内容超过最大高度时,程序化插入(语音)不会触发原生滚动 → 光标在末尾就滚到最新行。
    if (caretAtEnd) el.scrollTop = el.scrollHeight;
  }, [value]);

  // 点按切换:起录(锚定当前光标)或停止。
  const toggleMic = () => {
    if (recording) { voice.stop(); return; }
    if (!isAccessCurrent(accessOwner)) return;
    const el = ref.current;
    const sel = el ? el.selectionStart : value.length;
    anchorRef.current = { head: value.slice(0, sel), tail: value.slice(sel), owner: accessOwner };
    suppressVoiceRef.current = false;
    voice.start();
  };

  // Grow to fit content; CSS max-height caps it at 3 lines, after which it scrolls. +2 accounts
  // for the border under box-sizing: border-box.
  // Also drives the `multi` layout: past one line the textarea takes the full width and the mic/send
  // become an overlay in the box's bottom-right corner (styles.css .input-wrap.multi).
  //
  // A textarea can't report its own soft-wrap points, so both decisions are measured on a hidden
  // mirror <div> that replicates the textarea's font/padding/wrapping at any width we ask (the
  // standard caret-position technique; verified pixel-identical against a real textarea in Chrome):
  //   • `multi`  — would the text fit ONE line at the SINGLE-LINE width (pill minus the inline
  //     buttons)? Enter and exit are the same predicate measured at the same fixed width — the pill's,
  //     which no layout choice feeds back into — so the buttons return inline the moment the text fits
  //     beside them again, and the two layouts can never disagree into a render loop (measuring at the
  //     textarea's CURRENT width is what caused the black-screen crash).
  //   • `crowd` — does the LAST line (marker <span>'s offsetLeft at full width) run into the button
  //     corner? Then the textarea reserves a bottom strip via padding. The strip is EXACTLY one line:
  //     29px = line 22 + normal bottom padding 7, so "n lines + strip" ≡ "n+1 lines" in height —
  //     reaching the buttons jumps straight to the post-wrap height, the wrap itself doesn't move the
  //     box, and the strip releases blip-free once the short new line clears the zone. The buttons keep
  //     their 34px size — their top edge may graze the previous line's descenders (user-approved).
  // The zone slack is deliberately TIGHT (8px ≈ caret + breathing room): the mirror is pixel-exact
  // (verified against a real textarea at multiple widths, CJK + fullwidth punctuation), and a fat
  // slack made the text yield to the buttons a full character early — visibly "wrapping when it
  // clearly still fits".
  const ONE_LINE = 40; // px: 22px line + 14px padding, with slack
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  // Text metrics at an arbitrary rendered width (the mirror's padding matches the textarea's, so
  // `width` means "textarea offsetWidth"): total height + where the last line ends.
  const measureAt = (text: string, width: number): { h: number; endX: number } | null => {
    const m = mirrorRef.current;
    if (!m) return null;
    m.style.width = `${width}px`;
    m.textContent = text;
    const marker = document.createElement('span');
    m.appendChild(marker);
    return { h: m.offsetHeight, endX: marker.offsetLeft };
  };
  const autoGrow = (el: HTMLTextAreaElement | null): void => {
    if (!el) return;
    el.style.height = 'auto';
    // Inline the zone/button widths that are ACTUALLY rendered: a keyless install has no mic, so its
    // text runs up to the send button, not a phantom mic earlier.
    const inline = micAvailable ? 76 : 38; // single-line row: gap 4 + mic 34 (+ gap 4 + send 34)
    const zone = micAvailable ? 86 : 48;   // overlay corner: mic 34 + gap 4 + send 34 + inset 6 + 8 slack
    const inner = (el.parentElement?.clientWidth ?? 0) - 11; // pill content width (clientWidth minus 5+6 padding)
    const narrow = el.value ? measureAt(el.value, inner - inline) : null;
    const isMulti = narrow ? narrow.h > ONE_LINE : false; // no mirror/empty → single-line layout
    setMulti(isMulti);
    const full = isMulti ? measureAt(el.value, inner) : null;
    setCrowd(!!full && inner - full.endX < zone);
    el.style.height = `${el.scrollHeight + 2}px`;
  };

  // 录音中点发送/填入:发送的是当前可见文字,所以停掉语音并抑制尾随定稿回写。
  const stopVoiceForSubmit = () => {
    if (recording) { suppressVoiceRef.current = true; void voice.stop(); }
  };

  const sendToPane = async (text: string, enter: boolean) => {
    try {
      // An unresolved desktop target must not fall back to a pane-only write.
      if (draftTarget === null) throw new ApiError('Missing tmux target', 409, null, 'TMUX_TOPOLOGY_CHANGED');
      if (draftTarget) await sendText(pane, text, enter, draftTarget);
      else await sendText(pane, text, enter);
    } catch (error) {
      reportInputError(error);
      return false;
    }
    if (!isAccessCurrent(accessOwner)) return false;
    if (enter) onSent?.(text);
    else onSent?.(text, false);
    return true;
  };

  // Type the draft, optionally followed by Enter. Lock synchronously before the request: /send waits
  // for tmux's text→Enter pacing, so leaving the editor active let rapid taps launch the same request
  // several times before the first one returned.
  const submitDraft = async (enter: boolean): Promise<void> => {
    if (!isAccessCurrent(accessOwner) || !pane || (!enter && !value) || submitInFlightRef.current) return;
    const text = value;
    submitInFlightRef.current = true;
    setSubmitting(true);
    onDraftSubmitting?.(true);
    stopVoiceForSubmit();
    try {
      if (!await sendToPane(text, enter) || !isAccessCurrent(accessOwner)) return;
      setValue('');
      if (onDraftSubmitted) {
        onDraftSubmitted();
        return;
      }
      requestAnimationFrame(() => {
        if (!isAccessCurrent(accessOwner)) return;
        autoGrow(ref.current); // shrink back to one line once cleared
        if (enter && desktopUnified) ref.current?.focus({ preventScroll: true });
      });
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
      onDraftSubmitting?.(false);
    }
  };
  const send = () => submitDraft(true);

  // Command mode types STRAIGHT into the terminal: every keystroke is streamed to tmux as it's typed
  // (onText → send-keys + wake), and the field is wiped back to empty — so your text appears in the
  // pane like a real shell, not staged in the box the way agent (compose) mode does. The system
  // keyboard still drives it (so IMEs work): while an IME composes we hold, then flush the committed
  // word on compositionend. Agent mode keeps the box as a normal composer.
  const composingRef = useRef(false);
  const compositionOwnerRef = useRef<typeof accessOwner | null>(null);
  const streamInput = (el: HTMLInputElement): void => {
    const text = el.value;
    el.value = ''; // keep the capture field empty — the terminal is the display
    if (!text) return;
    // An armed Ctrl/Alt (from the keybar) composes the system keyboard's next single letter/digit into
    // the tmux combo (C-<x> / M-<x>) instead of streaming the raw char; then the one-shot modifier resets.
    const active = MODIFIERS.some((m) => modActive(mods[m]));
    if (active && text.length === 1) {
      const composed = withMods({ kind: 'text', ch: text }, mods);
      if (composed?.kind === 'key') { onKey(composed.name); setMods(consumeMods); return; }
    }
    onText(text); // straight to the pane
    if (active) setMods(consumeMods);
  };
  const onCommandInput = (event: FormEvent<HTMLInputElement>): void => {
    if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) return;
    if (composingRef.current) return; // mid-IME — wait for the commit
    streamInput(event.currentTarget);
  };
  const onCompositionStart = () => {
    if (mode !== 'command') return;
    composingRef.current = true;
    compositionOwnerRef.current = accessOwner;
  };
  const onCompositionEnd = (event: CompositionEvent<HTMLInputElement>): void => {
    if (mode !== 'command') return;
    composingRef.current = false;
    const owner = compositionOwnerRef.current;
    compositionOwnerRef.current = null;
    if (!isAccessCurrent(owner)) { event.currentTarget.value = ''; return; }
    streamInput(event.currentTarget); // the committed IME word (e.g. a Chinese character) goes to the pane now
  };
  // Command-mode Enter/Backspace are terminal keys (the text already streamed): Return runs the line,
  // Backspace deletes in the shell (the capture field is empty, so there's nothing local to erase).
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (mode !== 'command' || isImeKey(event.nativeEvent)) return;
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onKey('Enter'); return; }
    if (event.key === 'Backspace') { event.preventDefault(); onKey('BSpace'); }
  };

  const onComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (desktopUnified && event.key === 'Escape' && !isImeKey(event.nativeEvent)) {
      event.preventDefault();
      ref.current?.blur();
      if (onDraftDismiss) onDraftDismiss();
      else onReturnToTerminal?.();
      return;
    }
    if (isDraftSendKey(event.nativeEvent, desktopUnified, commandEnter)) {
      event.preventDefault();
      if (!event.repeat) void send();
    }
  };

  // ⌨ toggle: focus the hidden capture (pops the system keyboard) or blur it (dismisses it). onFocus/
  // onBlur keep `keyboardUp` in sync, so tapping the terminal — which blurs the capture — also hides it.
  const toggleKeyboard = () => {
    const el = cmdRef.current;
    if (!el) return;
    if (document.activeElement === el) el.blur(); else el.focus({ preventScroll: true });
  };

  // The field the keyboard gesture drives depends on the current page: command → the hidden capture,
  // chat → the composer textarea. Keyed off pageIndexRef so it's correct from the long-lived pager effect
  // too (which closes over a stale `mode`). The ⌨ button still taps-to-toggle; the handle's tap flips pages.
  const fieldForPage = (page: number): HTMLInputElement | HTMLTextAreaElement | null => (
    page === 0 ? cmdRef.current : ref.current
  );

  // Pick a command from the panel: fill the box (never send), close the panel, refocus so the user
  // can edit before submitting.
  const insertion = useDraftInsertion();
  const pick = (cmd: string): boolean => {
    const field = ref.current;
    if (!field || !isAccessCurrent(accessOwner) || submitInFlightRef.current || recording) return false;
    overlayOwnerRef.current = null;
    // Insertion owns focus after the last dialog closes, even with the keyboard up.
    if (pageIndexRef.current === 0) setModeRef.current('agent', false);
    setValue(insertion.insert(field, cmd, accessOwner, () => isAccessCurrent(accessOwner) && ref.current === field));
    setPanelOpen(false);
    return true;
  };

  const sendFav = (text: string): void => {
    if (!isAccessCurrent(accessOwner) || !pane) return;
    void sendToPane(text, true);
  };


  // Explicit key/text items share one dispatcher in both modes. Text items decide whether a tap also
  // presses Enter; old implicit ESC/Tab favorites were converted to key items by the v6→v7 migration.
  const runShortcut = (f: ShortcutItem): void => {
    if (f.kind === 'key') { onKey(f.text); return; }
    if (f.enter) { sendFav(f.text); return; }
    onText(f.text);
  };
  // A command chip's label: a key fav shows its pretty ⌃C label, a command shows its text.
  const favLabel = (f: ShortcutItem): string => (
    f.kind === 'key' ? (f.label || f.text) : f.text
  );
  // Long-press action for a command chip: only a ⏎ (with-Enter) command gets one — HOLD types it WITHOUT
  // the Enter, so you can edit/append in the shell before running it yourself. Keys and plain (type-only)
  // commands already do exactly that on a tap, so they have no distinct hold (returns undefined = tap only).
  const holdTypeOnly = (f: ShortcutItem): (() => void) | undefined =>
    (f.kind === 'key' || !f.enter ? undefined : () => onText(f.text));
  const holdProps = (f: ShortcutItem): { onHold?: () => void } => {
    const onHold = holdTypeOnly(f);
    return onHold ? { onHold } : {};
  };

  // Imperative surface: the topbar idea panel drops a picked idea into the box (fill, never send); a clean
  // single tap on the terminal dismisses the keyboard (blur whichever field — command capture or composer —
  // currently holds it; a no-op when it's already down). Kept synchronous inside the tap gesture.
  useImperativeHandle(fwdRef, () => ({
    fill: pick, insert: pick, insertOwner: accessOwner,
    keepKeyboardForGesture: () => {
      const active = document.activeElement;
      const keyboardOpen = physicalKeyboardUp()
        || active === cmdRef.current
        || active === ref.current;
      if (!keyboardOpen) return false;
      const field = fieldForPage(pageIndexRef.current);
      field?.focus({ preventScroll: true });
      return !!field;
    },
    hideKeyboard: () => {
      const a = document.activeElement;
      if (a instanceof HTMLElement && (a === cmdRef.current || a === ref.current)) a.blur();
    },
    composerFocused: () => document.activeElement === ref.current,
    focusComposer: () => {
      // A tablet keyboard shortcut can arrive while the touch dock shows command keys.
      if (pageIndexRef.current === 0) setModeRef.current('agent');
      ref.current?.focus({ preventScroll: true });
    },
  }), [accessOwner, recording]);

  // After an upload, append the uploaded files' absolute paths to the box. The caller decides whether
  // insertion also focuses the composer: mobile keeps typing there; desktop restores the picker owner.
  // One file → the full path. Multiple → write the shared dir prefix ONCE and brace-expand the names
  // (`/…/.upload/{a.png,b.png}`); if they somehow don't share a dir, fall back to space-joined paths.
  const insertPaths = (
    paths: string[],
    { focusComposer = true }: { focusComposer?: boolean } = {},
  ): void => {
    if (!isAccessCurrent(accessOwner) || !paths.length) return;
    const firstPath = paths[0];
    if (firstPath === undefined) return;
    let text: string;
    if (paths.length === 1) {
      text = firstPath;
    } else {
      const dir = firstPath.slice(0, firstPath.lastIndexOf('/') + 1);
      text = paths.every((p) => p.startsWith(dir))
        ? `${dir}{${paths.map((p) => p.slice(dir.length)).join(',')}}`
        : paths.join(' ');
    }
    setValue((v) => (v && !/\s$/.test(v) ? `${v} ${text}` : (v ?? '') + text));
    requestAnimationFrame(() => {
      if (!isAccessCurrent(accessOwner)) return;
      if (focusComposer && (!desktopUnified || document.activeElement === document.body
        || document.activeElement === ref.current)) ref.current?.focus();
      autoGrow(ref.current);
    });
  };

  // ＋ upload: the multi-select pipeline lives in useUpload (transient note state + per-file sequential
  // transfer via the app-wide overlay); onPaths pastes the uploaded absolute paths into the composer.
  const { upload, uploadFiles } = useUpload({
    cwd,
    ...(onAuthFail ? { onAuthFail } : {}),
    onPaths: (paths: string[]) => insertPaths(paths, {
      // Desktop restores the captured picker owner after upload; only a composer-owned session may let
      // the path-insertion frame focus the textarea. Mobile keeps its existing focus/soft-keyboard path.
      focusComposer: !desktopUnified || filePickerSessionRef.current?.owner === 'composer',
    }),
  });

  // 填入: type the box text into the pane WITHOUT Enter (no submit), then clear — the secondary to
  // 发送 (which types + Enter). Mirrors send() with enter=false; a filled command is still recorded.
  const fill = () => submitDraft(false);

  // 发送 carries both submit actions on one button via pointer (tap vs hold), so they never collide:
  //   tap        → send() (type + Enter)
  //   long-press → fill() (type WITHOUT Enter) — armed only when there's text to fill
  // Pointer events only (no onClick), matching the keybar/⌫ pattern.
  // Movement gate (10px, same as HoldButton/MicButton): in multi the button hovers OVER the text, so a
  // caret-handle drag can start on it — pointer capture routes the eventual up back here even after the
  // finger left, and firing send() on that up meant "drag the caret near the corner" = message sent +
  // keyboard gone. A moved pointer is a drag, not a tap: cancel both tap and long-press.
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendLongRef = useRef(false);
  const sendPtRef = useRef({ x: 0, y: 0, moved: false });
  // A pane correction keeps the draft, but a gesture already in progress belongs to the old terminal.
  useLayoutEffect(() => {
    setInputOwner(owner => owner === 'command' ? null : owner);
    setKeyboardUp(document.activeElement === ref.current);
    composingRef.current = false;
    compositionOwnerRef.current = null;
    setMods(current => Object.values(current).some(modActive) ? { ctrl: 'off', shift: 'off', alt: 'off' } : current);
    return () => {
      if (sendTimer.current !== null) clearTimeout(sendTimer.current);
      sendPtRef.current.moved = true;
    };
  }, [pane]);
  const sendDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.cancelable) event.preventDefault();
    sendLongRef.current = false;
    sendPtRef.current = { x: event.clientX, y: event.clientY, moved: false };
    if (!value || submitInFlightRef.current) return;
    sendTimer.current = setTimeout(() => {
      sendLongRef.current = true;
      navigator.vibrate?.(12);
      fill();
    }, 450);
  };
  const sendMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const p = sendPtRef.current;
    if (p.moved || Math.hypot(event.clientX - p.x, event.clientY - p.y) <= 10) return;
    p.moved = true;
    if (sendTimer.current != null) clearTimeout(sendTimer.current); // a drag disarms the long-press too
    sendTimer.current = null;
  };
  const sendUp = () => {
    if (sendTimer.current != null) clearTimeout(sendTimer.current);
    sendTimer.current = null;
    if (sendLongRef.current) { sendLongRef.current = false; return; } // long-press already filled
    if (sendPtRef.current.moved) return; // drag, not a tap
    send();
  };
  const sendCancel = () => {
    if (sendTimer.current != null) clearTimeout(sendTimer.current);
    sendTimer.current = null;
    sendLongRef.current = false;
  };

  // —— multi 态按钮的「幽灵命中」(pointer-events:none + 容器手动命中) ——
  // 真机 #hud 实测:多行拖光标收键盘时,页面从头到尾收不到任何 pointer 事件、也没有 focusout——
  // 那是 Chrome 原生选择手柄拖拽(浏览器内部),结束时 Chrome 对落点做【原生命中测试】,命中
  // 非可编辑元素(悬浮的麦克风/发送)就直接藏输入法(vv 429→810,textarea 仍聚焦)。事件层
  // (preventDefault/位移门槛/keepDockFocus)对一个不产生页面事件的手势无从拦截。
  // 唯一能改变原生命中测试结果的开关是 pointer-events:none:多行态按钮退出命中测试
  // (styles.css .multi),任何落点都穿透到 textarea(可编辑)→ 键盘不藏。按钮点按改由药丸容
  // 器在 capture 阶段手动命中按钮矩形,复用原手势逻辑(发送 tap/长按、位移门槛全保留)。
  const ghostRef = useRef<GhostTarget | null>(null);                 // 'send' | 'mic' —— 当前被幽灵按下的按钮
  const micPtRef = useRef({ x: 0, y: 0, moved: false });
  const ghostHit = (event: ReactPointerEvent<HTMLDivElement>): GhostTarget | null => {
    if (!multi) return null;
    const targets: Array<[GhostTarget, string]> = [
      ['send', '.input-send'],
      ['mic', '.input-mic'],
    ];
    for (const [name, selector] of targets) {
      const b = event.currentTarget.querySelector<HTMLElement>(selector);
      if (!b) continue;
      const r = b.getBoundingClientRect();
      if (event.clientX >= r.left && event.clientX <= r.right
        && event.clientY >= r.top && event.clientY <= r.bottom) return name;
    }
    return null;
  };
  const ghostDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const hit = ghostHit(event);
    if (!hit) return;
    event.stopPropagation();                  // 这一下属于按钮:别让 textarea 的录音接管/聚焦逻辑吃到
    if (event.cancelable) event.preventDefault(); // 也不移光标、不改焦点(textarea 聚焦态原样保留)
    ghostRef.current = hit;
    if (hit === 'send') sendDown(event);
    else micPtRef.current = { x: event.clientX, y: event.clientY, moved: false };
  };
  const ghostMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const g = ghostRef.current;
    if (!g) return;
    if (g === 'send') { sendMove(event); return; }
    const p = micPtRef.current;
    if (!p.moved && Math.hypot(event.clientX - p.x, event.clientY - p.y) > 10) p.moved = true;
  };
  const ghostUp = () => {
    const g = ghostRef.current;
    ghostRef.current = null;
    if (!g) return;
    if (g === 'send') { sendUp(); return; }
    if (!micPtRef.current.moved && voice.state !== 'requesting' && voice.state !== 'finalizing') toggleMic();
  };
  const ghostCancel = () => {
    const g = ghostRef.current;
    ghostRef.current = null;
    if (g === 'send') sendCancel();
  };

  return (
    <div className={`bottom-dock${desktopUnified ? ' desktop-unified' : ''}`} data-dock-mode={mode}>
      <div className="dock-left" ref={dockLeftRef} onPointerDown={keepDockFocus}>
        {/* ONE morphing handle. At rest it's the two-dot page indicator (filled dot = current page); TAP it
            to flip command ⇄ chat, swipe it (or the dock) sideways to page. Under a VERTICAL drag the two
            dots slide together, widen and fuse into a single bar (--morph) that follows the finger (--drag)
            — the keyboard grabber — arming blue past the commit point. The tiny mode label is absolute so it
            adds no height. It sits OUTSIDE the pager, so its tap never collides with the swipe handlers. */}
        {!desktopUnified && (
          <button type="button" className="dock-handle" ref={handleRef} aria-label={t('dock.mode.toggle')}
            onClick={() => setMode(mode === 'command' ? 'agent' : 'command')}>
            <span className="dock-mode-label">{mode === 'command' ? t('dock.mode.command') : t('dock.mode.chat')}</span>
            <span className="dock-dots">
              <i className={`dock-dot${mode === 'command' ? ' on' : ''}`} data-page="command" aria-hidden="true" />
              <i className={`dock-dot${mode === 'agent' ? ' on' : ''}`} data-page="agent" aria-hidden="true" />
            </span>
          </button>
        )}
        <div className="dock-pager" ref={pagerRef}>
          <div className={`dock-track${pageIndex === 1 ? ' at-chat' : ''}`} ref={trackRef}>
            {!desktopUnified && <div key={pane} className={`dock-page command${mode === 'command' ? ' on' : ''}`}>
              {/* Hidden capture: the ⌨ key focuses it to pop the system keyboard; each keystroke then
                  streams straight into the pane and the field wipes to empty (the terminal is the
                  display). onFocus/onBlur track whether the keyboard is up. */}
              <input
                ref={cmdRef}
                className="cmd-capture"
                type="text"
                onInput={onCommandInput}
                onKeyDown={onInputKeyDown}
                onCompositionStart={onCompositionStart}
                onCompositionEnd={onCompositionEnd}
                onFocus={() => { setInputOwner('command'); setKeyboardUp(true); }}
                onBlur={() => { setInputOwner(null); setKeyboardUp(false); }}
                enterKeyHint="send"
                aria-label={t('dock.command.placeholder')}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
              />
              <div className="quick-bar">
                <div className="quick-scroll">
                  <button type="button" className="quick-fix quick-fix-kbd"
                    aria-pressed={keyboardUp} aria-label={keyboardUp ? t('dock.kbdHide') : t('dock.kbdShow')}
                    onPointerDown={keepFocus} onClick={toggleKeyboard}>
                    <KeyboardIcon down={keyboardUp} /><span>{keyboardUp ? t('dock.kbdHide') : t('dock.kbdShow')}</span></button>
                  <IdeaButton />
                  {/* Global commands first (grey), then this window's (green). A with-Enter fav shows a
                      trailing ⏎ so you know a tap will RUN it; HOLD a ⏎ command to type it WITHOUT Enter
                      (drop it in the shell and edit/append before you run it yourself). */}
                  {commandShortcuts.map((f, i) => (
                    <HoldButton key={`g:${shortcutIdentity(f)}:${i}`} className="quick-cmd quick-cmd-plain"
                      onTap={() => runShortcut(f)} {...holdProps(f)}>
                      {favLabel(f)}{f.kind !== 'key' && f.enter && <span className="qc-enter" aria-hidden="true">⏎</span>}</HoldButton>
                  ))}
                  {windowShortcuts.map((f, i) => (
                    <HoldButton key={`w:${shortcutIdentity(f)}:${i}`} className="quick-cmd quick-cmd-win"
                      onTap={() => runShortcut(f)} {...holdProps(f)}>
                      {favLabel(f)}{f.kind !== 'key' && f.enter && <span className="qc-enter" aria-hidden="true">⏎</span>}</HoldButton>
                  ))}
                  <button type="button" className="quick-cmd quick-cmd-add" aria-label={t('cmd.editTitle')}
                    onPointerDown={keepFocus} onClick={() => openOverlay(setCmdEditOpen)}><GearIcon /></button>
                </div>
              </div>
              <KeyBar onKey={onKey} onText={onText} mods={mods} setMods={setMods} keyHeldRef={keyHeldRef} />
            </div>}
            <div className={`dock-page chat${mode === 'agent' ? ' on' : ''}`}>
              {/* Inline note = post-run errors / rejected types only; active-transfer progress + cancel
                  now live in the app-wide <UploadOverlay/>. */}
              {upload && (
                <div className="dock-upload error">
                  <span className="dock-upload-label">{upload.label}</span>
                </div>
              )}
              <div className="quick-bar">
                <div className="quick-scroll">
                  <button type="button" className="quick-fix" aria-label={t('dock.attach')}
                    disabled={!accessOwner.allowed || (!!upload && !upload.error)}
                    onClick={() => {
                      if (!isAccessCurrent(accessOwner)) return;
                      uploadPickerRef.current = accessOwner;
                      leaveTerminalForControl();
                      filePickerPendingRef.current = desktopUnified;
                      filePickerSessionRef.current = desktopUnified
                        ? { owner: overlayOwnerRef.current, focusRestored: false, phase: 'open', access: accessOwner }
                        : null;
                      overlayOwnerRef.current = null;
                      uploadRef.current?.click();
                    }}>
                    <UploadIcon /><span>{t('dock.attach')}</span></button>
                  <IdeaButton />
                  {/* Tap a chip to send it; HOLD a message chip to TYPE it into the terminal (the agent's /
                      shell's input line, no Enter) so you can edit before running — matching command mode's
                      hold. It goes to the pane, NOT the chat composer (these are terminal commands, not chat
                      text). A key fav has nothing to edit, so it has no hold. */}
                  {chatShortcuts.map((f, i) => (
                    <HoldButton key={`${pane}:${shortcutIdentity(f)}:${i}`}
                      data-direct={f.kind !== 'key' && f.enter || undefined} className={`quick-cmd qc-${f.kind === 'key' ? 'esc' : chipTint(f.text)}`}
                      onTap={() => runShortcut(f)} {...holdProps(f)}>
                      {favLabel(f)}</HoldButton>
                  ))}
                  <button type="button" className="quick-cmd quick-cmd-add" aria-label={t('chat.editTitle')}
                    onClick={() => openOverlay(setChatEditOpen)}><GearIcon /></button>
                </div>
              </div>
              {/* 离屏(非 display:none)以便程序化 .click() 在 iOS Safari 可靠唤起原生选择器,见 .browse-file-input。 */}
              <input ref={uploadRef} className="browse-file-input" type="file" multiple
                accept={UPLOAD_ACCEPT}
                disabled={!accessOwner.allowed}
                onChange={async (e) => {
                  const session = filePickerSessionRef.current;
                  const owner = uploadPickerRef.current;
                  uploadPickerRef.current = null;
                  const isCurrent = () => isAccessCurrent(owner);
                  // FileList is live: clearing the picker also empties references already read from
                  // `input.files` in real browsers. Snapshot it before clearing so the upload keeps
                  // the user's selection while still allowing the same file to be picked again.
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  filePickerPendingRef.current = false;
                  overlayOwnerRef.current = null;
                  if (!isCurrent()) {
                    filePickerSessionRef.current = null;
                    return;
                  }
                  if (session?.phase === 'open') {
                    session.phase = 'uploading';
                    // A window-focus fallback may have restored the owner before the browser emitted
                    // `change`. Re-enter the no-input upload state synchronously; the session retains its
                    // original owner so completion can restore it without relying on event timing.
                    if (session.focusRestored) {
                      onLeaveTerminal?.();
                      const composer = ref.current;
                      if (document.activeElement === composer) composer?.blur();
                      session.focusRestored = false;
                    }
                  }
                  await uploadFiles(files, isCurrent);
                  if (isCurrent() && filePickerSessionRef.current === session) restoreFilePickerOwner(true);
                }} />
              {/* flex 行:textarea(占满)· 麦克风 · 发送,全是 flex 兄弟、不重叠文字框,所以选词/移光标碰不到
                  按键。录音时整条变绿 + 呼吸。＋上传与▤常用已上移到快捷栏。 */}
              {voice.error && <div className="voice-error voice-error-dock" role="alert">{voice.error}</div>}
              <div className={`input-wrap${capturing ? ' recording' : ''}${recognizing ? ' recognizing' : ''}${multi ? ' multi' : ''}${crowd ? ' crowd' : ''}`}
                onPointerDownCapture={ghostDown} onPointerMoveCapture={ghostMove}
                onPointerUpCapture={ghostUp} onPointerCancelCapture={ghostCancel}>
                <textarea
                  ref={ref}
                  className="input-text"
                  rows={1}
                  value={value}
                  // 录音中点输入框 = 点大号“停止”:正常结束录音并等待后台定稿。阻止这次原生聚焦，避免同
                  // 一个手势又弹键盘；最终识别仍走 commitVoice 写回，不能像发送动作那样 suppress 掉。
                  onPointerDown={(e) => {
                    if (!recording) return; // 未录音:交给原生点击聚焦即可
                    if (e.cancelable) e.preventDefault();
                    void voice.stop();
                  }}
                  aria-readonly={submitting}
                  onBeforeInput={(e) => {
                    if (submitInFlightRef.current) e.preventDefault();
                  }}
                  onPaste={(event) => {
                    const images = clipboardImages(event.clipboardData);
                    if (!images.length) return;
                    event.preventDefault();
                    if (submitInFlightRef.current) return;
                    void uploadFiles(images, () => isAccessCurrent(accessOwner));
                  }}
                  onChange={(e) => {
                    if (submitInFlightRef.current) {
                      e.target.value = value;
                      return;
                    }
                    setValue(e.target.value);
                    autoGrow(e.target);
                  }}
                  onKeyDown={onComposerKeyDown}
                  onFocus={() => { insertion.reset(); setInputOwner('agent'); setKeyboardUp(true); }}
                  onBlur={() => { setInputOwner(null); setKeyboardUp(false); }}
                  placeholder={desktopUnified
                    ? t(keyboardUp ? 'dock.input.exitDraft' : 'dock.input.enterDraft')
                    : t('dock.input.placeholder')}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
                {/* 末行位置测量镜像(隐藏):同宽同字体同换行,marker 的 offsetLeft = 文字末端 x,见 lastLineEndX。 */}
                <div ref={mirrorRef} className="input-mirror" aria-hidden="true" />
                {/* 历史:麦克风左侧,只在空框时出现(仅一个图标);一打字就整个隐藏,给文字腾地方。 */}
                {!value && (
                  <button type="button" className="input-history" aria-label={t('dock.history')} title={t('dock.history')}
                    onClick={() => (panelOpen
                      ? closeOverlay(setPanelOpen)
                      : openOverlay(setPanelOpen))}><ClockIcon /></button>
                )}
                {micAvailable && <MicButton active={capturing} recognizing={recognizing}
                  waveform level={voice.level}
                  disabled={(!accessOwner.allowed && !recording) || voice.state === 'requesting'} onToggle={toggleMic} />}
                {/* 发送 ↑ 常驻:点 = 发送组合文本（空框发送裸 Enter）,长按 = 填入。 */}
                <button type="button" className={`input-send${value ? '' : ' is-empty'}`} aria-label={t('dock.send')} title={t('dock.send.hint')}
                  disabled={!accessOwner.allowed || submitting}
                  onPointerDown={sendDown} onPointerMove={sendMove} onPointerUp={sendUp} onPointerCancel={sendCancel} onPointerLeave={sendCancel}>
                  <ArrowUpIcon />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <FavDrawer open={panelOpen} mode={mode} recent={recent} historyOnly
        {...(onRemoveRecent ? { onDelete: onRemoveRecent } : {})}
        onSend={(text) => { closeOverlay(setPanelOpen); sendFav(text); }}
        onFill={pick}
        onClose={() => closeOverlay(setPanelOpen)} />
      {/* Command-mode saved-command editor (opened by the ⚙ in the command quick-bar): two list sections
          (global + this window) over one add row whose 命令/按键 tab picks what you add. Mounted only while
          open so it seeds fresh each time. Never touches the agent list. */}
      {cmdEditOpen && <CmdFavEditor windowId={windowId} presets={serverShortcuts.command}
        onChange={refreshCommandShortcuts} onClose={() => closeOverlay(setCmdEditOpen)} />}
      {/* Chat-mode saved-message editor (opened by the ⚙ in the chat quick-bar): one global list whose
          消息/按键 tab picks what you add. Same card as command mode, chat variant. */}
      {chatEditOpen && <CmdFavEditor variant="chat" presets={serverShortcuts.chat}
        onChange={refreshChatShortcuts} onClose={() => closeOverlay(setChatEditOpen)} />}
    </div>
  );
}

export default forwardRef<BottomDockHandle, BottomDockProps>(BottomDock);
