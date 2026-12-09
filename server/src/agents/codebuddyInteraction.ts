import type { AgentInteractionAdapterV1 } from '../agent-runtime/interactionTypes.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import { sanitizeToolText } from './conversationProjectionSafety.js';
import { HOOK_EVENT_ID_RE, matchesHookProcess } from './hookEvents.js';
import type { HookStateRow } from './hookEvents.js';
import { createHookInteractionAdapter } from './hookInteraction.js';
import type { HookInteractionControl } from './hookInteraction.js';

export interface CodeBuddyInteractionControl extends HookInteractionControl {
  readPermissionRequest?(paneId: string): HookStateRow | null;
  verifyPermissionProcess?(run: AgentRunLease): Promise<boolean>;
}

const UNSAFE_DISPLAY_CHARACTER = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\p{Surrogate}]/u;

function displayable(value: unknown, byteLimit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= byteLimit
    && !UNSAFE_DISPLAY_CHARACTER.test(value)
    && !sanitizeToolText(value.replace(/(["'])([\w-]+)\1(?=\s*[:=])/g, '$2')).redacted;
}

function matchPermissionRequest(row: HookStateRow | null | undefined, run: AgentRunLease, context: string) {
  if (run.signal.aborted || !run.ref.sessionId || !run.process?.tty || row?.agent !== 'codebuddy'
    || row.src !== 'permreq' || !row.process || !matchesHookProcess(row.process, run.process)) return null;
  const { session_id, tool_name, tool_use_id, call_id, generation_id, tool_input } = row.payload;
  if (session_id !== run.ref.sessionId || tool_name !== 'REPL' || typeof tool_use_id !== 'string'
    || call_id !== tool_use_id || !HOOK_EVENT_ID_RE.test(tool_use_id)
    || typeof generation_id !== 'string' || !HOOK_EVENT_ID_RE.test(generation_id)
    || !tool_input || typeof tool_input !== 'object' || Array.isArray(tool_input)
    || Object.keys(tool_input).length !== 2) return null;

  const { code, description } = tool_input as Record<string, unknown>;
  if (!displayable(code, 16 * 1024) || / +$/m.test(code)
    || !displayable(description, 1024) || description.includes('\n')) return null;
  if ([session_id, tool_use_id, generation_id].some((id) => code.includes(id) || description.includes(id))) return null;

  // The native dialog renders these strings with literal newlines and two spaces of box indentation.
  // An async Hook can lag behind the screen. A partial/wrapped preview or a matching suffix alone
  // cannot distinguish operations whose earlier lines differ.
  const preview = `REPL\n  code: "${code.replaceAll('\n', '\n  ')}", description: "${description}"`;
  if (context.trim() !== preview) return null;
  return { identity: JSON.stringify([run.ref.runId, session_id, tool_use_id, generation_id]), code, description };
}

export function createCodeBuddyInteractionAdapter(
  control: CodeBuddyInteractionControl,
  pollMs = 750,
  reportHealth: (availability: 'ready' | 'degraded', message?: string) => void = () => {},
): AgentInteractionAdapterV1 {
  return createHookInteractionAdapter(control, 'codebuddy', pollMs, reportHealth, (run, context) => {
    if (!control.verifyPermissionProcess) return null;
    const read = () => matchPermissionRequest(control.readPermissionRequest?.(run.ref.paneId), run, context);
    const request = read();
    if (!request) return null;
    return {
      identity: request.identity,
      details: [
        { kind: 'context', type: 'text', text: 'REPL' },
        { kind: 'reason', type: 'text', text: request.description },
        { kind: 'command', type: 'code', text: request.code },
      ],
      isCurrent: () => read()?.identity === request.identity,
      verifyBeforeWrite: () => control.verifyPermissionProcess!(run),
    };
  });
}
