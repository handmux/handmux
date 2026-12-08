import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { sendInput, sendKeys as sendKeyBatch } from '../api.js';
import { authHandled } from '../authGuard.js';
import {
  createTerminalInputQueue,
  type TerminalInputData,
  type TerminalInputQueue,
  type TerminalInputQueueOptions,
} from '../terminalInputQueue.js';

export interface DesktopTerminalHandle {
  wake?(): void;
  inputFailed?(error: unknown): void;
}

export interface DesktopTerminalInputOptions {
  enabled: boolean;
  canInput?: (pane: string) => boolean;
  currentPane?: string | null;
  owner?: string;
  terminalRef: RefObject<DesktopTerminalHandle | null>;
  onAuthFail?: (error: unknown) => void;
  onSubmitted?: (pane: string) => void;
  send?: TerminalInputQueueOptions['send'];
  sendKeys?: TerminalInputQueueOptions['sendKeys'];
}

export type EnqueueDesktopTerminalInput = (
  pane: string | null | undefined,
  data: TerminalInputData | null | undefined,
) => void;

export interface TerminalInputDispatch {
  enqueueInput: EnqueueDesktopTerminalInput;
  enqueueKeys(pane: string | null | undefined, keys: readonly string[]): void;
}

export function useTerminalInput({
  enabled,
  canInput,
  currentPane,
  owner,
  terminalRef,
  onAuthFail,
  onSubmitted,
  send = sendInput,
  sendKeys = sendKeyBatch,
}: DesktopTerminalInputOptions): TerminalInputDispatch {
  const canInputRef = useRef(canInput); canInputRef.current = canInput;
  const queueRef = useRef<TerminalInputQueue | null>(null);
  const currentPaneRef = useRef(currentPane);
  const onAuthFailRef = useRef(onAuthFail);
  const onSubmittedRef = useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;
  currentPaneRef.current = currentPane;
  onAuthFailRef.current = onAuthFail;

  useEffect(() => {
    if (!enabled) return undefined;
    let disposed = false;
    const queue = createTerminalInputQueue({
      send: (pane, hex) => canInputRef.current?.(pane) === false ? Promise.reject(new Error('Agent is reconnecting')) : send(pane, hex),
      sendKeys: (pane, keys) => canInputRef.current?.(pane) === false ? Promise.reject(new Error('Agent is reconnecting')) : sendKeys(pane, keys),
      onDelivered: (pane, submitted) => {
        if (!disposed && pane === currentPaneRef.current) {
          terminalRef.current?.wake?.();
          if (submitted && canInputRef.current?.(pane) !== false) onSubmittedRef.current?.(pane);
        }
      },
      onError: (error, pane) => {
        if (disposed || authHandled(error, onAuthFailRef.current)) return;
        if (pane === currentPaneRef.current) {
          terminalRef.current?.inputFailed?.(error);
        }
      },
    });
    queueRef.current = queue;
    return () => {
      disposed = true;
      queueRef.current = null;
      queue.dispose();
    };
  }, [enabled, owner, send, sendKeys, terminalRef]);

  const enqueueInput = useCallback<EnqueueDesktopTerminalInput>((pane, data) => {
    if (pane && canInputRef.current?.(pane) !== false) queueRef.current?.enqueue(pane, data);
  }, []);
  const enqueueKeys = useCallback((pane: string | null | undefined, keys: readonly string[]) => {
    if (pane && canInputRef.current?.(pane) !== false) queueRef.current?.enqueueKeys(pane, keys);
  }, []);
  return useMemo(() => ({ enqueueInput, enqueueKeys }), [enqueueInput, enqueueKeys]);
}

export function useDesktopTerminalInput(
  options: DesktopTerminalInputOptions,
): EnqueueDesktopTerminalInput {
  return useTerminalInput(options).enqueueInput;
}
