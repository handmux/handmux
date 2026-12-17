import { ASYNC_QUESTION_TOOL, answeredQuestionIdentity, publicQuestionReply, codexQuestions, encodeCodexAnswer, publicQuestions, questionMessageId } from './codexAsyncQuestions.js';
import type { CodexAnswerEntry, CodexAnswerGuard, CodexQuestion } from './codexAsyncQuestions.js';
import { codexUsageLimitRecovery } from './codexUsageLimitRecovery.js';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { ConversationContractError } from '../agent-runtime/conversation.js';
import type { AgentRunLease, AgentRunRef, AgentSessionRef } from '../agent-runtime/run.js';
import type {
  AgentConversationAdapterV1,
  ConversationAdapterEvent,
  ConversationAdapterEventSink,
  ConversationAdapterPage,
  ConversationAdapterPageRequest,
  ConversationRevertAnchor,
  ConversationRevertResult,
  ConversationRevertSource,
  ConversationItem,
  ConversationItemDraft,
  ConversationDispatchReceipt,
  ConversationPromptRequest,
  ConversationSteerRequest,
  InterruptReceipt,
  JsonValue,
} from '../agent-runtime/conversationTypes.js';
import { transcriptReader } from '../transcriptReader.js';
import type { TranscriptReader } from '../transcriptReader.js';
import {
  createCodexTranscriptParser,
} from '../codexTranscriptParse.js';
import type { CodexTranscriptMessage } from '../codexTranscriptParse.js';
import { codexAnswerInfo, projectCodexHistoryItem } from '../codexAppServer.js';
import type {
  CodexAnswerInfo, CodexConversationHistoryMetadata, CodexConversationHistoryPage, CodexConversationRevertGuard,
} from '../codexAppServer.js';
import { projectCodexConversationMutation } from '../codexConversationProjection.js';
import { captureCodexRunBinding, codexBindingArgs, CodexStaleBindingError } from '../codexAppServer.js';
import type { CodexRunBinding, CodexRunBindingSource } from '../codexAppServer.js';
import { parseCodexStreamEvent } from '../codexStreamProtocol.js';
import type { CodexStreamEvent } from '../codexStreamProtocol.js';
import { resolveCodexRollout, sessionsDir } from './codex.js';
import {
  indexCodexCompactionSummaries, MAX_WINDOW_BYTES, readCodexRolloutWindow, rolloutCutoff,
  sameRollout, verifyRolloutCutoff,
} from './codexConversationRollout.js';
import type {
  CodexCompactionRange, CodexCompactionSummaries, CodexRolloutCutoff, CodexRolloutWindow,
} from './codexConversationRollout.js';
import {
  clipConversationText,
  safeProviderDiffPath,
  sanitizeToolInputWithMetadata,
  sanitizeToolResultText,
} from './conversationProjectionSafety.js';

// Display labels deliberately erase the home-directory identity. Downloads must use the
// original tool input instead; the existing file API still checks realpath and allowed roots.
function toolImagePath(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const path = value.path;
  if (typeof path !== 'string' || !path || path.includes('\0')) return null;
  const absolute = (raw: unknown): string | null => {
    if (typeof raw !== 'string' || raw.includes('\0')) return null;
    if (raw.startsWith('/')) return raw;
    if (raw === '~') return homedir();
    if (raw.startsWith('~/')) return resolve(homedir(), raw.slice(2));
    return null;
  };
  const direct = absolute(path);
  if (direct) return direct;
  // Other users' shell abbreviations, URLs and Windows paths are not POSIX relative paths.
  if (path.startsWith('~') || /^[a-zA-Z][\w+.-]*:/.test(path)) return null;
  const cwd = absolute(value.cwd);
  return cwd ? resolve(cwd, path) : null;
}

const DURABLE_QUIET_MS = 100;
const DEFAULT_DURABLE_SETTLE_TIMEOUT_MS = 15_000;
const MAX_OPENING_NATIVE_EVENTS = 4_096;
const MAX_SEEN_GOAL_LIFECYCLES = 2_048;
const MAX_DURABLE_CHECKPOINTS = 64;
// Core first requests one item for its read barrier; keep enough context for the imminent UI page.
const RECENT_HISTORY_ITEMS = 50;
const MAX_NATIVE_HISTORY_PAGES = 1_000;
const MAX_NATIVE_HISTORY_ANSWERS = 8_192;
const STARTING_WINDOW_BYTES = 1024 * 1024;
const HISTORY_HASH_SEED = 'codex-conversation-v1';

interface CodexConversationApp extends CodexRunBindingSource {
  discover(paneId: string): Promise<{ managed?: boolean | null; threadId?: string | null } | null | undefined>;
  observeConversation(
    paneId: string,
    threadId: string,
    listener: (event: unknown) => void,
    onQuestionAnswers?: (answers: CodexAnswerEntry[]) => void,
  ): Promise<{ cursor: number; close(): unknown }>;
  conversationHistoryMetadata?(pane: string, threadId: string, refresh?: boolean): Promise<CodexConversationHistoryMetadata | null>;
  conversationAnswerInfo?(threadId: string, turnIds: ReadonlySet<string>): ReadonlyMap<string, CodexAnswerInfo> | undefined;
  listConversationHistoryItems?(pane: string, threadId: string, request: {
    path: string; limit: number; cursor?: string;
  }): Promise<CodexConversationHistoryPage>;
  revertConversation?(paneId: string, threadId: string, anchor: ConversationRevertAnchor,
    guard: CodexConversationRevertGuard): Promise<ConversationRevertResult>;
  currentQuestion?(paneId: string, threadId: string, id: string, durable?: CodexQuestion, sourceViewId?: string):
    CodexQuestion | undefined;
  compactorItemKeys(paneId: string, threadId: string): Promise<string[]>;
  send(paneId: string, threadId: string, text: string, requestId?: string | null): Promise<unknown>;
  dispatchPrompt(
    paneId: string, threadId: string, text: string, requestId: string,
    validate?: () => Promise<boolean>,
    binding?: CodexRunBinding,
  ): Promise<unknown>;
  dispatchSteer(
    paneId: string,
    threadId: string,
    text: string,
    requestId: string,
    plan: ConversationSteerRequest['plan'],
    answerGuard?: CodexAnswerGuard,
    binding?: CodexRunBinding,
  ): Promise<unknown>;
  interrupt(paneId: string, threadId: string, binding?: CodexRunBinding): Promise<unknown>;
}

function staleDispatch(): ConversationDispatchReceipt {
  return { outcome: 'rejected', nativeMutation: false, reason: 'stale_run' };
}

function codexDispatchReceipt(result: unknown): ConversationDispatchReceipt {
  const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  if (record.stale === true) return staleDispatch();
  if (record.busy === true) return { outcome: 'busy', nativeMutation: false };
  const body = record.result && typeof record.result === 'object'
    ? record.result as Record<string, unknown> : {};
  const turn = body.turn && typeof body.turn === 'object' ? body.turn as Record<string, unknown> : body;
  return { outcome: 'accepted', ...(typeof turn.id === 'string' ? { nativeId: turn.id } : {}) };
}

interface CodexConversationAdapterOptions {
  app: CodexConversationApp;
  sessionsRoot?: string;
  reader?: TranscriptReader;
  findRollout?: (root: string, sessionId: string) => Promise<string | null>;
  rolloutSize?: (file: string) => Promise<number | null>;
  durablePollMs?: number;
  durableSettleTimeoutMs?: number;
}

interface LiveProjection {
  sink: ConversationAdapterEventSink;
  sourceSequence: number;
  sourceViewId?: string;
  closed: boolean;
  provisional: Map<string, { draft: ConversationItemDraft; turnId: string | null }>;
  pendingDurableItems: Map<string, {
    item: ConversationItem;
    baselineMatches: number;
    settledAt: number;
    uncoveredAdvanceAt?: number;
    baselineTurnIds: Set<string>;
  }>;
  observedTurnIds: Set<string>;
  tail: Promise<void>;
  closeNative: (() => unknown) | undefined;
  durableToken: string | undefined;
  durableItems: ConversationItem[];
  frontierQuestions: Map<string, ConversationItem>;
  durableFloorId?: string;
  durableCandidateToken: string | undefined;
  durableCandidateAt: number | undefined;
  pollTimer: ReturnType<typeof setTimeout> | undefined;
  pollDueAt: number | undefined;
  openingPagePending: boolean;
}

interface CodexDurableSnapshot {
  sessionId: string;
  sourceViewId: string;
  sourceHistoryToken: string;
  items: ConversationItem[];
  hiddenBoundaries?: ReadonlyMap<string, { before: number; messageIndex: number }>;
  native?: { source: CodexNativeHistorySource; rows: CodexNativeHistoryRow[] };
  tail?: {
    cutoff: CodexRolloutCutoff;
    start: number;
    completeEnd: number;
    suppressedCompactorItems: ReadonlySet<string>;
    questions: Map<string, { question: CodexQuestion; group: CodexQuestion[] }>;
  };
}

interface CodexNativeHistorySource {
  pane: string;
  path: string;
  sourceViewId: string;
  answers: Set<string>;
  verifiedToken?: string;
  compactionRead?: CodexNativeCompactionRead;
}

interface CodexNativeCompactionRead {
  cutoff: CodexRolloutCutoff;
  ctimeMs: number;
  origins: Map<string, CodexCompactionRange>;
  recovered: Map<string, Promise<CodexCompactionSummaries | undefined>>;
  recoveryBytes: number;
  recent?: Promise<CodexCompactionSummaries | undefined>;
  wider?: Promise<CodexCompactionSummaries | undefined>;
}

interface CodexNativeHistoryRow {
  answerInfo?: CodexAnswerInfo;
  item: ConversationItem;
  compaction?: CodexTranscriptMessage;
  nativeCursor?: string;
}

interface CodexDurableCutoff {
  file: string | null;
  endExclusive: number;
  rollout?: CodexRolloutCutoff;
}

interface CodexOpeningSnapshot {
  owner: LiveProjection;
  snapshot: CodexDurableSnapshot;
  release(): void;
}

interface CodexDurableCheckpoint {
  deltaHintInvalid?: boolean;
  file: string | null;
  version?: string;
  readerGeneration?: number;
  suppressionKey: string;
  messageCount: number;
  itemOffsets: number[];
  historyHashes: string[];
  snapshot: CodexDurableSnapshot;
}

interface GoalIdentity {
  objective: string;
  status: string;
  event: string;
  createdAt: number | null;
}

function goalIdentity(item: ConversationItem): GoalIdentity | null {
  if (item.kind !== 'notice' || item.code !== 'goal_updated') return null;
  const goal = item.extensions?.['conversation.goal'];
  if (!goal || typeof goal !== 'object' || Array.isArray(goal)) return null;
  const event = item.extensions?.['conversation.goalEvent'];
  const objective = typeof goal.objective === 'string' ? goal.objective : null;
  const status = typeof goal.status === 'string' ? goal.status : null;
  const createdAt = typeof goal.createdAt === 'number' && Number.isFinite(goal.createdAt)
    ? goal.createdAt : null;
  if (!objective || !status || typeof event !== 'string') return null;
  return { objective, status, event, createdAt };
}

function sameGoal(left: GoalIdentity, right: GoalIdentity): boolean {
  const lifecycle = (goal: GoalIdentity): string => (
    goal.status === 'active' && ['set', 'restarted', 'active'].includes(goal.event)
      ? 'active' : goal.event
  );
  return left.objective === right.objective && left.status === right.status
    && lifecycle(left) === lifecycle(right)
    // The injected durable Goal context does not carry App Server's createdAt. If both sides have it,
    // use it to distinguish a genuinely repeated Goal with the same objective and lifecycle.
    && (left.createdAt === null || right.createdAt === null || left.createdAt === right.createdAt);
}

function durableOwnsSettledItem(pending: ConversationItem, durable: ConversationItem): boolean {
  if (durable.id !== pending.id || durable.kind !== pending.kind) return false;
  if (pending.kind === 'message' && durable.kind === 'message') {
    return pending.role === durable.role
      && JSON.stringify(pending.content) === JSON.stringify(durable.content)
      && (!pending.questions || pending.questions.every((q) =>
        durable.questions?.some((d) => d.id === q.id && (!q.answered || d.answered))));
  }
  const pendingGoal = goalIdentity(pending);
  const durableGoal = goalIdentity(durable);
  if (pendingGoal || durableGoal) {
    return pendingGoal !== null && durableGoal !== null && sameGoal(pendingGoal, durableGoal);
  }
  return true;
}

function durableMatchCount(pending: ConversationItem, durableItems: readonly ConversationItem[]): number {
  // A Goal's immediate App Server card uses its lifecycle timestamp, while the injected rollout
  // context uses the source item identity. Match that one documented identity handoff semantically.
  const pendingGoal = goalIdentity(pending);
  if (pendingGoal) {
    return durableItems.filter((item) => {
      const durableGoal = goalIdentity(item);
      return durableGoal !== null && sameGoal(pendingGoal, durableGoal);
    }).length;
  }
  return durableItems.filter((item) => item.id === pending.id).length;
}

function waitsForNextTurn(item: ConversationItem): boolean {
  return goalIdentity(item)?.status === 'active';
}

function sameDurableItem(left: ConversationItem, right: ConversationItem): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function trustedCheckpointLength(
  checkpoint: CodexDurableCheckpoint | undefined,
  cutoff: CodexDurableCutoff,
  baseline: CodexDurableSnapshot,
): number | null {
  if (!checkpoint || checkpoint.file !== cutoff.file
    || checkpoint.snapshot.sourceViewId !== baseline.sourceViewId
    || checkpoint.snapshot.items.length > baseline.items.length) return null;
  if (checkpoint.snapshot.tail && baseline.tail
    && !sameRollout(checkpoint.snapshot.tail.cutoff, baseline.tail.cutoff)) return null;
  const known = checkpoint.snapshot.items;
  const start = checkpoint.snapshot.tail && known.length
    ? baseline.items.findIndex((item) => item.id === known[0]?.id) : 0;
  return start >= 0 && start + known.length <= baseline.items.length && known.every((item, index) => (
    sameDurableItem(item, baseline.items[start + index]!)
  )) ? start + known.length : null;
}

function goalLifecycleKey(sessionId: string, messageId: string): string {
  return `${sessionId}\0${messageId}`;
}

function rememberGoalLifecycle(seen: Set<string>, sessionId: string, messageId: string): void {
  const key = goalLifecycleKey(sessionId, messageId);
  // Refresh insertion order so this bounded Set behaves like a small LRU. Reconnect repair only needs
  // recent lifecycle knowledge; evicting an old ID safely falls back to showing a possibly duplicate card.
  seen.delete(key);
  seen.add(key);
  if (seen.size <= MAX_SEEN_GOAL_LIFECYCLES) return;
  const oldest = seen.values().next().value;
  if (typeof oldest === 'string') seen.delete(oldest);
}

// An async agentMessage uses the tool call ID even when the rollout lacks turn metadata.
function conversationMutation(event: Parameters<typeof projectCodexConversationMutation>[0], sourceViewId?: string) {
  const mutation = projectCodexConversationMutation(event);
  if (mutation?.operation !== 'upsert' || mutation.message.type !== 'text' || event.delivery !== 'async') return mutation;
  const questions = codexQuestions(mutation.message.itemId, event.questions, sourceViewId);
  return questions ? { ...mutation, message: {
    ...mutation.message, id: questionMessageId(questions), questions,
  } } : mutation;
}

function questionDraft(questions: CodexQuestion[]): ConversationItemDraft & { kind: 'message' } {
  return {
    kind: 'message', role: 'assistant', questions: publicQuestions(questions),
    content: [{ type: 'text', text: questions.map((q) => q.prompt).join('\n\n') }],
  };
}

function suppressedOpeningEventIndexes(
  values: readonly unknown[],
  sessionId: string,
  baseline: CodexDurableSnapshot,
  knownLength: number | null,
  durablyOwnedGoalLifecycleIds: ReadonlySet<string>,
  questionSourceViewId?: string,
  isCurrentQuestion?: (id: string) => boolean,
): {
  suppressed: Set<number>;
  durablyOwnedGoalIds: Set<string>;
  unconfirmedMessageSnapshot: boolean;
  frontierQuestions: Map<number, ConversationItem>;
} {
  const openingAnswers = new Set<string>();
  const groups = new Map<string, {
    questions?: CodexQuestion[];
    messageId: string;
    messageType: 'text' | 'goal';
    indexes: number[];
    draft: ConversationItemDraft | null;
    text: string | null;
    settled: ConversationItem | null;
    repairOnly: boolean;
  }>();
  values.forEach((value, index) => {
    if (value && typeof value === 'object' && 'nativeAnswers' in value && Array.isArray(value.nativeAnswers)) {
      for (const answer of value.nativeAnswers as CodexAnswerEntry[]) openingAnswers.add(answer.questionItemId);
      return;
    }
    const event = parseCodexStreamEvent(value);
    if (!event || event.type === 'ready' || event.type === 'cursorReset'
      || event.type === 'conversationSnapshot' || event.type === 'disconnected'
      || event.type === 'error') return;
    const mutation = conversationMutation(event, questionSourceViewId);
    if (!mutation || mutation.operation !== 'upsert') return;
    const draft = liveDraft(mutation.message);
    if (!draft) return;
    let group = groups.get(mutation.message.id);
    if (!group) {
      group = {
        messageId: mutation.message.id,
        messageType: mutation.message.type,
        indexes: [],
        draft: null,
        text: null,
        settled: null,
        repairOnly: event.observationSnapshot === true,
      };
      groups.set(mutation.message.id, group);
    }
    if ('questions' in mutation.message) group.questions = mutation.message.questions;
    group.indexes.push(index);
    // A stable ID can appear as both a setup snapshot and a real journal lifecycle. Such a mixed group
    // is real lifecycle evidence and must never inherit the snapshot's weaker semantic suppression rule.
    group.repairOnly &&= event.observationSnapshot === true;
    if (mutation.message.type === 'text') {
      group.text = mutation.mode === 'append'
        ? `${group.text ?? ''}${mutation.message.text}` : mutation.message.text;
      group.draft = liveDraft({ ...mutation.message, text: group.text });
    } else {
      group.draft = draft;
    }
    if (mutation.message.completed) {
      group.settled = finalItem(mutation.message.id, sessionId, group.draft ?? draft);
    }
  });

  const suppressed = new Set<number>();
  const durablyOwnedGoalIds = new Set<string>();
  const frontierQuestions = new Map<number, ConversationItem>();
  let unconfirmedMessageSnapshot = false;
  const claimedDurableIndexes = new Set<number>();
  const latestStart = Math.max(0, baseline.items.length - RECENT_HISTORY_ITEMS);
  const hasEarlierHistory = (baseline.tail !== undefined && baseline.tail.start > 0)
    || (baseline.native !== undefined && baseline.native.rows.length > RECENT_HISTORY_ITEMS);
  const suppress = (group: { indexes: number[] }): void => {
    for (const index of group.indexes) suppressed.add(index);
  };

  // Exact native identity is authoritative. Reserve those durable occurrences globally and drop every
  // lifecycle event for that entity, not merely the terminal event after an opened card already flashed.
  for (const group of groups.values()) {
    const projected = group.settled ?? (group.messageType === 'text' && group.draft
      ? finalItem(group.messageId, sessionId, group.draft) : null);
    if (!projected) continue;
    const durableIndex = baseline.items.findIndex((item, index) => (
      !claimedDurableIndexes.has(index)
      && durableOwnsSettledItem(projected, item)
    ));
    if (group.repairOnly && group.settled && projected.kind === 'message') {
      const firstQuestion = projected.questions?.[0];
      const groupOnDisk = firstQuestion && baseline.tail?.questions.get(firstQuestion.id)?.group;
      const olderThanPage = durableIndex >= 0 ? durableIndex < latestStart : hasEarlierHistory;
      // Setup can replay a whole turn whose question predates the first history page.
      // Only suppress repairs with positive answer evidence. Real events still update live cards.
      if (olderThanPage && group.questions?.every(q => openingAnswers.has(q.nativeId) || openingAnswers.has(q.messageId)
        || baseline.native?.source.answers.has(q.nativeId) || baseline.native?.source.answers.has(q.messageId))) {
        suppress(group);
        continue;
      }
      const questions = olderThanPage && isCurrentQuestion && projected.questions?.map((question) => {
        const answeredOnDisk = groupOnDisk?.some((entry) => entry.id === question.id && entry.answered);
        return answeredOnDisk || !isCurrentQuestion(question.id) ? { ...question, answered: true as const } : question;
      });
      if (questions && questions.some((question) => !question.answered)) {
        // The current native question may sit outside the contiguous page. Keep its canonical
        // identity in the live stream without moving the historical pagination boundary.
        suppress(group);
        if (durableIndex >= 0) claimedDurableIndexes.add(durableIndex);
        frontierQuestions.set(group.indexes.at(-1)!, { ...projected, questions });
        continue;
      }
      if (durableIndex < 0) {
        // A bounded tail can prove the complete question even when an earlier legacy row keeps
        // it out of the displayed page. Match the same canonical item used for ordinary replay.
        const durable = groupOnDisk && finalItem(questionMessageId(groupOnDisk), sessionId, questionDraft(groupOnDisk));
        if (durable && durableOwnsSettledItem(projected, durable)) suppress(group);
        else unconfirmedMessageSnapshot = true;
      }
    }
    if (durableIndex < 0) continue;
    claimedDurableIndexes.add(durableIndex);
    if (goalIdentity(projected)) durablyOwnedGoalIds.add(group.messageId);
    suppress(group);
  }

  // A tagged Goal is a repair of current App Server state, not evidence of a newly created historical
  // lifecycle. Semantic suppression is allowed only after a prior durable reconciliation proved that this
  // stable lifecycle ID owns an occurrence; otherwise an old same-objective Goal could swallow a new one.
  for (const group of groups.values()) {
    if (!group.repairOnly || !group.settled
      || !durablyOwnedGoalLifecycleIds.has(goalLifecycleKey(sessionId, group.messageId))
      || group.indexes.every((index) => suppressed.has(index))) continue;
    const pendingGoal = goalIdentity(group.settled);
    if (!pendingGoal) continue;
    const candidates = baseline.items.flatMap((item, index) => {
      if (claimedDurableIndexes.has(index)) return [];
      const durableGoal = goalIdentity(item);
      return durableGoal !== null && sameGoal(pendingGoal, durableGoal) ? [index] : [];
    });
    const durableIndex = candidates.find((index) => (
      group.settled!.groupingId
      && baseline.items[index]?.groupingId === group.settled!.groupingId
    )) ?? candidates[0] ?? -1;
    if (durableIndex < 0) continue;
    claimedDurableIndexes.add(durableIndex);
    suppress(group);
  }

  // Active Goal context uses a rollout item identity rather than App Server's timestamp identity. Only a
  // proven addition after a previously read durable prefix may bridge that identity, one occurrence each.
  // With no trustworthy checkpoint, retaining the native card is safer than swallowing a repeated Goal.
  if (knownLength === null) return { suppressed, durablyOwnedGoalIds, unconfirmedMessageSnapshot, frontierQuestions };
  const semanticGroups = [...groups.values()].filter((group) => (
    !group.repairOnly && group.settled
    && !group.indexes.every((index) => suppressed.has(index))
    && goalIdentity(group.settled) !== null
  ));
  // Reserve correlation matches before FIFO fallback, so an earlier unanchored Goal cannot steal the
  // durable occurrence explicitly tied to a later opening Goal.
  for (const group of semanticGroups) {
    const pendingGoal = goalIdentity(group.settled!);
    const groupingId = group.settled!.groupingId;
    if (!pendingGoal || !groupingId) continue;
    const durableIndex = baseline.items.findIndex((item, index) => {
      if (index < knownLength || claimedDurableIndexes.has(index)
        || item.groupingId !== groupingId) return false;
      const durableGoal = goalIdentity(item);
      return durableGoal !== null && sameGoal(pendingGoal, durableGoal);
    });
    if (durableIndex < 0) continue;
    claimedDurableIndexes.add(durableIndex);
    durablyOwnedGoalIds.add(group.messageId);
    suppress(group);
  }
  for (const group of semanticGroups) {
    if (group.indexes.every((index) => suppressed.has(index))) continue;
    const pendingGoal = goalIdentity(group.settled!);
    if (!pendingGoal) continue;
    const durableIndex = baseline.items.findIndex((item, index) => {
      if (index < knownLength || claimedDurableIndexes.has(index)) return false;
      const durableGoal = goalIdentity(item);
      return durableGoal !== null && sameGoal(pendingGoal, durableGoal);
    });
    if (durableIndex < 0) continue;
    claimedDurableIndexes.add(durableIndex);
    durablyOwnedGoalIds.add(group.messageId);
    suppress(group);
  }
  return { suppressed, durablyOwnedGoalIds, unconfirmedMessageSnapshot, frontierQuestions };
}

function coveredPendingItemIds(
  pendingItems: ReadonlyMap<string, {
    item: ConversationItem;
    baselineMatches: number;
    settledAt: number;
    uncoveredAdvanceAt?: number;
    baselineTurnIds: Set<string>;
  }>,
  durableItems: readonly ConversationItem[],
): string[] {
  const covered = new Set<string>();
  const claimedDurableIndexes = new Set<number>();
  // Reserve stable-ID ownership globally before any Goal is allowed to claim a semantic occurrence.
  // Otherwise an earlier Goal can steal the exact durable item that belongs to a later pending Goal.
  for (const [pendingId, pending] of pendingItems) {
    const exactIndex = durableItems.findIndex((item, index) => (
      !claimedDurableIndexes.has(index) && durableOwnsSettledItem(pending.item, item)
    ));
    if (exactIndex >= 0) {
      claimedDurableIndexes.add(exactIndex);
      covered.add(pendingId);
    }
  }
  for (const [pendingId, pending] of pendingItems) {
    if (covered.has(pendingId)) continue;
    const pendingGoal = goalIdentity(pending.item);
    if (!pendingGoal) continue;
    const candidates = durableItems.flatMap((item, index) => {
      const durableGoal = goalIdentity(item);
      return durableGoal && sameGoal(pendingGoal, durableGoal) ? [index] : [];
    });
    // The first N equivalent occurrences were already in the committed baseline when this live card
    // settled. Allocate only a later occurrence, and allocate every durable occurrence at most once.
    const candidate = candidates.slice(pending.baselineMatches)
      .find((index) => !claimedDurableIndexes.has(index));
    if (candidate === undefined) continue;
    claimedDurableIndexes.add(candidate);
    covered.add(pendingId);
  }
  return [...covered];
}

type WithoutSourceSequence<T> = T extends { sourceSequence: number }
  ? Omit<T, 'sourceSequence'> : never;
type ConversationAdapterEventBody = WithoutSourceSequence<ConversationAdapterEvent>;

function isRun(target: AgentSessionRef | AgentRunRef): target is AgentRunRef {
  return 'runId' in target;
}

function viewId(sessionId: string): string {
  return `codex-thread:${sessionId}`;
}

function stableId(message: CodexTranscriptMessage, suffix = ''): string {
  const base = typeof message.id === 'string' && message.id
    ? message.id : `codex:line-${message.i}:${message.type}`;
  return suffix ? `${base}:${suffix}` : base;
}

function sourceTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function json(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(json);
  if (value && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol') out[key] = json(entry);
    }
    return out;
  }
  return String(value ?? '');
}

function itemBase(message: CodexTranscriptMessage, sessionId: string, id = stableId(message)) {
  const createdAt = sourceTime(message.ts);
  return {
    id,
    sessionId,
    status: 'complete' as const,
    ...(createdAt === undefined ? {} : { sourceCreatedAt: createdAt }),
    ...(typeof message.turnId === 'string' && message.turnId
      ? { groupingId: message.turnId } : {}),
    ...(typeof message.correlationId === 'string' && message.correlationId
      ? { correlationId: message.correlationId } : {}),
  };
}

function compactorItemKey(message: CodexTranscriptMessage): string | null {
  return typeof message.turnId === 'string' && message.turnId
    && typeof message.itemId === 'string' && message.itemId
    ? `${message.turnId}\0${message.itemId}` : null;
}

function hiddenCompactorId(
  message: CodexTranscriptMessage,
  suppressedCompactorItems: ReadonlySet<string>,
): string | undefined {
  const sourceKey = compactorItemKey(message);
  return message.type === 'text' && message.role === 'assistant'
    && sourceKey && suppressedCompactorItems.has(sourceKey) ? stableId(message) : undefined;
}

// Reply metadata duplicates the visible answer. Never let it break the item size limit.
function replyExtension(replies: JsonValue[] | undefined) {
  return replies?.length && Buffer.byteLength(JSON.stringify(replies)) <= 256 * 1024
    ? { 'conversation.questionReplies': replies } : {};
}

function projectDurableMessage(
  message: CodexTranscriptMessage,
  sessionId: string,
): ConversationItem[] {
  if (message.questions) return [{ ...itemBase(message, sessionId), ...questionDraft(message.questions) }];
  const text = message.type === 'text' ? message.text : message.notificationText;
  if (message.role && typeof text === 'string') {
    const output = clipConversationText(text);
    // The receipt can arrive after the call is visible. Keep the same history anchor when it becomes a message.
    const id = message.notificationText === undefined ? undefined : stableId(message, 'call');
    return [{
      ...itemBase(message, sessionId, id), kind: 'message', role: message.role,
      content: [{ type: 'text', text: output.text }],
      ...(message.answeredQuestionIds ? { extensions: {
        'conversation.answeredQuestions': message.answeredQuestionIds,
        ...replyExtension(message.questionReplies),
        ...(message.answeredQuestionMessageIds?.length ? {
          'conversation.answeredQuestionMessages': message.answeredQuestionMessageIds,
        } : {}),
      } } : {}),
      ...(output.truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: output.originalBytes },
      } : {}),
    }];
  }
  if (message.type === 'notice' && typeof message.text === 'string') {
    return [{ ...itemBase(message, sessionId), kind: 'notice', level: message.noticeLevel || 'info',
      code: 'provider_error', message: clipConversationText(message.text).text, ...(message.recovery ? { recovery: message.recovery } : {}) }];
  }
  if (message.type === 'thinking' && typeof message.text === 'string') {
    // Codex rollout stores the provider's public reasoning summary, not hidden reasoning content.
    const output = clipConversationText(message.text);
    return [{
      ...itemBase(message, sessionId), kind: 'reasoning_summary', text: output.text,
      ...(output.truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: output.originalBytes },
      } : {}),
    }];
  }
  if (message.type === 'tool' && message.tool) {
    if (message.tool.name === ASYNC_QUESTION_TOOL && message.tool.result === null) return [];
    const callId = stableId(message, 'call');
    const inputProjection = sanitizeToolInputWithMetadata(message.tool.input);
    const input = inputProjection.value;
    const name = clipConversationText(message.tool.name || 'tool', 512).text || 'tool';
    const rawResult = message.tool.result === null || message.tool.result === undefined
      ? null : String(message.tool.result);
    const result = rawResult === null ? null : sanitizeToolResultText(rawResult);
    const extensionInput = input !== null && typeof input === 'object' ? input : {};
    const diffProjection = message.tool.diff === undefined
      ? undefined : sanitizeToolInputWithMetadata(message.tool.diff);
    const safeDiff = diffProjection?.value;
    const outcomes = ['running', 'success', 'failed', 'declined', 'completed'];
    const outcome = typeof message.tool.outcome === 'string' && outcomes.includes(message.tool.outcome)
      ? message.tool.outcome : undefined;
    const items: ConversationItem[] = [{
      ...itemBase(message, sessionId, callId), kind: 'tool_call', callId,
      name, ...(input === undefined ? {} : { input }),
      ...(inputProjection.truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: inputProjection.originalBytes },
      } : {}),
      extensions: {
        'conversation.tool': {
          name, input: extensionInput, result: result?.text ?? null,
          ...((name === 'view_image' || name === 'functions.view_image')
            ? { imagePath: toolImagePath(message.tool.input) } : {}),
          isError: message.tool.isError === true,
          ...(outcome === undefined ? {} : { outcome }),
          ...(safeDiff === undefined ? {} : { diff: safeDiff }),
        },
      },
    }];
    // A successful tool may legitimately produce no stdout. Do not manufacture an empty durable text
    // block: Core intentionally rejects those because they have no user-visible content.
    if (rawResult !== null && rawResult.length > 0 && result) {
      items.push({
        ...itemBase(message, sessionId, stableId(message, 'result')),
        kind: 'tool_result', callId,
        content: [{ type: 'text', text: result.text }],
        ...(message.tool.isError ? { isError: true } : {}),
        ...(result.truncated ? {
          status: 'truncated' as const,
          truncation: { reason: 'size_limit' as const, originalBytes: result.originalBytes },
        } : {}),
      });
    }
    const rawInput = message.tool.input && typeof message.tool.input === 'object'
      && !Array.isArray(message.tool.input) ? message.tool.input as Record<string, unknown> : {};
    if (message.tool.diff) {
      const rawPath = rawInput.file_path ?? rawInput.path;
      const path = safeProviderDiffPath(rawPath);
      const patch = typeof rawInput.patch === 'string'
        ? sanitizeToolResultText(rawInput.patch) : undefined;
      items.push({
        ...itemBase(message, sessionId, stableId(message, 'diff')),
        kind: 'diff',
        ...(path === undefined ? {} : { path }),
        ...(patch === undefined ? {} : { patch: patch.text }),
        summary: `+${message.tool.diff.added} -${message.tool.diff.removed}`,
        ...(patch?.truncated || diffProjection?.truncated ? {
          status: 'truncated' as const,
          truncation: {
            reason: 'size_limit' as const,
            originalBytes: (patch?.originalBytes ?? 0) + (diffProjection?.originalBytes ?? 0),
          },
        } : {}),
      });
    }
    return items;
  }
  if (message.type === 'compact') {
    const summary = typeof message.summary === 'string' && message.summary
      ? clipConversationText(message.summary) : null;
    const truncated = message.summaryTruncated === true || summary?.truncated === true;
    const originalBytes = typeof message.summaryOriginalBytes === 'number'
      ? message.summaryOriginalBytes : summary?.originalBytes;
    return [{
      ...itemBase(message, sessionId), kind: 'compaction',
      ...(summary ? { summary: summary.text } : {}),
      ...(truncated ? {
        status: 'truncated' as const,
        truncation: { reason: 'size_limit' as const, originalBytes: originalBytes ?? 0 },
      } : {}),
    }];
  }
  if (message.type === 'interrupt') {
    return [{ ...itemBase(message, sessionId), kind: 'interrupt', actor: 'user' }];
  }
  if (message.type === 'slash') {
    return [{
      ...itemBase(message, sessionId), kind: 'notice', level: 'info', code: 'slash_command',
      message: `${message.name ?? '/command'}${message.args ? ` ${message.args}` : ''}`,
      extensions: {
        'conversation.slash': json({
          name: message.name ?? '/command',
          ...(typeof message.args === 'string' ? { args: message.args } : {}),
          ...(typeof message.result === 'string' ? { result: message.result } : {}),
        }),
      },
    }];
  }
  if (message.type === 'plan') {
    return [{
      ...itemBase(message, sessionId), kind: 'notice', level: 'info', code: 'plan_updated',
      message: typeof message.explanation === 'string' && message.explanation
        ? message.explanation : 'Plan updated',
      extensions: { 'conversation.plan': json(message.plan ?? []) },
    }];
  }
  if (message.type === 'goal') {
    const goal = message.goal && typeof message.goal === 'object' ? message.goal : {};
    const objective = typeof goal.objective === 'string' ? goal.objective : 'Goal updated';
    const status = typeof goal.status === 'string' ? goal.status : message.event ?? 'updated';
    return [{
      ...itemBase(message, sessionId), kind: 'notice', level: 'info', code: 'goal_updated',
      message: `${objective} · ${status}`,
      extensions: {
        'conversation.goal': json(goal),
        ...(typeof message.event === 'string' ? { 'conversation.goalEvent': message.event } : {}),
      },
    }];
  }
  return [];
}

function liveDraft(message: {
  type: string; questions?: CodexQuestion[]; text?: string; goal?: unknown; event?: unknown; turnId?: string | null;
}): ConversationItemDraft | null {
  const grouping = typeof message.turnId === 'string' && message.turnId
    ? { groupingId: message.turnId } : {};
  if (message.questions) return { ...questionDraft(message.questions), ...grouping };
  if (message.type === 'text') {
    return {
      kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: message.text ?? '' }],
      ...grouping,
    };
  }
  if (message.type === 'goal') {
    const goal = message.goal && typeof message.goal === 'object'
      ? message.goal as Record<string, unknown> : {};
    const objective = typeof goal.objective === 'string' ? goal.objective : 'Goal updated';
    const status = typeof goal.status === 'string' ? goal.status : 'updated';
    return {
      kind: 'notice', level: 'info', code: 'goal_updated', message: `${objective} · ${status}`,
      ...grouping,
      extensions: {
        'conversation.goal': json(goal),
        ...(typeof message.event === 'string' ? { 'conversation.goalEvent': message.event } : {}),
      },
    };
  }
  return null;
}

function finalItem(
  provisionalId: string,
  sessionId: string,
  draft: ConversationItemDraft,
): ConversationItem {
  return { id: provisionalId, sessionId, status: 'complete', ...draft } as ConversationItem;
}

interface PageAnchor {
  sourceViewId: string;
  firstId: string;
  precedingId?: string;
  followingId?: string;
}

function readPageAnchor(cursor: string): PageAnchor {
  const [sourceViewId, firstId, fallback, ...rest] = JSON.parse(cursor) as unknown[];
  const precedingId = typeof fallback === 'string' ? fallback : undefined;
  const followingId = fallback && typeof fallback === 'object' && 'followingId' in fallback
    && typeof fallback.followingId === 'string' ? fallback.followingId : undefined;
  if (typeof sourceViewId !== 'string' || typeof firstId !== 'string'
    || (fallback !== undefined && precedingId === undefined && followingId === undefined)
    || rest.length) throw new Error('Invalid Codex source cursor');
  return { sourceViewId, firstId, ...(precedingId === undefined ? {} : { precedingId }),
    ...(followingId === undefined ? {} : { followingId }) };
}

function pageEnd(snapshot: CodexDurableSnapshot, anchor?: PageAnchor): number {
  const { items, hiddenBoundaries } = snapshot;
  if (!anchor) return items.length;
  const index = items.findIndex((item) => item.id === anchor.firstId);
  if (index >= 0) return index;
  const hidden = hiddenBoundaries?.get(anchor.firstId);
  if (hidden) return hidden.before;
  // A compaction can retract the first visible row after a page was read.
  const preceding = anchor.precedingId === undefined
    ? -1 : items.findIndex((item) => item.id === anchor.precedingId);
  if (preceding >= 0) return preceding + 1;
  return anchor.followingId === undefined ? -1 : items.findIndex((item) => item.id === anchor.followingId);
}

function projectWindow(
  window: CodexRolloutWindow,
  cutoff: CodexRolloutCutoff,
  session: AgentSessionRef,
  suppressedCompactorItems: ReadonlySet<string>,
  previousCompleteEnd?: number,
): CodexDurableSnapshot | null {
  let uncertainGoalLine = -1;
  let uncertainUserLine = -1;
  let updatedOlderCall = false;
  const parser = createCodexTranscriptParser({
    ...(window.start === 0 ? {} : {
      onUnseededGoalContext: (line) => { uncertainGoalLine = line; },
      onUnseededUserCorrelation: (line) => { uncertainUserLine = line; },
      onUnresolvedAnswer: (line) => {
        if (previousCompleteEnd !== undefined && window.lineOffsets[line]! >= previousCompleteEnd) {
          updatedOlderCall = true;
        }
      },
      onUnresolvedToolOutput: (line) => {
        if (previousCompleteEnd !== undefined && window.lineOffsets[line]! >= previousCompleteEnd) {
          updatedOlderCall = true;
        }
      },
    }),
  });
  parser.push(window.lines);
  if (updatedOlderCall) return null;

  const hash = createHash('sha256')
    .update(JSON.stringify(['codex-rollout', cutoff.file, cutoff.dev, cutoff.ino, window.start]));
  const items: ConversationItem[] = [];
  const hiddenBoundaries = new Map<string, { before: number; messageIndex: number }>();
  let canonicalStart = 0;
  for (const message of parser.messages) {
    const hidden = hiddenCompactorId(message, suppressedCompactorItems);
    if (hidden) {
      hiddenBoundaries.set(hidden, { before: items.length, messageIndex: message.i });
      continue;
    }
    const projected = projectDurableMessage(message, session.sessionId);
    if (!projected.length) continue;
    hash.update('\0').update(JSON.stringify(projected));
    items.push(...projected);
    // Legacy IDs depend on the absolute line ordinal. A Goal context can duplicate an older Goal,
    // and a first-row user prompt can need its preceding client receipt for canonical correlation.
    if (window.start > 0 && (!message.id || message.i === uncertainGoalLine
      || message.i === uncertainUserLine)) canonicalStart = items.length;
  }
  for (const position of hiddenBoundaries.values()) position.before = Math.max(0, position.before - canonicalStart);
  return {
    sessionId: session.sessionId,
    sourceViewId: viewId(session.sessionId),
    sourceHistoryToken: hash.digest('hex'),
    items: canonicalStart ? items.slice(canonicalStart) : items,
    hiddenBoundaries,
    tail: { cutoff, start: window.start, completeEnd: window.completeEnd, suppressedCompactorItems,
      questions: new Map(parser.messages.flatMap(({ questions: group }) =>
        group?.map((question) => [question.id, { question, group }] as const) ?? [])),
    },
  };
}

export function createCodexConversationAdapter({
  app,
  sessionsRoot = sessionsDir(),
  reader = transcriptReader,
  findRollout = resolveCodexRollout,
  rolloutSize,
  durablePollMs = 500,
  durableSettleTimeoutMs = DEFAULT_DURABLE_SETTLE_TIMEOUT_MS,
}: CodexConversationAdapterOptions): AgentConversationAdapterV1 {
  if (!app || typeof app.discover !== 'function' || typeof app.observeConversation !== 'function') {
    throw new TypeError('Codex Conversation adapter requires App Server');
  }
  if (!Number.isFinite(durablePollMs) || durablePollMs <= 0) {
    throw new TypeError('Codex Conversation adapter requires a positive durable poll interval');
  }
  if (!Number.isFinite(durableSettleTimeoutMs) || durableSettleTimeoutMs <= 0) {
    throw new TypeError('Codex Conversation adapter requires a positive durable settle timeout');
  }
  if (!reader.readPrefix) {
    throw new TypeError('Codex Conversation adapter requires immutable transcript prefix reads');
  }
  const readPrefix: NonNullable<TranscriptReader['readPrefix']> = reader.readPrefix.bind(reader);
  async function findQuestion(run: AgentRunLease, questionId: string): Promise<CodexQuestion | undefined> {
    if (!run.ref.sessionId || run.signal.aborted) return;
    await refreshNativeHistorySource(run.ref.paneId, run.ref.sessionId, true);
    const source = nativeHistorySources.get(run.ref.sessionId);
    if (source) {
      for await (const { message } of nativeHistoryMessages(run.ref.sessionId, source)) {
        if (run.signal.aborted) return;
        const question = message.questions?.find((entry) => entry.id === questionId);
        if (!question) continue;
        if (question.answered || await confirmNativeHistorySource(run.ref.sessionId, source) !== source
          || run.signal.aborted) return undefined;
        return app.currentQuestion ? app.currentQuestion(run.ref.paneId, run.ref.sessionId, questionId, question) : question;
      }
      return undefined;
    }
    if (useRolloutWindows) {
      const snapshot = await readDurableSnapshot({ agentId: 'codex', sessionId: run.ref.sessionId });
      const question = snapshot.tail?.questions.get(questionId)?.question;
      if (question) return question.answered ? undefined : app.currentQuestion
        ? app.currentQuestion(run.ref.paneId, run.ref.sessionId, questionId, question) : question;
    }
    const file = await findRollout(sessionsRoot, run.ref.sessionId);
    const messages = file ? await reader.read(file, createCodexTranscriptParser) : [];
    let durable: CodexQuestion | undefined;
    for (const message of messages) {
      durable = message.questions?.find((entry) => entry.id === questionId);
      if (durable) break;
    }
    if (durable?.answered) return;
    return app.currentQuestion ? app.currentQuestion(run.ref.paneId, run.ref.sessionId, questionId, durable) : durable;
  }

  const useRolloutWindows = reader === transcriptReader && rolloutSize === undefined;
  const durableCheckpoints = new Map<string, CodexDurableCheckpoint>();
  const nativeHistorySources = new Map<string, CodexNativeHistorySource>();
  const durablyOwnedGoalLifecycleIds = new Set<string>();
  // Core reads its authoritative opening page immediately after observeNative returns. Freeze that one
  // read at the same byte cutoff as the adapter baseline so later rollout suffixes cannot appear in both
  // the page and the already-buffered native stream.
  const openingSnapshots = new Map<string, CodexOpeningSnapshot>();
  const suppressedCompactorItemsBySession = new Map<string, ReadonlySet<string>>();
  let expandedHistory: {
    sessionId: string;
    cutoff: CodexRolloutCutoff;
    suppressionKey: string;
    read: Promise<CodexDurableSnapshot>;
  } | undefined;

  async function refreshNativeHistorySource(pane: string, sessionId: string, refresh = false): Promise<void> {
    if (!app.conversationHistoryMetadata || !app.listConversationHistoryItems) return;
    const previous = nativeHistorySources.get(sessionId);
    const metadata = await app.conversationHistoryMetadata(pane, sessionId, refresh);
    if (nativeHistorySources.get(sessionId) !== previous) return;
    // The original rollout ends with the thread ID. Once read, its actual path also distinguishes
    // a replacement that happens to use the same filename. Use App Server's path for the new view.
    const originalSuffix = `-${sessionId.toLowerCase()}.jsonl`;
    const filename = basename(metadata?.path ?? '').toLowerCase().replace(/\.zst$/, '');
    const originalPath = durableCheckpoints.get(sessionId)?.file;
    if (!metadata) {
      if (previous) throw new Error('Codex replacement history is unavailable');
      return;
    }
    if (!previous && filename.endsWith(originalSuffix)
      && (!originalPath || metadata.path.replace(/\.zst$/, '') === originalPath)) return;
    if (previous?.path === metadata.path && previous.pane === pane) return;
    nativeHistorySources.delete(sessionId);
    nativeHistorySources.set(sessionId, {
      pane, path: metadata.path,
      sourceViewId: `${viewId(sessionId)}:${createHash('sha256').update(metadata.path).digest('hex')}`,
      answers: previous?.path === metadata.path ? previous.answers : new Set(),
    });
    if (nativeHistorySources.size > MAX_DURABLE_CHECKPOINTS) {
      const oldest = nativeHistorySources.keys().next().value;
      if (oldest !== undefined) nativeHistorySources.delete(oldest);
    }
  }

  // The anchor check reuses native pages fetched for the visible window. Keep
  // these raw pages local to one Core read, never in the session checkpoint.
  const pageReads = new WeakMap<AbortSignal, {
    source: CodexNativeHistorySource;
    pages: Map<string | undefined, CodexConversationHistoryPage>;
  }>();
  async function* nativeHistoryMessages(
    sessionId: string, source: CodexNativeHistorySource, cursor?: string, readSignal?: AbortSignal,
  ): AsyncGenerator<{ message: CodexTranscriptMessage; nativeCursor?: string; answerInfo?: CodexAnswerInfo }> {
    const list = app.listConversationHistoryItems!;
    const seenCursors = new Set<string>();
    let batch = readSignal && pageReads.get(readSignal);
    if (readSignal && batch?.source !== source) {
      batch = { source, pages: new Map() };
      pageReads.set(readSignal, batch);
    }
    for (let pages = 0; pages < MAX_NATIVE_HISTORY_PAGES; pages++) {
      readSignal?.throwIfAborted();
      const page = batch?.pages.get(cursor) ?? await list(source.pane, sessionId, {
        path: source.path, limit: RECENT_HISTORY_ITEMS,
        ...(cursor === undefined ? {} : { cursor }),
      });
      readSignal?.throwIfAborted();
      if (nativeHistorySources.get(sessionId) !== source) throw new Error('Codex native history changed while paging');
      if (batch && batch.pages.size < 6) batch.pages.set(cursor, page);
      for (const entry of page.data) {
        for (const message of projectCodexHistoryItem(entry, source.sourceViewId)) {
          if (message.answeredQuestionIds) {
            const answeredMessageIds: string[] = [];
            message.answeredQuestionIds = message.answeredQuestionIds.flatMap((answer) => {
              source.answers.delete(answer);
              source.answers.add(answer);
              if (source.answers.size > MAX_NATIVE_HISTORY_ANSWERS) {
                const oldest = source.answers.keys().next().value;
                if (oldest !== undefined) source.answers.delete(oldest);
              }
              const target = answeredQuestionIdentity(answer, source.sourceViewId);
              if ('id' in target) return [target.id];
              answeredMessageIds.push(target.messageId);
              return [];
            });
            if (answeredMessageIds.length) message.answeredQuestionMessageIds = answeredMessageIds;
          }
          for (const question of message.questions ?? []) {
            if (source.answers.has(question.nativeId) || source.answers.has(question.messageId)) {
              question.answered = true;
            }
          }
          const answerInfo = codexAnswerInfo(entry.item, entry.completedAtMs);
          yield { message, ...(answerInfo ? { answerInfo } : {}), ...(cursor === undefined ? {} : { nativeCursor: cursor }) };
        }
      }
      if (page.nextCursor === null) return;
      if (page.nextCursor === cursor || seenCursors.has(page.nextCursor)) break;
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    throw new Error('Codex native history cursor did not complete');
  }

  async function nativeCompactionRead(source: CodexNativeHistorySource): Promise<CodexNativeCompactionRead | undefined> {
    if (!isAbsolute(source.path) || !source.path.endsWith('.jsonl')) return;
    try {
      const [file, root] = await Promise.all([realpath(source.path), realpath(sessionsRoot)]);
      const fromRoot = relative(root, file);
      if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return;
      const info = await stat(file);
      if (!info.isFile()) return;
      const cutoff = rolloutCutoff(file, info);
      const previous = source.compactionRead;
      const sameFile = previous && sameRollout(previous.cutoff, cutoff);
      if (sameFile && previous.cutoff.endExclusive === cutoff.endExclusive
        && previous.cutoff.mtimeMs === cutoff.mtimeMs && previous.ctimeMs === info.ctimeMs) return previous;
      // Byte ranges are hints after growth. Re-read the exact records before using any retained summary.
      return source.compactionRead = {
        cutoff, ctimeMs: info.ctimeMs, recoveryBytes: 0, recovered: new Map(),
        origins: sameFile && cutoff.endExclusive > previous.cutoff.endExclusive ? previous.origins : new Map(),
      };
    } catch {
      return undefined;
    }
  }

  async function readNativeCompactionSummary(
    sessionId: string, read: CodexNativeCompactionRead, turnId: string, itemId: string,
  ): Promise<string | undefined> {
    const { cutoff } = read;
    const scan = async (start: number, end = cutoff.endExclusive, aligned = start === 0) => {
      const window = await readCodexRolloutWindow({ ...cutoff, endExclusive: end }, start, aligned);
      await verifyRolloutCutoff(cutoff);
      return indexCodexCompactionSummaries(window, sessionId);
    };
    const recentStart = Math.max(0, cutoff.endExclusive - STARTING_WINDOW_BYTES);
    const widerStart = Math.max(0, cutoff.endExclusive - MAX_WINDOW_BYTES);
    const recent = await (read.recent ??= scan(recentStart).catch(() => {
      delete read.recent;
      return undefined;
    }));
    if (!recent) return;
    let match = recent.get(turnId)?.get(itemId);
    if (match === undefined && recentStart > 0) {
      const wider = await (read.wider ??= scan(widerStart).catch(() => {
        delete read.wider;
        return undefined;
      }));
      if (!wider) return;
      match = wider.get(turnId)?.get(itemId);
    }
    const key = JSON.stringify([turnId, itemId]);
    const origin = read.origins.get(key);
    if (match === undefined && origin && origin.start <= widerStart) {
      let recovered = read.recovered.get(key);
      const bytes = origin.end - origin.start;
      if (!recovered && bytes <= MAX_WINDOW_BYTES - read.recoveryBytes) {
        read.recoveryBytes += bytes;
        recovered = scan(origin.start, origin.end, true).catch(() => {
          read.recoveryBytes -= bytes;
          read.recovered.delete(key);
          return undefined;
        });
        read.recovered.set(key, recovered);
      }
      match = (await recovered)?.get(turnId)?.get(itemId);
    }
    if (match !== undefined) read.origins.delete(key);
    if (match) {
      read.origins.set(key, { start: match.start, end: match.end });
      if (read.origins.size > RECENT_HISTORY_ITEMS) read.origins.delete(read.origins.keys().next().value!);
    }
    return match?.summary;
  }

  async function nativePageItems(
    sessionId: string, source: CodexNativeHistorySource, rows: CodexNativeHistoryRow[],
  ): Promise<ConversationItem[]> {
    let lookup: Promise<CodexNativeCompactionRead | undefined> | undefined;
    return Promise.all(rows.map(async ({ item, compaction }) => {
      if (!compaction?.turnId || !compaction.itemId) return item;
      const read = await (lookup ??= nativeCompactionRead(source));
      const summary = read && await readNativeCompactionSummary(sessionId, read, compaction.turnId, compaction.itemId);
      return summary ? projectDurableMessage({ ...compaction, summary }, sessionId)[0]! : item;
    }));
  }

  async function readNativeHistoryRows(
    sessionId: string, source: CodexNativeHistorySource, limit: number, anchor?: PageAnchor, readSignal?: AbortSignal,
  ): Promise<CodexNativeHistoryRow[]> {
    const rows: CodexNativeHistoryRow[] = [];
    const seenItems = new Set<string>();
    const suppressedCompactorItems = suppressedCompactorItemsBySession.get(sessionId) ?? new Set<string>();
    let pastAnchor = anchor === undefined;
    for await (const { message, nativeCursor, answerInfo } of nativeHistoryMessages(sessionId, source, anchor?.precedingId, readSignal)) {
      const hidden = hiddenCompactorId(message, suppressedCompactorItems);
      if (hidden) {
        if (hidden === anchor?.firstId) pastAnchor = true;
        continue;
      }
      for (const item of projectDurableMessage(message, sessionId).reverse()) {
        if (seenItems.has(item.id)) continue;
        seenItems.add(item.id);
        if (!pastAnchor) {
          if (item.id === anchor?.firstId) pastAnchor = true;
          continue;
        }
        rows.push({ item, ...(answerInfo ? { answerInfo } : {}), ...(message.type === 'compact' ? { compaction: message } : {}),
          ...(nativeCursor === undefined ? {} : { nativeCursor }) });
        if (rows.length > limit) return rows;
      }
    }
    if (!pastAnchor) throw new Error('Codex source cursor no longer matches the native history');
    return rows;
  }

  async function readNativeHistorySnapshot(
    session: AgentSessionRef, source: CodexNativeHistorySource, limit = RECENT_HISTORY_ITEMS, readSignal?: AbortSignal,
  ): Promise<CodexDurableSnapshot> {
    let authority = source;
    for (let attempt = 0; attempt < 2; attempt++) {
      let rows: CodexNativeHistoryRow[];
      try {
        rows = await readNativeHistoryRows(session.sessionId, authority, Math.max(limit, RECENT_HISTORY_ITEMS), undefined, readSignal);
      } catch (cause) {
        readSignal?.throwIfAborted();
        const current = await confirmNativeHistorySource(session.sessionId, authority);
        readSignal?.throwIfAborted();
        if (current === authority) throw cause;
        authority = current;
        continue;
      }
      const items = rows.slice(0, RECENT_HISTORY_ITEMS).map(({ item }) => item).reverse();
      const token = createHash('sha256').update(JSON.stringify(items)).digest('hex');
      if (authority.verifiedToken !== token) {
        const current = await confirmNativeHistorySource(session.sessionId, authority);
        readSignal?.throwIfAborted();
        if (current !== authority) {
          authority = current;
          continue;
        }
        authority.verifiedToken = token;
      }
      return {
        sessionId: session.sessionId, sourceViewId: authority.sourceViewId,
        sourceHistoryToken: token, items, native: { source: authority, rows },
      };
    }
    throw new Error('Codex replacement history kept changing');
  }

  async function confirmNativeHistorySource(sessionId: string, source: CodexNativeHistorySource) {
    await refreshNativeHistorySource(source.pane, sessionId, true);
    const current = nativeHistorySources.get(sessionId);
    if (!current) throw new Error('Codex replacement history is unavailable');
    return current;
  }

  function cloneCheckpoint(checkpoint: CodexDurableCheckpoint): CodexDurableCheckpoint {
    return {
      ...checkpoint,
      itemOffsets: [...checkpoint.itemOffsets],
      historyHashes: [...checkpoint.historyHashes],
      snapshot: { ...checkpoint.snapshot, items: [...checkpoint.snapshot.items] },
    };
  }

  const suppressionKeyOf = (values: ReadonlySet<string>): string => [...values].sort().join('\n');

  async function readCompactorItemKeys(paneId: string, sessionId: string): Promise<ReadonlySet<string>> {
    const values = new Set((await app.compactorItemKeys(paneId, sessionId)).filter((value) => (
      typeof value === 'string' && value.includes('\0')
    )));
    suppressedCompactorItemsBySession.delete(sessionId);
    suppressedCompactorItemsBySession.set(sessionId, values);
    while (suppressedCompactorItemsBySession.size > MAX_DURABLE_CHECKPOINTS) {
      const oldest = suppressedCompactorItemsBySession.keys().next().value;
      if (typeof oldest !== 'string') break;
      suppressedCompactorItemsBySession.delete(oldest);
    }
    return values;
  }

  function rememberCheckpoint(sessionId: string, checkpoint: CodexDurableCheckpoint): void {
    const current = durableCheckpoints.get(sessionId)?.snapshot.tail?.cutoff;
    const next = checkpoint.snapshot.tail?.cutoff;
    if (current && next && sameRollout(current, next)
      && current.endExclusive > next.endExclusive) return;
    durableCheckpoints.delete(sessionId);
    durableCheckpoints.set(sessionId, checkpoint);
    while (durableCheckpoints.size > MAX_DURABLE_CHECKPOINTS) {
      const oldest = durableCheckpoints.keys().next().value;
      if (oldest === undefined) break;
      durableCheckpoints.delete(oldest);
    }
  }

  async function guardDurableRead<T>(sessionId: string, read: () => Promise<T>): Promise<T> {
    try { return await read(); }
    catch (error) {
      // The reader may already have consumed a change hint. Keep the last-good snapshot/floor,
      // but do not incrementally reuse it on retry, even if another append supplies a later hint.
      const known = durableCheckpoints.get(sessionId);
      if (known) known.deltaHintInvalid = true;
      throw error;
    }
  }

  async function selectWindow(
    session: AgentSessionRef,
    cutoff: CodexRolloutCutoff,
    suppressedCompactorItems: ReadonlySet<string>,
    limit: number,
    anchor?: PageAnchor,
    previous?: NonNullable<CodexDurableSnapshot['tail']>,
    allowShortLatest = false,
  ): Promise<CodexDurableSnapshot | null> {
    let bytes = previous ? cutoff.endExclusive - previous.start : STARTING_WINDOW_BYTES;
    let shortTail: CodexDurableSnapshot | null = null;
    while (bytes <= MAX_WINDOW_BYTES) {
      const start = Math.max(0, cutoff.endExclusive - bytes);
      const window = await readCodexRolloutWindow(cutoff, start, Boolean(previous) || start === 0);
      const snapshot = projectWindow(window, cutoff, session, suppressedCompactorItems,
        previous?.completeEnd);
      if (!snapshot) return null;
      const end = pageEnd(snapshot, anchor);
      if (end >= 0 && (window.start === 0 || end > limit)) return snapshot;
      // Older legacy rows can make every window end at the same short stable suffix. Keep the
      // narrowest window for that suffix so later appends still have room inside the byte limit.
      if (allowShortLatest && end > (shortTail?.items.length ?? 0)) shortTail = snapshot;
      if (previous || start === 0) break;
      bytes *= 2;
    }
    return shortTail;
  }

  async function readTailCheckpoint(
    session: AgentSessionRef,
    cutoff: CodexRolloutCutoff,
    suppressedCompactorItems: ReadonlySet<string>,
    known: CodexDurableCheckpoint | undefined,
  ): Promise<CodexDurableCheckpoint | null> {
    // Small rollouts are cheap to open and already have an incremental append parser.
    if (cutoff.endExclusive <= STARTING_WINDOW_BYTES) return null;
    const previous = known?.snapshot.tail;
    const suppressionKey = suppressionKeyOf(suppressedCompactorItems);
    if (known?.file && !previous) return null;
    if (previous) {
      if (!sameRollout(previous.cutoff, cutoff) || cutoff.endExclusive < previous.cutoff.endExclusive
        || (previous.cutoff.endExclusive === cutoff.endExclusive
          && previous.cutoff.mtimeMs !== cutoff.mtimeMs)) return null;
      if (known!.suppressionKey === suppressionKey
        && previous.cutoff.endExclusive === cutoff.endExclusive) return known!;
      if (known!.suppressionKey === suppressionKey
        && cutoff.endExclusive - previous.completeEnd <= MAX_WINDOW_BYTES) {
        const appended = await readCodexRolloutWindow(cutoff, previous.completeEnd, true);
        let mayUpdateEarlierTool = false;
        const parser = createCodexTranscriptParser({
          onUnresolvedToolOutput: () => { mayUpdateEarlierTool = true; },
        });
        if (!parser.push(appended.lines).length && !mayUpdateEarlierTool) {
          return {
            ...known!,
            snapshot: {
              ...known!.snapshot,
              tail: { ...previous, cutoff, completeEnd: appended.completeEnd },
            },
          };
        }
      }
    }
    const snapshot = await selectWindow(session, cutoff, suppressedCompactorItems,
      RECENT_HISTORY_ITEMS, undefined, previous, true);
    if (!snapshot) return null;
    // Keep the live comparison floor stable. If an append makes older partial context unsafe, the
    // whole-rollout path supplies the missing history at that same cut.
    if (previous && known!.snapshot.items.length && !snapshot.items.some((item) => (
      item.id === known!.snapshot.items[0]?.id
    )) && previous.start > 0) return null;
    return {
      file: cutoff.file,
      suppressionKey,
      messageCount: 0,
      itemOffsets: [],
      historyHashes: [],
      snapshot,
    };
  }

  function snapshotFromMessages(
    session: AgentSessionRef,
    parsed: readonly CodexTranscriptMessage[],
    file: string | null,
    version: string | undefined,
    readerGeneration: number | undefined,
    changedFrom: number | null,
    checkpoint: CodexDurableCheckpoint | undefined,
    suppressedCompactorItems: ReadonlySet<string>,
  ): CodexDurableCheckpoint {
    const suppressionKey = suppressionKeyOf(suppressedCompactorItems);
    const sameReader = readerGeneration === undefined || checkpoint?.readerGeneration === undefined
      || checkpoint.readerGeneration === readerGeneration;
    const reusable = checkpoint?.file === file && !checkpoint.snapshot.tail
      && !checkpoint.deltaHintInvalid && sameReader && changedFrom !== null
      && checkpoint.suppressionKey === suppressionKey
      && changedFrom >= 0 && changedFrom <= checkpoint.messageCount
      && changedFrom <= parsed.length;
    // Build transactionally. A backwards/truncated read must not corrupt the last readable checkpoint
    // before the floor check rejects it.
    const next = reusable && checkpoint ? cloneCheckpoint(checkpoint) : undefined;
    const from = next ? changedFrom! : 0;
    const durableFloor = checkpoint?.suppressionKey === suppressionKey
      ? checkpoint.snapshot.items.length : 0;
    const items = next?.snapshot.items ?? [];
    const hiddenBoundaries = new Map(next?.snapshot.hiddenBoundaries);
    for (const [id, position] of hiddenBoundaries) {
      if (position.messageIndex >= from) hiddenBoundaries.delete(id);
    }
    const itemOffsets = next?.itemOffsets ?? [0];
    const historyHashes = next?.historyHashes ?? [];
    const prefixItems = itemOffsets[from] ?? 0;
    items.length = prefixItems;
    itemOffsets.length = from + 1;
    historyHashes.length = from;
    let historyHash = historyHashes.at(-1)
      ?? createHash('sha256').update(JSON.stringify([HISTORY_HASH_SEED, file])).digest('hex');
    for (let index = from; index < parsed.length; index++) {
      const hidden = hiddenCompactorId(parsed[index]!, suppressedCompactorItems);
      if (hidden) hiddenBoundaries.set(hidden, { before: items.length, messageIndex: index });
      const projected = hidden ? [] : projectDurableMessage(parsed[index]!, session.sessionId);
      items.push(...projected);
      itemOffsets.push(items.length);
      // A suppressed compactor record is not a visible history revision. Keep the token unchanged until
      // the parser replaces it with the durable compact marker, avoiding an identical-page refresh.
      if (projected.length > 0) {
        historyHash = createHash('sha256')
          .update(historyHash)
          .update('\0')
          .update(JSON.stringify(projected))
          .digest('hex');
      }
      historyHashes.push(historyHash);
    }
    if (items.length < durableFloor) {
      throw new Error('Codex durable rollout projection moved backwards');
    }
    return {
      file,
      ...(version === undefined ? {} : { version }),
      ...(readerGeneration === undefined ? {} : { readerGeneration }),
      suppressionKey,
      messageCount: parsed.length,
      itemOffsets,
      historyHashes,
      snapshot: {
        sessionId: session.sessionId,
        sourceViewId: viewId(session.sessionId),
        sourceHistoryToken: historyHash,
        items,
        hiddenBoundaries,
      },
    };
  }

  async function readDurableSnapshot(
    session: AgentSessionRef,
    suppressionProvider?: () => Promise<ReadonlySet<string>>,
    limit?: number,
    readSignal?: AbortSignal,
  ): Promise<CodexDurableSnapshot> {
    const native = nativeHistorySources.get(session.sessionId);
    if (native) return readNativeHistorySnapshot(session, native, limit, readSignal);
    return guardDurableRead(session.sessionId, async () => {
    const cutoff = useRolloutWindows ? await captureDurableCutoff(session.sessionId) : undefined;
    const file = cutoff ? cutoff.file : await findRollout(sessionsRoot, session.sessionId);
    const known = durableCheckpoints.get(session.sessionId);
    let suppressedCompactorItems = suppressedCompactorItemsBySession.get(session.sessionId)
      ?? new Set<string>();
    if (cutoff?.rollout) {
      if (suppressionProvider) suppressedCompactorItems = await suppressionProvider();
      const tail = await readTailCheckpoint(session, cutoff.rollout, suppressedCompactorItems, known);
      if (tail) {
        rememberCheckpoint(session.sessionId, tail);
        return tail.snapshot;
      }
    }
    const read = file && reader.readSnapshot
      ? await reader.readSnapshot(file, createCodexTranscriptParser)
      : {
        messages: file ? await reader.read(file, createCodexTranscriptParser) : [],
        version: undefined,
        changedFrom: 0,
        generation: undefined,
      };
    if (!cutoff?.rollout && suppressionProvider) suppressedCompactorItems = await suppressionProvider();
    const suppressionKey = suppressionKeyOf(suppressedCompactorItems);
    if (known && !known.deltaHintInvalid && known.file === file && known.suppressionKey === suppressionKey
      && read.version !== undefined && known.version === read.version) {
      rememberCheckpoint(session.sessionId, known);
      return known.snapshot;
    }
    // changedFrom is a destructive parser hint, not proof that this projection is current.
    // A read can consume it before a later provider query fails. Only an identical committed
    // version (above) permits reuse; a changed/unknown version with no hint must rebuild.
    const checkpoint = snapshotFromMessages(
      session, read.messages, file, read.version, read.generation, read.changedFrom, known,
      suppressedCompactorItems,
    );
    rememberCheckpoint(session.sessionId, checkpoint);
    return checkpoint.snapshot;
    });
  }

  async function captureDurableCutoff(sessionId: string): Promise<CodexDurableCutoff> {
    const file = await findRollout(sessionsRoot, sessionId);
    if (!file) return { file: null, endExclusive: 0 };
    if (!rolloutSize) {
      const snapshot = await stat(file).catch(() => null);
      if (!snapshot?.isFile()) return { file: null, endExclusive: 0 };
      return {
        file, endExclusive: snapshot.size,
        ...(useRolloutWindows ? { rollout: rolloutCutoff(file, snapshot) } : {}),
      };
    }
    const endExclusive = await rolloutSize(file);
    return typeof endExclusive === 'number' && Number.isSafeInteger(endExclusive) && endExclusive >= 0
      ? { file, endExclusive }
      : { file: null, endExclusive: 0 };
  }

  async function readDurablePrefix(
    session: AgentSessionRef,
    cutoff: CodexDurableCutoff,
    suppressionProvider?: () => Promise<ReadonlySet<string>>,
    wholeSuppression?: ReadonlySet<string>,
  ): Promise<{ snapshot: CodexDurableSnapshot; checkpoint: CodexDurableCheckpoint }> {
    return guardDurableRead(session.sessionId, async () => {
    const known = durableCheckpoints.get(session.sessionId);
    let suppressedCompactorItems = wholeSuppression
      ?? suppressedCompactorItemsBySession.get(session.sessionId) ?? new Set<string>();
    if (cutoff.rollout && !wholeSuppression) {
      if (suppressionProvider) suppressedCompactorItems = await suppressionProvider();
      const tail = await readTailCheckpoint(session, cutoff.rollout, suppressedCompactorItems, known);
      if (tail) return { snapshot: tail.snapshot, checkpoint: tail };
    }
    const working = known && !(wholeSuppression && known.snapshot.tail) ? cloneCheckpoint(known) : undefined;
    if (cutoff.rollout) await verifyRolloutCutoff(cutoff.rollout);
    const read = cutoff.file && reader.readPrefixSnapshot
      ? await reader.readPrefixSnapshot(
        cutoff.file, cutoff.endExclusive, createCodexTranscriptParser,
      )
      : {
        messages: cutoff.file
          ? await readPrefix(cutoff.file, cutoff.endExclusive, createCodexTranscriptParser) : [],
        version: undefined,
        changedFrom: 0,
        generation: undefined,
      };
    if (cutoff.rollout) await verifyRolloutCutoff(cutoff.rollout);
    if (!cutoff.rollout && suppressionProvider) suppressedCompactorItems = await suppressionProvider();
    const suppressionKey = suppressionKeyOf(suppressedCompactorItems);
    const checkpoint = working && !working.deltaHintInvalid && working.file === cutoff.file
      && working.suppressionKey === suppressionKey
      && read.version !== undefined && working.version === read.version
      ? working
      : snapshotFromMessages(
        session, read.messages, cutoff.file, read.version, read.generation,
        read.changedFrom, working, suppressedCompactorItems,
      );
    return {
      checkpoint,
      snapshot: { ...checkpoint.snapshot, items: [...checkpoint.snapshot.items] },
    };
    });
  }

  async function expandedRollout(
    session: AgentSessionRef,
    cutoff: CodexRolloutCutoff,
    suppression: ReadonlySet<string>,
    suppressionKey: string,
  ): Promise<CodexDurableSnapshot> {
    const read = readDurablePrefix(session, { ...cutoff, rollout: cutoff }, undefined, suppression)
      .then(({ snapshot }) => snapshot);
    // Retain one immutable full projection so another upward page beyond the seek limit does not
    // scan the same large rollout again.
    expandedHistory = { sessionId: session.sessionId, cutoff, suppressionKey, read };
    try {
      return await read;
    } catch (error) {
      if (expandedHistory?.read === read) expandedHistory = undefined;
      throw error;
    }
  }

  // Decorate only outbound items. Changes to the live App Server projection must never
  // invalidate durable history tokens or trigger another reconciliation.
  function withAnswerInfo(sessionId: string, items: ConversationItem[], rows?: CodexNativeHistoryRow[]): ConversationItem[] {
    const turns = new Set<string>();
    for (const item of items) {
      if (item.kind === 'message' && item.role === 'assistant' && !item.questions && item.groupingId) turns.add(item.groupingId);
    }
    if (!turns.size) return items;
    const answers = app.conversationAnswerInfo?.(sessionId, turns);
    return items.map((item, index) => {
      if (item.kind !== 'message' || item.role !== 'assistant' || item.questions) return item;
      const cached = answers?.get(item.id);
      const native = rows?.[index]?.answerInfo;
      if (!cached && !native) return item;
      return { ...item, extensions: { ...item.extensions, 'conversation.answerInfo': { ...cached, ...native } } };
    });
  }

  async function readPage(
    session: AgentSessionRef,
    request: ConversationAdapterPageRequest,
  ): Promise<ConversationAdapterPage> {
    const opening = request.fresh !== true && request.beforeSourceCursor === undefined
      ? openingSnapshots.get(session.sessionId) : undefined;
    const releaseOpening = (): void => {
      if (!opening || openingSnapshots.get(session.sessionId) !== opening) return;
      openingSnapshots.delete(session.sessionId);
      opening.release();
    };
    const snapshot = opening?.snapshot ?? await readDurableSnapshot(session, undefined, request.limit, request.readSignal);
    request.readSignal?.throwIfAborted();
    const cursor = request.beforeSourceCursor;
    const anchor = cursor === undefined ? undefined : readPageAnchor(cursor);
    const base = {
      sessionId: snapshot.sessionId, sourceViewId: snapshot.sourceViewId,
      sourceHistoryToken: snapshot.sourceHistoryToken,
    };
    // Core decides the old opaque cursor is stale after observing the new source view. The old
    // native position may not exist in this replacement and must never be queried.
    if (anchor && anchor.sourceViewId !== snapshot.sourceViewId) return { ...base, items: [], hasMore: false };
    if (snapshot.native) {
      const source = snapshot.native.source;
      let rows = snapshot.native.rows;
      let current: CodexNativeHistorySource | undefined = source;
      if (anchor) {
        try {
          rows = await readNativeHistoryRows(session.sessionId, source, request.limit, anchor, request.readSignal);
        } catch (cause) {
          request.readSignal?.throwIfAborted();
          const current = await confirmNativeHistorySource(session.sessionId, source);
          request.readSignal?.throwIfAborted();
          if (current === source) throw cause;
        }
        current = await confirmNativeHistorySource(session.sessionId, source);
        request.readSignal?.throwIfAborted();
      }
      if (current === source) {
        const visible = rows.slice(0, request.limit);
        const items = await nativePageItems(session.sessionId, source, visible);
        current = nativeHistorySources.get(session.sessionId);
        if (current === source) {
          const oldest = visible.at(-1);
          const hasMore = rows.length > request.limit;
          releaseOpening();
          return {
            ...base, items: withAnswerInfo(session.sessionId, items, visible).reverse(), hasMore,
            ...(hasMore && oldest ? { previousSourceCursor: JSON.stringify([
              snapshot.sourceViewId, oldest.item.id, ...(oldest.nativeCursor === undefined ? [] : [oldest.nativeCursor]),
            ]) } : {}),
          };
        }
      }
      request.readSignal?.throwIfAborted();
      current ??= await confirmNativeHistorySource(session.sessionId, source);
      const latest = await readNativeHistorySnapshot(session, current, undefined, request.readSignal);
      return { ...base, sourceViewId: latest.sourceViewId, sourceHistoryToken: latest.sourceHistoryToken,
        items: [], hasMore: false };
    }
    let items = snapshot.items;
    const tail = snapshot.tail;
    let hasOlderWindow = !!tail && tail.start > 0;
    let end = pageEnd(snapshot, anchor);
    if (tail && hasOlderWindow && end <= request.limit && (anchor || request.limit > RECENT_HISTORY_ITEMS)) {
      const cutoff = tail.cutoff;
      const suppression = tail.suppressedCompactorItems;
      const key = suppressionKeyOf(suppression);
      const cached = expandedHistory;
      const reusable = cached?.sessionId === session.sessionId && cached.suppressionKey === key
        && cached.cutoff.endExclusive === cutoff.endExclusive && cached.cutoff.mtimeMs === cutoff.mtimeMs
        && sameRollout(cached.cutoff, cutoff);
      const wider = reusable ? await cached.read : await selectWindow(session, cutoff, suppression, request.limit, anchor);
      request.readSignal?.throwIfAborted();
      const expanded = wider ?? await expandedRollout(session, cutoff, suppression, key);
      items = expanded.items;
      end = pageEnd(expanded, anchor);
      hasOlderWindow = !!expanded.tail && expanded.tail.start > 0;
    }
    if (!opening && nativeHistorySources.has(session.sessionId)) return readPage(session, request);
    if (end < 0) throw new ConversationContractError('Codex source cursor no longer matches the rollout', 'page_stale');
    const start = Math.max(0, end - request.limit);
    const hasMore = start > 0 || (hasOlderWindow && start < end);
    const precedingId = items[start - 1]?.id;
    const followingId = start + 1 < end ? items[start + 1]?.id : undefined;
    const fallback = precedingId ?? (followingId === undefined ? undefined : { followingId });
    const page = {
      ...base,
      items: withAnswerInfo(session.sessionId, items.slice(start, end)),
      ...(hasMore ? { previousSourceCursor: JSON.stringify([
        snapshot.sourceViewId, items[start]!.id, ...(fallback === undefined ? [] : [fallback]),
      ]) } : {}),
      hasMore,
    };
    releaseOpening();
    return page;
  }

  return {
    apiVersion: 1,
    async discoverNative(target, options) {
      if (target.agentId !== 'codex' || !target.sessionId) return null;
      if (isRun(target)) {
        const discovered = await app.discover(target.paneId);
        if (!discovered?.managed || discovered.threadId !== target.sessionId) return null;
        const opening = openingSnapshots.get(target.sessionId);
        if (!opening) await refreshNativeHistorySource(target.paneId, target.sessionId, options?.freshHistory);
        const canRevert = app.revertConversation && app.conversationHistoryMetadata
          && (await app.conversationHistoryMetadata(target.paneId, target.sessionId))?.revert === true;
        return {
          session: { agentId: 'codex', sessionId: target.sessionId },
          run: target,
          sourceViewId: opening?.snapshot.sourceViewId
            ?? nativeHistorySources.get(target.sessionId)?.sourceViewId ?? viewId(target.sessionId),
          capabilities: {
            history: true, live: 'delta', sendable: true, steer: true,
            send: ['prompt'], interrupt: true,
            ...(canRevert ? { revert: true as const } : {}),
          },
        };
      }
      const native = nativeHistorySources.get(target.sessionId);
      if (!native && !await findRollout(sessionsRoot, target.sessionId)) return null;
      return {
        session: target,
        sourceViewId: native?.sourceViewId ?? viewId(target.sessionId),
        capabilities: { history: true, live: 'poll' },
      };
    },
    readNativePage: readPage,
    ...(app.revertConversation ? {
      async revertNative(
        run: AgentRunLease, anchor: ConversationRevertAnchor, validate: () => Promise<boolean>,
        source: ConversationRevertSource,
      ) {
        const { paneId, sessionId } = run.ref;
        if (!sessionId || run.signal.aborted) return { status: 'rejected', reason: 'stale_run' };
        const native = nativeHistorySources.get(sessionId);
        let expectedPath = native?.sourceViewId === source.sourceViewId ? native.path : undefined;
        if (!native && source.sourceViewId === viewId(sessionId)) {
          const durable = durableCheckpoints.get(sessionId);
          if (durable?.snapshot.sourceHistoryToken === source.sourceHistoryToken) expectedPath = durable.file ?? undefined;
        }
        if (!expectedPath) return { status: 'rejected', reason: 'stale_history' };
        return app.revertConversation!(paneId, sessionId, anchor, { path: expectedPath, run, validate });
      },
    } : {}),
    async observeNative(run: AgentRunLease, sink: ConversationAdapterEventSink) {
      if (!run.ref.sessionId) throw new Error('Codex run has no thread');
      const sessionId = run.ref.sessionId;
      const knownCheckpoint = durableCheckpoints.get(sessionId);
      const live: LiveProjection = {
        sink, sourceSequence: 0, closed: false, provisional: new Map(),
        pendingDurableItems: new Map(),
        observedTurnIds: new Set(),
        tail: Promise.resolve(), closeNative: undefined, durableToken: undefined,
        durableItems: [], frontierQuestions: new Map(),
        durableCandidateToken: undefined, durableCandidateAt: undefined,
        pollTimer: undefined, pollDueAt: undefined,
        openingPagePending: true,
      };
      const emit = async (event: ConversationAdapterEventBody): Promise<void> => {
        if (live.closed) return;
        await sink({ ...event, sourceSequence: ++live.sourceSequence } as ConversationAdapterEvent);
      };
      const closeLive = async (): Promise<void> => {
        if (live.closed) return;
        live.closed = true;
        if (live.pollTimer) clearTimeout(live.pollTimer);
        live.pollTimer = undefined;
        live.pollDueAt = undefined;
        live.durableCandidateToken = undefined;
        live.durableCandidateAt = undefined;
        live.provisional.clear();
        live.pendingDurableItems.clear();
        live.frontierQuestions.clear();
        live.observedTurnIds.clear();
        live.durableItems = [];
        const opening = openingSnapshots.get(sessionId);
        if (opening?.owner === live) openingSnapshots.delete(sessionId);
        await live.closeNative?.();
      };
      const failClosed = async (): Promise<void> => {
        if (live.closed) return;
        try {
          await emit({ type: 'stream.gap', afterSourceSequence: live.sourceSequence });
        } catch { /* the sink itself is already unavailable */ }
        await closeLive();
      };
      const reconcileDurable = async (retryReadFailure: boolean): Promise<void> => {
        if (live.closed || live.openingPagePending) return;
        const deadlineReached = (pending: {
          item: ConversationItem;
          settledAt: number;
          uncoveredAdvanceAt?: number;
        }, now: number): boolean => (
          waitsForNextTurn(pending.item)
            ? pending.uncoveredAdvanceAt !== undefined
              && now - pending.uncoveredAdvanceAt >= durableSettleTimeoutMs
            : now - pending.settledAt >= durableSettleTimeoutMs
        );
        let page: CodexDurableSnapshot;
        try {
          page = await readDurableSnapshot(
            { agentId: 'codex', sessionId },
            () => readCompactorItemKeys(run.ref.paneId, sessionId),
          );
        } catch (error) {
          // A writer can transiently rotate or replace the rollout. Periodic reconciliation retries
          // read failures; the initial baseline still fails the open because Core has no safe checkpoint.
          if (retryReadFailure) {
            if ([...live.pendingDurableItems.values()].some((pending) => (
              deadlineReached(pending, Date.now())
            ))) throw new Error('Codex settled item did not become durable');
            live.durableCandidateToken = undefined;
            live.durableCandidateAt = undefined;
            return;
          }
          throw error;
        }
        if (live.closed) return;
        if (page.sourceViewId !== live.sourceViewId) {
          await failClosed();
          return;
        }
        const floor = live.durableFloorId === undefined ? 0
          : page.items.findIndex((item) => item.id === live.durableFloorId);
        if (floor < 0) throw new Error('Codex durable rollout lost the live comparison floor');
        // A partial checkpoint can promote to the whole rollout. Older Goal occurrences in that
        // newly loaded prefix cannot count toward a lifecycle settled against the opening window.
        const durableItems = page.items.slice(floor);
        const now = Date.now();
        if (live.durableToken === undefined) {
          live.durableToken = page.sourceHistoryToken;
          live.durableItems = durableItems;
          live.durableCandidateToken = undefined;
          live.durableCandidateAt = undefined;
          return;
        }
        let coveredPendingIds: string[] = [];
        const rememberCoveredGoals = (ids: readonly string[]): void => {
          for (const id of ids) {
            const pending = live.pendingDurableItems.get(id);
            if (pending && goalIdentity(pending.item)) {
              rememberGoalLifecycle(durablyOwnedGoalLifecycleIds, sessionId, id);
            }
          }
        };
        if (live.pendingDurableItems.size > 0) {
          coveredPendingIds = coveredPendingItemIds(live.pendingDurableItems, durableItems);
          // A settled live item remains part of the visible frontier until an equivalent durable item
          // is readable. Publishing an earlier user/tool-only token would erase that reply on page seed.
          if (coveredPendingIds.length !== live.pendingDurableItems.size) {
            const covered = new Set(coveredPendingIds);
            let expired = false;
            for (const [id, pending] of live.pendingDurableItems) {
              if (covered.has(id)) continue;
              if (waitsForNextTurn(pending.item)) {
                const nextTurnVisible = [...live.observedTurnIds].some((turnId) => (
                  !pending.baselineTurnIds.has(turnId)
                )) || durableItems.some((item) => (
                  typeof item.groupingId === 'string' && item.groupingId
                  && !pending.baselineTurnIds.has(item.groupingId)
                ));
                if (!nextTurnVisible) {
                  delete pending.uncoveredAdvanceAt;
                  continue;
                }
                pending.uncoveredAdvanceAt ??= now;
              }
              if (deadlineReached(pending, now)) expired = true;
            }
            // An item that never becomes durable must not poison every later history token forever.
            // An active Goal starts this deadline only after a new native turn or durable correlation;
            // the current turn may keep appending long after the Goal was set. Fail closed via Core's gap.
            if (expired) throw new Error('Codex settled item did not become durable');
            live.durableCandidateToken = undefined;
            live.durableCandidateAt = undefined;
            return;
          }
        }
        if (page.sourceHistoryToken === live.durableToken) {
          rememberCoveredGoals(coveredPendingIds);
          for (const id of coveredPendingIds) live.pendingDurableItems.delete(id);
          live.durableCandidateToken = undefined;
          live.durableCandidateAt = undefined;
          return;
        }
        // Do not advance the durable barrier while a provisional reply is still streaming: the page seed
        // would otherwise replace a live frontier whose remaining native deltas are not durable yet.
        if (live.provisional.size > 0) {
          live.durableCandidateToken = undefined;
          live.durableCandidateAt = undefined;
          return;
        }
        // Require the same readable token twice. Codex appends several adjacent rollout records per
        // action; this quiet-read barrier avoids publishing a token that changes before Core verifies it.
        if (live.durableCandidateToken !== page.sourceHistoryToken) {
          live.durableCandidateToken = page.sourceHistoryToken;
          live.durableCandidateAt = Date.now();
          return;
        }
        if (live.durableCandidateAt === undefined
          || Date.now() - live.durableCandidateAt < DURABLE_QUIET_MS) return;
        live.durableToken = page.sourceHistoryToken;
        live.durableItems = durableItems;
        rememberCoveredGoals(coveredPendingIds);
        for (const id of coveredPendingIds) live.pendingDurableItems.delete(id);
        live.durableCandidateToken = undefined;
        live.durableCandidateAt = undefined;
        await emit({
          type: 'history.committed', sourceViewId: page.sourceViewId,
          sourceHistoryToken: page.sourceHistoryToken,
        });
      };
      const armDurablePoll = (delay = durablePollMs): void => {
        if (live.closed || live.openingPagePending) return;
        const dueAt = Date.now() + delay;
        if (live.pollTimer && live.pollDueAt !== undefined && live.pollDueAt <= dueAt) return;
        if (live.pollTimer) clearTimeout(live.pollTimer);
        live.pollDueAt = dueAt;
        live.pollTimer = setTimeout(() => {
          live.pollTimer = undefined;
          live.pollDueAt = undefined;
          const pending = live.tail.then(() => reconcileDurable(true));
          live.tail = pending.catch(failClosed);
          void live.tail.finally(() => {
            armDurablePoll(live.durableCandidateToken ? DURABLE_QUIET_MS : durablePollMs);
          }).catch(() => {});
        }, delay);
        live.pollTimer.unref?.();
      };
      const settleItem = async (item: ConversationItem, frontierQuestion = false): Promise<void> => {
        const provisionalId = item.id;
        // App Server item history does not record standalone Goal lifecycle notifications.
        if (frontierQuestion) live.frontierQuestions.set(provisionalId, item);
        else if (!goalIdentity(item) || nativeHistorySources.get(sessionId)?.sourceViewId !== live.sourceViewId) {
          live.pendingDurableItems.set(provisionalId, {
            item,
            baselineMatches: durableMatchCount(item, live.durableItems),
            settledAt: Date.now(),
            baselineTurnIds: new Set([
              ...live.observedTurnIds,
              ...live.durableItems.flatMap((durable) => (
                durable.groupingId ? [durable.groupingId] : []
              )),
            ]),
          });
        }
        await emit({
          type: 'item.settled', provisionalId, durableItemId: provisionalId,
          item: withAnswerInfo(sessionId, [item])[0]!,
        });
      };
      const process = async (value: unknown, suppressMutation = false): Promise<void> => {
        if (live.closed) return;
        const currentView = nativeHistorySources.get(sessionId)?.sourceViewId;
        if (currentView && currentView !== live.sourceViewId) {
          await failClosed();
          return;
        }
        if (value && typeof value === 'object' && 'nativeAnswers' in value && Array.isArray(value.nativeAnswers)) {
          const answers = value.nativeAnswers.map((entry: CodexAnswerEntry) => publicQuestionReply(entry, currentView));
          const known = new Map(live.durableItems.map((item) => [item.id, item]));
          for (const [id, question] of live.frontierQuestions) known.set(id, question);
          for (const [id, pending] of live.pendingDurableItems) known.set(id, pending.item);
          for (const item of known.values()) {
            if (item.kind !== 'message' || !item.questions) continue;
            const matched = answers.filter((reply) => 'questionId' in reply
              ? item.questions!.some((q) => q.id === reply.questionId) : reply.messageId === item.id);
            if (!matched.length) continue;
            const questions = item.questions.map((q) => !q.answered && matched.some((reply) =>
              !('questionId' in reply) || reply.questionId === q.id) ? { ...q, answered: true as const } : q);
            const previous = item.extensions?.['conversation.questionReplies'];
            // A frontier snapshot can know the answer state before replaying the actual reply.
            if (questions.every((q, index) => q === item.questions![index])
              && (previous || !live.frontierQuestions.has(item.id))) continue;
            const extensions = { ...item.extensions, ...replyExtension([...(Array.isArray(previous) ? previous : []), ...matched]) };
            const draft: ConversationItemDraft = { kind: 'message', role: item.role, content: item.content, questions, extensions,
              ...(item.groupingId ? { groupingId: item.groupingId } : {}) };
            await emit({ type: 'item.opened', provisionalId: item.id, draft });
            await settleItem({ ...item, questions, extensions }, live.frontierQuestions.has(item.id));
          }
          armDurablePoll(DURABLE_QUIET_MS);
          return;
        }
        const event = parseCodexStreamEvent(value);
        if (!event) return;
        if ('turnId' in event && typeof event.turnId === 'string' && event.turnId) {
          live.observedTurnIds.add(event.turnId);
          const observedAt = Date.now();
          for (const pending of live.pendingDurableItems.values()) {
            if (waitsForNextTurn(pending.item) && !pending.baselineTurnIds.has(event.turnId)) {
              pending.uncoveredAdvanceAt ??= observedAt;
            }
          }
        }
        if (event.type === 'cursorReset') {
          await refreshNativeHistorySource(run.ref.paneId, sessionId, true);
          const current = nativeHistorySources.get(sessionId);
          if (!live.openingPagePending || current?.sourceViewId !== live.sourceViewId) await failClosed();
          return;
        }
        if (event.type === 'disconnected' || event.type === 'error') {
          if (event.type === 'error' && event.message.trim()) {
            const provisionalId = `codex-stream-error:${sessionId}:${live.sourceSequence + 1}`;
            const recovery = codexUsageLimitRecovery(event, typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : undefined);
            const draft: ConversationItemDraft = {
              kind: 'notice', level: 'warning', code: 'provider_error', message: event.message.trim(), ...(recovery ? { recovery } : {}),
            };
            await emit({ type: 'item.opened', provisionalId, draft });
            await emit({ type: 'item.settled', provisionalId,
              item: { ...draft, id: provisionalId, sessionId, status: 'complete' } });
          }
          await emit({ type: 'stream.gap', afterSourceSequence: live.sourceSequence });
          return;
        }
        if (event.type === 'conversationSnapshot') {
          await reconcileDurable(true);
          armDurablePoll(DURABLE_QUIET_MS);
          return;
        }
        if (event.type === 'turnCompleted') {
          for (const [provisionalId, current] of live.provisional) {
            if (current.turnId !== event.turnId) continue;
            live.provisional.delete(provisionalId);
            await emit({
              type: 'item.cancelled', provisionalId,
              reason: event.status === 'interrupted' ? 'interrupted' : 'stream_reset',
            });
          }
          await reconcileDurable(true);
          armDurablePoll(DURABLE_QUIET_MS);
          return;
        }
        if (event.type === 'goalCleared') {
          for (const [id, pending] of live.pendingDurableItems) {
            if (waitsForNextTurn(pending.item) && pending.uncoveredAdvanceAt === undefined) {
              live.pendingDurableItems.delete(id);
            }
          }
          await reconcileDurable(true);
          armDurablePoll(DURABLE_QUIET_MS);
          return;
        }
        if (event.type === 'ready') return;
        const mutation = conversationMutation(event, currentView);
        if (!mutation || mutation.operation !== 'upsert') return;
        const message = mutation.message;
        const draft = liveDraft(message);
        if (!draft) return;
        const provisionalId = message.id;
        const current = live.provisional.get(provisionalId);
        const completedItem = message.completed ? finalItem(provisionalId, sessionId, draft) : null;
        if (completedItem && goalIdentity(completedItem)) {
          // App Server has only one current Goal. A later Goal lifecycle supersedes any older active card
          // that never reached rollout, otherwise the impossible old occurrence blocks every future token.
          for (const [id, pending] of live.pendingDurableItems) {
            if (id !== provisionalId && waitsForNextTurn(pending.item)
              && pending.uncoveredAdvanceAt === undefined) {
              live.pendingDurableItems.delete(id);
            }
          }
        }
        if (suppressMutation) return;
        if (completedItem
          && live.durableItems.some((item) => durableOwnsSettledItem(completedItem, item))) {
          if (goalIdentity(completedItem)) {
            rememberGoalLifecycle(durablyOwnedGoalLifecycleIds, sessionId, provisionalId);
          }
          // The durable baseline can race ahead of a native event with the same stable item identity.
          // The page already owns that position, so do not append a redundant live card.
          if (current) {
            live.provisional.delete(provisionalId);
            await emit({ type: 'item.cancelled', provisionalId, reason: 'superseded' });
          }
          return;
        }
        if (!current) {
          live.provisional.set(provisionalId, { draft, turnId: message.turnId });
          await emit({ type: 'item.opened', provisionalId, draft });
        } else if (mutation.mode === 'append' && message.type === 'text') {
          await emit({
            type: 'item.delta', provisionalId,
            delta: { op: 'text.append', target: 'message.content', blockIndex: 0, text: message.text },
          });
        } else {
          live.provisional.set(provisionalId, { draft, turnId: message.turnId });
          await emit({ type: 'item.delta', provisionalId, delta: { op: 'item.replace', draft } });
        }
        if (message.completed) {
          const settled = live.provisional.get(provisionalId)?.draft ?? draft;
          live.provisional.delete(provisionalId);
          const item = finalItem(provisionalId, sessionId, settled);
          await settleItem(item);
          await reconcileDurable(true);
          armDurablePoll(DURABLE_QUIET_MS);
        }
      };
      const enqueueNative = (event: unknown, suppressMutation = false): void => {
        live.tail = live.tail.then(() => process(event, suppressMutation)).catch(failClosed);
      };
      // The native observer must exist before the durable cutoff/read, but no event may calculate its
      // Goal occurrence baseline until that prefix finishes. Buffer this short opening window explicitly.
      let opening = true;
      let openingOverflow = false;
      const openingEvents: unknown[] = [];
      try {
        const receive = (event: unknown): void => {
          if (live.closed) return;
          if (opening) {
            if (openingEvents.length >= MAX_OPENING_NATIVE_EVENTS) openingOverflow = true;
            else openingEvents.push(event);
            return;
          }
          enqueueNative(event);
        };
        const native = await app.observeConversation(run.ref.paneId, sessionId, receive,
          (nativeAnswers) => receive({ nativeAnswers }));
        live.closeNative = native.close;
        if (live.closed) {
          await native.close();
          throw new Error('Codex Conversation observation failed while opening');
        }
        if (openingOverflow) throw new Error('Codex Conversation opening event buffer overflowed');
        // Capture the append-only byte boundary only after the observer owns the native suffix. Anything
        // appended later belongs to that buffered suffix or the first post-open durable reconciliation.
        await refreshNativeHistorySource(run.ref.paneId, sessionId, true);
        const session = { agentId: 'codex', sessionId };
        const source = nativeHistorySources.get(sessionId);
        const cutoff = source ? undefined : await captureDurableCutoff(sessionId);
        let openingRead = cutoff ? await readDurablePrefix(
          session, cutoff, () => readCompactorItemKeys(run.ref.paneId, sessionId),
        ) : undefined;
        let baseline = openingRead?.snapshot ?? await readNativeHistorySnapshot(session, source!);
        const inspectOpening = (snapshot: CodexDurableSnapshot) => {
          const currentSource = snapshot.native?.source;
          return suppressedOpeningEventIndexes(
            openingEvents, sessionId, snapshot, cutoff ? trustedCheckpointLength(knownCheckpoint, cutoff, snapshot) : null,
            durablyOwnedGoalLifecycleIds, currentSource?.sourceViewId,
            (id) => {
              const current = app.currentQuestion?.(run.ref.paneId, sessionId, id, undefined, currentSource?.sourceViewId);
              return !!current && !currentSource?.answers.has(current.nativeId) && !currentSource?.answers.has(current.messageId);
            },
          );
        };
        let openingSuppression = inspectOpening(baseline);
        if (cutoff && baseline.tail && baseline.tail.start > 0 && baseline.items.length <= RECENT_HISTORY_ITEMS
          && openingSuppression.unconfirmedMessageSnapshot) {
          // A native repair without bounded durable proof may belong to the omitted prefix. Use
          // the complete prefix for this opening rather than starting a live item we cannot settle.
          openingRead = await readDurablePrefix(session, cutoff, undefined, baseline.tail.suppressedCompactorItems);
          baseline = openingRead.snapshot;
          openingSuppression = inspectOpening(baseline);
        }
        live.sourceViewId = baseline.sourceViewId;
        live.durableToken = baseline.sourceHistoryToken;
        let floor = 0;
        if (baseline.tail && baseline.tail.start > 0 && baseline.items[0]) {
          // A Goal's tool output can correct its durable ID in place. Prefer an ordinary stable
          // row as the comparison floor and use the same floor for every occurrence count.
          floor = Math.max(0, baseline.items.findIndex((item) => goalIdentity(item) === null));
          live.durableFloorId = baseline.items[floor]!.id;
        }
        live.durableItems = baseline.items.slice(floor);
        if (openingOverflow) throw new Error('Codex Conversation opening event buffer overflowed');
        for (const id of openingSuppression.durablyOwnedGoalIds) {
          rememberGoalLifecycle(durablyOwnedGoalLifecycleIds, sessionId, id);
        }
        if (openingRead) rememberCheckpoint(sessionId, openingRead.checkpoint);
        opening = false;
        openingEvents.forEach((event, index) => {
          const question = openingSuppression.frontierQuestions.get(index);
          if (question?.kind === 'message' && question.questions) {
            const { id, role, content, questions, groupingId } = question;
            const draft: ConversationItemDraft = { kind: 'message', role, content, questions,
              ...(groupingId ? { groupingId } : {}) };
            live.tail = live.tail.then(async () => {
              await emit({ type: 'item.opened', provisionalId: id, draft });
              await settleItem(question, true);
            }).catch(failClosed);
          } else enqueueNative(event, openingSuppression.suppressed.has(index));
        });
        openingEvents.length = 0;
        await live.tail;
        if (live.closed) throw new Error('Codex Conversation observation failed while opening');
        const release = (): void => {
          if (live.closed || !live.openingPagePending) return;
          live.openingPagePending = false;
          armDurablePoll(0);
        };
        openingSnapshots.set(sessionId, { owner: live, snapshot: baseline, release });
      } catch (error) {
        opening = false;
        openingEvents.length = 0;
        await closeLive();
        throw error;
      }
      return {
        checkpoint: { sourceViewId: live.sourceViewId!, sourceSequence: 0 },
        close: closeLive,
      };
    },
    async dispatchPrompt(
      run: AgentRunLease,
      request: ConversationPromptRequest,
      guard,
    ): Promise<ConversationDispatchReceipt> {
      if (!run.ref.sessionId) {
        return { outcome: 'rejected', nativeMutation: false, reason: 'invalid_request' };
      }
      const args = [run.ref.paneId, run.ref.sessionId, request.text, request.clientRequestId] as const;
      try {
        const binding = captureCodexRunBinding(app, run, guard?.providerGeneration);
        const validate = guard ? () => guard.validate() : undefined;
        const result = binding ? await app.dispatchPrompt(...args, validate, binding)
          : guard?.sourceBound ? await app.dispatchPrompt(...args, validate) : await app.dispatchPrompt(...args);
        return codexDispatchReceipt(result);
      } catch (error) {
        if (error instanceof CodexStaleBindingError) return staleDispatch();
        throw error;
      }
    },
    async dispatchQuestionAnswer(run, request, isCurrent, providerGeneration) {
      const threadId = run.ref.sessionId;
      if (!threadId || !isCurrent()) return staleDispatch();
      let binding: CodexRunBinding | undefined;
      try { binding = captureCodexRunBinding(app, run, providerGeneration); }
      catch (error) {
        if (error instanceof CodexStaleBindingError) return staleDispatch();
        throw error;
      }
      let question: CodexQuestion | undefined;
      const lookup = () => findQuestion(run, request.questionId);
      try { question = await lookup(); } catch {
        return { outcome: 'rejected', nativeMutation: false, reason: 'temporarily_unavailable' };
      }
      if (!question) return { outcome: 'rejected', nativeMutation: false, reason: 'conflict' };
      let refusal: 'temporarily_unavailable' | 'conflict' = 'temporarily_unavailable';
      const result = await app.dispatchSteer(
        run.ref.paneId, threadId, encodeCodexAnswer(question, request.text), request.clientRequestId, request.plan,
        {
          validate: async () => {
            try {
              question = await lookup();
              if (!question) refusal = 'conflict';
              return !!question;
            } catch { return false; }
          },
          isCurrent: () => {
            if (!isCurrent()) return false;
            if (app.currentQuestion && !app.currentQuestion(run.ref.paneId, threadId, request.questionId, question)) {
              refusal = 'conflict';
              return false;
            }
            return true;
          },
        },
        ...codexBindingArgs(binding),
      );
      const receipt = codexDispatchReceipt(result);
      // turn/start and turn/steer identify the turn, which can contain several question replies.
      // The client request and question identities correlate the answer to its own message.
      return receipt.outcome === 'busy' ? { outcome: 'rejected', nativeMutation: false, reason: refusal }
        : receipt.outcome === 'rejected' ? receipt : { outcome: 'accepted' };
    },
    async dispatchSteer(
      run: AgentRunLease,
      request: ConversationSteerRequest,
      providerGeneration?: string,
    ): Promise<ConversationDispatchReceipt> {
      if (!run.ref.sessionId) {
        return { outcome: 'rejected', nativeMutation: false, reason: 'invalid_request' };
      }
      try {
        const binding = captureCodexRunBinding(app, run, providerGeneration);
        const args = [run.ref.paneId, run.ref.sessionId, request.text, request.clientRequestId, request.plan] as const;
        const result = binding ? await app.dispatchSteer(...args, undefined, binding) : await app.dispatchSteer(...args);
        return codexDispatchReceipt(result);
      } catch (error) {
        if (error instanceof CodexStaleBindingError) return staleDispatch();
        throw error;
      }
    },
    async dispatchInterrupt(run: AgentRunLease): Promise<InterruptReceipt> {
      if (!run.ref.sessionId) return { status: 'rejected', reason: 'invalid_request' };
      try {
        const binding = captureCodexRunBinding(app, run);
        const result = await app.interrupt(run.ref.paneId, run.ref.sessionId, ...codexBindingArgs(binding));
        const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
        return record.interrupted === true
          ? { status: 'accepted' }
          : { status: 'rejected', reason: 'provider_rejected' };
      } catch (error) {
        if (error instanceof CodexStaleBindingError) return { status: 'rejected', reason: 'stale_run' };
        throw error;
      }
    },
  };
}
