import { ToastBoundary } from './Toast.js';
import {
  createContext,
  useContext,
  useMemo,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useFormFocusVisibility } from '../hooks/useFormFocusVisibility.js';
import type { DeviceKind } from '../desktopInput.js';
import { createPortal } from 'react-dom';

interface OverlayEnvironment {
  host: HTMLElement | null;
  device: DeviceKind;
  keyboardInset: number;
  chatTone: string;
  className: string;
}

interface OverlayProviderProps {
  children: ReactNode;
  device?: DeviceKind;
  keyboardInset?: number;
  chatTone?: string;
  host?: HTMLElement | null;
  className?: string;
}

interface OverlayPortalProps {
  children: ReactNode;
  keyboardInset?: number;
  chatTone?: string;
  className?: string;
}

const defaultEnvironment: OverlayEnvironment = {
  host: null,
  device: 'mobile',
  keyboardInset: 0,
  chatTone: 'dusk',
  className: '',
};

const OverlayContext = createContext<OverlayEnvironment>(defaultEnvironment);

function normalizedInset(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

// Fixed children inside a translated workspace already sit above the keyboard.
// In a portal or a height-only workspace they still use the full layout viewport.
function formGeometry(inset: number, lifted: boolean): CSSProperties {
  return {
    '--overlay-keyboard-inset': lifted ? '0px' : `${inset}px`,
    '--overlay-keyboard-center-shift': `${(lifted ? -inset : inset) / 2}px`,
    '--form-height': `calc(100dvh - ${inset}px)`,
  } as CSSProperties;
}

export function workspaceStyle(inset: number, projectHome: boolean): CSSProperties | undefined {
  if (!inset) return undefined;
  return {
    ...formGeometry(inset, !projectHome),
    ...(projectHome ? { height: `calc(100% - ${inset}px)` } : { transform: `translateY(-${inset}px)` }),
  };
}

export function OverlayProvider({
  children,
  device = 'mobile',
  keyboardInset = 0,
  chatTone = 'dusk',
  className = '',
  host,
}: OverlayProviderProps) {
  useFormFocusVisibility(keyboardInset);
  const resolvedHost = host === undefined && typeof document !== 'undefined'
    ? document.getElementById('overlay-root')
    : (host ?? null);
  const environment = useMemo<OverlayEnvironment>(() => ({
    host: resolvedHost,
    device,
    keyboardInset: normalizedInset(keyboardInset),
    chatTone,
    className,
  }), [resolvedHost, device, keyboardInset, chatTone, className]);
  return <OverlayContext.Provider value={environment}>
    <ToastBoundary portal={content => <OverlayPortal>{content}</OverlayPortal>}>{children}</ToastBoundary>
  </OverlayContext.Provider>;
}

export function useDesktopOverlay(): boolean {
  return useContext(OverlayContext).device === 'desktop';
}

// Desktop panes isolate their own controls. Keep a dialog and its backdrop
// outside that stack, without changing the mobile sheet's keyboard geometry.
export function DesktopOverlayPortal(props: OverlayPortalProps) {
  return useDesktopOverlay() ? <OverlayPortal {...props} /> : <>{props.children}</>;
}

export function OverlayPortal({
  children,
  keyboardInset,
  chatTone,
  className = '',
}: OverlayPortalProps) {
  const environment = useContext(OverlayContext);
  const target = environment.host
    ?? (typeof document !== 'undefined' ? document.body : null);
  if (!target) return null;
  const inset = normalizedInset(keyboardInset ?? environment.keyboardInset);
  const style = formGeometry(inset, false);
  const classes = `overlay-layer chat-tone-surface${environment.className ? ` ${environment.className}` : ''}${className ? ` ${className}` : ''}`;
  return createPortal(
    <div className={classes} data-chat-tone={chatTone ?? environment.chatTone} style={style}>
      {children}
    </div>,
    target,
  );
}
