// The pending-interaction adapter shared by the Hook-driven Agents (Claude, CodeBuddy). Their TUIs are the
// same one-line-editor lineage, so the prompts they put on screen have the same shape — a cursor-marked
// numbered option list with a description row under an option — and they parse with the SAME
// `parsePendingPrompt`. What differs is the KEYSTROKE that picks an option, and that turns out to depend on
// the SCREEN rather than on the provider — so both bind one shared sender (paneInput.sendPaneMenuChoice):
//
//   question menu    a digit only MOVES the highlight. Measured live on CodeBuddy 2.156.0, whose picker
//                    ignores the digit outright (the highlight does not budge); and read out of Claude
//                    Code's own bundle (2.1.278), where `1`–`9` go through the same `nme` that ↑/↓ call
//                    while only the `return` branch commits. Answering therefore means walking to the
//                    option and pressing Enter — on both providers.
//   permission gate  the digit commits: measured on CodeBuddy, where a `1` approved a command that really
//                    ran. It is also the safer key there — it names the row instead of stepping to it, so a
//                    misread cursor cannot commit a different answer than the user tapped.
//
// Only a parsed menu from the current pane opens an interaction. A provider's permission Hook can remain
// recorded after the user answers the menu.
import { createHash } from 'node:crypto';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { isInteractionOtherText } from '../agent-runtime/interactionTypes.js';
import type {
  AgentInteractionAdapterV1,
  InteractionAdapterEventSink,
  InteractionAdapterPending,
  InteractionDetail,
  InteractionReceipt,
} from '../agent-runtime/interactionTypes.js';
import { parsePendingPrompt, pendingPromptIdentity } from '../pendingPrompt.js';
import type { PendingPrompt } from '../pendingPrompt.js';
import type { PaneQuestionResponse, PaneMenuResult } from '../paneInput.js';

export interface HookInteractionControl {
  capturePlain(paneId: string): Promise<string>;
  sendChoice(paneId: string, choice: string, expected: PendingPrompt, validate: () => boolean,
    verifyBeforeWrite?: () => Promise<boolean>): Promise<unknown>;
  sendQuestionResponse?(paneId: string, expected: PendingPrompt, response: PaneQuestionResponse,
    validate: () => boolean): Promise<PaneMenuResult>;
}

interface BoxedPermissionRequest {
  identity: string;
  details: InteractionDetail[];
  isCurrent(): boolean;
  verifyBeforeWrite(): Promise<boolean>;
}

function normalizedPrompt(prompt: PendingPrompt, providerId: string, questionActions: boolean,
  permission?: BoxedPermissionRequest | null): InteractionAdapterPending {
  // The card must survive a re-render. The parse carries two volatile pieces: `cursor`, which moves whenever
  // anyone navigates the menu, and the lead-in prose above the question, which the turn retypes as it streams.
  // Hashing the whole parse therefore minted a NEW card whenever either changed, retiring the live one as
  // "resolved" while its gate was still on screen — so an answer could be swallowed AND its card taken away
  // (measured: a user's answer to a live question was accepted by the server and never reached the pane).
  // Identify the gate by what IS the gate: the menu kind, its own question line, and the options offered.
  //
  // The price of a shape-named id is that two DIFFERENT gates of the same shape carry the same id — every
  // review screen, for one. That is Core's problem to tell apart, and it does: a shape that comes back after
  // its card was settled is published as a new interaction with a new id and token, never silently dropped.
  // A provider with a native request identity can distinguish successive gates even if the screen does not.
  const screenIdentity = pendingPromptIdentity(prompt);
  const signature = permission === undefined ? screenIdentity
    : JSON.stringify([screenIdentity, permission?.identity ?? null]);
  const id = `${providerId}-prompt:${createHash('sha256').update(signature).digest('hex').slice(0, 24)}`;
  if (permission === null) return { id, type: 'local_only', intent: 'permission_approval', prompt: prompt.title };
  if (prompt.localOnly) return { id, type: 'local_only', prompt: prompt.title };
  return {
    id,
    type: 'select',
    ...(prompt.question && { intent: 'input_request' }),
    ...(permission && { intent: 'permission_approval', details: permission.details }),
    ...(questionActions && prompt.question && { canCancel: true }),
    ...(questionActions && prompt.question?.other && { allowOther: true }),
    prompt: prompt.leadIn ? `${prompt.leadIn}\n${prompt.title}` : prompt.title,
    options: prompt.options.map((option) => ({
      id: `choice:${option.n}`,
      label: option.description ? `${option.label} — ${option.description}` : option.label,
    })),
  };
}

interface ObservedPrompt {
  native: PendingPrompt;
  interaction: InteractionAdapterPending;
  permission?: BoxedPermissionRequest;
}

interface Binding {
  run: AgentRunLease;
  pending: ObservedPrompt | null;
  cancelled?: ObservedPrompt;
  dispatching: boolean;
  writeVersion: number;
}

export function createHookInteractionAdapter(
  control: HookInteractionControl,
  providerId: string,
  pollMs = 750,
  reportHealth: (availability: 'ready' | 'degraded', message?: string) => void = () => {},
  readBoxedPermission?: (run: AgentRunLease, context: string) => BoxedPermissionRequest | null,
): AgentInteractionAdapterV1 {
  if (!control || typeof control.capturePlain !== 'function'
    || typeof control.sendChoice !== 'function' || !Number.isFinite(pollMs) || pollMs <= 0) {
    throw new TypeError('Interaction adapter requires pane capture and choice control');
  }
  const active = new Map<string, Binding>();
  const observed = (run: AgentRunLease, screen: string, previous?: ObservedPrompt | null): ObservedPrompt | null => {
    let native = parsePendingPrompt(screen);
    const other = previous?.native.question?.other;
    if (previous && other && !native?.question?.other) {
      const candidate = parsePendingPrompt(screen, other.n);
      if (candidate && normalizedPrompt(candidate, providerId, !!control.sendQuestionResponse).id === previous.interaction.id) native = candidate;
    }
    if (!native) return null;
    const permission = readBoxedPermission && native.permissionContext !== undefined
      ? readBoxedPermission(run, native.permissionContext) : undefined;
    return {
      native,
      interaction: normalizedPrompt(native, providerId, !!control.sendQuestionResponse, permission),
      ...(permission && { permission }),
    };
  };
  return {
    apiVersion: 1,
    async observeNative(run, sink: InteractionAdapterEventSink) {
      let closed = false;
      let cursor = 0;
      let pending = observed(run, await control.capturePlain(run.ref.paneId));
      let timer: ReturnType<typeof setTimeout> | undefined;
      let tail = Promise.resolve();
      let failures = 0;
      const binding: Binding = { run, pending, dispatching: false, writeVersion: 0 };
      active.set(run.ref.runId, binding);
      const close = (): void => {
        closed = true;
        if (timer) clearTimeout(timer);
        timer = undefined;
        if (active.get(run.ref.runId) === binding) active.delete(run.ref.runId);
      };
      const schedule = (delay = pollMs): void => {
        if (closed || run.signal.aborted) return;
        timer = setTimeout(() => {
          tail = tail.then(async () => {
            if (closed || run.signal.aborted || binding.dispatching) return;
            const writeVersion = binding.writeVersion;
            const screen = await control.capturePlain(run.ref.paneId);
            if (closed || run.signal.aborted || writeVersion !== binding.writeVersion) return;
            const next = observed(run, screen, pending);
            if (failures > 0) reportHealth('ready');
            failures = 0;
            if (pending?.interaction.id === next?.interaction.id) return;
            const previous = pending;
            pending = next;
            binding.pending = next;
            if (previous) await sink({
              type: binding.cancelled === previous ? 'cancelled' : 'resolved',
              sourceCursor: `${providerId}-interaction:${++cursor}`,
              interactionId: previous.interaction.id,
            });
            delete binding.cancelled;
            if (next) await sink({
              type: 'opened', sourceCursor: `${providerId}-interaction:${++cursor}`, interaction: next.interaction,
            });
          }).catch(async () => {
            failures += 1;
            if (failures >= 2) {
              reportHealth('degraded', 'Interaction polling is temporarily unavailable');
              if (pending) {
                const abandoned = pending;
                pending = null;
                binding.pending = null;
                await Promise.resolve(sink({
                  type: 'cancelled', sourceCursor: `${providerId}-interaction:${++cursor}`,
                  interactionId: abandoned.interaction.id, reason: 'temporarily_unavailable',
                })).catch(close);
              }
            }
          }).finally(() => schedule(Math.min(10_000, pollMs * (2 ** Math.min(failures, 4)))));
        }, delay);
        timer.unref?.();
      };
      const onAbort = (): void => close();
      run.signal.addEventListener('abort', onAbort, { once: true });
      schedule();
      return {
        checkpoint: {
          sourceCursor: `${providerId}-interaction:${cursor}`,
          pending: pending ? [pending.interaction] : [],
        },
        close() {
          run.signal.removeEventListener('abort', onAbort);
          close();
        },
      };
    },
    async dispatchResponse(run, request): Promise<InteractionReceipt> {
      const binding = active.get(run.ref.runId);
      if (!binding || binding.run !== run || run.signal.aborted) return { status: 'stale_run' };
      const pending = binding.pending;
      if (!pending || pending.interaction.id !== request.interactionId || binding.dispatching) {
        return { status: 'already_resolved' };
      }
      if (pending.interaction.type === 'local_only') return { status: 'rejected', reason: 'local_only' };
      const validate = (): boolean => !run.signal.aborted && active.get(run.ref.runId) === binding
        && binding.pending === pending && (pending.permission?.isCurrent() ?? true);
      if (request.value.type === 'cancel' || request.value.type === 'text') {
        if (!control.sendQuestionResponse || (request.value.type === 'cancel' ? !pending.interaction.canCancel
          : !pending.interaction.allowOther || !isInteractionOtherText(request.value.text))) {
          return { status: 'rejected', reason: 'invalid_value' };
        }
        binding.dispatching = true;
        binding.writeVersion++;
        try {
          const result = await control.sendQuestionResponse(run.ref.paneId, pending.native, request.value, validate);
          if (result === 'sent') {
            if (request.value.type === 'cancel') binding.cancelled = pending;
            return { status: 'accepted' };
          }
          if (result === 'conflict') return { status: 'rejected', reason: 'temporarily_unavailable' };
          return { status: 'unknown', reason: 'temporarily_unavailable' };
        } catch {
          return { status: 'unknown', reason: 'temporarily_unavailable' };
        } finally {
          binding.dispatching = false;
        }
      }
      const optionIds = request.value.type === 'selection' ? request.value.optionIds
        : request.value.type === 'approval' ? [request.value.optionId] : [];
      if (optionIds.length !== 1) {
        return { status: 'rejected', reason: 'invalid_value' };
      }
      const optionId = optionIds[0]!;
      const match = optionId.match(/^choice:(\d+)$/);
      if (!match || !pending.interaction.options?.some((option) => option.id === optionId)) {
        return { status: 'rejected', reason: 'invalid_value' };
      }
      if (pending.permission) {
        binding.dispatching = true;
        binding.writeVersion++;
      }
      try {
        const result = pending.permission
          ? await control.sendChoice(run.ref.paneId, match[1]!, pending.native, validate, pending.permission.verifyBeforeWrite)
          : await control.sendChoice(run.ref.paneId, match[1]!, pending.native, validate);
        if (result === 'conflict') return { status: 'rejected', reason: 'temporarily_unavailable' };
        if (result === 'unknown') return { status: 'unknown', reason: 'temporarily_unavailable' };
        return { status: 'accepted' };
      } catch {
        return { status: 'unknown', reason: 'temporarily_unavailable' };
      } finally {
        if (pending.permission) binding.dispatching = false;
      }
    },
  };
}
