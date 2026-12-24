import { answerTurnCrossesPage, conversationAnswerPrompts, conversationContentText } from '../conversationPresentation.js';
import { useStreamEpoch, BACKGROUND_REFRESH_MS, type ObservationMode } from './useStreamEpoch.js';
import { backoffDelay } from '../backoff.js';
import { createRequestId } from '../requestId.js';
import { questionSubmissionId } from '../agentConversationTypes.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ScheduleChanges,
  discoverAgentConversation,
  downloadAgentConversationResource,
  interruptAgentConversation,
  queryAgentConversationSubmission,
  readAgentConversationPage,
  revertAgentConversationMessage,
  sendAgentConversationMessage,
  streamAgentConversation,
} from '../agentConversationApi.js';
import {
  applyAgentConversationEvent,
  applyCanonicalConversationAnswers,
  discardAgentConversationDrafts,
  emptyAgentConversationProjection,
  prependAgentConversationItems,
  restoreConversationDurableRows,
  seedAgentConversationProjection,
} from '../agentConversationState.js';
import type { AgentConversationProjection } from '../agentConversationState.js';
import { ApiError, UnauthorizedError } from '../apiErrors.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { expireConversationDraftSend, getConversationDraftEntry, settleConversationDraftSend, withinConversationRetryWindow } from '../conversationDraftStore.js';
import type {
  ConversationQueueItem,
  ConversationSettledReceipt,
  ConversationSubmissionActionResult,
} from '../agentConversationControlsApi.js';
import {
  projectConversationSubmissions,
  projectConversationTimeline,
  queueSubmissionId,
  reconcileConversationSubmissionClaims,
} from '../conversationSubmissionProjection.js';
import type {
  ConversationCapabilities,
  ConversationDescriptor,
  ConversationEvent,
  ConversationItem,
  ConversationItemDraft,
  ConversationPage,
  ConversationRevertRequest,
  ConversationRevertResult,
  ConversationSendReceipt,
  ConversationSubmissionSnapshot,
} from '../agentConversationTypes.js';

export interface AgentConversationViewItem {
  key: string;
  item: ConversationItem | ConversationItemDraft;
  provisional: boolean;
  live?: boolean;
  outgoing?: {
    sourceLocked?:true;
    clientRequestId: string;
    text: string;
    status: 'sending' | 'accepted' | 'failed' | 'unknown';
    error?: string;
  };
}

export interface AgentConversationController {
  scheduleChanges?: ScheduleChanges;
  status: 'idle' | 'loading' | 'ready' | 'reconnecting' | 'error';
  error: string | null;
  descriptor: ConversationDescriptor | null;
  /** Identity-scoped continuity for the visible history, independent of current write access. */
  displayDescriptor?: ConversationDescriptor | null;
  canonicalReady?: boolean;
  revertMessageIds?: ReadonlySet<string>;
  revertHistory?: Omit<ConversationRevertRequest, 'messageId'>;
  revertMessage?(request: ConversationRevertRequest): Promise<ConversationRevertResult | null>;
  items: AgentConversationViewItem[];
  canonicalItems?: AgentConversationViewItem[];
  hasMore: boolean;
  atLatest?: boolean;
  setReadingAnchor?(key: string | null): void;
  loadingOlder: boolean;
  sending: boolean;
  interrupting: boolean;
  downloadResource(resource: { resourceId: string; name?: string; mediaType?: string }): Promise<void>;
  send(text: string, options?: SendOptions): Promise<void>;
  localSubmissions?: Array<{
    clientRequestId: string;
    text: string;
    owner: 'timeline' | 'queue';
    status: 'sending' | 'accepted' | 'failed' | 'unknown';
    delivery?: 'prompt' | 'steer' | 'follow_up';
    createdAt: number;
    revision?: number;
    actionId?: string;
    baseRevision?: number;
    anchor?: { viewId: string; afterItemId?: string };
    baselineKeys?: readonly string[];
    baselineTailKey?: string;
    occurrenceNotBefore?: number;
    claimedCanonicalKey?: string;
    settledObserved?: true;
    nativeId?: string;
    acceptedAt?: number;
    error?: string;
    retryExpired?: true;
  }>;
  submissionReceipts?: readonly ConversationSettledReceipt[];
  beginQueueSteer?(item: ConversationQueueItem): {
    submissionId: string;
    actionId: string;
    baseRevision: number;
    anchor: { viewId: string; afterItemId?: string };
  };
  observeQueueSnapshot?(items: readonly ConversationQueueItem[]): void;
  observeSubmissionSnapshot?(
    items: readonly ConversationSubmissionSnapshot[],
    options?: {
      authoritative?: boolean;
      queue?: readonly ConversationQueueItem[];
      settled?: readonly ConversationSettledReceipt[];
    },
  ): void;
  settleQueueSteer?(
    submissionId: string,
    result: ConversationSubmissionActionResult,
    error?: string,
  ): void;
  removeQueueSubmission?(submissionId: string): void;
  interrupt(): Promise<void>;
  loadOlder(): Promise<void>;
  resolveAnswerPrompt?(key: string, signal: AbortSignal): Promise<string | undefined>;
  loadLatest?(options?: { force?: boolean }): Promise<void>;
  retryOutgoing?(clientRequestId: string): Promise<boolean>;
}

interface SendOptions { queueHint?: boolean; questionId?: string; clientRequestId?: string; retry?: boolean }

export type RefreshAgentRun = (stale: AgentRunRef, isCurrent?: () => boolean) => Promise<AgentRunRef | null>;
export type AgentConversationIdentity = Pick<AgentRunRef, 'agentId' | 'paneId'> & { sessionId: string };
export const MAX_AGENT_CONVERSATION_ITEMS = 1_000;
const MAX_LOCAL_SUBMISSIONS = 1_000;
const ACCEPTED_OUTGOING_LIFETIME_MS = 120_000;

function trimLatestProjection(state: AgentConversationProjection): AgentConversationProjection {
  return state.slots.length > MAX_AGENT_CONVERSATION_ITEMS
    ? { ...state, slots: state.slots.slice(-MAX_AGENT_CONVERSATION_ITEMS) }
    : state;
}

function reconcileLatestPage(
  items: ConversationItem[],
  streamSequence: number,
  previous: AgentConversationProjection,
  options: {
    retainHistoricalPrefix?: boolean;
    pageStartUnchanged?: boolean;
    retainUnmatchedLive?: boolean;
    historyBarrier?: boolean;
  } = {},
): { projection: AgentConversationProjection; keepsHistoryStart: boolean } {
  const seeded = seedAgentConversationProjection(items, streamSequence, previous, {
    retainDurableUpdates: options.retainHistoricalPrefix ?? false,
  });
  const seededKeys = new Set(seeded.slots.map((slot) => slot.key));
  const lastSeededPreviousIndex = previous.slots.reduce((latest, slot, index) => (
    seededKeys.has(slot.key) ? index : latest
  ), -1);
  // After a gap or reconnect, only an exact durable match joins the two windows. A history barrier
  // in a continuous stream can already account for newer rows through live events.
  const firstItemId = items[0]?.id;
  const overlap = options.retainHistoricalPrefix
    ? previous.slots.findIndex((slot) => options.historyBarrier ? seededKeys.has(slot.key)
      : !slot.live && firstItemId !== undefined
        && (slot.durableItem?.id ?? durableItemId(slot.item)) === firstItemId)
    : -1;
  const prefixEnd = overlap < 0 && options.retainHistoricalPrefix && options.historyBarrier
    ? previous.slots.length : overlap;
  const retainedPrefix = prefixEnd > 0
    ? previous.slots.slice(0, prefixEnd).filter((slot) => !slot.live)
    : [];
  const unmatchedLive = options.retainUnmatchedLive ? previous.slots.flatMap((slot, index) => (
    slot.live
      && (slot.historyGrace !== true || !options.historyBarrier)
      && index > lastSeededPreviousIndex && !seededKeys.has(slot.key)
      ? [{
        ...slot,
        ...(options.historyBarrier ? { historyGrace: true as const } : {}),
      }]
      : []
  )) : [];
  const tail = [...seeded.slots, ...unmatchedLive];
  const keepsHistoryStart = options.pageStartUnchanged !== false
    && prefixEnd >= 0 && retainedPrefix.length + tail.length <= MAX_AGENT_CONVERSATION_ITEMS;
  return {
    projection: trimLatestProjection({
      ...seeded, slots: keepsHistoryStart ? [...retainedPrefix, ...tail] : tail,
    }),
    keepsHistoryStart,
  };
}

interface PageState {
  viewId: string;
  historyVersion: string;
  historyStartId: string | undefined;
  revertMessageIds: ReadonlySet<string> | undefined;
  previousCursor?: string;
  hasMore: boolean;
}

// A refresh replaces eligibility for every item in that page. Keep earlier
// confirmations only for rows still displayed in the same history view.
function confirmedPrompts(
  previous: PageState | null, page: ConversationPage, visible: AgentConversationProjection,
): ReadonlySet<string> | undefined {
  if (!page.revertMessageIds) return undefined; // Older servers omit this field.
  const ids = new Set(page.revertMessageIds);
  if (previous?.viewId !== page.viewId || !previous.revertMessageIds?.size) return ids;
  const refreshed = new Set(page.items.map(item => item.id));
  for (const slot of visible.slots) {
    const id = slot.durableItem?.id ?? durableItemId(slot.item);
    if (id && !refreshed.has(id) && previous.revertMessageIds.has(id)) ids.add(id);
  }
  return ids;
}

function projectionItems(projection: AgentConversationProjection): AgentConversationViewItem[] {
  return projection.slots.flatMap(({ key, item, provisional, live }) => item ? [{ key, item, provisional, live }] : []);
}

function historyStartId(projection: AgentConversationProjection): string | undefined {
  const first = projection.slots[0];
  return first && !first.live ? first.durableItem?.id ?? durableItemId(first.item) : undefined;
}

function hasPageStart(page: PageState | null, projection: AgentConversationProjection): boolean {
  return page?.historyStartId === undefined || page.historyStartId === historyStartId(projection);
}

function matchesLatestView(viewAtStart: string | null, latestView: string | null, responseView?: string): boolean {
  return viewAtStart === latestView || responseView === latestView;
}

async function readLatestConversationPage(run: AgentRunRef, viewId?: string, historyVersion?: string) {
  const result = await readAgentConversationPage(run, {
    limit: 50,
    ...(viewId ? { expectedViewId: viewId } : {}),
    ...(historyVersion ? { expectedHistoryVersion: historyVersion } : {}),
  });
  return result.status === 'stale' ? readAgentConversationPage(run, {
    limit: 50,
    expectedViewId: result.currentViewId,
    expectedHistoryVersion: result.currentHistoryVersion,
  }) : result;
}

interface SendAttempt {
  questionId?: string;
  agentId: string;
  sessionId: string;
  text: string;
  delivery: 'prompt' | 'steer' | 'follow_up';
  clientRequestId: string;
  createdAt: number;
  retryWindow?: string;
  retryExpired?: true;
}

interface OutgoingAttempt extends SendAttempt {
  sourceLocked?:true;
  autoDispatchBlockedReason?: ConversationQueueItem['autoDispatchBlockedReason'];
  owner: 'timeline' | 'queue';
  status: 'sending' | 'accepted' | 'failed' | 'unknown';
  error?: string;
  createdAt: number;
  baselineKeys: string[];
  baselineTailKey?: string;
  occurrenceNotBefore?: number;
  claimedCanonicalKey?: string;
  settledObserved?: true;
  nativeId?: string;
  acceptedAt?: number;
  snapshotObserved?: true;
  queueObserved?: true;
  revision?: number;
  actionId?: string;
  baseRevision?: number;
  anchor?: { viewId: string; afterItemId?: string };
}

export class ConversationSendError extends Error {
  constructor(
    message: string,
    readonly deliveryUnknown: boolean,
    readonly publicMessage?: 'sendFailed' | 'sendUnknown' | 'sendRetryExpired' | 'terminalDraftConflict' | 'queueFull',
  ) { super(message); }
}

export function isConversationDeliveryUnknown(error: unknown): boolean {
  return error instanceof ConversationSendError && error.deliveryUnknown;
}

function acceptedIntoQueue(receipt: ConversationSendReceipt): boolean {
  return receipt.status !== 'rejected' && (receipt.status === 'queued' || receipt.submission?.state === 'queued'
    || (receipt.submission?.state === 'dispatching' && receipt.submission.dispatchOrigin === 'queue'));
}

// Keep the text and action restrictions paired with the revision the user can act on.
function queueFields(item: ConversationQueueItem) {
  return {
    text: item.text,
    autoDispatchBlockedReason: item.autoDispatchBlockedReason,
    ...(item.sourceLocked ? { sourceLocked: true as const } : {}),
    ...(item.revision === undefined ? {} : { revision: item.revision }),
  };
}

// A queue hint is speculative. Only confirmed queuing invalidates a direct prompt's position.
function queuedAttempt(entry: OutgoingAttempt): OutgoingAttempt {
  if (entry.delivery !== 'prompt' || !entry.anchor) return entry;
  const { anchor: _anchor, ...queued } = entry;
  return queued;
}

// A controls read or a steer can win the race with the original send response.
function applyQueueReceipt(entry: OutgoingAttempt, submission?: ConversationSubmissionSnapshot): OutgoingAttempt {
  if (entry.acceptedAt !== undefined || (entry.owner === 'timeline' && entry.actionId)
    || (entry.revision !== undefined && (submission?.revision ?? 0) < entry.revision)) return entry;
  const { error: _error, ...queued } = queuedAttempt(entry);
  return {
    ...queued, owner: 'queue', status: submission?.state === 'dispatching' ? 'sending' : 'accepted',
    ...(submission && queueFields(submission)),
  };
}

function acceptedAfterDispatch(receipt: ConversationSendReceipt): boolean {
  return receipt.status === 'accepted' && receipt.submission?.state !== 'dispatching'
    && receipt.submission?.state !== 'steering';
}

function confirmedSendRejection(receipt: ConversationSendReceipt): boolean {
  return receipt.status === 'rejected' && receipt.nativeMutation === false && receipt.reason !== 'conflict';
}

function rejectedAfterLedgerLookup(receipt: ConversationSendReceipt): boolean {
  return confirmedSendRejection(receipt) && (receipt.reason === 'provider_rejected'
    || receipt.reason === 'queue_full' || receipt.reason === 'terminal_draft_conflict');
}

function durableItemId(item: ConversationItem | ConversationItemDraft | undefined): string | undefined {
  return item && 'id' in item && typeof item.id === 'string' ? item.id : undefined;
}

function forgetSendAttempt(attempts: Map<string, SendAttempt>, clientRequestId: string): void {
  for (const [key, attempt] of attempts) {
    if (attempt.clientRequestId === clientRequestId) attempts.delete(key);
  }
}

const FOREGROUND_RECONNECT_NOTICE_DELAY_MS = 5_000;

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Agent Conversation unavailable';
}

function sessionOperationKey(agentId: string, sessionId: string): string {
  return `${agentId}\0${sessionId}`;
}

function aborted(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
}

function staleRun(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.serverError === 'stale agent run';
}

function stalePage(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409
    && error.serverError === 'conversation page stale';
}

function retryableConnectionError(error: unknown): boolean {
  if (error instanceof ApiError && error.code === 'conversation_session_unavailable') return true;
  const detail = [
    error instanceof Error ? error.message : '',
    error instanceof ApiError ? error.serverError : '',
    error instanceof ApiError ? error.code : '',
  ].filter(Boolean).join(' ').toLowerCase();
  if (['unsupported', 'no readable conversation', 'invalid descriptor', 'invalid page',
    'invalid response', 'invalid item', 'invalid checkpoint', 'invalid event',
    'invalid envelope', 'unknown envelope', 'different run'].some((value) => detail.includes(value))) {
    return false;
  }
  if (detail.includes('conversation live stream unavailable')) return true;
  if (error instanceof TypeError) return true;
  if (error instanceof ApiError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return detail.includes('timeout')
    || detail.includes('live stream did not become ready')
    || detail.includes('live stream went silent')
    || detail.includes('live stream is unavailable')
    || detail.includes('live stream became unavailable')
    || detail.includes('live stream disconnected')
    || detail.includes('history kept changing');
}

function safeReplacement(stale: AgentRunRef, fresh: AgentRunRef | null): AgentRunRef | null {
  return fresh && fresh.runId !== stale.runId
    && fresh.agentId === stale.agentId && fresh.paneId === stale.paneId
    && fresh.sessionId === stale.sessionId ? fresh : null;
}

async function waitForRetry(signal: AbortSignal, delay = 1_000): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, delay);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export function useAgentConversation(
  run: AgentRunRef | null,
  onAuthFail?: () => void,
  refreshRun?: RefreshAgentRun,
  identity?: AgentConversationIdentity | null,
  pageActive = true,
  access?: { key: string; allowed: boolean; displayKey?: string },
  captureSendReadback?: (target: AgentRunRef) => (() => Promise<void>) | null,
  onModelChanged?: (target: AgentRunRef) => void,
  observation: ObservationMode = 'live',
): AgentConversationController {
  const modelChangedRef = useRef(onModelChanged);
  modelChangedRef.current = onModelChanged;
  // Display continuity never substitutes for the exact write/submission owner.
  const displayAccessKey = access?.displayKey ?? access?.key;
  const identityAgent = identity?.agentId ?? run?.agentId;
  const identityPane = identity?.paneId ?? run?.paneId;
  const identitySession = identity?.sessionId ?? run?.sessionId;
  const activeIdentity = useMemo(() => identityAgent && identityPane && identitySession
    ? { agentId: identityAgent, paneId: identityPane, sessionId: identitySession } : null,
  [identityAgent, identityPane, identitySession]);
  const displayOwner = useMemo(() => ({}), [
    pageActive, displayAccessKey, activeIdentity?.agentId, activeIdentity?.paneId, activeIdentity?.sessionId,
  ]);
  const accessOwner = useMemo(() => ({}), [access?.key,access?.allowed,
    run?.agentId,run?.paneId,run?.runId,run?.sessionId]);
  const accessRef = useRef({ access, run, displayOwner, owner: accessOwner });
  accessRef.current = { access, run, displayOwner, owner: accessOwner };
  const assertAccess = useCallback((): void => {
    const live = accessRef.current;
    if (!access && !live.access) return;
    if (live.owner !== accessOwner || live.access?.key !== access?.key || !live.access?.allowed || !run || !live.run
      || live.run.agentId !== run.agentId || live.run.runId !== run.runId
      || live.run.paneId !== run.paneId || live.run.sessionId !== run.sessionId) {
      throw new Error('Agent is reconnecting; try again shortly');
    }
  }, [access?.key, access?.allowed, run,accessOwner]);
  const connectionAccessKeyRef = useRef<string | undefined>(undefined);
  const activeOperationKey = activeIdentity
    ? sessionOperationKey(activeIdentity.agentId, activeIdentity.sessionId) : null;
  const activeIdentityKey = activeIdentity
    ? `${activeIdentity.agentId}\0${activeIdentity.paneId}\0${activeIdentity.sessionId}` : null;
  const [scheduleChanges, setScheduleChanges] = useState<ScheduleChanges>();
  const [projection, setProjection] = useState(emptyAgentConversationProjection);
  const [descriptor, setDescriptor] = useState<ConversationDescriptor | null>(null);
  const [page, setPage] = useState<PageState | null>(null);
  const [canonicalReady, setCanonicalReady] = useState(false);
  const [atLatest, setAtLatest] = useState(true);
  const [status, setStatus] = useState<AgentConversationController['status']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const [outgoing, setOutgoing] = useState<OutgoingAttempt[]>([]);
  const [submissionReceipts, setSubmissionReceipts] = useState<ConversationSettledReceipt[]>([]);
  const submissionPage = displayOwner;
  const submissionPageRef = useRef<object | null>(submissionPage);
  const [outgoingPage, setOutgoingPage] = useState(submissionPage);
  submissionPageRef.current = submissionPage;
  const { epoch: foregroundEpoch, noteActivity } = useStreamEpoch(!!run?.sessionId);
  const projectionRef = useRef(emptyAgentConversationProjection());
  const pageRef = useRef<PageState | null>(null);
  const projectionViewIdRef = useRef<string | null>(null);
  const sendAttemptsRef = useRef(new Map<string, SendAttempt>());
  const canonicalReadyRef = useRef(false);
  const authRef = useRef(onAuthFail);
  const refreshRunRef = useRef(refreshRun);
  const generationRef = useRef(0);
  const pendingDeltasRef = useRef<{
    events: Extract<ConversationEvent, { type: 'item.delta' }>[];
    frame: number | null;
  }>({ events: [], frame: null });
  const latestProjectionRef = useRef(emptyAgentConversationProjection());
  const atLatestRef = useRef(true);
  const readingAnchor = useRef<string | null>(null);
  const setReadingAnchor = useCallback((key: string | null) => { readingAnchor.current = key; }, []);
  const loadOlderInFlightRef = useRef<object | null>(null);
  // Keep the rendered timeline separate from the replacement observation.
  // Never feed old provisional text into the new stream's delta reducer.
  const replayRef = useRef<{
    pendingIds: string[];
    fallback?: AgentConversationProjection;
  } | null>(null);
  const publishVisible = useCallback((next: AgentConversationProjection): void => {
    projectionRef.current = next;
    setProjection(next);
  }, []);
  // Use the same detached history window as backward paging, but only when a
  // background update would evict the durable row the user is actually reading.
  const protectReader = useCallback((next: AgentConversationProjection): void => {
    const key = readingAnchor.current;
    if (!atLatestRef.current || !key || next.slots.some(slot => slot.key === key)
      || !projectionRef.current.slots.some(slot => slot.key === key && !slot.live)) return;
    atLatestRef.current = false;
    setAtLatest(false);
    publishVisible(discardAgentConversationDrafts(projectionRef.current));
  }, [publishVisible]);
  const publishLatest = useCallback((next: AgentConversationProjection, awaitingPage = false): void => {
    latestProjectionRef.current = next;
    if (atLatestRef.current && !awaitingPage && !replayRef.current) publishVisible(next);
  }, [publishVisible]);
  const takePendingDeltas = useCallback(() => {
    const pending = pendingDeltasRef.current;
    if (pending.frame !== null) cancelAnimationFrame(pending.frame);
    pending.frame = null;
    return pending.events.splice(0);
  }, []);
  const applyLiveEvents = useCallback((event?: ConversationEvent): void => {
    const previous = latestProjectionRef.current;
    let next = previous;
    for (const delta of takePendingDeltas()) next = applyAgentConversationEvent(next, delta);
    if (event) next = applyAgentConversationEvent(next, event);
    if (next === previous) return;
    const trimmed = trimLatestProjection(next);
    if (trimmed !== next) protectReader(trimmed);
    publishLatest(trimmed);
  }, [protectReader, publishLatest, takePendingDeltas]);
  const applyLatestPage = useCallback((value: ConversationPage, options: {
    streamSequence?: number;
    historyBarrier?: boolean;
    follow?: boolean;
    expiredCursor?: boolean;
  } = {}): void => {
    const previousPage = pageRef.current;
    const previousViewId = projectionViewIdRef.current;
    const sameView = previousViewId === value.viewId;
    if (!sameView) takePendingDeltas();
    else if (options.follow) {
      // An explicit read can finish before the scheduled render frame.
      try { applyLiveEvents(); } catch {
        publishLatest(discardAgentConversationDrafts(latestProjectionRef.current), true);
      }
    }
    const previous = latestProjectionRef.current;
    const { projection: next, keepsHistoryStart } = reconcileLatestPage(
      value.items,
      options.streamSequence ?? previous.lastSequence,
      previous,
      {
        retainHistoricalPrefix: sameView && !options.follow && !options.expiredCursor,
        pageStartUnchanged: !atLatestRef.current || hasPageStart(previousPage, previous),
        historyBarrier: options.historyBarrier ?? false,
        retainUnmatchedLive: sameView,
      },
    );
    if (previousViewId !== null && !sameView) {
      setOutgoing((items) => items.filter((item) => !item.questionId));
      setSubmissionReceipts((receipts) => receipts.filter((receipt) => !receipt.id.startsWith('question-answer:')));
      for (const [key, attempt] of sendAttemptsRef.current) {
        if (attempt.questionId) sendAttemptsRef.current.delete(key);
      }
    }
    projectionViewIdRef.current = value.viewId;
    if (options.follow || !sameView) {
      readingAnchor.current = null;
      atLatestRef.current = true;
      setAtLatest(true);
      replayRef.current = null;
    } else if (value.hasMore && !keepsHistoryStart) {
      protectReader(next);
    }

    // A page confirming the outstanding replies can stand on its own even if
    // the replacement stream never connects.
    const reconciled = applyCanonicalConversationAnswers(next, value.items);
    const recovery = replayRef.current;
    if (recovery?.pendingIds.length && atLatestRef.current) {
      const confirmed = new Set(value.items.map(item => item.id));
      if (recovery.pendingIds.every(id => confirmed.has(id))) {
        // The complete reply is usable now. Keep partial replay events hidden.
        replayRef.current = { pendingIds: [] };
        publishVisible(discardAgentConversationDrafts(reconciled));
      } else {
        // Some providers assign a new ID on settlement. Keep the authoritative
        // page as a fallback without guessing which draft the answer replaces.
        const known = new Set(previous.slots.map(slot => durableItemId(slot.item)));
        if (value.items.some(item => item.kind === 'message' && item.role === 'assistant' && !known.has(item.id))) {
          recovery.fallback = discardAgentConversationDrafts(reconciled);
        }
      }
    }
    publishLatest(reconciled);
    if (!atLatestRef.current) {
      if (previousPage?.viewId === value.viewId) {
        const visible = applyCanonicalConversationAnswers(projectionRef.current, value.items);
        if (visible !== projectionRef.current) publishVisible(visible);
        if (options.expiredCursor) pageRef.current = { ...previousPage, hasMore: false };
        setPage(pageRef.current);
      }
      return;
    }
    const retainCursor = !options.expiredCursor && keepsHistoryStart && previousPage?.viewId === value.viewId
      && previousPage.historyStartId === historyStartId(next);
    const revertMessageIds = confirmedPrompts(previousPage, value, next);
    const nextPage: PageState = retainCursor ? {
      ...previousPage, historyVersion: value.historyVersion, revertMessageIds,
    } : {
      viewId: value.viewId, historyVersion: value.historyVersion,
      historyStartId: historyStartId(next), hasMore: value.hasMore, revertMessageIds,
      ...(value.previousCursor === undefined ? {} : { previousCursor: value.previousCursor }),
    };
    if (!retainCursor) {
      loadOlderInFlightRef.current = null;
      setLoadingOlder(false);
    }
    pageRef.current = nextPage;
    setPage(nextPage);
    canonicalReadyRef.current = true;
    setCanonicalReady(true);
  }, [applyLiveEvents, protectReader, publishLatest, publishVisible, takePendingDeltas]);
  const loadLatestInFlightRef = useRef<{
    promise: Promise<void>;
    follow: boolean;
    forcedFollowUp?: Promise<void>;
  } | null>(null);
  const previousObservation = useRef(observation);
  const connectionRunKeyRef = useRef<string | null>(null);
  const connectionIdentityKeyRef = useRef<string | null>(null);
  const foregroundEpochRef = useRef(0);
  const statusRef = useRef(status);
  const submissionAbsenceRef = useRef(new Map<string, { revision: number; terminal: boolean }>());
  const sendBusyRef = useRef(new Set<string>());
  const interruptBusyRef = useRef(new Set<string>());
  const activeOperationKeyRef = useRef(activeOperationKey);
  activeOperationKeyRef.current = activeOperationKey;
  statusRef.current = status;
  authRef.current = onAuthFail;
  refreshRunRef.current = refreshRun;

  useEffect(() => {
    submissionPageRef.current = submissionPage;
    setOutgoing([]);
    setSubmissionReceipts([]);
    setOutgoingPage(submissionPage);
    sendAttemptsRef.current.clear();
    submissionAbsenceRef.current.clear();
    sendBusyRef.current.clear();
    setSending(false);
    return () => {
      if (submissionPageRef.current === submissionPage) submissionPageRef.current = null;
    };
  }, [submissionPage]);

  const rememberSubmissionReceipts = useCallback((
    receipts: readonly ConversationSettledReceipt[], authoritative = false,
  ): void => {
    if (!pageActive || submissionPageRef.current !== submissionPage || !receipts.length) return;
    setSubmissionReceipts((current) => {
      const next = new Map(current.map((receipt) => [receipt.id, receipt]));
      let changed = false;
      for (const receipt of receipts) {
        const previous = next.get(receipt.id);
        if (!previous || (receipt.nativeId && previous.nativeId !== receipt.nativeId
          && (authoritative || !previous.nativeId))) {
          next.set(receipt.id, receipt);
          changed = true;
        }
      }
      return changed ? [...next.values()].slice(-MAX_LOCAL_SUBMISSIONS) : current;
    });
  }, [pageActive, submissionPage]);

  useEffect(() => {
    const deadlines = outgoing.flatMap((entry) => entry.owner === 'timeline'
      && entry.status === 'accepted' && entry.acceptedAt !== undefined
      ? [entry.acceptedAt + ACCEPTED_OUTGOING_LIFETIME_MS] : []);
    if (!deadlines.length) return;
    const timer = setTimeout(() => {
      if (submissionPageRef.current !== submissionPage) return;
      setOutgoing((items) => items.filter((entry) => {
        if (entry.owner !== 'timeline' || entry.status !== 'accepted' || entry.acceptedAt === undefined
          || entry.acceptedAt + ACCEPTED_OUTGOING_LIFETIME_MS > Date.now()) return true;
        submissionAbsenceRef.current.set(`${entry.agentId}\0${entry.sessionId}\0${entry.clientRequestId}`,
          { revision: entry.revision ?? 0, terminal: true });
        forgetSendAttempt(sendAttemptsRef.current, entry.clientRequestId);
        return false;
      }));
    }, Math.max(0, Math.min(...deadlines) - Date.now()));
    return () => clearTimeout(timer);
  }, [outgoing, submissionPage]);

  const recoverRun = useCallback(async (stale: AgentRunRef, isCurrent?: () => boolean): Promise<AgentRunRef | null> => {
    try {
      if (isCurrent?.() === false) return null;
      const refresh = refreshRunRef.current;
      const fresh = isCurrent ? await refresh?.(stale, isCurrent) : await refresh?.(stale);
      return isCurrent?.() === false ? null : safeReplacement(stale, fresh ?? null);
    } catch (cause) {
      if (cause instanceof UnauthorizedError && isCurrent?.() !== false) authRef.current?.();
      return null;
    }
  }, []);

  useEffect(() => {
    if (document.hidden || observation === 'paused') {
      previousObservation.current = 'paused';
      return;
    }
    const generation = ++generationRef.current;
    loadOlderInFlightRef.current = null;
    loadLatestInFlightRef.current = null;
    const controller = new AbortController();
    const runKey = run?.sessionId
      ? `${run.agentId}\0${run.paneId}\0${run.runId}\0${run.sessionId}` : null;
    const identityKey = activeIdentityKey;
    const sameIdentity = identityKey !== null && connectionIdentityKeyRef.current === identityKey
      && connectionAccessKeyRef.current === displayAccessKey;
    connectionAccessKeyRef.current = displayAccessKey;
    const foregroundReconnect = runKey !== null && connectionRunKeyRef.current === runKey
      && (foregroundEpochRef.current !== foregroundEpoch || previousObservation.current !== observation);
    previousObservation.current = observation;
    const runTransition = connectionRunKeyRef.current !== runKey;
    const preserveProjection = sameIdentity && (foregroundReconnect || runTransition);
    connectionRunKeyRef.current = runKey;
    connectionIdentityKeyRef.current = identityKey;
    foregroundEpochRef.current = foregroundEpoch;
    const current = (): boolean => generationRef.current === generation && !controller.signal.aborted;
    const silentForegroundReconnect = foregroundReconnect && statusRef.current === 'ready';
    let reconnectNoticeTimer: ReturnType<typeof setTimeout> | null = null;
    const clearReconnectNoticeTimer = (): void => {
      if (reconnectNoticeTimer === null) return;
      clearTimeout(reconnectNoticeTimer);
      reconnectNoticeTimer = null;
    };
    if (!preserveProjection) {
      readingAnchor.current = null;
      replayRef.current = null;
      projectionViewIdRef.current = null;
      atLatestRef.current = true;
      publishLatest(emptyAgentConversationProjection());
      setAtLatest(true);
      setDescriptor(null);
      pageRef.current = null;
      setPage(null);
      canonicalReadyRef.current = false;
      setCanonicalReady(false);
      setSending(activeOperationKey !== null && sendBusyRef.current.has(activeOperationKey));
      setInterrupting(activeOperationKey !== null && interruptBusyRef.current.has(activeOperationKey));
    } else {
      // Hide pagination during reconnect; the next snapshot can confirm the retained boundary.
      setPage(null);
    }
    setError(null);
    setLoadingOlder(false);
    if (!run?.sessionId) {
      setStatus(activeIdentity ? 'reconnecting' : 'idle');
      return () => controller.abort();
    }
    if (silentForegroundReconnect) {
      // Returning from the app switcher proactively replaces the stream because iOS may have frozen its
      // response body. That is routine maintenance, not a connection failure: keep the usable conversation
      // quiet unless the replacement actually takes long enough to matter.
      setStatus('ready');
      reconnectNoticeTimer = setTimeout(() => {
        reconnectNoticeTimer = null;
        if (current()) setStatus('reconnecting');
      }, FOREGROUND_RECONNECT_NOTICE_DELAY_MS);
    } else {
      setStatus(preserveProjection ? 'reconnecting' : 'loading');
    }

    const readLatest = async (
      viewId?: string,
      historyVersion?: string,
      streamSequence = 0,
      options: { historyBarrier?: boolean; recovery?: AgentConversationProjection } = {},
    ): Promise<void> => {
      const viewAtStart = projectionViewIdRef.current;
      const ownsRead = (responseView?: string): boolean => current()
        && matchesLatestView(viewAtStart, projectionViewIdRef.current, responseView)
        && (!options.recovery || latestProjectionRef.current === options.recovery);
      try {
        const result = await readLatestConversationPage(run, viewId, historyVersion);
        if (!ownsRead(result.status === 'ok' ? result.page.viewId : undefined)) return;
        if (result.status !== 'ok') throw new Error('Agent Conversation history kept changing');
        applyLatestPage(result.page, viewAtStart === projectionViewIdRef.current
          ? { streamSequence, historyBarrier: options.historyBarrier ?? false }
          : undefined);
      } catch (cause) {
        if (ownsRead()) throw cause;
      }
    };
    const recoverLatest = async (sequence: number): Promise<void> => {
      const recovery = discardAgentConversationDrafts(latestProjectionRef.current, sequence);
      publishLatest(recovery);
      await readLatest(undefined, undefined, sequence, { recovery });
    };
    const queueDelta = (event: Extract<ConversationEvent, { type: 'item.delta' }>): void => {
      const pending = pendingDeltasRef.current;
      const previous = pending.events.at(-1);
      if (previous
        && previous.provisionalId === event.provisionalId
        && previous.delta.op === 'text.append' && event.delta.op === 'text.append'
        && previous.delta.target === event.delta.target
        && previous.delta.blockIndex === event.delta.blockIndex) {
        pending.events[pending.events.length - 1] = {
          ...event,
          delta: { ...event.delta, text: previous.delta.text + event.delta.text },
        };
      } else {
        pending.events.push(event);
      }
      if (pending.frame !== null) return;
      pending.frame = requestAnimationFrame(() => {
        pending.frame = null;
        if (!current()) return;
        const sequence = pending.events.at(-1)?.sequence ?? event.sequence;
        try {
          applyLiveEvents();
        } catch {
          void recoverLatest(sequence).catch((cause) => {
            if (!current() || aborted(cause, controller.signal)) return;
            setStatus('reconnecting');
            setError(message(cause));
          });
        }
      });
    };

    const beginReplay = (hasPrefix: boolean) => {
      if (!atLatestRef.current || replayRef.current) return;
      const pendingIds = projectionRef.current.slots.flatMap(slot =>
        slot.provisional && slot.provisionalId ? [slot.provisionalId] : []);
      if (hasPrefix || pendingIds.length) replayRef.current = { pendingIds };
    };
    const finishReplay = () => {
      if (replayRef.current === null) return;
      replayRef.current = null;
      if (atLatestRef.current) publishVisible(latestProjectionRef.current);
    };
    let failures = 0;
    const retry = () => waitForRetry(controller.signal, ++failures === 1 ? 1000 : backoffDelay(failures));
    const connect = async (): Promise<void> => {
      while (current()) {
        const startedAt = Date.now();
        try {
          const discovered = await discoverAgentConversation(run);
          if (!discovered) throw new Error('This Agent has no readable conversation');
          if (!current()) return;
          setDescriptor(discovered);
          if (observation === 'snapshot' || discovered.capabilities.live === 'poll') {
            replayRef.current = null;
            await readLatest(discovered.viewId, discovered.historyVersion);
            if (!current()) return;
            clearReconnectNoticeTimer();
            setStatus('ready');
            setError(null);
            failures = 0;
            noteActivity();
            await waitForRetry(controller.signal, observation === 'snapshot' ? BACKGROUND_REFRESH_MS : 1_500);
            continue;
          }
          let sawTerminalGap = false;
          let replayThrough: number | undefined;
          let observationViewId = discovered.viewId;
          await streamAgentConversation(run, {
            signal: controller.signal,
            expectedViewId: discovered.viewId,
            onActivity: noteActivity,
            ...(canSendConversation(discovered.capabilities) ? {
              onScheduleChanges: (changes: ScheduleChanges) => { if (current()) setScheduleChanges(changes); },
            } : {}),
            ...(modelChangedRef.current ? {
              onModelChanged: () => { if (current()) modelChangedRef.current?.(run); },
            } : {}),
            onReady: async (checkpoint) => {
              if (!current()) return;
              noteActivity();
              observationViewId = checkpoint.viewId;
              takePendingDeltas();
              replayThrough = checkpoint.replayThroughSequence;
              if (replayThrough !== undefined && checkpoint.viewId === projectionViewIdRef.current) beginReplay(true);
              publishLatest(discardAgentConversationDrafts(latestProjectionRef.current), true);
              await readLatest(
                checkpoint.viewId,
                checkpoint.historyVersion,
                checkpoint.streamSequence,
              );
              if (current()) {
                if (replayThrough === undefined) finishReplay();
                clearReconnectNoticeTimer();
                setStatus('ready');
                setError(null);
              }
            },
            onEvent: async (event) => {
              if (!current()) return;
              if (event.type === 'stream.gap') sawTerminalGap = true;
              if (observationViewId !== projectionViewIdRef.current) return;
              try {
                if (event.type === 'item.delta' && atLatestRef.current && event.sequence !== replayThrough) {
                  queueDelta(event);
                  return;
                }
                if (event.type === 'stream.gap') {
                  takePendingDeltas();
                  beginReplay(false);
                }
                applyLiveEvents(event);
                if (event.type === 'history.changed') {
                  await readLatest(event.viewId, event.historyVersion, event.sequence, { historyBarrier: true });
                } else if (event.type === 'stream.gap') {
                  await readLatest(undefined, undefined, event.sequence);
                  return;
                }
                if (current() && event.sequence === replayThrough) finishReplay();
              } catch {
                if (current() && observationViewId === projectionViewIdRef.current) {
                  await recoverLatest(event.sequence);
                  if (current()) finishReplay();
                }
              }
            },
          });
          if (!current()) return;
          // A stream gap is terminal and already reconciled above, so resubscribe immediately. Durable
          // history barriers no longer close the observation; a later disconnect is therefore a real
          // transport failure and must take the normal retry backoff instead of spinning here.
          if (sawTerminalGap) { setScheduleChanges(undefined); continue; }
          throw new Error('Agent Conversation live stream disconnected');
        } catch (cause) {
          if (current()) setScheduleChanges(undefined);
          if (aborted(cause, controller.signal)) return;
          if (current() && replayRef.current?.fallback) {
            takePendingDeltas();
            const { fallback } = replayRef.current;
            replayRef.current = null;
            publishLatest(fallback);
          } else if (current() && !replayRef.current && atLatestRef.current) {
            // Flush the frame before restoring in-place edits so independent
            // drafts keep their final appends even if the transport closes first.
            try { applyLiveEvents(); } catch { /* Keep the last valid frame until reconnect. */ }
            const restored = restoreConversationDurableRows(projectionRef.current);
            if (restored !== projectionRef.current) publishLatest(restored);
          }
          if (Date.now() - startedAt >= 20_000) failures = 0;
          clearReconnectNoticeTimer();
          if (cause instanceof UnauthorizedError) {
            authRef.current?.();
            return;
          }
          if (staleRun(cause)) {
            // A Server restart creates a fresh run lease for the same still-live Agent process. Refresh
            // immediately instead of retrying this obsolete run until App's five-second catalog poll lands.
            // The session equality guard in recoverRun prevents reconnecting this view to a replacement chat.
            await recoverRun(run, current);
            if (!current()) return;
            setStatus('reconnecting');
            setError(null);
            await retry();
            continue;
          }
          if (!current()) return;
          if (!retryableConnectionError(cause)) {
            // Protocol, unsupported and missing-conversation failures cannot heal through polling. Keep
            // provider details out of the UI and stop this connection epoch instead of spinning forever.
            setStatus('error');
            setError(null);
            return;
          }
          // Before the first canonical page keep the one loading surface; afterwards retain the timeline
          // and use the compact reconnect treatment. Transport details stay internal while retrying.
          setStatus(canonicalReadyRef.current ? 'reconnecting' : 'loading');
          setError(null);
          await retry();
        }
      }
    };
    void connect();
    return () => {
      controller.abort();
      setScheduleChanges(undefined);
      clearReconnectNoticeTimer();
      takePendingDeltas();
    };
  }, [activeIdentityKey, applyLatestPage, applyLiveEvents, displayAccessKey, publishLatest, publishVisible, takePendingDeltas,
    observation, foregroundEpoch, recoverRun, run?.agentId, run?.paneId, run?.runId, run?.sessionId]);

  // React renders the new pane before the passive connection effect clears the previous pane's state.
  // Scope every render-time value to the identity that produced it so the new surface can never receive
  // one frame of the old conversation or its capabilities.
  const stateMatchesIdentity = connectionIdentityKeyRef.current === activeIdentityKey
    && connectionAccessKeyRef.current === displayAccessKey;
  const activeDescriptor = stateMatchesIdentity && access?.allowed !== false ? descriptor : null;

  const submitPrompt = useCallback(async (
    target: AgentRunRef, request: Parameters<typeof sendAgentConversationMessage>[1],
    retryWindow?: string,
    ownsRequest?: () => boolean,
  ) => {
    assertAccess();
    const ownsSubmissionPage = () => submissionPageRef.current === submissionPage && ownsRequest?.() !== false;
    const firstOrdinarySend = request.questionId === undefined && request.retry === undefined;
    // The initiating attachment owns the readback, including across leave and return.
    const readback = captureSendReadback?.(target);
    let replacement: AgentRunRef | null = null;
    let mayReadback = true;
    try {
      let receipt;
      try {
        receipt = await sendAgentConversationMessage(target, request);
      } catch (cause) {
        if (!staleRun(cause)) throw cause;
        mayReadback = false;
        if (!ownsSubmissionPage()) return undefined;
        const fresh = await recoverRun(target, ownsSubmissionPage);
        if (!ownsSubmissionPage()) return undefined;
        if (!fresh || (!firstOrdinarySend && !retryWindow)) throw cause;
        const live = accessRef.current;
        if (live.owner === accessOwner) assertAccess();
        else if (!live.access?.allowed || live.run?.agentId !== fresh.agentId || live.run.paneId !== fresh.paneId
          || live.run.runId !== fresh.runId || live.run.sessionId !== fresh.sessionId) throw cause;
        replacement = fresh;
        mayReadback = true;
        receipt = await sendAgentConversationMessage(fresh, firstOrdinarySend ? request
          : { ...request, retry: { ...(retryWindow ? { window: retryWindow } : {}) } });
      }
      if (receipt.status === 'rejected' && receipt.nativeMutation === false) mayReadback = false;
      return receipt;
    } catch (cause) {
      if (cause instanceof UnauthorizedError || staleRun(cause)) mayReadback = false;
      if (staleRun(cause) && firstOrdinarySend) {
        throw new ConversationSendError('Agent is reconnecting; try again shortly', false, 'sendFailed');
      }
      throw cause;
    } finally {
      const live = accessRef.current;
      if (mayReadback) {
        if (replacement) {
          // Project access may briefly be unavailable while binding the verified replacement.
          if (submissionPageRef.current !== null && live.displayOwner === displayOwner && live.access?.allowed !== false) {
            void captureSendReadback?.(replacement)?.();
          }
        } else if (ownsSubmissionPage() && live.owner === accessOwner) {
          void readback?.();
        }
      }
    }
  }, [accessOwner, assertAccess, captureSendReadback, displayOwner, recoverRun, submissionPage]);

  const send = useCallback(async (
    text: string,
    options: SendOptions = {},
  ): Promise<void> => {
    assertAccess();
    const value = text.trim();
    if (!value) return;
    if (!pageActive || submissionPageRef.current !== submissionPage) throw new Error('Agent is reconnecting; try again shortly');
    if (!run?.sessionId || !activeDescriptor) throw new Error('Agent is reconnecting; try again shortly');
    const operationKey = sessionOperationKey(run.agentId, run.sessionId);
    if (sendBusyRef.current.has(operationKey)) throw new Error('A message is already being sent');
    if (!canSendConversation(activeDescriptor.capabilities)) {
      throw new Error('This Agent does not accept messages here');
    }
    const questionView = projectionViewIdRef.current;
    if (options.questionId && pageRef.current && pageRef.current.viewId !== questionView) {
      throw new Error('Conversation history changed; reload the latest messages');
    }
    const ownsSend = (): boolean => submissionPageRef.current === submissionPage
      && (!options.questionId || projectionViewIdRef.current === questionView);
    const answerStillDisplayed = (): boolean => !!options.questionId
      && accessRef.current.displayOwner === displayOwner && projectionViewIdRef.current === questionView;
    const attemptKey = options.questionId ? `${operationKey}\0${options.questionId}` : operationKey;
    const draft = getConversationDraftEntry(run.agentId, run.sessionId);
    const pending = options.clientRequestId === undefined ? undefined : draft.pending;
    const retained = sendAttemptsRef.current.get(attemptKey);
    const previous = retained && pending && pending.id !== retained.clientRequestId
      && (retained.retryExpired || !withinConversationRetryWindow(retained.createdAt)) ? undefined : retained;
    if ((previous && (previous.text !== value || (options.clientRequestId && previous.clientRequestId !== options.clientRequestId)))
      || (options.clientRequestId && (pending?.id !== options.clientRequestId
        || (pending.shortcut ?? draft.text).trim() !== value))) {
      throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
    }
    const retry = !!previous || options.retry === true;
    const retryWindow = previous ? previous.retryWindow : pending ? pending.retryWindow : activeDescriptor.retryWindow;
    const attempt: SendAttempt = previous ?? {
        agentId: run.agentId,
        sessionId: run.sessionId,
        text: value,
        delivery: 'prompt' as const,
        clientRequestId: options.questionId ? questionSubmissionId(options.questionId) : pending?.id ?? createRequestId('agent-send'),
        createdAt: pending?.startedAt ?? Date.now(),
        ...(retryWindow ? { retryWindow } : {}),
        ...(options.questionId ? { questionId: options.questionId } : {}),
    };
    sendAttemptsRef.current.set(attemptKey, attempt);
    const baselineSlots = projectionRef.current.slots;
    const baselineTailKey = baselineSlots.at(-1)?.key;
    // An empty loaded conversation has a known start, even if the reply arrives first.
    const atStart = canonicalReadyRef.current && baselineSlots.length === 0 && !attempt.questionId;
    setOutgoing((items) => {
      const next = [
        ...items.filter((item) => item.clientRequestId !== attempt.clientRequestId),
        {
          ...attempt, status: 'sending' as const,
          ...(attempt.questionId ? { sourceLocked: true as const } : {}),
          owner: !attempt.questionId && options.queueHint ? 'queue' as const : 'timeline' as const,
          ...(atStart ? { anchor: { viewId: activeDescriptor.viewId } } : {}),
          baselineKeys: baselineSlots.map((slot) => slot.key),
          ...(baselineTailKey ? { baselineTailKey } : {}),
        },
      ];
      return next.length > MAX_LOCAL_SUBMISSIONS ? next.slice(-MAX_LOCAL_SUBMISSIONS) : next;
    });
    sendBusyRef.current.add(operationKey);
    if (activeOperationKeyRef.current === operationKey) setSending(true);
    try {
      const request = {
        clientRequestId: attempt.clientRequestId,
        text: attempt.text,
        delivery: attempt.delivery,
        ...(attempt.questionId ? { questionId: attempt.questionId } : {}),
      };
      let receipt: ConversationSendReceipt | undefined;
      if (retry) {
        const current = await queryAgentConversationSubmission(run, { submissionId: attempt.clientRequestId });
        if (!ownsSend()) throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
        if (current && (acceptedAfterDispatch(current) || acceptedIntoQueue(current) || rejectedAfterLedgerLookup(current))) {
          receipt = current;
        } else if (attempt.retryExpired || current?.reason === 'retry_window_expired' || !withinConversationRetryWindow(attempt.createdAt)) {
          throw new ConversationSendError('Message delivery is unknown', true, 'sendRetryExpired');
        } else if (!retryWindow) {
          throw new ConversationSendError('Message delivery is unknown', true, 'sendRetryExpired');
        }
        assertAccess();
      }
      receipt ??= await submitPrompt(run, { ...request, ...(retry && retryWindow ? { retry: { window: retryWindow } } : {}) },
        retryWindow, ownsSend);
      if (!ownsSend() && options.questionId) {
        if (answerStillDisplayed()) throw new ConversationSendError('Answer delivery is unknown', true, 'sendUnknown');
        return;
      }
      if (!receipt) throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
      if (receipt.submission && receipt.submission.id !== attempt.clientRequestId) {
        throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
      }
      if (receipt.reason === 'retry_window_expired') {
        throw new ConversationSendError('Message delivery is unknown', true, 'sendRetryExpired');
      }
      if (receipt.status === 'rejected') {
        if (confirmedSendRejection(receipt) && (!retry || rejectedAfterLedgerLookup(receipt))) {
          throw new ConversationSendError('Agent rejected the message', false,
            receipt.reason === 'queue_full' ? 'queueFull' : receipt.reason === 'terminal_draft_conflict' ? 'terminalDraftConflict' : 'sendFailed');
        }
        throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
      }
      const queueOwner = acceptedIntoQueue(receipt);
      if (!queueOwner && !acceptedAfterDispatch(receipt)) {
        if (receipt.submission?.id === attempt.clientRequestId && receipt.submission.dispatchOrigin === 'queue') {
          settleConversationDraftSend(run.agentId, run.sessionId, attempt.clientRequestId, true);
          forgetSendAttempt(sendAttemptsRef.current, attempt.clientRequestId);
        }
        throw new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
      }
      if (!ownsSend()) return;
      if (queueOwner) {
        const submission = receipt.submission;
        setOutgoing((items) => items.map((item) => item.clientRequestId === attempt.clientRequestId
          ? applyQueueReceipt(item, submission) : item));
        if (sendAttemptsRef.current.get(attemptKey) === attempt) {
          sendAttemptsRef.current.delete(attemptKey);
        }
        return;
      }
      rememberSubmissionReceipts([{ id: attempt.clientRequestId,
        ...(receipt.nativeId ? { nativeId: receipt.nativeId } : {}) }]);
      setOutgoing((items) => items.map((item) => {
        if (item.clientRequestId !== attempt.clientRequestId) return item;
        const { error: _error, ...accepted } = item;
        return { ...accepted, owner: 'timeline', status: 'accepted',
          acceptedAt: item.acceptedAt ?? Date.now(),
          ...(receipt.nativeId ? { nativeId: receipt.nativeId } : {}) };
      }));
      if (sendAttemptsRef.current.get(attemptKey) === attempt) {
        sendAttemptsRef.current.delete(attemptKey);
      }
    } catch (cause) {
      if (cause instanceof UnauthorizedError && accessRef.current.owner === accessOwner && ownsSend()) authRef.current?.();
      const unknown = cause instanceof ConversationSendError ? cause.deliveryUnknown : true;
      const retryExpired = cause instanceof ConversationSendError && cause.publicMessage === 'sendRetryExpired';
      if (retryExpired) {
        attempt.retryExpired = true;
        expireConversationDraftSend(run.agentId, run.sessionId, attempt.clientRequestId);
      }
      if (ownsSend()) {
        if (!unknown && sendAttemptsRef.current.get(attemptKey) === attempt) sendAttemptsRef.current.delete(attemptKey);
        setOutgoing((items) => unknown
          ? items.map((item) => item.clientRequestId === attempt.clientRequestId && item.status !== 'accepted'
            ? { ...item, status: 'unknown', error: message(cause), ...(retryExpired ? { retryExpired: true as const } : {}) } : item)
          : items.filter((item) => item.clientRequestId !== attempt.clientRequestId || item.status === 'accepted'));
      } else if (!options.clientRequestId && !answerStillDisplayed()) return;
      throw cause instanceof ConversationSendError
        ? cause : new ConversationSendError('Message delivery is unknown', true, 'sendUnknown');
    } finally {
      if (submissionPageRef.current === submissionPage) {
        sendBusyRef.current.delete(operationKey);
        if (activeOperationKeyRef.current === operationKey) setSending(false);
      }
    }
  }, [activeDescriptor, submitPrompt, run, pageActive, submissionPage, displayOwner, accessOwner, rememberSubmissionReceipts, assertAccess]);

  const beginQueueSteer = useCallback((item: ConversationQueueItem): {
    submissionId: string;
    actionId: string;
    baseRevision: number;
    anchor: { viewId: string; afterItemId?: string };
  } => {
    const clientRequestId = queueSubmissionId(item);
    const actionId = createRequestId('agent-send');
    const baseRevision = item.revision ?? 0;
    const baselineSlots = projectionRef.current.slots;
    const afterItemId = [...baselineSlots].reverse()
      .map((slot) => durableItemId(slot.item)).find((id) => id !== undefined);
    const anchor = {
      viewId: activeDescriptor?.viewId ?? 'current',
      ...(afterItemId === undefined ? {} : { afterItemId }),
    };
    if (!activeIdentity || !pageActive || submissionPageRef.current !== submissionPage) {
      return { submissionId: clientRequestId, actionId, baseRevision, anchor };
    }
    const baselineTailKey = baselineSlots.at(-1)?.key;
    setOutgoing((items) => {
      const next: OutgoingAttempt = {
        agentId: activeIdentity.agentId,
        sessionId: activeIdentity.sessionId,
        clientRequestId,
        text: item.text,
        delivery: 'steer',
        owner: 'timeline',
        status: 'sending',
        createdAt: Date.now(),
        revision: baseRevision,
        actionId,
        baseRevision,
        anchor,
        baselineKeys: baselineSlots.map((slot) => slot.key),
        ...(baselineTailKey ? { baselineTailKey } : {}),
      };
      const updated = [...items.filter((entry) => entry.clientRequestId !== clientRequestId), next];
      return updated.length > MAX_LOCAL_SUBMISSIONS ? updated.slice(-MAX_LOCAL_SUBMISSIONS) : updated;
    });
    return { submissionId: clientRequestId, actionId, baseRevision, anchor };
  }, [activeDescriptor?.viewId, activeIdentity, pageActive, submissionPage]);

  const settleQueueSteer = useCallback((
    submissionId: string,
    result: ConversationSubmissionActionResult,
    detail?: string,
  ): void => {
    if (submissionPageRef.current !== submissionPage || !pageActive) return;
    // A missing row has no revision to compare. Retire only this unconfirmed steer,
    // without recreating an optimistic copy of a row another device removed.
    if (result.status === 'rejected' && result.nativeMutation === false
      && result.actionId && result.revision === 0 && !result.submission) {
      setOutgoing((items) => items.filter((entry) => !(entry.clientRequestId === submissionId
        && entry.actionId === result.actionId && entry.owner === 'timeline' && entry.status === 'sending'
        && entry.revision === entry.baseRevision)));
      return;
    }
    if (result.status === 'accepted') rememberSubmissionReceipts([{ id: submissionId,
      ...(result.submission?.nativeId ? { nativeId: result.submission.nativeId } : {}) }]);
    setOutgoing((items) => items.map((entry) => {
      if (entry.clientRequestId !== submissionId) return entry;
      if (result.actionId && entry.actionId && result.actionId !== entry.actionId) return entry;
      const revision = result.submission?.revision ?? result.revision;
      const floor = Math.max(entry.baseRevision ?? 0, entry.revision ?? 0);
      if (revision !== undefined && revision < floor) return entry;
      if (entry.acceptedAt !== undefined) return entry;
      if (result.status === 'rejected' && result.nativeMutation === false) {
        const current = result.submission;
        const currentQueueOwner = !current || current.state === 'queued'
          || (current.state === 'dispatching' && current.dispatchOrigin === 'queue');
        const { error: _error, ...rolledBack } = entry;
        return {
          ...rolledBack,
          owner: currentQueueOwner ? 'queue' as const : 'timeline' as const,
          status: currentQueueOwner ? 'accepted' as const : current?.state === 'unknown'
              ? 'unknown' as const : 'sending' as const,
          ...(current ? queueFields(current) : revision === undefined ? {} : { revision }),
          ...(result.submission?.steerAnchor ? { anchor: result.submission.steerAnchor } : {}),
        };
      }
      const unknown = result.status === 'unknown'
        || (result.status === 'rejected' && result.nativeMutation !== false);
      const { error: _error, ...settled } = entry;
      return {
        ...settled,
        owner: 'timeline' as const,
        status: unknown ? 'unknown' as const : 'accepted' as const,
        ...(!unknown ? { acceptedAt: entry.acceptedAt ?? Date.now() } : {}),
        ...(result.submission?.nativeId ? { nativeId: result.submission.nativeId } : {}),
        ...(revision === undefined ? {} : { revision }),
        ...(result.submission?.steerAnchor ? { anchor: result.submission.steerAnchor } : {}),
        ...(detail ? { error: detail } : {}),
      };
    }));
  }, [pageActive, submissionPage, rememberSubmissionReceipts]);

  const observeQueueSnapshot = useCallback((snapshot: readonly ConversationQueueItem[]): void => {
    if (submissionPageRef.current !== submissionPage || !pageActive) return;
    setOutgoing((items) => {
      let changed = false;
      const next = items.map((entry) => {
        if (entry.owner !== 'queue') return entry;
        const observed = snapshot.find((item) => queueSubmissionId(item) === entry.clientRequestId);
        if (!observed) return entry;
        const revision = observed.revision;
        if (entry.revision !== undefined && (revision ?? 0) < entry.revision) return entry;
        // After dispatch, a returned row lives only in the queue, not in submissions.
        const status = observed.state === 'queued' && revision !== undefined ? 'accepted' : entry.status;
        if (entry.queueObserved && entry.text === observed.text
          && status === entry.status && revision === entry.revision) return entry;
        changed = true;
        return {
          ...queuedAttempt(entry),
          ...queueFields(observed),
          status,
          queueObserved: true as const,
        };
      });
      return changed ? next : items;
    });
  }, [pageActive, submissionPage]);

  const observeSubmissionSnapshot = useCallback((
    snapshot: readonly ConversationSubmissionSnapshot[],
    options: {
      authoritative?: boolean;
      queue?: readonly ConversationQueueItem[];
      settled?: readonly ConversationSettledReceipt[];
    } = {},
  ): void => {
    if (!activeIdentity || !pageActive || submissionPageRef.current !== submissionPage) return;
    const scopedKey = (submissionId: string): string => (
      `${activeIdentity.agentId}\0${activeIdentity.sessionId}\0${submissionId}`
    );
    const snapshotIds = new Set(snapshot.map((submission) => submission.id));
    const queueIds = new Set((options.queue ?? []).map(queueSubmissionId));
    const settledIds = new Set((options.settled ?? []).map((receipt) => receipt.id));
    const pending = getConversationDraftEntry(activeIdentity.agentId, activeIdentity.sessionId).pending;
    if (pending && (settledIds.has(pending.id) || queueIds.has(pending.id)
      || snapshot.some((entry) => entry.id === pending.id && (entry.state === 'queued' || entry.dispatchOrigin === 'queue')))) {
      settleConversationDraftSend(activeIdentity.agentId, activeIdentity.sessionId, pending.id, true);
      forgetSendAttempt(sendAttemptsRef.current, pending.id);
    }
    rememberSubmissionReceipts(options.settled ?? [], true);
    setOutgoing((items) => {
      let next = items;
      let changed = false;
      for (const submission of snapshot) {
        const index = next.findIndex((entry) => entry.clientRequestId === submission.id
          && entry.agentId === activeIdentity.agentId
          && entry.sessionId === activeIdentity.sessionId);
        const existing = index < 0 ? null : next[index]!;
        const absence = submissionAbsenceRef.current.get(scopedKey(submission.id));
        if (absence && (absence.terminal || submission.revision <= absence.revision)) continue;
        if (absence) submissionAbsenceRef.current.delete(scopedKey(submission.id));
        if (existing?.settledObserved) continue;
        if (existing?.revision !== undefined && existing.revision > submission.revision) continue;
        const pendingSteer = existing?.owner === 'timeline' && existing.actionId !== undefined;
        if (pendingSteer && submission.state === 'queued'
          && submission.revision <= Math.max(existing.baseRevision ?? 0, existing.revision ?? 0)) continue;
        const owner = existing?.acceptedAt !== undefined ? 'timeline' as const : submission.state === 'queued'
          || (submission.dispatchOrigin === 'queue' && submission.state === 'dispatching')
          ? 'queue' as const : 'timeline' as const;
        // A fresh page restores real Core queue state, not discarded direct/steer placeholders.
        if (!existing && owner !== 'queue' && submission.dispatchOrigin !== 'queue') continue;
        const status = existing?.acceptedAt !== undefined && owner === 'timeline' ? 'accepted' as const
          : submission.state === 'unknown' ? 'unknown' as const
            : owner === 'queue' && (submission.state === 'queued' || existing?.status === 'accepted' || submission.id === pending?.id)
              ? 'accepted' as const : 'sending' as const;
        const nativeId = submission.nativeId ?? existing?.nativeId;
        const currentSlots = projectionRef.current.slots;
        const currentPage = pageRef.current;
        const restoredBaseline: {
          slots: typeof currentSlots;
          tailKey?: string;
          occurrenceNotBefore?: number;
        } = submission.baseline && currentPage
          && submission.baseline.viewId === currentPage.viewId
          ? submission.baseline.tailItemId === undefined
            ? {
              slots: [] as typeof currentSlots,
              occurrenceNotBefore: submission.createdAt - 5_000,
            }
            : (() => {
              const tailIndex = currentSlots.findIndex((slot) => (
                durableItemId(slot.item) === submission.baseline!.tailItemId
              ));
              return tailIndex >= 0
                ? { slots: currentSlots.slice(0, tailIndex + 1), tailKey: currentSlots[tailIndex]!.key }
                : {
                  slots: currentSlots,
                  ...(currentSlots.at(-1)?.key ? { tailKey: currentSlots.at(-1)!.key } : {}),
                };
            })()
          : {
            slots: currentSlots,
            ...(currentSlots.at(-1)?.key ? { tailKey: currentSlots.at(-1)!.key } : {}),
          };
        const replacement: OutgoingAttempt = {
          agentId: activeIdentity.agentId,
          sessionId: activeIdentity.sessionId,
          clientRequestId: submission.id,
          ...queueFields(submission),
          ...(submission.sourceLocked && submission.id.startsWith('question-answer:')
            ? { questionId: submission.id.slice('question-answer:'.length) } : {}),
          delivery: submission.dispatchOrigin === 'steer' ? 'steer' : 'prompt',
          owner,
          status,
          createdAt: submission.createdAt,
          ...(existing?.retryWindow ? { retryWindow: existing.retryWindow } : {}),
          ...(existing?.retryExpired ? { retryExpired: true as const } : {}),
          ...(existing?.actionId || submission.steerActionId
            ? { actionId: existing?.actionId ?? submission.steerActionId } : {}),
          ...(existing?.baseRevision !== undefined ? { baseRevision: existing.baseRevision } : {}),
          ...(existing?.anchor || submission.steerAnchor
            ? { anchor: existing?.anchor ?? submission.steerAnchor } : {}),
          baselineKeys: existing?.baselineKeys ?? restoredBaseline.slots.map((slot) => slot.key),
          // Restoring a missing tail must not move a known anchor past a newer reply.
          ...(existing?.baselineTailKey ? { baselineTailKey: existing.baselineTailKey }
            : !existing?.anchor && restoredBaseline.tailKey ? { baselineTailKey: restoredBaseline.tailKey } : {}),
          ...(existing?.occurrenceNotBefore !== undefined
            ? { occurrenceNotBefore: existing.occurrenceNotBefore }
            : restoredBaseline.occurrenceNotBefore !== undefined
              ? { occurrenceNotBefore: restoredBaseline.occurrenceNotBefore } : {}),
          ...(existing?.claimedCanonicalKey
            ? { claimedCanonicalKey: existing.claimedCanonicalKey } : {}),
          ...(existing?.settledObserved ? { settledObserved: true as const } : {}),
          ...(existing?.acceptedAt !== undefined ? { acceptedAt: existing.acceptedAt } : {}),
          ...(nativeId ? { nativeId } : {}),
          ...(existing?.queueObserved ? { queueObserved: true as const } : {}),
          snapshotObserved: true,
        };
        if (existing && existing.owner === replacement.owner && existing.status === replacement.status
          && existing.revision === replacement.revision && existing.text === replacement.text
          && existing.snapshotObserved) continue;
        const updated = owner === 'queue' ? queuedAttempt(replacement) : replacement;
        next = index < 0 ? [...next, updated]
          : next.map((entry, itemIndex) => itemIndex === index ? updated : entry);
        changed = true;
      }
      // A settled receipt is identity-only. It may hand an outgoing already owned by this page from
      // Queue to Timeline, but must never recreate text after a reload or conversation switch.
      if (settledIds.size) {
        next = next.map((entry) => {
          if (entry.agentId !== activeIdentity.agentId || entry.sessionId !== activeIdentity.sessionId
            || !settledIds.has(entry.clientRequestId)) return entry;
          const { error: _error, ...settled } = entry;
          const nativeId = options.settled?.find((receipt) => receipt.id === entry.clientRequestId)?.nativeId
            ?? entry.nativeId;
          if (entry.owner === 'timeline' && entry.status === 'accepted' && !entry.error
            && entry.settledObserved && entry.nativeId === nativeId) return entry;
          changed = true;
          return {
            ...settled,
            owner: 'timeline' as const,
            status: 'accepted' as const,
            settledObserved: true as const,
            acceptedAt: entry.acceptedAt ?? Date.now(),
            ...(nativeId ? { nativeId } : {}),
          };
        });
      }
      if (options.authoritative) {
        const retained = next.filter((entry) => {
          if (entry.agentId !== activeIdentity.agentId || entry.sessionId !== activeIdentity.sessionId
            || snapshotIds.has(entry.clientRequestId) || queueIds.has(entry.clientRequestId)
            || settledIds.has(entry.clientRequestId)
            || entry.status !== 'accepted'
            || (!entry.snapshotObserved && !entry.queueObserved)) return true;
          submissionAbsenceRef.current.set(scopedKey(entry.clientRequestId), {
            revision: entry.revision ?? 0, terminal: true,
          });
          forgetSendAttempt(sendAttemptsRef.current, entry.clientRequestId);
          changed = true;
          return false;
        });
        next = retained;
      }
      return changed ? next : items;
    });
  }, [activeIdentity, pageActive, submissionPage, rememberSubmissionReceipts]);

  const applySubmissionReceipt = useCallback((target: AgentRunRef, id: string, receipt: ConversationSendReceipt): boolean => {
    if (submissionPageRef.current !== submissionPage || !target.sessionId) return false;
    if (receipt.submission && receipt.submission.id !== id) return true;
    if (receipt.reason === 'retry_window_expired') {
      expireConversationDraftSend(target.agentId, target.sessionId, id);
      for (const attempt of sendAttemptsRef.current.values()) {
        if (attempt.clientRequestId === id) attempt.retryExpired = true;
      }
      setOutgoing((items) => items.map((item) => item.clientRequestId === id ? { ...item, retryExpired: true as const } : item));
      return true;
    }
    if (receipt.submission?.id === id) observeSubmissionSnapshot([receipt.submission]);
    const queued = acceptedIntoQueue(receipt);
    const accepted = acceptedAfterDispatch(receipt);
    if (rejectedAfterLedgerLookup(receipt) && getConversationDraftEntry(target.agentId, target.sessionId).pending?.id === id) {
      settleConversationDraftSend(target.agentId, target.sessionId, id, false);
      forgetSendAttempt(sendAttemptsRef.current, id);
      setOutgoing((items) => items.filter((entry) => entry.clientRequestId !== id || entry.status === 'accepted'));
      return false;
    }
    if (!queued && !accepted) return true;
    settleConversationDraftSend(target.agentId, target.sessionId, id, true);
    forgetSendAttempt(sendAttemptsRef.current, id);
    if (accepted) rememberSubmissionReceipts([{ id, ...(receipt.nativeId ? { nativeId: receipt.nativeId } : {}) }]);
    setOutgoing((items) => items.map((entry) => {
      if (entry.clientRequestId !== id) return entry;
      if (queued) return applyQueueReceipt(entry, receipt.submission);
      const { error: _error, ...delivered } = entry;
      return { ...delivered, owner: 'timeline', status: 'accepted',
        acceptedAt: entry.acceptedAt ?? Date.now(),
        ...(receipt.nativeId ? { nativeId: receipt.nativeId } : {}) };
    }));
    return false;
  }, [observeSubmissionSnapshot, rememberSubmissionReceipts, submissionPage]);

  useEffect(() => {
    if (document.hidden || !pageActive || status !== 'ready' || !activeDescriptor || !run?.sessionId
      || (activeDescriptor.run && activeDescriptor.run.runId !== run.runId)) return;
    const pending = getConversationDraftEntry(run.agentId, run.sessionId).pending;
    const ids = new Set([...sendAttemptsRef.current.values()].map((attempt) => attempt.clientRequestId));
    if (pending) ids.add(pending.id);
    let cancelled = false;
    const view = projectionViewIdRef.current;
    const current = () => !cancelled && submissionPageRef.current === submissionPage
      && accessRef.current.owner === accessOwner;
    for (const id of ids) {
      void Promise.resolve().then(() => {
        if (!current()) return undefined;
        return queryAgentConversationSubmission(run, { submissionId: id });
      }).then((receipt) => {
        if (!receipt) return;
        if (!current() || (id.startsWith('question-answer:') && projectionViewIdRef.current !== view)) return;
        applySubmissionReceipt(run, id, receipt);
      }).catch((cause) => {
        if (current() && cause instanceof UnauthorizedError) authRef.current?.();
      });
    }
    return () => { cancelled = true; };
  }, [pageActive, status, activeDescriptor?.viewId, activeDescriptor?.run?.runId, !!activeDescriptor, run?.agentId, run?.paneId, run?.runId,
    run?.sessionId, accessOwner, submissionPage, foregroundEpoch, applySubmissionReceipt]);

  const retryOutgoing = useCallback(async (clientRequestId: string): Promise<boolean> => {
    assertAccess();
    if (submissionPageRef.current !== submissionPage || !pageActive || !run?.sessionId) return false;
    const attempt = outgoing.find((item) => item.clientRequestId === clientRequestId);
    const recoveryId = getConversationDraftEntry(run.agentId, run.sessionId).pending?.id;
    if (attempt?.status !== 'unknown' && recoveryId !== clientRequestId) return false;
    if (attempt?.questionId) {
      await send(attempt.text, { questionId: attempt.questionId });
      return false;
    }
    if (attempt?.sourceLocked) return false;
    const request = {
      submissionId: clientRequestId,
      ...(attempt?.actionId ? { actionId: attempt.actionId } : {}),
    };
    const ownsQuery = () => submissionPageRef.current === submissionPage && accessRef.current.owner === accessOwner;
    let receipt = await queryAgentConversationSubmission(run, request);
    if (!ownsQuery()) return false;
    if (receipt.status === 'rejected' && receipt.reason === 'conflict' && attempt?.actionId) {
      receipt = await queryAgentConversationSubmission(run, { submissionId: attempt.clientRequestId });
    }
    if (!ownsQuery()) return false;
    const unresolved = applySubmissionReceipt(run, clientRequestId, receipt);
    const retryWindow = attempt?.retryWindow;
    if (!unresolved || attempt?.owner !== 'queue' || attempt.actionId || !retryWindow || attempt.retryExpired
      || !withinConversationRetryWindow(attempt.createdAt)) return unresolved;
    const retried = await submitPrompt(run, {
      clientRequestId, text: attempt.text, delivery: 'prompt', retry: { window: retryWindow },
    }, retryWindow);
    return !retried || applySubmissionReceipt(run, clientRequestId, retried);
  }, [outgoing, run, pageActive, submissionPage, accessOwner, assertAccess, submitPrompt, send, applySubmissionReceipt]);

  const removeQueueSubmission = useCallback((submissionId: string): void => {
    if (submissionPageRef.current !== submissionPage || !pageActive) return;
    setOutgoing((items) => items.filter((entry) => entry.clientRequestId !== submissionId));
  }, [pageActive, submissionPage]);

  useEffect(() => {
    if (!activeIdentity || !pageActive || submissionPageRef.current !== submissionPage) return;
    const { agentId, sessionId } = activeIdentity;
    const pending = getConversationDraftEntry(agentId, sessionId).pending;
    if (pending && projection.slots.some(({ item }) => item?.kind === 'message' && item.role === 'user'
      && item.correlationId === pending.id)) settleConversationDraftSend(agentId, sessionId, pending.id, true);
  }, [activeIdentity, pageActive, projection, submissionPage]);

  useEffect(() => {
    setOutgoing((items) => {
      if (!items.length) return items;
      const canonical = projectionItems(projection);
      const reconciled = reconcileConversationSubmissionClaims(canonical, items, submissionReceipts);
      for (const id of reconciled.claimedSubmissionIds) {
        forgetSendAttempt(sendAttemptsRef.current, id);
        if (activeIdentity) {
          const entry = items.find((candidate) => candidate.clientRequestId === id);
          submissionAbsenceRef.current.set(
            `${activeIdentity.agentId}\0${activeIdentity.sessionId}\0${id}`,
            { revision: entry?.revision ?? 0, terminal: true },
          );
        }
      }
      return reconciled.local.length === items.length
        && reconciled.local.every((entry, index) => entry === items[index])
        ? items : reconciled.local;
    });
  }, [activeIdentity?.agentId, activeIdentity?.sessionId, projection, submissionReceipts]);

  const interrupt = useCallback(async (): Promise<void> => {
    assertAccess();
    if (activeDescriptor?.capabilities.interrupt !== true) return;
    if (!run?.sessionId) throw new Error('Agent is reconnecting; try again shortly');
    const operationKey = sessionOperationKey(run.agentId, run.sessionId);
    if (interruptBusyRef.current.has(operationKey)) return;
    interruptBusyRef.current.add(operationKey);
    if (activeOperationKeyRef.current === operationKey) setInterrupting(true);
    try {
      let receipt;
      try {
        assertAccess();
        receipt = await interruptAgentConversation(run);
      } catch (cause) {
        if (!staleRun(cause)) throw cause;
        const fresh = await recoverRun(run);
        if (!fresh) throw cause;
        assertAccess();
        receipt = await interruptAgentConversation(fresh);
      }
      if (receipt.status !== 'accepted') throw new Error(receipt.reason || 'Agent did not confirm the interrupt');
    } catch (cause) {
      if (cause instanceof UnauthorizedError) authRef.current?.();
      throw cause;
    } finally {
      interruptBusyRef.current.delete(operationKey);
      if (activeOperationKeyRef.current === operationKey) setInterrupting(false);
    }
  }, [activeDescriptor, recoverRun, run, assertAccess]);

  const loadLatest = useCallback((
    options: { force?: boolean; expiredCursor?: boolean } = {},
  ): Promise<void> => {
    if (accessRef.current.access?.allowed === false) return Promise.resolve();
    const invocationGeneration = generationRef.current;
    const start = (forced: boolean): Promise<void> => {
      if (generationRef.current !== invocationGeneration) {
        return forced
          ? Promise.reject(new Error('Authoritative latest read was not applied'))
          : Promise.resolve();
      }
      const existing = loadLatestInFlightRef.current;
      if (existing) {
        if (!forced) {
          // A jump to latest can reuse a cursor recovery read, but must also reveal its result.
          existing.follow = true;
          return existing.promise;
        }
        if (!existing.forcedFollowUp) {
          existing.forcedFollowUp = existing.promise.then(
            () => start(true),
            () => start(true),
          );
        }
        return existing.forcedFollowUp;
      }
      if ((!forced && atLatestRef.current) || !run?.sessionId) {
        return forced
          ? Promise.reject(new Error('Authoritative latest read could not start'))
          : Promise.resolve();
      }
      const generation = generationRef.current;
      const current = (): boolean => generationRef.current === generation;
      const viewAtStart = projectionViewIdRef.current;
      const flight: NonNullable<typeof loadLatestInFlightRef.current> = {
        promise: Promise.resolve(), follow: !options.expiredCursor,
      };
      flight.promise = (async (): Promise<void> => {
        try {
          const result = await readLatestConversationPage(run);
          if (!current() || result.status !== 'ok'
            || !matchesLatestView(viewAtStart, projectionViewIdRef.current, result.page.viewId)) {
            if (forced) throw new Error('Authoritative latest read was not applied');
            return;
          }
          applyLatestPage(result.page, { follow: flight.follow, expiredCursor: !!options.expiredCursor });
          setStatus('ready');
          setError(null);
        } catch (cause) {
          if (!current()) {
            if (forced) throw cause;
            return;
          }
          if (!matchesLatestView(viewAtStart, projectionViewIdRef.current)) {
            if (forced) throw new Error('Authoritative latest read was not applied');
            return;
          }
          if (cause instanceof UnauthorizedError) authRef.current?.();
          if (staleRun(cause) && await recoverRun(run)) {
            if (forced) throw new Error('Authoritative latest read was not applied');
            return;
          }
          throw cause;
        } finally {
          if (loadLatestInFlightRef.current === flight) loadLatestInFlightRef.current = null;
        }
      })();
      loadLatestInFlightRef.current = flight;
      return flight.promise;
    };
    return start(options.force === true);
  }, [applyLatestPage, recoverRun, run]);

  // Read a private prefix for the export only. Never publish it, consume the
  // visible cursor, or trigger the pagination recovery that scrolls to latest.
  const resolveAnswerPrompt = useCallback(async (key: string, signal: AbortSignal): Promise<string | undefined> => {
    if (!run?.sessionId || !stateMatchesIdentity || !page?.hasMore || !page.historyStartId) return;
    const target = projectionRef.current.slots.find(slot => slot.key === key)?.item;
    if (target?.kind !== 'message' || !('id' in target) || target.sessionId !== run.sessionId) return;
    // Appends can refresh the projection and history version while the older
    // cursor remains valid. Re-check the anchor, target and current rows.
    const current = () => {
      const visible = projectionRef.current;
      const item = visible.slots.find(slot => slot.key === key)?.item;
      return !signal.aborted && accessRef.current.owner === accessOwner && accessRef.current.access?.allowed !== false
        && submissionPageRef.current === displayOwner && projectionViewIdRef.current === page.viewId
        && pageRef.current?.viewId === page.viewId && hasPageStart(page, visible)
        && item?.kind === 'message' && item.role === 'assistant' && 'id' in item && item.id === target.id
        && item.sessionId === target.sessionId && item.groupingId === target.groupingId
        && conversationContentText(item.content) === conversationContentText(target.content);
    };
    if (!current()) return;
    let prefix: AgentConversationViewItem[] = [];
    let rows = projectionItems(projectionRef.current);
    let cursor = page.previousCursor;
    const visited = new Set<string>();
    for (let count = 0; count < 5 && cursor && !visited.has(cursor); count++) {
      if (!answerTurnCrossesPage(rows, key)) return;
      visited.add(cursor);
      const result = await readAgentConversationPage(run, {
        before: cursor, limit: 200, expectedViewId: page.viewId, expectedHistoryVersion: page.historyVersion,
      }, signal).catch(() => undefined);
      if (!current() || result?.status !== 'ok' || result.page.viewId !== page.viewId
        || result.page.sessionId !== run.sessionId || !result.page.items.length) return;
      const older = result.page.items.map(item => ({ key: `durable:${item.id}`, item, provisional: false }));
      prefix = [...older, ...prefix];
      rows = [...prefix, ...projectionItems(projectionRef.current)];
      const prompt = conversationAnswerPrompts(rows, result.page.hasMore).get(key);
      if (prompt || !result.page.hasMore) return prompt;
      cursor = result.page.previousCursor;
    }
    return undefined;
  }, [accessOwner, displayOwner, page, run, stateMatchesIdentity]);

  const loadOlder = useCallback(async (): Promise<void> => {
    assertAccess();
    if (!stateMatchesIdentity) return;
    const requestedPage = pageRef.current;
    if (!run?.sessionId || !page || !requestedPage?.hasMore || !requestedPage.previousCursor
      || loadOlderInFlightRef.current || !hasPageStart(requestedPage, projectionRef.current)) return;
    const flight = {};
    loadOlderInFlightRef.current = flight;
    const current = (): boolean => loadOlderInFlightRef.current === flight;
    setLoadingOlder(true);
    try {
      const result = await readAgentConversationPage(run, {
        before: requestedPage.previousCursor, limit: 50,
        expectedViewId: requestedPage.viewId, expectedHistoryVersion: requestedPage.historyVersion,
      }).catch((cause) => {
        if (stalePage(cause)) return null;
        throw cause;
      });
      if (!current() || !hasPageStart(requestedPage, projectionRef.current)) return;
      if (result?.status !== 'ok') {
        // Read the current history once. The old cursor cannot safely cross this boundary.
        await loadLatest({ force: true, expiredCursor: true });
        return;
      }
      const expanded = prependAgentConversationItems(projectionRef.current, result.page.items);
      const trimmedLatest = expanded.slots.length > MAX_AGENT_CONVERSATION_ITEMS;
      const next = trimmedLatest
        ? { ...expanded, slots: expanded.slots.slice(0, MAX_AGENT_CONVERSATION_ITEMS) }
        : expanded;
      // The displayed window, replay and fallback can have different tails.
      // Prepend the same durable page without moving a draft to another stream.
      const prepend = (target: AgentConversationProjection) => trimLatestProjection(
        target === projectionRef.current ? expanded : prependAgentConversationItems(target, result.page.items),
      );
      if (atLatestRef.current) {
        latestProjectionRef.current = prepend(latestProjectionRef.current);
        const recovery = replayRef.current;
        if (recovery?.fallback) recovery.fallback = prepend(recovery.fallback);
      }
      if (trimmedLatest
        || historyStartId(next) !== historyStartId(latestProjectionRef.current)
        || (result.page.hasMore && next.slots.length >= MAX_AGENT_CONVERSATION_ITEMS)) {
        atLatestRef.current = false;
        setAtLatest(false);
      }
      publishVisible(next);
      const latestVersion = pageRef.current?.historyVersion ?? requestedPage.historyVersion;
      const nextPage: PageState = {
        viewId: result.page.viewId,
        historyVersion: latestVersion === requestedPage.historyVersion ? result.page.historyVersion : latestVersion,
        historyStartId: historyStartId(next),
        revertMessageIds: confirmedPrompts(pageRef.current, result.page, next),
        hasMore: result.page.hasMore,
        ...(result.page.previousCursor === undefined ? {} : { previousCursor: result.page.previousCursor }),
      };
      pageRef.current = nextPage;
      setPage(nextPage);
      canonicalReadyRef.current = true;
      setCanonicalReady(true);
    } catch (cause) {
      if (!current() || !hasPageStart(requestedPage, projectionRef.current)) return;
      if (cause instanceof UnauthorizedError) authRef.current?.();
      if (staleRun(cause) && await recoverRun(run)) return;
      throw cause;
    } finally {
      if (current()) {
        loadOlderInFlightRef.current = null;
        setLoadingOlder(false);
      }
    }
  }, [loadLatest, page, publishVisible, recoverRun, run, stateMatchesIdentity, assertAccess]);

  const revertMessage = useCallback(async (request: ConversationRevertRequest): Promise<ConversationRevertResult | null> => {
    if (!run?.sessionId || activeDescriptor?.capabilities.revert !== true) return { status: 'rejected', reason: 'unsupported' };
    const stillDisplayed = (): boolean => {
      const active = accessRef.current;
      return active.displayOwner === displayOwner && (!active.run || active.run.runId === run.runId);
    };
    if (!stillDisplayed() || accessRef.current.owner !== accessOwner) return null;
    if (pageRef.current?.viewId !== request.viewId || pageRef.current.historyVersion !== request.historyVersion) {
      return { status: 'rejected', reason: 'stale_history' };
    }
    let result: ConversationRevertResult;
    try {
      assertAccess();
      result = await revertAgentConversationMessage(run, request);
    } catch (cause) {
      if (cause instanceof UnauthorizedError) authRef.current?.();
      result = { status: 'unknown' };
    }
    if (stillDisplayed() && accessRef.current.owner === accessOwner
      && (result.status !== 'rejected' || result.reason === 'stale_history')) {
      try { await loadLatest({ force: true }); } catch { /* The live stream also reconciles the history reset. */ }
    }
    return stillDisplayed() ? result : null;
  }, [accessOwner, activeDescriptor, assertAccess, displayOwner, loadLatest, run]);

  const downloadResource = useCallback(async (
    resource: { resourceId: string; name?: string; mediaType?: string },
  ): Promise<void> => {
    assertAccess();
    if (!run?.sessionId) throw new Error('This Agent resource has no session owner');
    try {
      await downloadAgentConversationResource(run.agentId, run.sessionId, resource);
    } catch (cause) {
      if (cause instanceof UnauthorizedError) authRef.current?.();
      throw cause;
    }
  }, [run, assertAccess]);

  const items = stateMatchesIdentity ? projectionItems(projection) : [];
  const localSubmissions = stateMatchesIdentity && outgoingPage === submissionPage && pageActive
    ? outgoing.filter((item) => activeIdentity
    && item.agentId === activeIdentity.agentId && item.sessionId === activeIdentity.sessionId) : [];
  const currentSubmissionReceipts = outgoingPage === submissionPage && pageActive ? submissionReceipts : [];
  const outgoingProjection = projectConversationSubmissions(items, localSubmissions, [], currentSubmissionReceipts);
  const projectedItems = projectConversationTimeline(items, outgoingProjection.timeline);
  const scopedStatus: AgentConversationController['status'] = stateMatchesIdentity
    ? status : run?.sessionId ? 'loading' : activeIdentity ? 'reconnecting' : 'idle';
  const displayViewId = projectionViewIdRef.current ?? descriptor?.viewId;
  return {
    status: scopedStatus,
    ...(stateMatchesIdentity && run && scheduleChanges ? { scheduleChanges } : {}),
    error: stateMatchesIdentity ? error : null,
    descriptor: activeDescriptor,
    displayDescriptor: stateMatchesIdentity && descriptor && displayViewId
      ? (displayViewId === descriptor.viewId ? descriptor : { ...descriptor, viewId: displayViewId })
      : null,
    canonicalReady: stateMatchesIdentity && canonicalReady,
    ...(activeDescriptor?.capabilities.revert === true && page && run && activeDescriptor.run?.runId === run.runId
      ? { revertHistory: { viewId: page.viewId, historyVersion: page.historyVersion }, revertMessage,
        ...(page.revertMessageIds ? { revertMessageIds: page.revertMessageIds } : {}) } : {}),
    items: projectedItems,
    canonicalItems: items,
    hasMore: stateMatchesIdentity && access?.allowed !== false && page?.hasMore === true
      && hasPageStart(page, projection),
    atLatest: stateMatchesIdentity ? atLatest : true,
    setReadingAnchor,
    loadingOlder: stateMatchesIdentity && loadingOlder,
    sending: stateMatchesIdentity
      ? sending : activeOperationKey !== null && sendBusyRef.current.has(activeOperationKey),
    interrupting: stateMatchesIdentity
      ? interrupting : activeOperationKey !== null && interruptBusyRef.current.has(activeOperationKey),
    localSubmissions,
    submissionReceipts: currentSubmissionReceipts,
    beginQueueSteer,
    observeQueueSnapshot,
    observeSubmissionSnapshot,
    settleQueueSteer,
    removeQueueSubmission,
    send, interrupt, loadOlder, loadLatest, resolveAnswerPrompt, downloadResource, retryOutgoing,
  };
}

export function canSendConversation(capabilities: ConversationCapabilities | undefined): boolean {
  return capabilities?.sendable === true || capabilities?.send?.includes('prompt') === true;
}
