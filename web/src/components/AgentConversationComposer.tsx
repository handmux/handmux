import type { ConversationRecovery } from '../agentConversationTypes.js';
import { scheduledRecoveryTime } from '../scheduledMessagesPresentation.js';
import type { ScheduledMessageInitialDraft } from './ScheduledMessagesSheet.js';
import { useScheduledMessagesSnapshot } from '../hooks/useScheduledMessagesSnapshot.js';
import ScheduledMessagesSheet from './ScheduledMessagesSheet.js';
import type { AgentRunRef } from '../agentCatalog.js';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { isImeKey } from '../keyboardEvent.js';
import { ArrowUpIcon, GearIcon, PlusIcon, StopIcon, ClockIcon } from './icons.jsx';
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
  appendConversationDraft,
  mergeConversationDraftAfterFailure,
  saveConversationDraft,
} from '../conversationDraftStore.js';
import type { AsrMode } from '../voice/usePushToTalk.js';

const COMPOSER_ERROR_DISMISS_MS = 4_000;

function autoGrow(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight, 144)}px`;
}

export interface ScheduledRecoveryRequest { agentId: string; sessionId: string; tmuxSession: string; paneId: string; recovery: ConversationRecovery }

export interface AgentConversationComposerHandle {
  fill(text: string): void;
  restoreRevertedPrompt(run: AgentRunRef, text: string): boolean;
  openScheduledRecovery(request: ScheduledRecoveryRequest): void;
}

export interface AgentConversationComposerProps {
  agentId: string;
  sessionId: string;
  busy: boolean;
  activity?: ConversationActivity;
  desktop?: boolean;
  conversation: AgentConversationController;
  deliveryPaused?: boolean;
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
  scheduledRun?: AgentRunRef | null;
  onScheduledClock?: (clock: { key: string; now: number | undefined }) => void;
  tmuxSession?: string;
  paneId?: string;
}

function AgentConversationComposer({
  agentId,
  sessionId,
  busy,
  activity,
  desktop = false,
  conversation,
  deliveryPaused = false,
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
  onScheduledClock,
  tmuxSession = '',
  paneId = '',
}: AgentConversationComposerProps, forwardedRef: ForwardedRef<AgentConversationComposerHandle>) {
  const key = `${agentId}\0${sessionId}`;
  const saveDraft = (next: string): void => saveConversationDraft(agentId, sessionId, next);
  const [value, setValue] = useState(() => getConversationDraft(agentId, sessionId));
  // Identity alone is insufficient for A → B → A or revoke → regrant. Never reuse an editing token.
  const editScope = JSON.stringify([key, tmuxSession, paneId, attachmentAccess?.key,
    attachmentAccess?.allowed !== false, deliveryPaused]);
  const editOwnerRef = useRef({ scope: editScope });
  if (editOwnerRef.current.scope !== editScope) editOwnerRef.current = { scope: editScope };
  const editOwner = editOwnerRef.current;
  const [submittingOwner, setSubmittingOwner] = useState<typeof editOwner | null>(null);
  const submitting = submittingOwner === editOwner;
  const [error, setError] = useState<string | null>(null);
  const [stopConfirm, setStopConfirm] = useState(false);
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
  const draftLocked = conversation.sending || submitting;
  const draftLockedRef = useRef(draftLocked);
  const submissionRef = useRef<{ owner: typeof editOwner; deferred: string } | null>(null);
  const voiceAnchorRef = useRef<{ head: string; tail: string; owner: typeof editOwner } | null>(null);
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
    draftLockedRef.current = false;
    submissionRef.current = null;
    setSubmittingOwner(null);
    setValue(getConversationDraft(agentId, sessionId));
    setError(null);
    setStopConfirm(false);
    setEditOpen(false);
    autoGrow(ref.current);
  }, [key]);
  const displayDescriptor = conversation.displayDescriptor ?? conversation.descriptor;
  const capabilities = displayDescriptor?.capabilities;
  const canSend = canSendConversation(capabilities);
  const scheduled = useScheduledMessagesSnapshot(scheduledScope, !!tmuxSession && !!paneId && canSend);
  useEffect(() => { onScheduledClock?.({ key: scheduledScopeKey, now: scheduled.snapshot?.serverNow }); }, [scheduledScopeKey, scheduled.snapshot?.serverNow, onScheduledClock]);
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

  const fill = useCallback((text: string): void => {
    if (!text || !isEditCurrent(editOwner)) return;
    if (draftLockedRef.current) {
      const submission = submissionRef.current;
      if (submission?.owner === editOwner) submission.deferred = appendConversationDraft(submission.deferred, text);
      return;
    }
    setValue((current) => {
      const next = current && !/\s$/.test(current) ? `${current} ${text}` : current + text;
      saveDraft(next);
      return next;
    });
    requestAnimationFrame(() => ref.current?.focus());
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
    if (!isEditCurrent(editOwner) || !current.canSend || !text || draftLockedRef.current
      || run.agentId !== current.agentId || run.sessionId !== current.sessionId
      || run.paneId !== current.scheduledRun?.paneId || run.runId !== current.scheduledRun.runId) return false;
    voiceAnchorRef.current = null;
    saveConversationDraft(current.agentId, current.sessionId, text);
    setValue(text);
    return true;
  }, [editOwner]);
  useImperativeHandle(forwardedRef, () => ({ fill, openScheduledRecovery, restoreRevertedPrompt }),
    [fill, openScheduledRecovery, restoreRevertedPrompt]);

  const insertPaths = (paths: string[]): void => {
    if (!paths.length) return;
    const first = paths[0]!;
    const dir = first.slice(0, first.lastIndexOf('/') + 1);
    const text = paths.length === 1 ? first : paths.every((path) => path.startsWith(dir))
      ? `${dir}{${paths.map((path) => path.slice(dir.length)).join(',')}}`
      : paths.join(' ');
    fill(text);
  };
  const { upload, uploadFiles } = useUpload({
    cwd, onPaths: insertPaths, ...(onAuthFail ? { onAuthFail } : {}),
  });

  const voice = usePushToTalk({
    mode: voiceMode,
    onText: (text) => {
      const anchor = voiceAnchorRef.current;
      if (!anchor || anchor.owner !== editOwner || !isEditCurrent(editOwner)) return;
      const { head, tail } = anchor;
      const next = head + text + tail;
      if (draftLockedRef.current) {
        const submission = submissionRef.current;
        if (submission?.owner === anchor.owner) submission.deferred = appendConversationDraft(submission.deferred, next);
        return;
      }
      setValue(next);
      saveDraft(next);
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
    if (!anchor || !isEditCurrent(anchor.owner)) return;
    const { head, tail } = anchor;
    const next = head + voice.partial + tail;
    setValue(next);
    saveDraft(next);
  }, [editOwner, recording, voice.partial]);
  const toggleMic = (): void => {
    if (recording) { void voice.stop(); return; }
    if (draftLockedRef.current || deliveryPaused || attachmentAccess?.allowed === false) return;
    const selection = ref.current?.selectionStart ?? value.length;
    voiceAnchorRef.current = { head: value.slice(0, selection), tail: value.slice(selection), owner: editOwner };
    void voice.start();
  };

  const send = async (requestedText = value, preserveDraft = false): Promise<void> => {
    const text = requestedText.trim();
    if (!text || sendUnavailable || draftLockedRef.current || recordingRef.current) return;
    if (deliveryPaused || !conversation.descriptor) {
      setError(t('agentConversation.reconnecting'));
      return;
    }
    const sentAgentId = agentId;
    const sentSessionId = sessionId;
    const submission = { owner: editOwner, deferred: '' };
    submissionRef.current = submission;
    const isCurrent = () => isEditCurrent(submission.owner) && submissionRef.current === submission;
    draftLockedRef.current = true;
    setSubmittingOwner(editOwner);
    setError(null);
    let definitiveFailure = false;
    let deliveryStarted = false;
    try {
      const handled = onSlashCommand ? await onSlashCommand(text) : false;
      if (!isCurrent()) return;
      if (handled) {
        if (!preserveDraft) { saveDraft(''); setValue(''); autoGrow(ref.current); }
        return;
      }
      if (!canSend) throw new Error(conversation.error || t('agentConversation.unavailable'));
      onSendStart?.();
      if (!preserveDraft) { saveDraft(''); setValue(''); autoGrow(ref.current); }
      deliveryStarted = true;
      await conversation.send(text, { queueHint: currentActivity !== 'idle' });
    } catch (cause) {
      definitiveFailure = !isConversationDeliveryUnknown(cause);
      if (isCurrent()) {
        setError(cause instanceof ConversationSendError && cause.publicMessage
          ? t(cause.publicMessage === 'queueFull' ? 'chat.queueFull' : cause.publicMessage === 'terminalDraftConflict' ? 'chat.terminalDraftConflict'
            : cause.publicMessage === 'sendUnknown' ? 'chat.sendUnknown' : 'chat.sendFailed')
          : cause instanceof Error && cause.message ? cause.message : t('chat.sendFailed'));
      }
    } finally {
      // A slash that never reached conversation.send belongs only to its original editor owner.
      // Real sends retain the existing recovery contract even after navigation or unmount.
      if (deliveryStarted || isCurrent()) {
        const deferred = submission.deferred;
        const persisted = getConversationDraft(sentAgentId, sentSessionId);
        const nextDraft = appendConversationDraft(persisted, deferred);
        const restored = preserveDraft ? persisted : (definitiveFailure
          ? mergeConversationDraftAfterFailure(text, nextDraft) : nextDraft);
        if (!preserveDraft) saveConversationDraft(sentAgentId, sentSessionId, restored);
        if (isCurrent()) {
          if (!preserveDraft) setValue(restored);
          draftLockedRef.current = false;
          submissionRef.current = null;
          setSubmittingOwner(null);
        }
      }
    }
  };
  const interrupt = async (): Promise<void> => {
    setError(null);
    try { await conversation.interrupt(); setStopConfirm(false); }
    catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('chat.stopFailed'));
    }
  };
  const compositionOwnerRef = useRef<typeof editOwner | null>(null);
  useLayoutEffect(() => autoGrow(ref.current), [value]);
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
        {tmuxSession && paneId && (conversation.descriptor === null || canSend) && <div className="quick-fixed"><button type="button" disabled={!canSend}
          className={`quick-fix scheduled-shortcut ${scheduledExceptions ? 'scheduled-shortcut-alert' : scheduledCount > 0 ? 'scheduled-shortcut-active' : 'scheduled-shortcut-neutral'}`}
          aria-label={scheduledLabel} onClick={() => { ref.current?.blur(); setScheduledSeed(undefined); setScheduledOpen(scheduledScopeKey); }}>
          <ClockIcon /><span>{t('scheduled.shortcut')}</span>{scheduledCount > 0 && <span className="scheduled-shortcut-count" aria-hidden="true">{scheduledCount}</span>}
        </button></div>}
        <div className="quick-scroll">
        {quickReplies.map((item, index) => (
          <button type="button" className="quick-cmd qc-reply"
            key={`${shortcutIdentity(item)}:${index}`}
            disabled={draftLocked || recording || (item.enter === true && sendUnavailable)} onClick={() => {
              if (draftLockedRef.current || recordingRef.current
                || (item.enter === true && sendUnavailable)) return;
            if (item.enter) { void send(item.text, true); return; }
              setValue(item.text);
              saveDraft(item.text);
              requestAnimationFrame(() => ref.current?.focus());
            }}>{item.text}</button>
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
      {(voice.error || error || upload?.label) && <div className="cc-notice" role="alert">{voice.error || error || upload?.label}</div>}
      {queueContent}
      <div className={`cc-card${capturing ? ' recording' : ''}${recognizing ? ' recognizing' : ''}`}
        onPointerDown={cardPointerDown} onPointerMove={cardPointerMove} onPointerUp={cardPointerUp} onClick={cardClick}>
        <textarea ref={ref} className="cc-text" rows={2} value={value}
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
          onCompositionStart={() => { compositionOwnerRef.current = editOwner; }}
          onCompositionEnd={(event) => {
            const owner = compositionOwnerRef.current;
            compositionOwnerRef.current = null;
            if (owner && !isEditCurrent(owner)) event.currentTarget.value = value;
          }}
          onChange={(event) => {
            if (draftLockedRef.current || (compositionOwnerRef.current && !isEditCurrent(compositionOwnerRef.current))) return;
            setValue(event.target.value);
            saveDraft(event.target.value);
            autoGrow(event.target);
          }}
          onKeyDown={(event) => {
            // On phones Enter belongs to the multiline keyboard. Desktop keeps the familiar
            // Enter-to-send / Shift+Enter-to-newline convention used by the mature Chat composer. Escape
            // only releases editor focus; stopping stays on the explicit button.
            if (!desktop || isImeKey(event.nativeEvent)) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              ref.current?.blur();
              return;
            }
            if (event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            void send();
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
                disabled={conversation.interrupting} onClick={() => setStopConfirm(true)}>
                <StopIcon />
              </button>
            )}
            <button type="button" className="cc-send" aria-label={t('dock.send')}
              disabled={sendUnavailable || draftLocked || recording || !value.trim()}
              onClick={() => { void send(); }}>
              <ArrowUpIcon />
            </button>
          </div>
        </div>
      </div>
      {stopConfirm && (
        <OverlayPortal chatTone={chatTone} keyboardInset={keyboardInset}>
          <div className="settings-confirm-backdrop cc-queue-dialog-backdrop"
            onClick={() => setStopConfirm(false)}>
            <div className="settings-confirm cc-confirm-dialog" role="alertdialog" aria-modal="true"
              aria-label={t('chat.stopTitle')} onClick={(event) => event.stopPropagation()}>
              <h2>{t('chat.stopTitle')}</h2>
              <p>{t('chat.stopBody')}</p>
              <div className="settings-confirm-actions">
                <button type="button" autoFocus disabled={conversation.interrupting}
                  onClick={() => setStopConfirm(false)}>{t('common.cancel')}</button>
                <button type="button" className="danger" disabled={conversation.interrupting}
                  onClick={() => { void interrupt(); }}>{t('chat.stop')}</button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
      {scheduledOpen === scheduledScopeKey && canSend && <OverlayPortal chatTone={chatTone} keyboardInset={keyboardInset}>
        <ScheduledMessagesSheet key={scheduledScopeKey} scope={scheduledScope} run={scheduledRun} controller={scheduled} {...(scheduledSeed ? { initialDraft: scheduledSeed } : {})} onClose={() => setScheduledOpen(null)} />
      </OverlayPortal>}
      {editOpen && <CmdFavEditor variant="chat" presets={(shortcuts || DEFAULT_SERVER_SHORTCUTS).chat}
        onChange={refreshShortcuts} onClose={() => setEditOpen(false)} />}
    </div>
  );
}

export default forwardRef<AgentConversationComposerHandle, AgentConversationComposerProps>(
  AgentConversationComposer,
);
