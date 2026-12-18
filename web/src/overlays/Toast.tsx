import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircleIcon, CheckIcon, InfoIcon } from '../components/icons.js';

type Kind = 'success' | 'info' | 'warning' | 'error';
interface Notice { kind: Kind; message: string; owner: symbol }
type Update = (previous: Notice | null) => Notice | null;
const Dispatch = createContext<((update: Update) => void) | null>(null);
const Current = createContext<Notice | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = notice.kind === 'error' || notice.kind === 'warning' ? 4000 : 2000;
    const timer = setTimeout(() => setNotice(current => current === notice ? null : current), timeout);
    return () => clearTimeout(timer);
  }, [notice]);
  return <Dispatch.Provider value={setNotice}><Current.Provider value={notice}>
    {children}
  </Current.Provider></Dispatch.Provider>;
}

export function useToast() {
  const dispatch = useContext(Dispatch);
  const api = useMemo(() => {
    const owner = Symbol();
    let active = true;
    let used = false;
    const show = (kind: Kind) => (message: string) => {
      if (!active || !message) return;
      used = true;
      dispatch?.(current => {
        if (current?.kind === 'error' && kind !== 'error') return current;
        if (current?.kind === 'warning' && (kind === 'info' || kind === 'success')) return current;
        return { owner, kind, message };
      });
    };
    const actions = {
      success: show('success'), info: show('info'), warning: show('warning'), error: show('error'),
      dismiss() { if (!used) return; used = false; dispatch?.(current => current?.owner === owner ? null : current); },
    };
    return { actions, mount() {
      active = true;
      return () => { active = false; actions.dismiss(); };
    } };
  }, [dispatch]);
  useLayoutEffect(api.mount, [api]);
  return api.actions;
}

export function useToastVisible() {
  return useContext(Current) !== null;
}

export function ToastOutlet({ portal }: { portal: (children: ReactNode) => ReactNode }) {
  const current = useContext(Current);
  const dispatch = useContext(Dispatch);
  if (!current) return null;
  const { kind, message } = current;
  const urgent = kind === 'error';
  const Icon = kind === 'success' ? CheckIcon : kind === 'info' ? InfoIcon : AlertCircleIcon;
  return portal(<div className={'action-toast is-' + kind} role={urgent ? 'alert' : 'status'}
    aria-live={urgent ? 'assertive' : 'polite'} aria-atomic="true"
    onClick={urgent ? () => dispatch?.(value => value === current ? null : value) : undefined}>
    <Icon /><span>{message}</span>
  </div>);
}

// An independently mounted overlay tree also gets a local outlet.
export function ToastBoundary({ children, portal }: { children: ReactNode; portal: (children: ReactNode) => ReactNode }) {
  const parent = useContext(Dispatch);
  const content = <>{children}<ToastOutlet portal={portal} /></>;
  return parent ? content : <ToastProvider>{content}</ToastProvider>;
}
