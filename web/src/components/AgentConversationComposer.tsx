import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { IdeaButton } from '../features/ideas/IdeaButton.js';
import { observeConversationColumn } from './conversationColumn.js';
import type { ScheduledClock } from '../scheduledMessagesPresentation.js';
import type { ConversationRecovery } from '../agentConversationTypes.js';
import { scheduledRecoveryTime } from '../scheduledMessagesPresentation.js';
import type { ScheduledMessageInitialDraft } from './ScheduledMessagesSheet.js';
import { useScheduledMessagesSnapshot } from '../hooks/useScheduledMessagesSnapshot.js';
import ScheduledMessagesSheet from './ScheduledMessagesSheet.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isDraftSendKey, isImeKey } from '../keyboardEvent.js';
import { ArrowUpIcon, ScheduledSendIcon, GearIcon, PlusIcon, StopIcon } from './icons.jsx';
import { t } from '../i18n';
import {
  ConversationSendError,
  canSendConversation,
  isConversationDeliveryUnknown,
  type AgentConversationController,
} from '../hooks/useAgentConversation.js';
import type { ForwardedRef, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { ServerShortcuts } from '../shortcutMerge.js';
import type { ConversationActivity } from '../agentConversationControlsApi.js';
import { DEFAULT_SERVER_SHORTCUTS, mergeShortcuts, shortcutIdentity } from '../shortcutMerge.js';
import { applyShortcutLayout, loadShortcutLayout } from '../shortcutLayout.js';
import { loadFavs } from '../favStore.js';
import CmdFavEditor from './CmdFavEditor.jsx';
import MicButton from './MicButton.jsx';
import { usePushToTalk } from '../voice/usePushToTalk.js';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock.js';
import { useUpload } from '../hooks/useUpload.js';
import { clipboardImages } from '../clipboard.js';
import { UPLOAD_ACCEPT } from '../uploadTypes.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { isConversationComposerCardPointerTarget } from '../conversationOverlayBoundary.js';
import { softKeyboardUp } from '../hooks/useKeyboardInset.js';
import {
  getConversationDraft,
  getConversationDraftEntry,
  appendConversationDraft,
  beginConversationDraftSend,
  canRetryConversationDraft,
  conversationRetryDeadline,
  deferConversationDraftText,
  saveConversationDraft,
  settleConversationDraftSend,
  subscribeConversationDrafts,
} from '../conversationDraftStore.js';
import type { AsrMode } from '../voice/usePushToTalk.js';

const EMPTY_DRAFT: ReturnType<typeof getConversationDraftEntry> = { text: '' };
const COMPOSER_ERROR_DISMISS_MS = 4_000;

function autoGrow(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight, 144)}px`;
}

export interface ScheduledRecoveryRequest { agentId: string; sessionId: string; tmuxSession: string; paneId: string; recovery: ConversationRecovery }

export interface AgentConversationComposerHandle {
  fill(text: string): void;
  insert?(text: string): boolean;
  restoreRevertedPrompt(run: AgentRunRef, text: string): boolean;
  openScheduledRecovery(request: ScheduledRecoveryRequest): void;
}

export interface AgentConversationComposerProps {
  agentId: string;
  sessionId: string;
  busy: boolean;
  activity?: ConversationActivity;
  desktop?: boolean;
  commandEnter?: boolean;
  conversation: AgentConversationController;
  deliveryPaused?: boolean;
  submissionScope?: string;
  pendingTarget?: boolean;
  attachmentAccess?: { key: string; allowed: boolean };
  onSendStart?: () => void;
  cwd?: string | null;
  shortcuts?: ServerShortcuts | null;
  micAvailable?: boolean;
  voiceMode?: AsrMode;
  onAuthFail?: () => void;
  sessionControl?: ReactNode;
  headerContent?: ReactNode;
  queueContent?: ReactNode;
  actionContent?: ReactNode;
  onSlashCommand?: (text: string) => Promise<boolean>;
  chatTone?: string;
  keyboardInset?: number;
  observationPaused?: boolean;
  scheduledRun?: AgentRunRef | null;
  onScheduledClock?: (clock: ScheduledClock) => void;
  tmuxSession?: string;
  paneId?: string;
}

function AgentConversationComposer({
  agentId,
  sessionId,
  busy,
  activity,
  desktop = false,
  commandEnter = false,
  conversation,
  deliveryPaused = false,
  submissionScope,
  pendingTarget = false,
  attachmentAccess,
  onSendStart,
  cwd = null,
  shortcuts = null,
  micAvailable = false,
  voiceMode = 'streaming',
  onAuthFail,
  sessionControl,
  headerContent,
  queueContent,
  actionContent,
  onSlashCommand,
  chatTone = 'dusk',
  keyboardInset = 0,
  scheduledRun = null,
  observationPaused = false,
  onScheduledClock,
  tmuxSession = '',
  paneId = '',
}: AgentConversationComposerProps, forwardedRef: ForwardedRef<AgentConversationComposerHandle>) {
  const key = `${agentId}\0${sessionId}`;
  // A retained textarea can outlive the previous pane while discovery resolves its replacement.
  const [value, setValue] = useState(() => pendingTarget ? '' : getConversationDraft(agentId, sessionId));
  const draft = useSyncExternalStore(subscribeConversationDrafts,
    () => pendingTarget ? EMPTY_DRAFT : getConversationDraftEntry(agentId, sessionId));
  const sending = !pendingTarget && conversation.sending;
  const [, updateRetryWindow] = useState(0);
  const pendingStartedAt = draft.pending?.startedAt;
  const pendingCanRetry = !!draft.pending && canRetryConversationDraft(draft.pending);
  useEffect(() => {
    if (pendingStartedAt === undefined || !pendingCanRetry) return;
    const timer = window.setTimeout(() => updateRetryWindow((value) => value + 1),
      conversationRetryDeadline(pendingStartedAt) - Date.now());
    return () => window.clearTimeout(timer);
  }, [pendingStartedAt, pendingCanRetry]);
  const sendScope = JSON.stringify([pendingTarget ? null : key, submissionScope]);
  const sendOwnerRef = useRef({ scope: sendScope });
  if (sendOwnerRef.current.scope !== sendScope) sendOwnerRef.current = { scope: sendScope };
  const sendOwner = sendOwnerRef.current;
  // Identity alone is insufficient for A → B → A or revoke → regrant. Never reuse an editing token.
  const editScope = JSON.stringify([sendScope, tmuxSession, paneId, attachmentAccess?.key,
    attachmentAccess?.allowed !== false, deliveryPaused]);
  const editOwnerRef = useRef({ scope: editScope });
  if (editOwnerRef.current.scope !== editScope) editOwnerRef.current = { scope: editScope };
  const editOwner = editOwnerRef.current;
  // Local text belongs to the displayed conversation through reconnects. Without a
  // display identity, fall back to the stricter access boundary used by commands.
  const textScope = submissionScope === undefined ? editScope : JSON.stringify([sendScope, tmuxSession, paneId]);
  const textOwnerRef = useRef({ scope: textScope });
  if (textOwnerRef.current.scope !== textScope) textOwnerRef.current = { scope: textScope };
  const textOwner = textOwnerRef.current;
  const compositionOwnerRef = useRef<typeof textOwner | null>(null);
  const localDraft = useRef<{ scope: string | undefined; text: string; owner: typeof textOwner } | null>(null);
  const saveDraft = (next: string): void => {
    if (!pendingTarget) return saveConversationDraft(agentId, sessionId, next);
    if (localDraft.current) localDraft.current.text = next;
    setValue(next);
  };
  const [submittingOwner, setSubmittingOwner] = useState<typeof editOwner | null>(null);
  const submitting = submittingOwner === editOwner;
  const [error, setError] = useState<string | null>(null);
  const [stopConfirm, setStopConfirm] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const stopDialog = useRef<HTMLDivElement>(null);
  const cancelStop = useRef<HTMLButtonElement>(null);
  const stopTrigger = useRef<HTMLButtonElement>(null);
  const stopAttempt = useRef<typeof sendOwner | null>(null);
  const closeStop = () => {
    if (!conversation.interrupting && !stopAttempt.current) setStopConfirm(false);
  };
  useModalFocusTrap({ active: stopConfirm, dialogRef: stopDialog, initialFocusRef: cancelStop,
    returnFocusRef: stopTrigger, onClose: closeStop, preventFocusScroll: true });
  const scheduledScope = { tmuxSession, paneId };
  const scheduledScopeKey = JSON.stringify([tmuxSession, paneId, agentId, sessionId]);
  const [scheduledOpen, setScheduledOpen] = useState<string | null>(null);
  const [scheduledSeed, setScheduledSeed] = useState<ScheduledMessageInitialDraft | undefined>();
  useEffect(() => { setScheduledOpen(null); setScheduledSeed(undefined); }, [tmuxSession, paneId, agentId, sessionId]);
  const [editOpen, setEditOpen] = useState(false);
  const [favs, setFavs] = useState(() => loadFavs('agent'));
  const [layout, setLayout] = useState(() => loadShortcutLayout('chat'));
  const ref = useRef<HTMLTextAreaElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  // A native picker may return after navigation or a temporary permission revoke/regrant.
  // Each boundary gets a new token; a queued batch retains the token that opened its picker.
  const uploadAccessRef = useRef({ key, scope: attachmentAccess?.key, allowed: attachmentAccess?.allowed !== false });
  if (uploadAccessRef.current.key !== key || uploadAccessRef.current.scope !== attachmentAccess?.key
    || uploadAccessRef.current.allowed !== (attachmentAccess?.allowed !== false)) {
    uploadAccessRef.current = { key, scope: attachmentAccess?.key, allowed: attachmentAccess?.allowed !== false };
  }
  const uploadPickerRef = useRef<typeof uploadAccessRef.current | null>(null);
  const tapRef = useRef({ x: 0, y: 0, moved: false, finishVoice: false });
  // iOS can dismiss the soft keyboard without blurring the textarea. Focus alone therefore cannot decide
  // whether a control tap should preserve the composer: keeping that stale focus through a sheet close can
  // reopen the keyboard. Track the last keyboard-down viewport height and preserve focus only while the
  // keyboard is physically visible (desktop keeps its established keyboard-focus behavior).
  const initialViewport = window.visualViewport;
  const keyboardViewportRef = useRef({
    width: initialViewport?.width ?? window.innerWidth,
    fullHeight: Math.max(window.innerHeight, initialViewport?.height ?? 0),
  });
  const physicalKeyboardUp = (): boolean | null => {
    const viewport = window.visualViewport;
    if (!viewport) return null;
    const baseline = keyboardViewportRef.current;
    if (Math.abs(viewport.width - baseline.width) > 40) {
      baseline.width = viewport.width;
      baseline.fullHeight = Math.max(window.innerHeight, viewport.height);
    } else {
      baseline.fullHeight = Math.max(baseline.fullHeight, window.innerHeight, viewport.height);
    }
    return softKeyboardUp(baseline.fullHeight);
  };
  const keepComposerFocus = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.target instanceof Element
      && event.target.closest('input, textarea, [contenteditable]')) return;
    const keyboardUp = physicalKeyboardUp();
    if (desktop || keyboardUp !== false) {
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (document.activeElement === ref.current) ref.current?.blur();
  };
  const draftLocked = sending || submitting || pendingCanRetry;
  // Keep the original for retry, but show it only once while the timeline or queue owns it.
  const pendingDisplayed = pendingCanRetry && conversation.localSubmissions?.some(
    (item) => item.clientRequestId === draft.pending?.id,
  );
  const displayValue = pendingDisplayed && draft.pending?.shortcut === undefined ? '' : value;
  const draftLockedRef = useRef(draftLocked);
  const submissionRef = useRef<{ owner: typeof editOwner; deferred: string; id?: string } | null>(null);
  const voiceAnchorRef = useRef<{ head: string; tail: string; owner: typeof textOwner } | null>(null);
  const mountedRef = useRef(false);
  draftLockedRef.current = draftLocked;
  const isEditCurrent = (owner: typeof editOwner): boolean => mountedRef.current && editOwnerRef.current === owner;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    if (!error) return undefined;
    const timer = window.setTimeout(() => setError(null), COMPOSER_ERROR_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [error]);
  // Restore only the newly selected session's draft, retaining the textarea and its existing focus.
  useEffect(() => {
    submissionRef.current = null;
    setSubmittingOwner(null);
    setError(null);
    stopAttempt.current = null;
    setStopConfirm(false);
    setEditOpen(false);
    autoGrow(ref.current);
  }, [sendOwner]);
  useLayoutEffect(() => {
    const local = localDraft.current;
    if (pendingTarget) {
      localDraft.current = { scope: submissionScope, text: '', owner: textOwner };
      setValue('');
      return;
    }
    localDraft.current = null;
    if (local && submissionScope !== undefined && local.scope === submissionScope) {
      if (compositionOwnerRef.current === local.owner) compositionOwnerRef.current = textOwner;
      if (local.text) {
        const current = getConversationDraftEntry(agentId, sessionId);
        if (current.pending) deferConversationDraftText(agentId, sessionId, current.pending.id, local.text);
        else saveConversationDraft(agentId, sessionId, current.text ? `${current.text}\n${local.text}` : local.text);
      }
    }
    setValue(getConversationDraft(agentId, sessionId));
  }, [draft, sendOwner]);
  const displayDescriptor = pendingTarget ? null : conversation.displayDescriptor ?? conversation.descriptor;
  const capabilities = displayDescriptor?.capabilities;
  const canSend = canSendConversation(capabilities);
  const scheduled = useScheduledMessagesSnapshot(scheduledScope, !observationPaused && !!tmuxSession && !!paneId && canSend,
    conversation.scheduleChanges, scheduledOpen === scheduledScopeKey);
  useEffect(() => {
    onScheduledClock?.({ key: scheduledScopeKey, now: scheduled.snapshot?.serverNow, sampledAt: scheduled.sampledAt });
  }, [scheduledScopeKey, scheduled.snapshot?.serverNow, scheduled.sampledAt, onScheduledClock]);
  const scheduledCount = scheduled.snapshot?.tasks.filter((task) => task.state === 'active' && task.enabled).length ?? 0;
  const scheduledExceptions = (scheduled.snapshot?.exceptions.length ?? 0) > 0;
  const scheduledLabel = [t('scheduled.title'),
    ...(scheduledCount > 0 ? [t('scheduled.shortcutActive', { count: scheduledCount })] : []),
    ...(scheduledExceptions ? [t('scheduled.shortcutExceptions')] : []),
  ].join('，');
  const sendUnavailable = displayDescriptor !== null && !canSend;
  const canInterrupt = capabilities?.interrupt === true;
  const currentActivity = activity ?? (busy ? 'working' : 'idle');

  const refreshShortcuts = (): void => {
    setFavs(loadFavs('agent'));
    setLayout(loadShortcutLayout('chat'));
  };
  useEffect(() => { if (!editOpen) refreshShortcuts(); }, [editOpen]);
  const quickReplies = applyShortcutLayout(mergeShortcuts(
    (shortcuts || DEFAULT_SERVER_SHORTCUTS).chat, favs, 'chat',
  ), layout).filter((item) => item.kind !== 'key');

  const deferText = (text: string): void => {
    const pending = getConversationDraftEntry(agentId, sessionId).pending;
    if (pending) deferConversationDraftText(agentId, sessionId, pending.id, text);
    else if (submissionRef.current?.owner === editOwner) {
      const submission = submissionRef.current;
      submission.deferred = appendConversationDraft(submission.deferred, text);
    }
  };
  const fill = useCallback((text: string, focus = true): void => {
    if (!text || !isEditCurrent(editOwner)) return;
    if (draftLockedRef.current) {
      deferText(text);
      return;
    }
    const current = pendingTarget ? localDraft.current?.text ?? '' : getConversationDraft(agentId, sessionId);
    const next = current && !/\s$/.test(current) ? `${current} ${text}` : current + text;
    voiceAnchorRef.current = null;
    saveDraft(next);
    if (focus) requestAnimationFrame(() => { if (isEditCurrent(editOwner)) ref.current?.focus(); });
  }, [agentId, sessionId, editOwner]);
  const recoveryTarget = useRef({ agentId, sessionId, tmuxSession, paneId, canSend, scheduledRun, descriptor: conversation.descriptor });
  recoveryTarget.current = { agentId, sessionId, tmuxSession, paneId, canSend, scheduledRun, descriptor: conversation.descriptor };
  const openScheduledRecovery = useCallback((request: ScheduledRecoveryRequest) => {
    const current = recoveryTarget.current;
    if (!current.canSend || !current.scheduledRun || !current.tmuxSession || !current.paneId
      || request.agentId !== current.agentId || request.sessionId !== current.sessionId
      || request.tmuxSession !== current.tmuxSession || request.paneId !== current.paneId
      || current.descriptor?.session.agentId !== current.agentId || current.descriptor.session.sessionId !== current.sessionId
      || current.scheduledRun.agentId !== current.agentId || current.scheduledRun.sessionId !== current.sessionId
      || current.scheduledRun.paneId !== current.paneId) return;
    ref.current?.blur();
    const sendAt = scheduledRecoveryTime(request.recovery.retryAt, 0);
    setScheduledSeed({ text: t('common.continue'), ...(sendAt === undefined ? {} : { sendAt }) });
    setScheduledOpen(JSON.stringify([current.tmuxSession, current.paneId, current.agentId, current.sessionId]));
  }, []);
  const restoreRevertedPrompt = useCallback((run: AgentRunRef, text: string): boolean => {
    const current = recoveryTarget.current;
    const attached = current.scheduledRun;
    if (!isEditCurrent(editOwner) || !current.canSend || !text || draftLockedRef.current
      || run.agentId !== current.agentId || run.sessionId !== current.sessionId
      || (attached ? run.paneId !== attached.paneId || run.runId !== attached.runId : run.paneId !== current.paneId)) return false;
    voiceAnchorRef.current = null;
    saveConversationDraft(current.agentId, current.sessionId, text);
    setValue(text);
    return true;
  }, [editOwner]);
  const insert = useCallback((text: string): boolean => {
    const field = ref.current;
    if (!text || !field || !isEditCurrent(editOwner) || draftLockedRef.current || recordingRef.current) return false;
    const { value: draft, selectionStart, selectionEnd } = field;
    const cursor = selectionStart + text.length;
    voiceAnchorRef.current = null;
    saveDraft(draft.slice(0, selectionStart) + text + draft.slice(selectionEnd));
    requestAnimationFrame(() => {
      if (!isEditCurrent(editOwner) || field !== ref.current) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(cursor, cursor);
      autoGrow(field);
    });
    return true;
  }, [agentId, sessionId, editOwner]);
  useImperativeHandle(forwardedRef, () => ({ fill, insert, openScheduledRecovery, restoreRevertedPrompt }),
    [fill, insert, openScheduledRecovery, restoreRevertedPrompt]);

  const insertPaths = (paths: string[]): void => {
    if (!paths.length) return;
    const first = paths[0]!;
    const dir = first.slice(0, first.lastIndexOf('/') + 1);
    const text = paths.length === 1 ? first : paths.every((path) => path.startsWith(dir))
      ? `${dir}{${paths.map((path) => path.slice(dir.length)).join(',')}}`
      : paths.join(' ');
    fill(text, !desktop);
  };
  const { upload, uploadFiles } = useUpload({
    cwd, onPaths: insertPaths, ...(onAuthFail ? { onAuthFail } : {}),
  });

  const voice = usePushToTalk({
    mode: voiceMode,
    onText: (text) => {
      const anchor = voiceAnchorRef.current;
      if (!anchor || anchor.owner !== textOwner || !mountedRef.current || textOwnerRef.current !== textOwner) return false;
      const { head, tail } = anchor;
      const next = head + text + tail;
      if (draftLockedRef.current) {
        deferText(next);
        return true;
      }
      setValue(next);
      saveDraft(next);
      return true;
    },
  });
  const recording = voice.state === 'recording' || voice.state === 'finalizing';
  const capturing = voice.state === 'recording';
  const recognizing = voice.state === 'finalizing';
  const recordingRef = useRef(recording);
  recordingRef.current = recording;
  useScreenWakeLock(recording);
  useEffect(() => {
    if (!recording || draftLockedRef.current) return;
    const anchor = voiceAnchorRef.current;
    if (!anchor || anchor.owner !== textOwner) return;
    const { head, tail } = anchor;
    const next = head + voice.partial + tail;
    setValue(next);
    saveDraft(next);
  }, [textOwner, recording, voice.partial]);
  const toggleMic = (): void => {
    if (recording) { void voice.stop(); return; }
    if (pendingTarget || draftLockedRef.current || deliveryPaused || attachmentAccess?.allowed === false) return;
    const selection = ref.current?.selectionStart ?? value.length;
    voiceAnchorRef.current = { head: value.slice(0, selection), tail: value.slice(selection), owner: textOwner };
    void voice.start();
  };

  const send = async (requestedText = value, preserveDraft = false): Promise<void> => {
    if (pendingTarget) {
      setError(t('agentConversation.reconnecting'));
      return;
    }
    const currentDraft = getConversationDraftEntry(agentId, sessionId);
    const original = (currentDraft.pending?.shortcut ?? currentDraft.text).trim();
    const previous = currentDraft.pending && (canRetryConversationDraft(currentDraft.pending)
      || requestedText.trim() === original || preserveDraft) ? currentDraft.pending : undefined;
    const text = previous ? original : requestedText.trim();
    if (!text || sendUnavailable || conversation.sending || recordingRef.current
      || submissionRef.current?.owner === editOwner) return;
    if (previous && preserveDraft) {
      // A shortcut must never retry the earlier message on the user's behalf.
      setError(t(canRetryConversationDraft(previous) ? 'chat.sendUnknown' : 'chat.quickSendRetryExpired'));
      return;
    }
    if (deliveryPaused || !conversation.descriptor) {
      setError(t('agentConversation.reconnecting'));
      return;
    }
    if (previous && !canRetryConversationDraft(previous)) {
      setError(t('chat.sendRetryExpired'));
      void conversation.retryOutgoing?.(previous.id).catch(() => {});
      return;
    }
    const submission: NonNullable<typeof submissionRef.current> = { owner: editOwner, deferred: '' };
    submissionRef.current = submission;
    const isCurrentEdit = () => isEditCurrent(submission.owner) && submissionRef.current === submission;
    const isCurrentSend = () => mountedRef.current && sendOwnerRef.current === sendOwner;
    draftLockedRef.current = true;
    setSubmittingOwner(editOwner);
    setError(null);
    try {
      const handled = !previous && onSlashCommand ? await onSlashCommand(text) : false;
      if (!isCurrentEdit()) return;
      if (handled) {
        if (!preserveDraft) saveDraft(submission.deferred);
        return;
      }
      if (!canSend) throw new Error(conversation.error || t('agentConversation.unavailable'));
      const pending = previous ?? beginConversationDraftSend(agentId, sessionId, requestedText, preserveDraft,
        conversation.descriptor.retryWindow);
      submission.id = pending.id;
      if (submission.deferred) deferConversationDraftText(agentId, sessionId, pending.id, submission.deferred);
      onSendStart?.();
      await conversation.send(text, { queueHint: currentActivity !== 'idle', clientRequestId: pending.id, retry: !!previous });
      settleConversationDraftSend(agentId, sessionId, pending.id, true);
    } catch (cause) {
      const pending = getConversationDraftEntry(agentId, sessionId).pending;
      if (submission.id && pending?.id === submission.id) {
        if (!isConversationDeliveryUnknown(cause)) settleConversationDraftSend(agentId, sessionId, submission.id, false);
        if (isCurrentSend()) {
          setError(t(cause instanceof ConversationSendError ? `chat.${cause.publicMessage ?? 'sendFailed'}` : 'chat.sendFailed'));
        }
      } else if (!submission.id && isCurrentEdit()) {
        if (submission.deferred && !preserveDraft) saveDraft(appendConversationDraft(value, submission.deferred));
        setError(cause instanceof Error && cause.message ? cause.message : t('chat.sendFailed'));
      }
    } finally {
      if (submissionRef.current === submission) {
        const pending = getConversationDraftEntry(agentId, sessionId).pending;
        draftLockedRef.current = !!pending && canRetryConversationDraft(pending);
        submissionRef.current = null;
        if (mountedRef.current) setSubmittingOwner((owner) => owner === editOwner ? null : owner);
      }
    }
  };
  const interrupt = async (): Promise<void> => {
    if (stopAttempt.current || conversation.interrupting || sendOwnerRef.current !== sendOwner) return;
    stopAttempt.current = sendOwner;
    setStopError(null);
    try {
      await conversation.interrupt();
      if (mountedRef.current && sendOwnerRef.current === sendOwner) setStopConfirm(false);
    } catch (cause) {
      if (mountedRef.current && sendOwnerRef.current === sendOwner)
        setStopError(cause instanceof Error && cause.message ? cause.message : t('chat.stopFailed'));
    } finally {
      if (stopAttempt.current === sendOwner) stopAttempt.current = null;
    }
  };
  useLayoutEffect(() => autoGrow(ref.current), [displayValue]);
  useLayoutEffect(() => observeConversationColumn(ref.current, () => autoGrow(ref.current)), []);
  const cardPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isConversationComposerCardPointerTarget(event.currentTarget, event.target)) return;
    const button = event.target instanceof Element && event.target.closest('button');
    const finishVoice = recordingRef.current && !button;
    tapRef.current = { x: event.clientX, y: event.clientY, moved: false, finishVoice };
    // During voice input the card itself is the large stop target. Prevent the textarea's native focus
    // so this gesture behaves exactly like the mic stop button instead of also opening the keyboard.
    if (finishVoice && event.cancelable) event.preventDefault();
  };
  const cardPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isConversationComposerCardPointerTarget(event.currentTarget, event.target)) return;
    if (Math.hypot(event.clientX - tapRef.current.x, event.clientY - tapRef.current.y) > 6) {
      tapRef.current.moved = true;
    }
  };
  const cardPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!isConversationComposerCardPointerTarget(event.currentTarget, event.target)) return;
    if (tapRef.current.finishVoice && !tapRef.current.moved && !(event.target instanceof Element
      && event.target.closest('button'))) void voice.stop();
  };
  const cardClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!isConversationComposerCardPointerTarget(event.currentTarget, event.target)
      || tapRef.current.finishVoice || tapRef.current.moved || (event.target instanceof Element
      && event.target.closest('button, input, textarea, [contenteditable]'))) return;
    // Focus after the complete tap so the keyboard cannot move controls under the pending click.
    ref.current?.focus({ preventScroll: true });
  };
  return (
    <div className="chat-composer agent-conversation-composer" onPointerDown={keepComposerFocus}>
      {headerContent}
      <div className="cc-quick quick-bar">
        <div className="quick-scroll">
          {tmuxSession && paneId && (conversation.descriptor === null || canSend) && <button type="button" disabled={!canSend}
            className={`quick-fix scheduled-shortcut ${scheduledExceptions ? 'scheduled-shortcut-alert' : scheduledCount > 0 ? 'scheduled-shortcut-active' : 'scheduled-shortcut-neutral'}`}
            aria-label={scheduledLabel} title={t('scheduled.shortcut')} onClick={() => { ref.current?.blur(); setScheduledSeed(undefined); setScheduledOpen(scheduledScopeKey); }}>
            <ScheduledSendIcon />{scheduledCount > 0 && <span className="scheduled-shortcut-count" aria-hidden="true">{scheduledCount}</span>}
          </button>}
          <IdeaButton />
          {quickReplies.map((item, index) => (
            <button type="button" className="quick-cmd qc-reply"
              key={`${shortcutIdentity(item)}:${index}`}
              disabled={draftLocked || recording || (item.enter === true && sendUnavailable)} onClick={() => {
                if (draftLockedRef.current || recordingRef.current
                  || (item.enter === true && sendUnavailable)) return;
                if (item.enter) { void send(item.text, true); return; }
                voiceAnchorRef.current = null;
                setValue(item.text);
                saveDraft(item.text);
                requestAnimationFrame(() => ref.current?.focus());
              }} data-direct={item.enter || undefined}>{item.text}</button>
          ))}
          <button type="button" className="quick-cmd quick-cmd-add" aria-label={t('chat.editTitle')}
            onClick={() => setEditOpen(true)}><GearIcon /></button>
        </div>
      </div>
      <input ref={uploadRef} className="browse-file-input" type="file" multiple accept={UPLOAD_ACCEPT}
        disabled={draftLocked || !uploadAccessRef.current.allowed}
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = '';
          const owner = uploadPickerRef.current;
          uploadPickerRef.current = null;
          const isCurrent = () => mountedRef.current && uploadAccessRef.current === owner && owner?.allowed === true;
          if (draftLockedRef.current || !isCurrent()) return;
          void uploadFiles(files, isCurrent);
        }} />
      {(voice.error || error || upload?.label || (draft.pending && !conversation.sending && !submitting))
        && <div className="cc-notice" role="alert">
          {voice.error || error || upload?.label || t(pendingCanRetry ? 'chat.sendUnknown' : 'chat.sendRetryExpired')}
          {draft.pending?.shortcut && !pendingDisplayed && !conversation.sending && !submitting
            && <div className="cc-notice-prompt" dir="auto">{draft.pending.shortcut}</div>}
        </div>}
      {queueContent}
      <div className={`cc-card${capturing ? ' recording' : ''}${recognizing ? ' recognizing' : ''}`}
        onPointerDown={cardPointerDown} onPointerMove={cardPointerMove} onPointerUp={cardPointerUp} onClick={cardClick}>
        <textarea ref={ref} className="cc-text" rows={2} value={displayValue}
          aria-readonly={draftLocked}
          onBeforeInput={(event) => { if (draftLocked) event.preventDefault(); }}
          placeholder={t('chat.composer.placeholder')}
          onPaste={(event) => {
            const images = clipboardImages(event.clipboardData);
            if (!images.length) return;
            event.preventDefault();
            const owner = uploadAccessRef.current;
            if (draftLockedRef.current) return;
            if (!owner.allowed) { setError(t('agentConversation.reconnecting')); return; }
            void uploadFiles(images, () => mountedRef.current && uploadAccessRef.current === owner);
          }}
          onCompositionStart={() => { compositionOwnerRef.current = textOwner; }}
          onCompositionEnd={(event) => {
            const owner = compositionOwnerRef.current;
            compositionOwnerRef.current = null;
            if (owner && owner !== textOwner) event.currentTarget.value = displayValue;
          }}
          onChange={(event) => {
            if (draftLockedRef.current || (compositionOwnerRef.current && compositionOwnerRef.current !== textOwner)) return;
            // The recording's original insertion point is stale after a manual edit.
            voiceAnchorRef.current = null;
            setValue(event.target.value);
            saveDraft(event.target.value);
            autoGrow(event.target);
          }}
          onKeyDown={(event) => {
            // On phones Enter belongs to the multiline keyboard. Desktop keeps the familiar
            // Enter-to-send / Shift+Enter-to-newline convention used by the mature Chat composer. Escape
            // only releases editor focus; stopping stays on the explicit button.
            if (desktop && event.key === 'Escape' && !isImeKey(event.nativeEvent)) {
              event.preventDefault();
              event.stopPropagation();
              ref.current?.blur();
              return;
            }
            if (!isDraftSendKey(event.nativeEvent, desktop, commandEnter)) return;
            event.preventDefault();
            if (!event.repeat) void send();
          }} />
        <div className="cc-actions">
          <div className="cc-actions-left">
            <button type="button" className="cc-attach" aria-label={t('dock.attach')}
              disabled={draftLocked}
              onClick={() => {
                if (draftLockedRef.current) return;
                if (!uploadAccessRef.current.allowed) { setError(t('agentConversation.reconnecting')); return; }
                uploadPickerRef.current = uploadAccessRef.current;
                uploadRef.current?.click();
              }}><PlusIcon /></button>
            {sessionControl}
          </div>
          <div className="cc-actions-right">
            {actionContent}
            {micAvailable && <MicButton active={capturing} recognizing={recognizing}
              waveform level={voice.level}
              disabled={voice.state === 'requesting' || (draftLocked && !recording)}
              onToggle={toggleMic} />}
            {currentActivity === 'working' && canInterrupt && (
              <button type="button" className="cc-send cc-stop" aria-label={t('chat.stop')}
                disabled={conversation.interrupting} ref={stopTrigger} onClick={() => { setStopError(null); setStopConfirm(true); }}>
                <StopIcon />
              </button>
            )}
            <button type="button" className="cc-send" aria-label={t(draft.pending && (pendingCanRetry
              || (draft.pending.shortcut ?? draft.text).trim() === value.trim())
              ? pendingCanRetry ? 'common.retry' : 'chat.outgoing.retryUnknown' : 'dock.send')}
              disabled={sendUnavailable || sending || submitting || recording || !(draft.pending?.shortcut ?? value).trim()}
              onClick={() => { void send(); }}>
              <ArrowUpIcon />
            </button>
          </div>
        </div>
      </div>
      {stopConfirm && (
        <OverlayPortal chatTone={chatTone} keyboardInset={keyboardInset}>
          <div className="settings-confirm-backdrop cc-queue-dialog-backdrop"
            onClick={closeStop}>
            <div ref={stopDialog} className="settings-confirm cc-confirm-dialog" role="alertdialog" aria-modal="true"
              aria-label={t('chat.stopTitle')} onClick={(event) => event.stopPropagation()}>
              <h2>{t('chat.stopTitle')}</h2>
              <p>{t('chat.stopBody')}</p>
              {stopError && <p role="alert">{stopError}</p>}
              <div className="settings-confirm-actions">
                <button type="button" ref={cancelStop} autoFocus disabled={conversation.interrupting}
                  onClick={closeStop}>{t('common.cancel')}</button>
                <button type="button" className="danger" disabled={conversation.interrupting}
                  onClick={() => { void interrupt(); }}>{t('chat.stop')}</button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
      {scheduledOpen === scheduledScopeKey && canSend && <OverlayPortal chatTone={chatTone} keyboardInset={keyboardInset}>
        <ScheduledMessagesSheet key={scheduledScopeKey} scope={scheduledScope} run={scheduledRun} controller={{ ...scheduled, snapshot: scheduled.sheetSnapshot }} {...(scheduledSeed ? { initialDraft: scheduledSeed } : {})} onClose={() => setScheduledOpen(null)} />
      </OverlayPortal>}
      {editOpen && <CmdFavEditor variant="chat" presets={(shortcuts || DEFAULT_SERVER_SHORTCUTS).chat}
        onChange={refreshShortcuts} onClose={() => setEditOpen(false)} />}
    </div>
  );
}

export default forwardRef<AgentConversationComposerHandle, AgentConversationComposerProps>(
  AgentConversationComposer,
);
