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
import type {
  AgentInteractionAdapterV1,
  InteractionAdapterEventSink,
  InteractionAdapterPending,
  InteractionReceipt,
} from '../agent-runtime/interactionTypes.js';
import { parsePendingPrompt } from '../pendingPrompt.js';
import type { PendingMenuEvidence } from './pendingMenu.js';

export interface HookInteractionControl {
  capturePlain(paneId: string): Promise<string>;
  sendChoice(paneId: string, choice: string): Promise<unknown>;
}

function normalizedPrompt(text: string, providerId: string): InteractionAdapterPending | null {
  const prompt = parsePendingPrompt(text);
  if (!prompt) return null;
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
  // So this id must stay shape-stable within one occurrence and must NOT try to encode an instance number,
  // which this adapter cannot know (a fresh observation has no memory of what it saw before).
  const signature = JSON.stringify({
    kind: prompt.kind,
    question: prompt.title.split(' — ').at(-1) ?? prompt.title,
    options: prompt.options.map((option) => option.label),
    submit: prompt.submit === true,
  });
  const id = `${providerId}-prompt:${createHash('sha256').update(signature).digest('hex').slice(0, 24)}`;
  return {
    id,
    type: 'select',
    prompt: prompt.leadIn ? `${prompt.leadIn}\n${prompt.title}` : prompt.title,
    options: prompt.options.map((option) => ({
      id: `choice:${option.n}`,
      label: option.description ? `${option.label} — ${option.description}` : option.label,
    })),
  };
}

export function createHookInteractionAdapter(
  control: HookInteractionControl,
  providerId: string,
  pollMs = 750,
  reportHealth: (availability: 'ready' | 'degraded', message?: string) => void = () => {},
  // Optional "current evidence" outlet: every successful capture publishes whether a menu was parsed, so a
  // Hook-driven Inbox can tell a real gate from a permission evaluation that never drew a dialog. A failed
  // capture publishes nothing — silence must age out rather than read as "no menu".
  evidence?: PendingMenuEvidence,
): AgentInteractionAdapterV1 {
  if (!control || typeof control.capturePlain !== 'function'
    || typeof control.sendChoice !== 'function' || !Number.isFinite(pollMs) || pollMs <= 0) {
    throw new TypeError('Interaction adapter requires pane capture and choice control');
  }
  const active = new Map<string, { run: AgentRunLease; pending: InteractionAdapterPending | null }>();
  return {
    apiVersion: 1,
    async observeNative(run, sink: InteractionAdapterEventSink) {
      let closed = false;
      let cursor = 0;
      let pending = normalizedPrompt(await control.capturePlain(run.ref.paneId), providerId);
      evidence?.record(run.ref.paneId, pending != null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let tail = Promise.resolve();
      let failures = 0;
      const binding = { run, pending };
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
            if (closed || run.signal.aborted) return;
            const next = normalizedPrompt(await control.capturePlain(run.ref.paneId), providerId);
            evidence?.record(run.ref.paneId, next != null);
            if (failures > 0) reportHealth('ready');
            failures = 0;
            if (pending?.id === next?.id) return;
            if (pending) await sink({
              type: 'resolved', sourceCursor: `${providerId}-interaction:${++cursor}`,
              interactionId: pending.id,
            });
            pending = next;
            binding.pending = next;
            if (next) await sink({
              type: 'opened', sourceCursor: `${providerId}-interaction:${++cursor}`, interaction: next,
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
                  interactionId: abandoned.id, reason: 'temporarily_unavailable',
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
          pending: pending ? [pending] : [],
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
      if (!binding.pending || binding.pending.id !== request.interactionId) {
        return { status: 'already_resolved' };
      }
      const optionIds = request.value.type === 'selection' ? request.value.optionIds
        : request.value.type === 'approval' ? [request.value.optionId] : [];
      if (optionIds.length !== 1) {
        return { status: 'rejected', reason: 'invalid_value' };
      }
      const optionId = optionIds[0]!;
      const match = optionId.match(/^choice:(\d+)$/);
      if (!match || !binding.pending.options?.some((option) => option.id === optionId)) {
        return { status: 'rejected', reason: 'invalid_value' };
      }
      try {
        await control.sendChoice(run.ref.paneId, match[1]!);
        return { status: 'accepted' };
      } catch {
        return { status: 'unknown', reason: 'temporarily_unavailable' };
      }
    },
  };
}
