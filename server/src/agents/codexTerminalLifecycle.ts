import type { ForegroundProcessIdentity, LivePane, ProcessGenerationStatus } from '../agent-runtime/adapter.js';
import { serializePaneInput } from '../paneInput.js';
import { parseRexPaneAddress, rexWindowId } from '../terminalBackends.js';

interface CodexReceiptLocation {
  paneId: string;
  sessionName: string;
  windowId: string;
}

export type CodexReceiptPane = CodexReceiptLocation & (
  { backend?: 'tmux'; tmuxEpoch: string }
  | {
    backend: 'rex';
    rexInstance: string;
    rexSessionId: string;
    rexWindowId: string;
    rexBlockId: string;
  }
);

export type VerifyCodexTerminalTarget = () => Promise<void>;

export interface CodexRexPaneControl {
  paneEpoch(paneId: string): Promise<string | null>;
  // Verify may await process evidence. Persist launch intent synchronously after the transport's
  // final topology and cancellation checks, immediately before the write is attempted.
  runPaneCommand(
    paneId: string, command: string, verify: VerifyCodexTerminalTarget, signal: AbortSignal, beforeSend: () => void,
  ): Promise<unknown>;
}

export type CodexRexProcessCommand = (
  paneId: string, target: ForegroundProcessIdentity, verify: VerifyCodexTerminalTarget, signal: AbortSignal, beforeSend: () => void,
) => Promise<unknown>;

export function validCodexReceiptPane(value: Record<string, unknown>): value is CodexReceiptPane & Record<string, unknown> {
  const { paneId, windowId, sessionName } = value;
  if (typeof paneId !== 'string' || typeof windowId !== 'string'
    || typeof sessionName !== 'string' || !sessionName || sessionName.length > 1_024) return false;
  if (value.backend === 'rex') {
    const target = parseRexPaneAddress(paneId);
    return !!target && windowId === rexWindowId(target)
      && value.rexInstance === target.instance && value.rexSessionId === target.session
      && value.rexWindowId === target.window && value.rexBlockId === target.block
      && value.tmuxEpoch === undefined;
  }
  return (value.backend === undefined || value.backend === 'tmux')
    && /^%\d+$/.test(paneId) && /^@\d+$/.test(windowId)
    && typeof value.tmuxEpoch === 'string' && !!value.tmuxEpoch && value.tmuxEpoch.length <= 1_024;
}

export function codexReceiptPane(pane: LivePane, epoch: string): CodexReceiptPane | null {
  const { paneId, sessionName, windowId } = pane;
  const target = parseRexPaneAddress(paneId);
  if (!target) return /^%\d+$/.test(paneId) ? { paneId, sessionName, windowId, tmuxEpoch: epoch } : null;
  if (target.instance !== epoch || windowId !== rexWindowId(target)) return null;
  return { paneId, sessionName, windowId, backend: 'rex', rexInstance: target.instance,
    rexSessionId: target.session, rexWindowId: target.window, rexBlockId: target.block };
}

export function codexReceiptEpoch(pane: CodexReceiptPane): string {
  return pane.backend === 'rex' ? pane.rexInstance : pane.tmuxEpoch;
}

export function findCodexLifecyclePane(panes: readonly LivePane[], paneId: string): LivePane | null {
  return panes.find(pane => pane.paneId === paneId && pane.availability !== 'unknown') ?? null;
}

export async function codexPaneEpoch(
  paneId: string, commands: { paneEpoch?(paneId: string): Promise<string | null>; rex?: CodexRexPaneControl },
): Promise<string | null> {
  const target = parseRexPaneAddress(paneId);
  if (target) {
    const epoch = await commands.rex?.paneEpoch(paneId);
    return epoch === target.instance ? epoch : null;
  }
  return /^%\d+$/.test(paneId) ? await commands.paneEpoch?.(paneId) ?? null : null;
}

export function serializeCodexLifecycleOperation<T>(paneId: string, operation: () => Promise<T>): Promise<T> {
  const target = parseRexPaneAddress(paneId);
  // Rex commands acquire the ordinary input lock at each guarded side effect. The lifecycle lock
  // serializes competing operations on the same block, even after a move, without reacquiring that lock.
  const key = target ? `rex:codex-lifecycle:${JSON.stringify([target.instance, target.block])}` : paneId;
  return serializePaneInput(key, operation);
}

export function generationEnded(status: ProcessGenerationStatus): boolean {
  return status === 'exited' || status === 'replaced';
}
