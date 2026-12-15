export interface ConversationRecovery { kind: 'usage_limit'; retryAt?: number }
import type { AgentRunRef } from './agentCatalog.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface ConversationQuestion {
  id: string;
  prompt: string;
  options?: string[];
  answered?: true;
}

export function questionSubmissionId(questionId: string): string {
  return 'question-answer:' + questionId;
}

export interface ConversationCapabilities {
  history: true;
  live: 'delta' | 'settled' | 'poll';
  sendable?: true;
  steer?: true;
  send?: Array<'prompt' | 'steer' | 'follow_up'>;
  interrupt?: true;
  branching?: true;
  revert?: true;
}

export interface ConversationRevertRequest {
  viewId: string;
  historyVersion: string;
  messageId: string;
}

export type ConversationRevertResult =
  | { status: 'reverted'; text: string }
  | { status: 'unknown' }
  | { status: 'rejected'; reason: 'invalid_request' | 'stale_run' | 'stale_history'
    | 'invalid_anchor' | 'reopen_required' | 'busy' | 'unsupported' | 'temporarily_unavailable' };

export interface ConversationDescriptor {
  session: { agentId: string; sessionId: string };
  run?: AgentRunRef;
  viewId: string;
  historyVersion: string;
  capabilities: ConversationCapabilities;
  retryWindow?: string;
  implementation?: { version: number; reloadRequired?: true };
}

export interface ConversationError {
  code: string;
  message: string;
  retryable?: boolean;
}

export interface ConversationTruncation {
  reason: 'size_limit' | 'provider_truncated' | 'redacted' | 'unavailable';
  originalBytes?: number;
}

export type ConversationContentBlock =
  | { type: 'text'; text: string }
  | { type: 'json'; value: JsonValue }
  | { type: 'resource'; resourceId: string; name?: string; mediaType?: string }
  | { type: 'external_link'; url: string; name?: string };

interface ConversationItemBase<K extends string> {
  id: string;
  sessionId: string;
  kind: K;
  status: 'complete' | 'error' | 'truncated';
  sourceCreatedAt?: number;
  correlationId?: string;
  groupingId?: string;
  error?: ConversationError;
  truncation?: ConversationTruncation;
  extensions?: Record<string, JsonValue>;
}

export type ConversationItem =
  | (ConversationItemBase<'message'> & {
    questions?: ConversationQuestion[];
    role: 'user' | 'assistant' | 'system'; content: ConversationContentBlock[];
  })
  | (ConversationItemBase<'reasoning_summary'> & { text: string })
  | (ConversationItemBase<'tool_call'> & {
    callId: string; name: string; input?: JsonValue; summary?: string;
  })
  | (ConversationItemBase<'tool_result'> & {
    callId: string; content: ConversationContentBlock[]; isError?: boolean;
  })
  | (ConversationItemBase<'diff'> & { path?: string; patch?: string; summary?: string })
  | (ConversationItemBase<'compaction'> & { summary?: string })
  | (ConversationItemBase<'interrupt'> & {
    actor: 'user' | 'agent' | 'system'; reason?: string;
  })
  | (ConversationItemBase<'notice'> & {
    level: 'info' | 'warning' | 'error'; code?: string; message: string; recovery?: ConversationRecovery;
  });

interface ConversationItemDraftBase<K extends ConversationItem['kind']> {
  kind: K;
  correlationId?: string;
  groupingId?: string;
  extensions?: Record<string, JsonValue>;
}

export type ConversationItemDraft =
  | (ConversationItemDraftBase<'message'> & {
    questions?: ConversationQuestion[];
    role: 'user' | 'assistant' | 'system'; content: ConversationContentBlock[];
  })
  | (ConversationItemDraftBase<'reasoning_summary'> & { text: string })
  | (ConversationItemDraftBase<'tool_call'> & {
    callId: string; name: string; input?: JsonValue; summary?: string;
  })
  | (ConversationItemDraftBase<'tool_result'> & {
    callId: string; content: ConversationContentBlock[]; isError?: boolean;
  })
  | (ConversationItemDraftBase<'diff'> & { path?: string; patch?: string; summary?: string })
  | (ConversationItemDraftBase<'compaction'> & { summary?: string })
  | (ConversationItemDraftBase<'interrupt'> & {
    actor: 'user' | 'agent' | 'system'; reason?: string;
  })
  | (ConversationItemDraftBase<'notice'> & {
    level: 'info' | 'warning' | 'error'; code?: string; message: string; recovery?: ConversationRecovery;
  });

export type ConversationDelta =
  | {
    op: 'text.append';
    target: 'message.content' | 'reasoning_summary.text' | 'tool_result.content';
    blockIndex?: number;
    text: string;
  }
  | { op: 'item.replace'; draft: ConversationItemDraft };

export type ConversationEvent =
  | { type: 'item.opened'; sequence: number; provisionalId: string; draft: ConversationItemDraft }
  | { type: 'item.delta'; sequence: number; provisionalId: string; delta: ConversationDelta }
  | {
    type: 'item.settled'; sequence: number; provisionalId: string;
    durableItemId?: string; item?: ConversationItem;
  }
  | {
    type: 'item.cancelled'; sequence: number; provisionalId: string;
    reason?: 'interrupted' | 'superseded' | 'provider_error' | 'stream_reset';
  }
  | { type: 'history.changed'; sequence: number; historyVersion: string; viewId: string }
  | { type: 'stream.gap'; sequence: number; afterSequence: number };

export interface ConversationPage {
  sessionId: string;
  viewId: string;
  historyVersion: string;
  items: ConversationItem[];
  /** Confirmed prompts, including a preceding page boundary resolved by this read. */
  revertMessageIds?: string[];
  previousCursor?: string;
  hasMore: boolean;
}

export type ConversationPageResult =
  | { status: 'ok'; page: ConversationPage }
  | { status: 'stale'; currentViewId: string; currentHistoryVersion: string };

export type ConversationReason =
  | 'invalid_request'
  | 'unsupported'
  | 'stale_run'
  | 'conflict'
  | 'provider_rejected'
  | 'terminal_draft_conflict'
  | 'temporarily_unavailable'
  | 'queue_full'
  | 'duplicate_queued'
  | 'delivery_unconfirmed'
  | 'retry_window_expired';

export interface ConversationSubmissionSnapshot {
  sourceLocked?:true;
  id: string;
  text: string;
  state: 'queued' | 'dispatching' | 'steering' | 'unknown';
  revision: number;
  dispatchOrigin?: 'direct' | 'queue' | 'steer';
  nativeId?: string;
  baseline?: { viewId: string; historyVersion: string; tailItemId?: string };
  autoDispatchBlockedReason?: 'provider_rejected' | 'terminal_draft_conflict';
  steerActionId?: string;
  steerAnchor?: { viewId: string; afterItemId?: string };
  queueOrderKey?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationSendReceipt {
  status: 'accepted' | 'queued' | 'rejected' | 'unknown';
  submission?: ConversationSubmissionSnapshot;
  nativeMutation?: false | 'unknown';
  nativeId?: string;
  reason?: ConversationReason;
}

export interface InterruptReceipt {
  status: 'accepted' | 'rejected' | 'unknown';
  reason?: ConversationReason;
}
