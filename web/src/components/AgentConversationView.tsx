import ActionSheet from './ActionSheet.jsx';
import { useToast } from '../overlays/Toast.js';
import { UnauthorizedError } from '../apiErrors.js';
import './desktopConversation.css';
import { observeConversationColumn } from './conversationColumn.js';
import type { ScheduledClock } from '../scheduledMessagesPresentation.js';
import { questionSubmissionId } from '../agentConversationTypes.js';
import type { ConversationQuestion, ConversationRevertRequest, ConversationRevertResult } from '../agentConversationTypes.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { copyText } from '../clipboard.js';
import { shouldKeepKeyboard } from '../dockKeyboard.js';
import { getConversationDraft } from '../conversationDraftStore.js';
import type { ConversationQueueItem } from '../agentConversationControlsApi.js';
import { canSendConversation } from '../hooks/useAgentConversation.js';
import { InteractionForm } from './AgentInteractionLayer.js';
import type { ConversationRecovery } from '../agentConversationTypes.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import LensBoot from './LensBoot.jsx';
import HistoryActivityIndicator from './HistoryActivityIndicator.js';
import { completedEntryAnchor, positionCompletedEntry } from '../completedEntryAnchor.js';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';
import {
  conversationMessageIdentity as messageIdentity,
  type ConversationTimelineMessage,
} from '../conversationTimelineTypes.js';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import type { AgentConversationController } from '../hooks/useAgentConversation.js';
import type { ConversationActivity } from '../agentConversationControlsApi.js';
import {
  conversationAnswerPrompts, conversationQuestionHistory, firstAnswerGroup, projectConversationMessages, runningConversationTools,
} from '../conversationPresentation.js';
import { ArrowUpToLineIcon, CheckIcon } from './icons.js';
import {
  CompactionDetail,
  ConversationEntry,
  MessageFooter,
  TypingDots,
  TypingIndicator,
  timeStampedIndices,
} from './ConversationEntry.js';
import { MATH_RENDERED } from '../markdownMath.js';
import { outputLinkFromAnchor } from '../markdown.js';
import type { ConversationOutputLink } from '../markdown.js';
import {
  resolveConversationCopyBlock,
  ToolChip,
  ToolSheet,
} from './ConversationTool.js';
import {
  ConversationGoalCard,
  ConversationGoalSheet,
  ConversationPlanSheet,
  ConversationPlanSummary,
  conversationPlanSteps,
  type ConversationGoal,
  type ConversationPlan,
} from './ConversationMilestones.js';
import {
  ConversationCopyControls,
  useConversationLongPressCopy,
} from '../hooks/useConversationLongPressCopy.js';
import { DesktopOverlayPortal, OverlayPortal, useDesktopOverlay } from '../overlays/OverlayHost.js';

const BOTTOM_REJOIN_PX = 2;
const BOTTOM_JUMP_THRESHOLD_PX = 80;
const HISTORY_TOP_TRIGGER_PX = 1;
const HISTORY_SPINNER_DELAY_MS = 180;
type TranscriptMessage = ConversationTimelineMessage;

function withinBottomJumpThreshold(element: HTMLElement): boolean {
  const distance = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
  return distance <= BOTTOM_JUMP_THRESHOLD_PX;
}

// Rows and Markdown blocks are laid out in document order. Avoid measuring
// every message or list item on each scroll event.
function firstVisibleIndex(rows: HTMLCollection, viewportTop: number, high = rows.length) {
  let low = 0;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid]!.getBoundingClientRect().bottom <= viewportTop + 1) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Track the vertical block at the reading edge, even inside nested Markdown.
// Only measure the path while capturing the position, never on each token.
function markdownAnchor(row: HTMLElement, viewportTop: number) {
  const body = row.querySelector(':scope > .chat-md');
  if (!body) return null;
  const path: Array<{ node: Element; index: number; offset: number }> = [];
  let parent = body;
  while (parent.childElementCount) {
    const children = parent.children;
    // Floating controls at the end break the vertical ordering used by binary search.
    let end = children.length;
    while (end && children[end - 1]!.classList.contains('chat-copy-ignore')) end--;
    const index = firstVisibleIndex(children, viewportTop, end);
    if (index === end) break;
    const node = children[index]!;
    const offset = node.getBoundingClientRect().top - viewportTop;
    // In a gap between siblings, anchor the first visible sibling.
    if ((path.length && index === 0 && offset > 1) || node.classList.contains('chat-copy-ignore')) break;
    const { display, position } = getComputedStyle(node);
    if (!display || display.startsWith('inline') || display === 'table-cell' || display === 'none'
      || position === 'absolute' || position === 'fixed') break;
    path.push({ node, index, offset });
    parent = node;
  }

  return () => {
    const target = path.at(-1);
    if (!target || row.contains(target.node)) return target;
    // Replaced subtree: replay matching steps, stopping at the nearest surviving ancestor.
    if (!row.contains(body)) return;
    let current = body;
    for (const [depth, step] of path.entries()) {
      let index = step.index;
      const previous = step.node.parentElement;
      // A leading text node can gain or lose a paragraph wrapper in a replaced
      // container. Only shift a nested path when that same text moved inside it.
      if (depth && step !== target && previous && previous !== current
        && current.children[index]?.tagName !== step.node.tagName) {
        const before = previous.firstChild;
        const after = current.firstChild;
        if (before instanceof Text && before.data.trim() && after?.firstChild?.nodeValue === before.data) index++;
        else if (after instanceof Text && after.data.trim() && before?.firstChild?.nodeValue === after.data) index--;
      }
      const next = current.children.item(index);
      if (!next || next.tagName !== step.node.tagName || next.classList.contains('chat-copy-ignore')) {
        path.length = depth;
        break;
      }
      step.index = index;
      step.node = current = next;
    }
    return path.at(-1);
  };
}

function visiblePageAnchor(element: HTMLElement, reading = false) {
  const viewportTop = element.getBoundingClientRect().top;
  const rows = element.children;
  let row = rows.item(firstVisibleIndex(rows, viewportTop));
  while (row && !row.hasAttribute('data-completed-entry-key')) row = row.nextElementSibling;
  if (!(row instanceof HTMLElement)) return null;
  return {
    row, offset: row.getBoundingClientRect().top - viewportTop, scrollTop: element.scrollTop,
    block: reading ? markdownAnchor(row, viewportTop) : null,
  };
}

function anchorMotion(element: HTMLElement, anchor: NonNullable<ReturnType<typeof visiblePageAnchor>>) {
  const viewportTop = element.getBoundingClientRect().top;
  const block = anchor.block?.();
  const delta = (block?.node ?? anchor.row).getBoundingClientRect().top - viewportTop
    - (block?.offset ?? anchor.offset);
  const scrolled = element.scrollTop - anchor.scrollTop;
  return { viewportTop, block, delta, scrolled, scrollOnly: Math.abs(delta + scrolled) < 1 };
}

function answerStartTarget(viewport: HTMLElement, anchor: ReturnType<typeof visiblePageAnchor>) {
  if (!anchor || anchor.offset >= 0 || !viewport.clientHeight) return null;
  if (anchor.row.dataset.messageRole !== 'assistant') return null;
  const body = anchor.row.querySelector(':scope > .chat-them')?.getBoundingClientRect();
  const top = viewport.getBoundingClientRect().top;
  if (!body || body.height <= viewport.clientHeight || body.top >= top || body.bottom <= top) return null;
  // Keep the shortcut through the footer and bottom padding until the next row enters.
  const next = anchor.row.nextElementSibling;
  if (next && next.getBoundingClientRect().top < top + viewport.clientHeight) return null;
  return anchor.row.dataset.completedEntryKey ?? null;
}

// Keep scroll-driven changes local to this floating control. Only the viewport
// and its first visible row can change whether the current answer qualifies.
function AnswerStartHint({ scrollRef, onJump }: {
  scrollRef: RefObject<HTMLDivElement>;
  onJump: (key: string) => void;
}) {
  const [target, setTarget] = useState<string | null>(null);
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    let observed: HTMLElement | null = null;
    const update = () => {
      const anchor = visiblePageAnchor(viewport);
      const row = anchor?.row ?? null;
      if (observed !== row) {
        if (observed) observer?.unobserve(observed);
        observed = row;
        if (row) observer?.observe(row);
      }
      setTarget(answerStartTarget(viewport, anchor));
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(viewport);
    viewport.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [scrollRef]);
  if (!target) return null;
  return <button type="button" className="chat-jump chat-answer-start"
    onPointerDown={event => {
      if (shouldKeepKeyboard(document.activeElement)) event.preventDefault();
    }}
    onClick={() => {
      const viewport = scrollRef.current;
      const current = viewport && answerStartTarget(viewport, visiblePageAnchor(viewport));
      if (current === target) onJump(target);
      setTarget(current === target ? null : current);
    }}>
    <ArrowUpToLineIcon />{t('chat.answer.start')}
  </button>;
}

export function AgentConversationErrorView({
  message,
  resetKey,
}: {
  message: string;
  resetKey: string | null;
}) {
  const viewRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const copy = useConversationLongPressCopy({
    viewRef,
    scrollRef,
    resolveBlock: resolveConversationCopyBlock,
    resetKey,
    restoreKey: message,
  });
  return (
    <div className="chat-view" ref={viewRef}
      onPointerDown={copy.onPointerDown} onPointerMove={copy.onPointerMove}
      onPointerUp={copy.onPointerUp} onPointerCancel={copy.onPointerCancel}
      onPointerLeave={copy.onPointerLeave}
      onScrollCapture={copy.onScroll}
      onClickCapture={copy.onClickCapture}>
      <div className="chat-scroll" ref={scrollRef}>
        <div className="chat-turn-error" role="status" data-conversation-copy-root
          data-conversation-copy-id="standalone:error">{message}</div>
      </div>
      {copy.ui && (
        <OverlayPortal className="conversation-copy-overlay">
          <ConversationCopyControls ui={copy.ui} dragging={copy.dragging} calloutRef={copy.calloutRef}
            onCopy={() => void copy.copy()} onSelectAll={copy.selectAll}
            allSelected={copy.allSelected} />
        </OverlayPortal>
      )}
    </div>
  );
}

export default function AgentConversationView({
  conversation,
  queueItems = [],
  working = false,
  activity,
  followLatestRequest = 0,
  completedEntryRequest = 0,
  onCompletedEntryConsumed,
  onDocLinkTap,
  onOpenTool,
  onAuthFail,
  onAddToComposer,
  onRestoreRevertedPrompt,
  onScheduleRecovery,
  scheduledClock,
  conversationFontSize = 15,
  desktop = false,
  displayOnly = false,
}: {
  conversation: AgentConversationController;
  queueItems?: readonly ConversationQueueItem[];
  working?: boolean;
  activity?: ConversationActivity;
  followLatestRequest?: number;
  completedEntryRequest?: number;
  onCompletedEntryConsumed?: (request: number) => void;
  onDocLinkTap?: (link: ConversationOutputLink, clientX: number, clientY: number) => void;
  onOpenTool?: () => void;
  onAuthFail?: (() => void) | undefined;
  onAddToComposer?: (text: string) => void;
  onRestoreRevertedPrompt?: (run: AgentRunRef, text: string) => boolean;
  onScheduleRecovery?: (recovery: ConversationRecovery) => void;
  scheduledClock?: ScheduledClock;
  conversationFontSize?: number;
  desktop?: boolean;
  displayOnly?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  // A reading gesture can start before its first scroll provides a visible anchor.
  const positionRef = useRef<'following' | ReturnType<typeof visiblePageAnchor>>('following');
  const pointerGestureActiveRef = useRef(false);
  const pointerStartYRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const lastScrollGestureAtRef = useRef(0);
  const requestInFlightRef = useRef(false);
  const olderRequestVisibleCountRef = useRef<number | null>(null);
  const olderRequestFirstKeyRef = useRef<string | null>(null);
  const visibleMessageCountRef = useRef(0);
  const [settledRequest, setSettledRequest] = useState(0);
  const [pageError, setPageError] = useState<string | null>(null);
  const [historyFitsViewport, setHistoryFitsViewport] = useState(false);
  const [showHistorySpinner, setShowHistorySpinner] = useState(false);
  const [showEntrySpinner, setShowEntrySpinner] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [compactionDetail, setCompactionDetail] = useState<TranscriptMessage | null>(null);
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  const toolSheetRef = useRef<HTMLDivElement>(null);
  const desktopOverlay = useDesktopOverlay();
  const [planSheet, setPlanSheet] = useState<ConversationPlan | null>(null);
  const [goalSheet, setGoalSheet] = useState<ConversationGoal | null>(null);
  const [questionTarget, setQuestionTarget] = useState<{
    owner: string; question: ConversationQuestion; initialText?: string; initialOption?: string;
  } | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{
    owner: string | null; question?: ConversationQuestion; replyKey?: string;
  } | null>(null);
  const [outgoingCheckError, setOutgoingCheckError] = useState<string | null>(null);
  const [revertCandidate, setRevertCandidate] = useState<ConversationRevertRequest | null>(null);
  const [reverting, setReverting] = useState(false);
  const [revertNotice, setRevertNotice] = useState<{ label: Parameters<typeof t>[0]; original?: string } | null>(null);
  const revertFlight = useRef<object | null>(null);
  const revertDialog = useRef<HTMLDialogElement>(null);
  const revertProgress = useRef<HTMLParagraphElement>(null);
  const revertDescriptionId = useId();
  const displayDescriptor = conversation.displayDescriptor === undefined
    ? conversation.descriptor : conversation.displayDescriptor;
  const displayedRun = displayDescriptor?.run;
  const revertRun = conversation.descriptor?.run;
  const revertOpen = revertCandidate !== null;
  const closeRevert = (): void => {
    if (!revertFlight.current) setRevertCandidate(null);
  };
  useLayoutEffect(() => {
    setRevertCandidate(null);
    setReverting(false);
    setRevertNotice(null);
    return () => { revertFlight.current = null; };
  }, [displayedRun?.agentId, displayedRun?.paneId, displayedRun?.runId, displayedRun?.sessionId]);
  useBackButton(revertOpen, closeRevert, false, () => revertFlight.current !== null);
  useLayoutEffect(() => {
    const dialog = revertDialog.current;
    if (!revertOpen || !dialog) return undefined;
    dialog.showModal();
    return () => dialog.close();
  }, [revertOpen]);
  useLayoutEffect(() => {
    if (reverting) revertProgress.current?.focus({ preventScroll: true });
  }, [reverting]);
  const conversationRef = useRef(conversation);
  const completedEntryConsumedRef = useRef(0);
  const completedEntryRefreshRef = useRef(new Set<number>());
  const completedEntryRefreshSettledRef = useRef(new Set<number>());
  const completedEntryRefreshFailedRef = useRef(new Set<number>());
  const [, setCompletedEntryRefreshSettled] = useState(0);
  conversationRef.current = conversation;
  const atLatestWindow = conversation.atLatest !== false;
  const sessionId = displayDescriptor?.session.sessionId ?? null;
  useEffect(() => {
    setCompactionDetail(null);
    setSheetKey(null);
    setPlanSheet(null);
    setGoalSheet(null);
    setOutgoingCheckError(null);
  }, [sessionId]);

  const rememberPosition = useCallback((element: HTMLElement | null): void => {
    const anchor = element && visiblePageAnchor(element, true);
    positionRef.current = element ? anchor : 'following';
    conversationRef.current.setReadingAnchor?.(anchor?.row.dataset.completedEntryKey ?? null);
  }, []);
  useLayoutEffect(() => () => rememberPosition(null), [rememberPosition, sessionId]);
  const enterReadingMode = (): void => {
    if (positionRef.current === 'following') positionRef.current = null;
  };

  const copy = useConversationLongPressCopy({
    // A desktop tool dialog is outside the transcript DOM. Bind selection to its copy roots.
    viewRef: desktopOverlay && sheetKey !== null ? toolSheetRef : viewRef,
    scrollRef,
    resolveBlock: resolveConversationCopyBlock,
    resetKey: sessionId,
    restoreKey: conversation.items,
    onActivate: enterReadingMode,
    ...(onAddToComposer ? { onAddToComposer } : {}),
    onPointerDown: (event) => {
      pointerGestureActiveRef.current = true;
      pointerStartYRef.current = event.clientY;
      if (event.pointerType !== 'mouse') lastScrollGestureAtRef.current = Date.now();
    },
    onPointerMove: (event) => {
      if (event.pointerType === 'mouse') return;
      lastScrollGestureAtRef.current = Date.now();
      if (event.clientY - pointerStartYRef.current > 3) enterReadingMode();
    },
  });

  const messages = useMemo(
    () => projectConversationMessages(conversation.items),
    [conversation.items],
  );
  const answerPrompts = useMemo(
    () => conversationAnswerPrompts(conversation.items, conversation.hasMore),
    [conversation.items, conversation.hasMore],
  );
  const firstTurn = conversation.hasMore ? firstAnswerGroup(conversation.items) : undefined;
  const [messageMenu, setMessageMenu] = useState<string | null>(null);
  useBackButton(!!messageMenu, () => setMessageMenu(null));
  const revertByRoot = useMemo(() => {
    const result = new Map<string, string>();
    const rows = conversation.canonicalItems ?? conversation.items;
    if (conversation.revertMessageIds) {
      for (const row of rows) {
        if (row.provisional || row.live || row.outgoing || row.item.kind !== 'message'
          || row.item.role !== 'user' || !('id' in row.item)) continue;
        if (conversation.revertMessageIds.has(row.item.id)) result.set(`${row.key}:message`, row.item.id);
      }
      return result;
    }
    // Compatibility with servers that do not send confirmed prompt IDs.
    const turns = new Set<string>();
    for (const row of rows) {
      const item = row.item;
      if (row.provisional || row.live || row.outgoing || item.kind !== 'message' || item.role !== 'user'
        || !item.groupingId || !('id' in item) || !('status' in item)) continue;
      if (turns.has(item.groupingId)) continue;
      const partial = conversation.hasMore && turns.size === 0;
      turns.add(item.groupingId);
      if (!partial && item.status === 'complete' && item.content.length === 1
        && item.content[0]?.type === 'text' && item.content[0].text.trim()
        && !item.extensions?.['conversation.answeredQuestions']) result.set(`${row.key}:message`, item.id);
    }
    return result;
  }, [conversation.canonicalItems, conversation.items, conversation.hasMore, conversation.revertMessageIds]);
  const selectedRevertMessage = revertByRoot.get(copy.ui?.rootId ?? '');
  const menuRevertMessage = revertByRoot.get(`${messageMenu}:message`);
  const revertHistory = conversation.revertHistory;
  const revertAllowed = !displayOnly && !!onRestoreRevertedPrompt && !!revertRun?.sessionId && !!conversation.revertMessage
    && conversation.descriptor?.capabilities.revert === true && !!revertHistory
    && conversation.status === 'ready' && !conversation.sending && !conversation.interrupting
    && !working && (!activity || activity === 'idle') && !revertFlight.current;
  const canRevert = revertAllowed && !!selectedRevertMessage;
  const confirmRevert = async (): Promise<void> => {
    if (!revertCandidate || revertFlight.current) return;
    if (!conversation.revertMessage || !revertRun) {
      setRevertCandidate(null);
      setRevertNotice({ label: 'agentConversation.revertUnavailable' });
      return;
    }
    const operation = {};
    revertFlight.current = operation;
    setReverting(true);
    setRevertNotice(null);
    let result: ConversationRevertResult | null;
    try { result = await conversation.revertMessage(revertCandidate); }
    catch { result = { status: 'unknown' }; }
    if (revertFlight.current !== operation) return;
    revertFlight.current = null;
    setRevertCandidate(null);
    setReverting(false);
    if (!result) return;
    if (result.status === 'reverted') {
      if (!onRestoreRevertedPrompt?.(revertRun, result.text)) {
        setRevertNotice({ label: 'agentConversation.revertDraftUnavailable', original: result.text });
      }
    } else {
      const label = result.status === 'unknown' ? 'agentConversation.revertUnknown'
        : result.reason === 'busy' ? 'agentConversation.revertBusy'
          : result.reason === 'stale_run' || result.reason === 'stale_history' ? 'agentConversation.revertStale'
            : result.reason === 'invalid_anchor' ? 'agentConversation.revertInvalidAnchor'
              : result.reason === 'reopen_required' ? 'agentConversation.revertReopen'
                : 'agentConversation.revertUnavailable';
      setRevertNotice({ label });
    }
  };
  const questionOwner = displayDescriptor && JSON.stringify([
    displayDescriptor.session.agentId, displayDescriptor.session.sessionId,
    displayDescriptor.run?.paneId, displayDescriptor.viewId,
  ]);
  const answerDrafts = useMemo(() => new Map<string, { text: string; option?: string }>(), [questionOwner]);
  const canOpenAnswer = !!questionOwner && canSendConversation(displayDescriptor?.capabilities);
  const history = useMemo(() => conversationQuestionHistory(conversation.items), [conversation.items]);
  const review = reviewTarget?.owner !== questionOwner ? null : reviewTarget.question
    ? history.byQuestion.get(reviewTarget.question.id) ?? [reviewTarget.question]
    : history.byReply.get(reviewTarget.replyKey!);
  const showReview = (target: { question: ConversationQuestion } | { replyKey: string }) => {
    if (questionTarget) return;
    onOpenTool?.();
    setReviewTarget({ owner: questionOwner, ...target });
  };
  useEffect(() => {
    if (reviewTarget && !review) setReviewTarget(null);
  }, [reviewTarget, review]);
  useBackButton(!!review, () => setReviewTarget(null));
  const canSubmitAnswer = !displayOnly && canSendConversation(conversation.descriptor?.capabilities);
  const questionAttempt = (id: string) => conversation.localSubmissions?.find((entry) =>
    entry.clientRequestId === questionSubmissionId(id));
  const questionStatus = (question: ConversationQuestion) => {
    if (question.answered || history.byQuestion.has(question.id)) return 'agentConversation.answered' as const;
    const id = questionSubmissionId(question.id);
    const attempt = questionAttempt(question.id);
    if (queueItems.some((entry) => entry.id === id || entry.requestId === id)
      || (attempt?.owner === 'queue' && attempt.status === 'accepted')) return 'agentConversation.answerQueued' as const;
    if (attempt?.status === 'accepted' || conversation.submissionReceipts?.some((entry) => entry.id === id)) {
      return 'chat.outgoing.sent' as const;
    }
    if (attempt?.status === 'unknown') return 'chat.outgoing.unknown' as const;
    if (attempt?.status === 'sending') return 'chat.outgoing.sending' as const;
    return null;
  };
  const canKeepAnswerOpen = (status: ReturnType<typeof questionStatus>): boolean =>
    !status || status === 'chat.outgoing.unknown' || status === 'chat.outgoing.sending';
  const selectedQuestion = questionTarget && questionTarget.owner === questionOwner
    ? messages.flatMap((message) => message.questions ?? []).find((q) =>
      q.id === questionTarget.question.id) ?? questionTarget.question
    : null;
  const openQuestion = selectedQuestion && canKeepAnswerOpen(questionStatus(selectedQuestion)) ? selectedQuestion : null;
  const openQuestionAttempt = openQuestion ? questionAttempt(openQuestion.id) : undefined;
  useEffect(() => {
    if (questionTarget && !openQuestion) setQuestionTarget(null);
  }, [questionTarget, openQuestion]);
  useBackButton(!!openQuestion, () => setQuestionTarget(null));
  const visibleMessageCount = messages.filter((message) => (
    message.type !== 'thinking' && message.type !== 'plan'
  )).length;
  visibleMessageCountRef.current = visibleMessageCount;
  const historicalPlans = useMemo(() => {
    const latest = new Map<string, TranscriptMessage>();
    const lastAnswerIndex = new Map<string, number>();
    messages.forEach((message, index) => {
      if (message.type === 'plan' && message.turnId && conversationPlanSteps(message).length) {
        latest.set(message.turnId, message);
      }
      if (message.type === 'text' && message.role === 'assistant' && message.turnId) {
        lastAnswerIndex.set(message.turnId, index);
      }
    });
    const byAnswerIndex = new Map<number, TranscriptMessage>();
    for (const [turnId, plan] of latest) {
      const answerIndex = lastAnswerIndex.get(turnId);
      if (answerIndex !== undefined) byAnswerIndex.set(answerIndex, plan);
    }
    return byAnswerIndex;
  }, [messages]);
  const outgoingByKey = useMemo(() => new Map(conversation.items.flatMap((item) => (
    item.outgoing ? [[item.key, item.outgoing] as const] : []
  ))), [conversation.items]);
  // Outgoing user rows stay provisional until their durable handoff is observed. They are delivery state,
  // not proof that the Agent is working; failed/unknown sends must never leave a permanent typing wave.
  const timelineWorking = working || conversation.items.some((value) => (
    value.provisional && !value.outgoing
  ));
  const runningTools = useMemo(
    () => runningConversationTools(messages, timelineWorking),
    [messages, timelineWorking],
  );
  const { timestamped, interrupted } = useMemo(
    () => timeStampedIndices(messages, timelineWorking),
    [messages, timelineWorking],
  );
  const rowKey = (message: TranscriptMessage): string => (
    typeof message.conversationAnchorId === 'string' && message.conversationAnchorId
      ? message.conversationAnchorId : messageIdentity(message)
  );
  const menuMessage = desktop && messageMenu ? messages.find(message => rowKey(message) === messageMenu) : undefined;
  useEffect(() => { if (!menuMessage) setMessageMenu(null); }, [menuMessage]);
  const sheetMessage = sheetKey == null ? null : messages.find((message) => (
    message.type === 'tool' && messageIdentity(message) === sheetKey
  )) ?? null;
  useEffect(() => {
    if (sheetKey != null && !sheetMessage) setSheetKey(null);
  }, [sheetKey, sheetMessage]);
  useBackButton(sheetKey != null, () => setSheetKey(null));
  const consumeCompletedEntry = useCallback((request: number): void => {
    if (request <= 0 || completedEntryConsumedRef.current === request) return;
    completedEntryConsumedRef.current = request;
    setShowEntrySpinner(false);
    onCompletedEntryConsumed?.(request);
  }, [onCompletedEntryConsumed]);
  const completedEntryPending = completedEntryRequest > 0
    && completedEntryConsumedRef.current !== completedEntryRequest;
  const completedEntryCanonicalReady = conversation.canonicalReady !== false;
  useEffect(() => {
    if (!completedEntryPending || conversation.status !== 'ready' || !completedEntryCanonicalReady
      || completedEntryRefreshRef.current.has(completedEntryRequest)) return;
    completedEntryRefreshRef.current.add(completedEntryRequest);
    const settle = (): void => {
      completedEntryRefreshSettledRef.current.add(completedEntryRequest);
      setCompletedEntryRefreshSettled((value) => value + 1);
    };
    if (!conversation.loadLatest) {
      completedEntryRefreshFailedRef.current.add(completedEntryRequest);
      settle();
      return;
    }
    void conversation.loadLatest({ force: true }).catch(() => {
      completedEntryRefreshFailedRef.current.add(completedEntryRequest);
    }).finally(settle);
  }, [completedEntryCanonicalReady, completedEntryPending, completedEntryRequest,
    conversation.loadLatest, conversation.status]);
  const completedEntryRows = messages.map((message) => ({
    key: rowKey(message),
    durableAssistantText: message.type === 'text' && message.role === 'assistant'
      && message.completed !== false,
  }));
  const completedEntryRefreshed = completedEntryRefreshSettledRef.current.has(completedEntryRequest);
  const completedEntryRefreshFailed = completedEntryRefreshFailedRef.current.has(completedEntryRequest);
  const completedEntryResolution = completedEntryPending && conversation.status === 'ready'
    && completedEntryCanonicalReady && completedEntryRefreshed
    ? completedEntryRefreshFailed || conversation.atLatest === false
      ? { kind: 'fallback' as const }
      : completedEntryAnchor(completedEntryRows)
    : null;
  const locatingCompletedEntry = completedEntryPending && conversation.status === 'ready'
    && completedEntryCanonicalReady && !completedEntryRefreshed;

  const pinToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
      lastScrollTopRef.current = element.scrollTop;
    }
    setAtBottom(true);
  }, []);
  const latestToast = useToast();
  // Discovery may replace the callback without changing the displayed conversation.
  const latestJump = useRef(0);
  useLayoutEffect(() => () => {
    latestJump.current++;
    latestToast.dismiss();
  }, [displayDescriptor?.session.agentId, displayedRun?.paneId, sessionId, latestToast]);
  useEffect(() => { if (atLatestWindow) latestToast.dismiss(); }, [latestToast, atLatestWindow]);
  const scrollToBottom = useCallback(async (manual = false): Promise<void> => {
    const { atLatest, loadLatest } = conversationRef.current;
    if (manual && atLatest === false) {
      // Keep the current reading anchor until a requested replacement page arrives.
      const request = ++latestJump.current;
      latestToast.dismiss();
      try {
        if (!loadLatest) throw new Error('Latest page unavailable');
        await loadLatest();
      } catch (error) {
        if (request === latestJump.current
          && conversationRef.current.atLatest === false && !(error instanceof UnauthorizedError)) {
          latestToast.error(t('agentConversation.latestFailed'));
        }
        return;
      }
      if (request !== latestJump.current || !scrollRef.current) return;
    }
    if (completedEntryRequest > 0) consumeCompletedEntry(completedEntryRequest);
    rememberPosition(null);
    pinToBottom();
    if (!manual && atLatest === false) {
      void loadLatest?.().catch(() => { /* Background following can retry on the next update. */ });
    }
  }, [completedEntryRequest, consumeCompletedEntry, latestToast, rememberPosition, pinToBottom]);
  const requestOlder = useCallback((): void => {
    const element = scrollRef.current;
    const firstKey = conversation.items[0]?.key;
    if (!element || !firstKey || !conversation.hasMore || conversation.loadingOlder
      || requestInFlightRef.current) return;
    rememberPosition(element);
    requestInFlightRef.current = true;
    olderRequestVisibleCountRef.current = visibleMessageCountRef.current;
    olderRequestFirstKeyRef.current = firstKey;
    setPageError(null);
    void conversation.loadOlder().catch(() => {
      setPageError(t('agentConversation.loadOlderFailed'));
    }).finally(() => {
      requestInFlightRef.current = false;
      setSettledRequest((value) => value + 1);
    });
  }, [conversation, rememberPosition]);

  const readEntry = useCallback((target: Parameters<typeof positionCompletedEntry>[1], inset?: number) => {
    const element = scrollRef.current;
    if (!element) return false;
    const positionedTop = positionCompletedEntry(element, target, inset);
    if (positionedTop == null) return false;
    rememberPosition(element);
    lastScrollTopRef.current = positionedTop;
    setAtBottom(withinBottomJumpThreshold(element));
    return true;
  }, [rememberPosition]);
  useLayoutEffect(() => {
    if (!completedEntryPending || completedEntryResolution?.kind !== 'target') return;
    if (readEntry(completedEntryResolution)) consumeCompletedEntry(completedEntryRequest);
  }, [completedEntryPending, completedEntryRequest, completedEntryResolution,
    consumeCompletedEntry, conversation.items, readEntry]);
  useEffect(() => {
    if (!completedEntryPending || completedEntryResolution?.kind !== 'fallback') return;
    consumeCompletedEntry(completedEntryRequest);
  }, [completedEntryPending, completedEntryRequest, completedEntryResolution, consumeCompletedEntry]);
  useEffect(() => {
    if (!locatingCompletedEntry) {
      setShowEntrySpinner(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setShowEntrySpinner(true), HISTORY_SPINNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [locatingCompletedEntry]);
  const syncTranscriptPosition = useCallback((afterPatch = false) => {
    const element = scrollRef.current;
    if (!element || pointerGestureActiveRef.current) return;
    const anchor = positionRef.current;
    if (anchor === 'following') return pinToBottom();
    if (anchor && element.contains(anchor.row)) {
      // Correct only the remaining displacement after native scroll anchoring.
      const { viewportTop, block, delta, scrolled, scrollOnly } = anchorMotion(element, anchor);
      if (!afterPatch && scrolled && scrollOnly) {
        rememberPosition(element);
      } else if (scrolled || Math.abs(delta) >= 1) {
        if (Math.abs(delta) >= 1) element.scrollTop += delta;
        if (block) anchor.offset = anchor.row.getBoundingClientRect().top - viewportTop;
        anchor.scrollTop = element.scrollTop;
        lastScrollTopRef.current = element.scrollTop;
      }
    } else rememberPosition(element);
    setAtBottom(withinBottomJumpThreshold(element));
  }, [rememberPosition, pinToBottom]);
  useLayoutEffect(() => {
    syncTranscriptPosition(true);
    return () => {
      // Native scrolling can precede its event. Capture that movement against
      // the old Markdown so the upcoming reflow correction never undoes it.
      const element = scrollRef.current;
      const anchor = positionRef.current;
      if (anchor && anchor !== 'following' && !pointerGestureActiveRef.current && element
        && element.scrollTop !== anchor.scrollTop && element.contains(anchor.row)
        && anchorMotion(element, anchor).scrollOnly) rememberPosition(element);
    };
  }, [conversation.items, locatingCompletedEntry, rememberPosition, syncTranscriptPosition]);
  useEffect(() => {
    // Pagination counts normalized items, while tool results are intentionally latent in the
    // transcript. If a page adds only those hidden rows, there is no new DOM height to generate
    // another top-edge scroll event; keep walking the cursor while the reader is still at the top.
    const before = olderRequestVisibleCountRef.current;
    const beforeFirstKey = olderRequestFirstKeyRef.current;
    if (before === null || beforeFirstKey === null || conversation.loadingOlder || requestInFlightRef.current) return;
    if (conversation.items[0]?.key === beforeFirstKey) {
      if (pageError || !conversation.hasMore) {
        olderRequestVisibleCountRef.current = null;
        olderRequestFirstKeyRef.current = null;
      }
      return;
    }
    const element = scrollRef.current;
    if (!element || pageError || !conversation.hasMore
      || element.scrollTop > HISTORY_TOP_TRIGGER_PX) {
      olderRequestVisibleCountRef.current = null;
      olderRequestFirstKeyRef.current = null;
      return;
    }
    olderRequestVisibleCountRef.current = null;
    olderRequestFirstKeyRef.current = null;
    if (visibleMessageCount <= before) requestOlder();
  }, [conversation.hasMore, conversation.items, conversation.loadingOlder, pageError,
    requestOlder, settledRequest, visibleMessageCount]);
  useEffect(() => {
    if (followLatestRequest > 0) scrollToBottom();
  }, [followLatestRequest, scrollToBottom]);
  useEffect(() => {
    if (!conversation.loadingOlder) {
      setShowHistorySpinner(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setShowHistorySpinner(true), HISTORY_SPINNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [conversation.loadingOlder]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !conversation.hasMore || !conversation.items.length) {
      setHistoryFitsViewport(false);
      return undefined;
    }
    const measure = (): void => {
      setHistoryFitsViewport(element.clientHeight > 0 && element.scrollHeight <= element.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [conversation.hasMore, conversation.items]);

  const onTranscriptScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const movement = element.scrollTop - lastScrollTopRef.current;
    lastScrollTopRef.current = element.scrollTop;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const atEnd = distance <= BOTTOM_REJOIN_PX;
    // A shrinking diagram can clamp the viewport to the bottom without a gesture.
    const movingUp = !atEnd && movement < -1;
    if (atLatestWindow && atEnd && movement > 1 && Date.now() - lastScrollGestureAtRef.current < 5_000) {
      rememberPosition(null);
    } else if (movingUp || positionRef.current !== 'following') {
      rememberPosition(element);
    }
    setAtBottom(distance <= BOTTOM_JUMP_THRESHOLD_PX);
    if (movingUp && element.scrollTop <= HISTORY_TOP_TRIGGER_PX) requestOlder();
  };

  const endTranscriptGesture = () => {
    pointerGestureActiveRef.current = false;
    copy.cancel();
    if (positionRef.current === 'following') scrollToBottom();
    else syncTranscriptPosition(); // Apply layout shifts deferred while the reader was holding a message.
  };

  const onOutputLinkClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const anchor = event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>('.chat-md a') : null;
    if (!anchor || !event.currentTarget.contains(anchor)) return;
    event.preventDefault();
    event.stopPropagation();
    const link = outputLinkFromAnchor(anchor);
    if (displayOnly || !link || !onDocLinkTap) return;
    onDocLinkTap(link, event.clientX ?? 0, event.clientY ?? 0);
  };

  const activeAssistant = [...messages].reverse().find((message) => (
    message.type === 'text' && message.role === 'assistant' && message.streaming === true
  ));
  const liveCompacting = activity === 'compacting';
  const showTyping = !liveCompacting && runningTools.size === 0 && (
    (activeAssistant && !activeAssistant.text)
      || (timelineWorking && !activeAssistant)
  );

  const canonicalReady = conversation.canonicalReady
    ?? (conversation.status !== 'loading' && conversation.status !== 'reconnecting');
  const loading = !canonicalReady && conversation.status !== 'error';
  const empty = conversation.status === 'ready' && visibleMessageCount === 0
    && !timelineWorking && !liveCompacting;
  const reconnecting = conversation.status === 'reconnecting';
  const unavailable = conversation.status === 'error';
  const connectionNotice = unavailable
    ? t('agentConversation.unavailable') : t('agentConversation.reconnecting');
  const reconnectingEmpty = canonicalReady && reconnecting && visibleMessageCount === 0;
  const reloadRequired = conversation.descriptor?.implementation?.reloadRequired === true;
  const hasTimeline = canonicalReady && (visibleMessageCount > 0 || timelineWorking
    || liveCompacting || conversation.hasMore
    || conversation.loadingOlder || !!pageError || reloadRequired) && !locatingCompletedEntry;
  // The lazy typesetter and inline diagrams finish after the message layout.
  const syncMarkdownLayout = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    syncTranscriptPosition();
    if (conversation.hasMore) setHistoryFitsViewport(element.clientHeight > 0 && element.scrollHeight <= element.clientHeight);
  }, [conversation.hasMore, syncTranscriptPosition]);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.addEventListener(MATH_RENDERED, syncMarkdownLayout);
    const stop = observeConversationColumn(element, syncMarkdownLayout);
    return () => {
      stop?.();
      element.removeEventListener(MATH_RENDERED, syncMarkdownLayout);
    };
  }, [hasTimeline, syncMarkdownLayout]);

  return (<>
    <div className="chat-view agent-conversation-view" ref={viewRef} onClick={onOutputLinkClick}
      onPointerDown={copy.onPointerDown} onPointerMove={copy.onPointerMove}
      onPointerUp={(event) => {
        copy.onPointerUp(event);
        pointerGestureActiveRef.current = false;
      }}
      onPointerCancel={(event) => {
        copy.onPointerCancel(event);
        pointerGestureActiveRef.current = false;
      }}
      onPointerLeave={(event) => {
        copy.onPointerLeave(event);
        pointerGestureActiveRef.current = false;
      }}
      onScrollCapture={copy.onScroll}
      onClickCapture={copy.onClickCapture}>
      {hasTimeline ? <div className="chat-scroll" ref={scrollRef}
        onLoadCapture={(event) => {
          // Inline diagrams acquire their final height after the message update.
          const element = event.currentTarget;
          if (!(event.target instanceof HTMLImageElement) || !element.contains(event.target)) return;
          syncMarkdownLayout();
        }}
        onPointerUp={endTranscriptGesture}
        onPointerCancel={endTranscriptGesture}
        onPointerLeave={endTranscriptGesture}
        onWheel={(event) => {
          lastScrollGestureAtRef.current = Date.now();
          if (event.deltaY < 0) {
            enterReadingMode();
            if ((scrollRef.current?.scrollTop ?? Infinity) <= HISTORY_TOP_TRIGGER_PX) requestOlder();
          }
        }}
        onScroll={onTranscriptScroll}>
        {reloadRequired && (
          <div className="chat-turn-notice is-warning" role="status"
            data-conversation-copy-root data-conversation-copy-id="conversation:reload-required">
            {t('agentConversation.reloadRequired')}
          </div>
        )}
        {(conversation.hasMore || conversation.loadingOlder || pageError) && (
          <div className="chat-history-slot">
            {showHistorySpinner && conversation.loadingOlder && (
              <HistoryActivityIndicator label={t('chat.historyPulling')} />
            )}
            {pageError && (
              <button type="button" className="chat-history-retry" onClick={requestOlder}
                data-conversation-copy-root data-conversation-copy-id="conversation:history-error">
                {t('agentConversation.loadOlderFailed')}
              </button>
            )}
            {historyFitsViewport && conversation.hasMore && !conversation.loadingOlder && !pageError && (
              <button type="button" className="chat-history-load" onClick={requestOlder}>
                {t('agentConversation.loadOlder')}
              </button>
            )}
          </div>
        )}
        {messages.map((message, index) => {
          if (message.type === 'thinking' || message.type === 'plan') return null;
          const key = rowKey(message);
          const actionable = desktop && message.type === 'text' && !!message.text && !message.streaming && !message.questions;
          const plan = historicalPlans.get(index);
          const outgoing = outgoingByKey.get(key);
          return (
            <div key={key} className="chat-entry-row" data-completed-entry-key={key}
              data-desktop-message={desktop ? (atLatestWindow ? 'current' : 'history') : undefined}
              onContextMenu={actionable ? event => {
                if (window.getSelection()?.toString() || (event.target as Element).closest('a,pre,button,input,textarea')) return;
                event.preventDefault();
                setMessageMenu(key);
              } : undefined}
              data-message-role={message.type === 'text' ? message.role : undefined}>
              {message.questions ? message.questions.map((question) => {
                const status = questionStatus(question);
                const attempt = questionAttempt(question.id);
                const answerAction = attempt?.retryExpired ? 'chat.outgoing.retryUnknown'
                  : status ? 'chat.outgoing.retry' : 'agentConversation.answer';
                return <div key={question.id}>
                  <div className="chat-bubble chat-them" data-conversation-copy-root
                    data-conversation-copy-id={question.id}>{question.prompt}</div>
                  {status === 'agentConversation.answered' ? (
                    <button type="button" className="chat-gate-btn chat-answered-btn"
                      aria-label={t(status) + ' ' + question.prompt} onClick={() => showReview({ question })}>
                      <CheckIcon />{t(status)}
                    </button>
                  ) : status && <div className="chat-optimistic-state">
                    <span role="status">{t(status)}</span>
                  </div>}
                  {canOpenAnswer && questionOwner && (status === null || status === 'chat.outgoing.unknown')
                    && <button type="button" className="chat-gate-btn"
                      aria-label={t(answerAction) + ' ' + question.prompt}
                      onClick={() => {
                        if (questionTarget?.question.id === question.id) return;
                        setReviewTarget(null);
                        onOpenTool?.();
                        const draft = answerDrafts.get(question.id);
                        setQuestionTarget({ owner: questionOwner, question,
                          initialText: status ? attempt?.text ?? '' : draft?.text ?? '',
                          ...(!status && draft?.option ? { initialOption: draft.option } : {}) });
                      }}>
                      {t(answerAction)}
                    </button>}
                </div>;
              }) : <ConversationEntry message={message} running={runningTools.has(message)} copyId={key}
                {...(history.byReply.has(key) ? { onReview: () => showReview({ replyKey: key }) } : {})}
                fontSize={conversationFontSize}
                {...(scheduledClock === undefined ? {} : { scheduledClock })}
                {...(onScheduleRecovery && conversation.descriptor?.capabilities.sendable ? { onScheduleRecovery } : {})}
                renderTool={(toolMessage, toolRunning) => toolMessage.tool && (
                  <ToolChip tool={toolMessage.tool} running={toolRunning}
                    copyId={key}
                    onOpen={() => { onOpenTool?.(); setSheetKey(messageIdentity(toolMessage)); }} />
                )}
                renderGoal={(goalMessage) => goalMessage.goal && (
                  <ConversationGoalCard goal={goalMessage.goal} event={goalMessage.event ?? null}
                    onOpen={(goal) => { onOpenTool?.(); setGoalSheet(goal); }} />
                )}
                {...(!displayOnly ? {downloadResource: conversation.downloadResource} : {})}
                onOpenCompaction={(detail) => { onOpenTool?.(); setCompactionDetail(detail); }} />}
              {actionable && message.role === 'user' && <button type="button" className="chat-user-menu chat-copy-ignore"
                aria-label={t('common.more')} aria-haspopup="dialog" onClick={() => setMessageMenu(key)}>•••</button>}
              {timestamped.has(index) && <MessageFooter key={message.turnId} message={message}
                prompt={answerPrompts.get(key) ?? (firstTurn && firstTurn === message.turnId
                  ? conversation.resolveAnswerPrompt?.bind(null, key) : undefined)}
                interrupted={interrupted.has(index)} />}
              {outgoing && (
                <div className={`chat-optimistic-state is-${outgoing.status}`}>
                  <span role="status">{t(outgoing.status === 'sending'
                    ? 'chat.outgoing.sending'
                    : outgoing.status === 'accepted'
                      ? 'chat.outgoing.sent'
                      : outgoing.status === 'unknown'
                        ? 'chat.outgoing.unknown' : 'chat.outgoing.failed')}</span>
                  {!outgoing.sourceLocked && (outgoing.status === 'failed' || outgoing.status === 'unknown')
                    && conversation.retryOutgoing && (
                    <button type="button"
                      aria-label={t(outgoing.status === 'unknown'
                        ? 'chat.outgoing.retryUnknown' : 'chat.outgoing.retry')}
                      onClick={() => {
                        setOutgoingCheckError(null);
                        const queriedView = questionOwner;
                        void conversation.retryOutgoing?.(outgoing.clientRequestId).catch(() => {
                          const current = conversationRef.current.displayDescriptor ?? conversationRef.current.descriptor;
                          const currentView = current && JSON.stringify([
                            current.session.agentId, current.session.sessionId, current.run?.paneId, current.viewId,
                          ]);
                          if (currentView === queriedView) setOutgoingCheckError(outgoing.clientRequestId);
                        });
                      }}>
                      {t(outgoing.status === 'unknown'
                        ? 'chat.outgoing.retryUnknown' : 'chat.outgoing.retry')}
                    </button>
                  )}
                  {outgoingCheckError === outgoing.clientRequestId && <span role="status">{t('chat.sendUnknown')}</span>}
                </div>
              )}
              {plan && <ConversationPlanSummary plan={plan} onOpen={() => { onOpenTool?.(); setPlanSheet(plan); }} />}
            </div>
          );
        })}
        {liveCompacting && <div className="chat-compacting" aria-live="polite">
          <span className="chat-compacting-label">{t('chat.compacting.live')}</span>
          <TypingDots />
        </div>}
        {showTyping && <TypingIndicator />}
        {(reconnecting || unavailable) && (
          <div className="agent-conversation-reconnecting" role="status"
            data-conversation-copy-root data-conversation-copy-id="conversation:connection">
            {connectionNotice}
          </div>
        )}
      </div> : (
        <div className="agent-conversation-state">
          {(loading || (locatingCompletedEntry && showEntrySpinner))
            && <LensBoot hint={t('common.loading')} />}
          {empty && <div className="chat-new">{t('agentConversation.empty')}</div>}
          {reconnectingEmpty && (
            <div className="agent-conversation-reconnecting" role="status"
              data-conversation-copy-root data-conversation-copy-id="conversation:connection-empty">
              {t('agentConversation.reconnecting')}
            </div>
          )}
          {unavailable && (
            <div className="agent-conversation-reconnecting" role="status"
              data-conversation-copy-root data-conversation-copy-id="conversation:unavailable">
              {t('agentConversation.unavailable')}
            </div>
          )}
        </div>
      )}
      {copy.ui && (
        <OverlayPortal className="conversation-copy-overlay">
          <ConversationCopyControls ui={copy.ui} dragging={copy.dragging} calloutRef={copy.calloutRef}
            onCopy={() => void copy.copy()} onSelectAll={copy.selectAll}
            allSelected={copy.allSelected}
            {...(canRevert ? { onRevert: () => {
              copy.dismiss();
              onOpenTool?.();
              setRevertCandidate({ ...revertHistory, messageId: selectedRevertMessage });
            } } : {})}
            {...(onAddToComposer ? { onAddToComposer: copy.addToComposer } : {})} />
        </OverlayPortal>
      )}
      {hasTimeline && <AnswerStartHint key={sessionId} scrollRef={scrollRef}
        onJump={key => readEntry({ kind: 'target', key, edge: 'start' }, 8)} />}
      {(!atBottom || !atLatestWindow) && (
        <button type="button" className="chat-jump new-output" aria-label={t('chat.scroll.latest')}
          onPointerDown={(event) => {
            if (shouldKeepKeyboard(document.activeElement)) event.preventDefault();
          }}
          onClick={() => { void scrollToBottom(true); }}><ArrowUpToLineIcon />{t(atLatestWindow
            ? 'chat.scroll.bottom' : 'chat.scroll.reloadLatest')}</button>
      )}
      {compactionDetail && (
        <CompactionDetail value={{
          ...(compactionDetail.summary ? { summary: compactionDetail.summary } : {}),
          ...(compactionDetail.summaryTruncated ? { truncated: true } : {}),
        }} onClose={() => setCompactionDetail(null)} />
      )}
      {(sheetMessage?.tool || planSheet || goalSheet) && <DesktopOverlayPortal>
        {sheetMessage?.tool && <ToolSheet sheetRef={toolSheetRef}
          onAuthFail={onAuthFail} tool={sheetMessage.tool} running={runningTools.has(sheetMessage)}
          copyId={`tool-sheet:${sheetKey}`}
          onClose={() => setSheetKey(null)} />}
        <ConversationPlanSheet plan={planSheet} onClose={() => setPlanSheet(null)} />
        <ConversationGoalSheet goal={goalSheet} onClose={() => setGoalSheet(null)} />
      </DesktopOverlayPortal>}
      {menuMessage && <OverlayPortal>
        <ActionSheet open title={t('common.more')} onClose={() => setMessageMenu(null)} actions={[
          { key: 'copy', label: t('common.copy'), onClick: async () => {
            setMessageMenu(null);
            if (await copyText(menuMessage.text ?? '')) latestToast.success(t('common.copied'));
            else latestToast.error(t('common.copyFailed'));
          } },
          ...(revertAllowed && menuRevertMessage ? [{
            key: 'revert', label: t('agentConversation.revert'), onClick: () => {
              setMessageMenu(null);
              onOpenTool?.();
              setRevertCandidate({ ...revertHistory, messageId: menuRevertMessage });
            },
          }] : []),
        ]} />
      </OverlayPortal>}
      {revertCandidate && <OverlayPortal>
        <dialog ref={revertDialog} className="settings-confirm-backdrop cc-queue-dialog-backdrop cc-revert-modal"
          role="alertdialog" aria-modal="true" aria-label={t('agentConversation.revert')}
          aria-describedby={revertDescriptionId} onClick={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget) closeRevert();
          }} onCancel={(event) => {
            event.preventDefault();
            closeRevert();
          }}>
          <div className="settings-confirm cc-confirm-dialog">
            <h2>{t('agentConversation.revert')}</h2>
            <div id={revertDescriptionId} className="cc-revert-description">
              <p>{t('agentConversation.revertIntro')}<strong>{t('agentConversation.revertScope')}</strong></p>
              <p><strong>{t('agentConversation.revertIrreversible')}</strong></p>
              <p><strong>{t('agentConversation.revertFilesUnchanged')}</strong></p>
              {displayedRun?.sessionId && getConversationDraft(displayedRun.agentId, displayedRun.sessionId) &&
                <p><strong>{t('agentConversation.revertDraftWarning')}</strong></p>}
            </div>
            <div className="settings-confirm-actions">
              {reverting
                ? <p ref={revertProgress} className="cc-revert-progress" role="status" tabIndex={-1}>{t('agentConversation.reverting')}</p>
                : <>
                    <button type="button" onClick={closeRevert}>{t('common.cancel')}</button>
                    <button type="button" className="danger" onClick={() => void confirmRevert()}>{t('agentConversation.revertConfirm')}</button>
                  </>}
            </div>
          </div>
        </dialog>
      </OverlayPortal>}
      {revertNotice && <OverlayPortal>
        <div className="doc-toast workspace-toast revert-notice" role="status">
          <span>{t(revertNotice.label)}</span>
          {revertNotice.original && <button type="button" onClick={() => {
            const original = revertNotice.original!;
            void copyText(original).then((copied) => setRevertNotice((current) => current !== revertNotice ? current
              : copied ? null : { label: 'agentConversation.revertCopyFailed', original }));
          }}>{t('agentConversation.revertCopy')}</button>}
          {!revertNotice.original && <button type="button" onClick={() => setRevertNotice(null)}>
            {t('common.close')}
          </button>}
        </div>
      </OverlayPortal>}
    </div>
    {/* On touch layouts both sheets cover the conversation page, including the composer. */}
    {review && <InteractionForm review={review} onClose={() => setReviewTarget(null)} />}
    {openQuestion && questionTarget && <InteractionForm key={openQuestion.id} busy={conversation.sending}
      initialText={questionTarget.initialText ?? ''}
      {...(questionTarget.initialOption ? { initialOption: questionTarget.initialOption } : {})}
      onClose={() => setQuestionTarget(null)}
      onDraft={(draft) => answerDrafts.set(openQuestion.id, draft)}
      {...(openQuestionAttempt?.status === 'unknown' ? { lockedText: openQuestionAttempt.text } : {})}
      checkingDelivery={openQuestionAttempt?.retryExpired === true}
      conversationQuestion interaction={{
        id: openQuestion.id, type: openQuestion.options?.length ? 'select' : 'text',
        intent: 'input_request', prompt: openQuestion.prompt,
        ...(openQuestion.options?.length ? { allowOther: true,
          options: openQuestion.options.map((label, index) => ({ id: String(index), label })) } : {}),
      }}
      onRespond={async (value) => {
        if (value.type !== 'cancel') {
          const answer = value.type === 'text' ? value.text : value.type === 'selection'
            ? openQuestion.options?.[Number(value.optionIds[0])] : undefined;
          if (!answer || !canKeepAnswerOpen(questionStatus(openQuestion))) return;
          if (!canSubmitAnswer) throw new Error('Answer submission is temporarily unavailable');
          await conversation.send(answer, { questionId: openQuestion.id });
          answerDrafts.delete(openQuestion.id);
        }
        setQuestionTarget((current) => current === questionTarget ? null : current);
      }} />}
  </>);
}
