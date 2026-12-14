import { createTranscriptParser } from '../transcriptParse.js';
import { projectsDir } from './claude.js';
import { clipConversationText as clipped } from './conversationProjectionSafety.js';
import {
  createTranscriptConversationAdapter,
  sourceTime,
  type TranscriptConversationAdapterOptions,
} from './transcriptConversation.js';

export {
  findTranscriptSessionFile as findClaudeSessionFile,
  type TranscriptConversationAdapterOptions as ClaudeConversationAdapterOptions,
  type TranscriptConversationControl as ClaudeConversationControl,
  type TranscriptConversationSessionBinding as ClaudeConversationSessionBinding,
  type TranscriptConversationSessionSource as ClaudeConversationSessionSource,
} from './transcriptConversation.js';

// Read only the provider's human-facing scalar fields. This is not an XML document loader:
// nested markup, output-file paths, internal IDs and external entities are never interpreted.
function taskNotificationText(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const field = (name: 'summary' | 'status' | 'event'): string => {
    const text = new RegExp(`<${name}>([^<>]*)</${name}>`).exec(value)?.[1] ?? '';
    return text.replace(/&(amp|lt|gt|quot|apos);/g, (_match, entity: string) => entities[entity]!)
      .trim();
  };
  const summary = field('summary') || 'Background task update';
  const details = [...new Set([field('status'), field('event')].filter(Boolean))];
  return clipped(`${summary}${details.length ? ` (${details.join(', ')})` : ''}`, 4096).text;
}

export function createClaudeConversationAdapter(options: TranscriptConversationAdapterOptions = {}) {
  return createTranscriptConversationAdapter({
    agentId: 'claude',
    label: 'Claude',
    projectsRoot: projectsDir,
    parser: createTranscriptParser,
    acceptsBinding: (agent) => agent === undefined || agent === 'claude',
    // Explicitly requested in-turn delivery only. Live Claude editor behavior still needs verification.
    steer: true,
    moveBefore(current, previous) {
      if (current.type !== 'slash' || current.name?.toLowerCase() !== '/compact'
        || previous.type !== 'compact') return false;
      const commandTime = sourceTime(current.ts);
      const summaryTime = sourceTime(previous.ts);
      return commandTime !== undefined && summaryTime !== undefined && commandTime < summaryTime;
    },
    specialItem(message, base) {
      if (message.type === 'interrupt') return { ...base, kind: 'interrupt', actor: 'user' };
      if (message.type === 'text' && message.role && message.source === 'task-notification' && message.text) {
        return { ...base, kind: 'notice', level: 'info', code: 'background_task', message: taskNotificationText(message.text) };
      }
      return undefined;
    },
    diff(tool) {
      if (!tool.diff) return undefined;
      const input = tool.input && typeof tool.input === 'object' && !Array.isArray(tool.input)
        ? tool.input as Record<string, unknown> : {};
      return {
        path: input.file_path ?? input.path,
        patch: tool.diff.hunks?.flatMap((hunk) => hunk.lines).join('\n') ?? '',
        added: tool.diff.added, removed: tool.diff.removed,
      };
    },
  }, options);
}
