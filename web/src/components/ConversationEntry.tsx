import type { ScheduledClock } from '../scheduledMessagesPresentation.js';
import type { ConversationRecovery } from '../agentConversationTypes.js';
import { scheduledRecoveryTime } from '../scheduledMessagesPresentation.js';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { renderMarkdown } from '../markdown.js';
import { useDocCodeCopy } from '../hooks/useDocCodeCopy.js';
import { t } from '../i18n';
import { getLangCode } from '../i18n';
import type { ConversationTimelineMessage } from '../conversationTimelineTypes.js';
import type { AgentConversationController } from '../hooks/useAgentConversation.js';
import type { ConversationContentBlock } from '../agentConversationTypes.js';
import type { ReactNode } from 'react';
import CompactionDetail, { CompactionBanner } from './CompactionDetail.js';
import { useChatMermaid } from './ChatMermaid.js';
import { AnswerActions, type AnswerPrompt } from './AnswerActions.js';
import { ReplyIcon } from './icons.js';

type TranscriptMessage = ConversationTimelineMessage;

export function linkedAssistantHtml(text: string): string {
  // Bubble mode: no baseDir → inline images are stripped (alt text only), bare URLs / doc paths
  // become tappable anchors. See markdown.ts for the shared pipeline.
  return renderMarkdown(text, { assistant: true });
}

export function AssistantMarkdown({
  text,
  streaming = false,
  copyId,
  fontSize = 15,
  diagrams = true,
}: { diagrams?: boolean; text: string; streaming?: boolean; copyId: string; fontSize?: number }) {
  const html = useMemo(() => linkedAssistantHtml(text), [text]);
  const rootRef = useRef<HTMLDivElement>(null);
  useDocCodeCopy(rootRef, html, true, 'assistant');
  const diagramViewer = useChatMermaid(rootRef, diagrams ? html : '');
  return (<>
    <div ref={rootRef} className="chat-bubble chat-them chat-md"
      style={fontSize === 15 ? undefined : { fontSize }}
      data-conversation-stream={streaming ? 'active' : undefined}
      data-conversation-copy-root data-conversation-copy-id={copyId} />
    {diagramViewer}
  </>);
}

export function TypingDots() {
  return (
    <span className="chat-typing-dots">
      <span className="chat-typing-dot" />
      <span className="chat-typing-dot" />
      <span className="chat-typing-dot" />
    </span>
  );
}

export function TypingIndicator({ className = 'chat-typing' }: { className?: string }) {
  return (
    <div className={className} aria-hidden="true">
      <TypingDots />
    </div>
  );
}

export function timeStampedIndices(
  messages: TranscriptMessage[],
  turnInProgress = false,
  activeTurnId: string | null = null,
) {
  const timestamped = new Set<number>();
  const interrupted = new Set<number>();
  let lastAiText = -1;
  const addAiTime = (index: number, trailing: boolean): void => {
    if (turnInProgress && (
      activeTurnId ? messages[index]?.turnId === activeTurnId : trailing
    )) return;
    timestamped.add(index);
  };
  messages.forEach((message, index) => {
    if (message.type === 'text' && message.role === 'user') {
      timestamped.add(index);
      if (lastAiText >= 0) { addAiTime(lastAiText, false); lastAiText = -1; }
    } else if (message.type === 'text') {
      lastAiText = index;
    } else if (message.type === 'interrupt' && lastAiText >= 0) {
      const reply = messages[lastAiText];
      if (!message.turnId || !reply?.turnId || message.turnId === reply.turnId) interrupted.add(lastAiText);
    }
  });
  if (lastAiText >= 0) addAiTime(lastAiText, true);
  return { timestamped, interrupted };
}

export function formatMessageTime(iso?: string): string | null {
  if (!iso) return null;
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return null;
  const locale = getLangCode();
  const hm = new Intl.DateTimeFormat(locale, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(value);
  const now = new Date();
  const sameDay = value.getFullYear() === now.getFullYear()
    && value.getMonth() === now.getMonth() && value.getDate() === now.getDate();
  return sameDay ? hm : `${new Intl.DateTimeFormat(locale, {
    month: 'numeric', day: 'numeric',
  }).format(value)} ${hm}`;
}

export function MessageFooter({ message, interrupted, prompt }: {
  prompt: AnswerPrompt | undefined;
  message: TranscriptMessage;
  interrupted: boolean;
}) {
  const label = formatMessageTime(message.ts);
  const timestamp = label
    ? <div className={`chat-ts ${message.role === 'user' ? 'ts-me' : 'ts-them'}`}>{label}</div>
    : null;
  const info = message.answerInfo;
  if (interrupted || message.role !== 'assistant' || !message.completed || message.streaming || message.conversationStatus
    || message.questions?.length || !message.text?.trim() || (info?.phase && info.phase !== 'final_answer')
    || (info?.status && info.status !== 'completed')) return timestamp;
  return <AnswerActions text={message.text} info={info} {...(prompt ? { prompt } : {})}>{timestamp}</AnswerActions>;
}

function messageResources(message: TranscriptMessage) {
  const value = message.conversationResources;
  return Array.isArray(value) ? value.filter((block): block is Extract<
    ConversationContentBlock, { type: 'resource' }
  > => !!block && typeof block === 'object' && block.type === 'resource') : [];
}

export function ConversationResources({
  message,
  downloadResource,
  copyId,
}: {
  message: TranscriptMessage;
  downloadResource?: AgentConversationController['downloadResource'];
  copyId: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const resources = messageResources(message);
  if (!resources.length || !downloadResource) return null;
  return (
    <div className="agent-conversation-resources">
      {resources.map((resource) => (
        <button type="button" key={resource.resourceId}
          disabled={pending === resource.resourceId}
          onClick={() => {
            setError(null);
            setPending(resource.resourceId);
            void downloadResource(resource).catch((cause: unknown) => {
              setError(cause instanceof Error && cause.message
                ? cause.message : t('agentConversation.attachmentFailed'));
            }).finally(() => setPending(null));
          }}>
          {pending === resource.resourceId
            ? t('common.loading') : resource.name || t('agentConversation.attachment')}
        </button>
      ))}
      {error && <small className="agent-conversation-item-error" role="alert"
        data-conversation-copy-root data-conversation-copy-id={`${copyId}:attachment-error`}>
        {error}</small>}
    </div>
  );
}

function ConversationItemStatus({ message, copyId }: { message: TranscriptMessage; copyId: string }) {
  if (message.conversationStatus === 'error') {
    return <div className="chat-turn-error" role="status" data-conversation-copy-root
      data-conversation-copy-id={`${copyId}:status`}>
      {typeof message.conversationStatusMessage === 'string'
        ? message.conversationStatusMessage : t('chat.sendFailed')}
    </div>;
  }
  if (message.conversationStatus === 'truncated') {
    return <div className="chat-turn-notice is-info" role="status" data-conversation-copy-root
      data-conversation-copy-id={`${copyId}:status`}>
      {t('agentConversation.truncated')}
    </div>;
  }
  return null;
}

function RecoveryLabel({ clock, recovery }: { clock: ScheduledClock | undefined; recovery: ConversationRecovery }) {
  const [, redraw] = useState(0);
  const deadline = scheduledRecoveryTime(recovery.retryAt, 0);
  const remaining = deadline !== undefined && clock?.now !== undefined
    ? deadline - clock.now - (performance.now() - clock.sampledAt) : 0;
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => redraw(value => value + 1), Math.min(Math.ceil(remaining), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [remaining]);
  return t(remaining > 0 ? 'scheduled.continueAfterLimit' : 'scheduled.scheduleMessage');
}

export function ConversationEntry({
  message,
  running,
  renderTool,
  renderGoal,
  onOpenCompaction,
  onReview,
  onScheduleRecovery,
  scheduledClock,
  downloadResource,
  copyId,
  fontSize = 15,
}: {
  message: TranscriptMessage;
  running: boolean;
  renderTool: (message: TranscriptMessage, running: boolean) => ReactNode;
  renderGoal?: (message: TranscriptMessage) => ReactNode;
  onOpenCompaction: (message: TranscriptMessage) => void;
  onReview?: () => void;
  onScheduleRecovery?: (recovery: ConversationRecovery) => void;
  scheduledClock?: ScheduledClock;
  downloadResource?: AgentConversationController['downloadResource'];
  copyId: string;
  fontSize?: number;
}): ReactNode {
  if (message.type === 'tool' && message.tool) return (
    <>
      {renderTool(message, running)}
      <ConversationResources message={message} copyId={copyId}
        {...(downloadResource ? { downloadResource } : {})} />
      {message.conversationStatus === 'error'
        && <ConversationItemStatus message={message} copyId={copyId} />}
    </>
  );
  if (message.type === 'goal') return renderGoal?.(message) ?? null;
  if (message.type === 'interrupt') return <div className="chat-interrupt"
    data-conversation-copy-root data-conversation-copy-id={`${copyId}:interrupt`}>
    {t('chat.interrupted')}</div>;
  if (message.type === 'compact') {
    return <CompactionBanner onOpen={() => onOpenCompaction(message)} />;
  }
  if (message.type === 'slash') {
    return (
      <>
        <div className="chat-slash-cmd" data-conversation-copy-root
          data-conversation-copy-id={`${copyId}:slash-input`}>
          {message.name}{message.args ? ` ${message.args}` : ''}</div>
        {message.result && <div className="chat-slash-result" data-conversation-copy-root
          data-conversation-copy-id={`${copyId}:slash-output`}>{message.result}</div>}
      </>
    );
  }
  if (message.type === 'thinking') return null;
  if (message.type === 'notice') {
    const warning = message.noticeLevel === 'warning';
    return <div className={message.noticeLevel === 'error' ? 'chat-turn-error' : `chat-turn-notice is-${warning ? 'warning' : 'info'}`} role="status" data-conversation-copy-root data-conversation-copy-id={`${copyId}:notice`}>
        {warning && <span className="chat-turn-warning-icon" aria-hidden="true">!</span>}{message.text}
      {message.recovery?.kind === 'usage_limit' && onScheduleRecovery && <button type="button" className="chat-notice-recovery chat-copy-ignore" onClick={() => onScheduleRecovery(message.recovery!)}>
        <RecoveryLabel clock={scheduledClock} recovery={message.recovery} />
      </button>}
    </div>;
  }
  const content = message.role !== 'user'
    ? <AssistantMarkdown diagrams={message.role === 'assistant'} text={message.text || ''} streaming={!!message.streaming}
      copyId={`${copyId}:message`} fontSize={fontSize} />
    : <div className="chat-bubble chat-me" data-conversation-copy-root
      data-conversation-copy-id={`${copyId}:message`}
      style={fontSize === 15 ? undefined : { fontSize }}>
      {onReview && <button type="button" className="chat-reply-icon chat-copy-ignore"
        aria-label={t('agentConversation.viewAnswer')} onClick={onReview}><ReplyIcon /></button>}{message.text}
    </div>;
  const attachments = (
    <ConversationResources message={message} copyId={copyId}
      {...(downloadResource ? { downloadResource } : {})} />
  );
  return (
    <Fragment>
      {content}
      {attachments}
      <ConversationItemStatus message={message} copyId={copyId} />
    </Fragment>
  );
}

export { CompactionDetail };
