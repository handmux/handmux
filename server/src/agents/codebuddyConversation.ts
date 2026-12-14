import { createCodeBuddyTranscriptParser } from './codebuddyTranscriptParse.js';
import { codebuddyProjectsDir } from './codebuddy.js';
import {
  createTranscriptConversationAdapter,
  type TranscriptConversationAdapterOptions,
} from './transcriptConversation.js';

export {
  findTranscriptSessionFile as findCodeBuddySessionFile,
  type TranscriptConversationAdapterOptions as CodeBuddyConversationAdapterOptions,
  type TranscriptConversationControl as CodeBuddyConversationControl,
  type TranscriptConversationSessionBinding as CodeBuddyConversationSessionBinding,
  type TranscriptConversationSessionSource as CodeBuddyConversationSessionSource,
} from './transcriptConversation.js';

export function createCodeBuddyConversationAdapter(options: TranscriptConversationAdapterOptions = {}) {
  return createTranscriptConversationAdapter({
    agentId: 'codebuddy',
    label: 'CodeBuddy',
    projectsRoot: codebuddyProjectsDir,
    parser: createCodeBuddyTranscriptParser,
    acceptsBinding: (agent) => agent == null || agent === 'codebuddy',
    // 2.156.0 accepts an explicit in-turn prompt after the next tool call.
    steer: true,
    toolSummary(name, input) {
      const description = name === 'REPL' && input && typeof input === 'object' && !Array.isArray(input)
        ? input.description : undefined;
      return typeof description === 'string' ? description.trim() : undefined;
    },
    // CodeBuddy stores replacement text rather than structured hunks. Never invent a missing side.
    diff(tool) {
      if (tool.isError || !tool.input || typeof tool.input !== 'object' || Array.isArray(tool.input)) return undefined;
      const { old_string, new_string, file_path } = tool.input as Record<string, unknown>;
      if (typeof old_string !== 'string' || typeof new_string !== 'string') return undefined;
      const removed = old_string.split('\n').filter(Boolean);
      const added = new_string.split('\n').filter(Boolean);
      return {
        path: file_path,
        patch: [...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)].join('\n'),
        added: added.length, removed: removed.length,
      };
    },
  }, options);
}
