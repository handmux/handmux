import { useEffect, useId, useRef, useState } from 'react';
import { XIcon } from './icons.jsx';
import { t } from '../i18n';
import { isConversationDeliveryUnknown } from '../hooks/useAgentConversation.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';
import { DesktopOverlayPortal } from '../overlays/OverlayHost.js';
import type { AgentInteractionController } from '../hooks/useAgentInteraction.js';
import type { QuestionReview } from '../conversationPresentation.js';
import type { AgentInteractionOption, AgentInteractionValue, PendingAgentInteraction } from '../agentInteractionTypes.js';

type InteractionFormData = Omit<PendingAgentInteraction, 'runId' | 'resolutionToken'>;

const MAX_OTHER_LENGTH = 4096;

function isClarification(interaction: InteractionFormData): boolean {
  return interaction.type === 'select' && interaction.intent === 'input_request';
}

function responseValue(
  interaction: InteractionFormData,
  selected: string[],
  text: string,
  answers: Record<string, string>,
  conversationQuestion: boolean,
): AgentInteractionValue | null {
  if (interaction.type === 'approval') {
    return selected[0] ? { type: 'approval', optionId: selected[0] } : null;
  }
  if (isClarification(interaction)) {
    // Conversation replies use the message transport. Terminal menus verify a single line.
    const printable = conversationQuestion ? text.replaceAll('\n', '') : text;
    if (interaction.allowOther && text.trim() && text.length <= MAX_OTHER_LENGTH
      && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(printable)) return { type: 'text', text };
    if (!interaction.options?.some((option) => option.id === selected[0])) return null;
  }
  if (interaction.type === 'select' || interaction.type === 'multi_select') {
    return selected.length ? { type: 'selection', optionIds: selected } : null;
  }
  if (interaction.type === 'text' || interaction.type === 'editor') {
    return text.trim() ? { type: 'text', text } : null;
  }
  if (interaction.type === 'form' && interaction.fields?.length
    && interaction.fields.every((field) => {
      const answer = answers[field.id];
      return typeof answer === 'string'
        && (field.type === 'secret' ? answer.length > 0 : !!answer.trim());
    })) {
    return {
      type: 'form',
      answers: Object.fromEntries(interaction.fields.map((field) => [
        field.id, answers[field.id]!,
      ])),
    };
  }
  return null;
}

function interactionPrompt(interaction: InteractionFormData): string {
  if (interaction.intent === 'command_approval') {
    return t('agentConversation.interactionCommandApproval');
  }
  if (interaction.intent === 'file_approval') {
    return t('agentConversation.interactionFileApproval');
  }
  if (interaction.intent === 'permission_approval') {
    return t('agentConversation.interactionPermissionApproval');
  }
  if (interaction.intent === 'input_request' && interaction.type !== 'select') {
    return t('agentConversation.interactionInputRequest');
  }
  return interaction.prompt;
}

function detailLabel(detail: NonNullable<PendingAgentInteraction['details']>[number]): string | null {
  if (detail.kind === 'reason') return t('agentConversation.interactionReason');
  if (detail.kind === 'command') return t('agentConversation.interactionCommand');
  if (detail.kind === 'working_directory') return t('agentConversation.interactionWorkingDirectory');
  if (detail.kind === 'context') return t('agentConversation.interactionContext');
  return null;
}

function InteractionDetails({ interaction }: { interaction: InteractionFormData }) {
  if (!interaction.details?.length) return null;
  return <div className="agent-interaction-details">{interaction.details.map((detail, index) => {
    const label = detailLabel(detail);
    return (
      <div className={`agent-interaction-detail is-${detail.type}`} key={`${detail.type}:${index}`}>
        {label && <div className="agent-interaction-detail-label">{label}</div>}
        {detail.type === 'code'
          ? <pre className="agent-interaction-code">{detail.text}</pre>
          : <div className={detail.type === 'path'
            ? 'agent-interaction-path' : 'agent-interaction-text'}>{detail.text}</div>}
      </div>
    );
  })}</div>;
}

interface AgentInteractionLayerProps {
  controller: AgentInteractionController;
  desktop?: boolean;
  onOpenTerminal?: () => void;
}

export default function AgentInteractionLayer(props: AgentInteractionLayerProps) {
  const [reading, setReading] = useState<PendingAgentInteraction | null>(null);
  const resolved = reading && props.controller.resolved === reading;
  useEffect(() => {
    if (props.controller.resolved && !resolved) props.controller.dismissResolved?.();
  }, [props.controller, resolved]);
  const interaction = resolved ? reading : props.controller.pending[0] ?? null;
  return <InteractionForm key={interaction && JSON.stringify([interaction.runId, interaction.id, interaction.resolutionToken])}
    desktop={!!props.desktop} resolved={!!resolved} onReading={setReading} request={interaction}
    interaction={interaction} busy={props.controller.respondingId === interaction?.id}
    errorCode={props.controller.error}
    onRespond={(value) => props.controller.respond(interaction!, value)}
    {...(props.onOpenTerminal ? { onOpenTerminal: props.onOpenTerminal } : {})} />;
}

interface InteractionProps {
  desktop?: boolean;
  resolved?: boolean;
  request?: PendingAgentInteraction | null;
  onReading?(item: PendingAgentInteraction | null): void;
  interaction: InteractionFormData | null;
  busy: boolean;
  errorCode?: AgentInteractionController['error'];
  onRespond(value: AgentInteractionValue): Promise<void>;
  onOpenTerminal?: () => void;
  conversationQuestion?: boolean;
  initialText?: string;
  initialOption?: string;
  onClose?: () => void;
  onDraft?: (draft: { text: string; option?: string }) => void;
  lockedText?: string;
  checkingDelivery?: boolean;
}

function Choice({ option, active, multiple, onChoose }: {
  option: AgentInteractionOption; active: boolean; multiple?: boolean; onChoose?: (id: string) => void;
}) {
  return <button type="button" role={multiple ? 'checkbox' : 'radio'} aria-checked={active}
    className={`chat-gate-opt${active ? ' on' : ''}`} disabled={!onChoose} onClick={() => onChoose?.(option.id)}>
    <span className="chat-gate-opt-label">{option.label}</span>
    {option.description && <span className="chat-gate-opt-desc">{option.description}</span>}
  </button>;
}

export function InteractionForm(props: InteractionProps | { review: QuestionReview[]; onClose(): void }) {
  const dialogTitleId = useId();
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const reviewing = 'review' in props;
  // Timeline questions open on demand. Live requests stay inline in their desktop pane.
  const historyQuestion = reviewing || !!props.conversationQuestion;
  const panel = useDesktopPanelFocus<HTMLDivElement>(historyQuestion);
  const desktop = !reviewing && !!props.desktop;
  const [collapsed, setCollapsed] = useState(false);
  const request = !reviewing && props.request;
  const onReading = !reviewing && props.onReading;
  useEffect(() => {
    if (onReading) onReading(request && !collapsed ? request : null);
  }, [request, collapsed, onReading]);
  if (!reviewing && !props.interaction) return null;
  const promptId = !reviewing && (props.conversationQuestion || isClarification(props.interaction!)) ? dialogTitleId : undefined;
  const close = props.onClose;
  const approval = !reviewing && (props.interaction?.type === 'approval' || props.interaction?.intent?.endsWith('_approval'));
  const title = reviewing ? t('agentConversation.reviewTitle') : close ? t('agentConversation.answerTitle')
    : approval
      ? t('agentConversation.approvalTitle') : t('agentConversation.confirmationTitle');
  const content = <>
    {!desktop && <div className="settings-backdrop bind-session-backdrop chat-gate-backdrop" onClick={close} />}
    <div {...panel} className={desktop ? "chat-gate agent-interaction-layer inline-request" : "settings-card bind-session-sheet chat-gate agent-interaction-layer"}
      data-approval={approval || undefined} role={desktop ? "region" : "dialog"} aria-modal={desktop ? undefined : true} aria-label={title}>
      <div className="chat-gate-header"
        onTouchStart={(event) => {
          const point = event.touches[0];
          swipe.current = close && point && event.touches.length === 1
            ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          const end = event.changedTouches[0];
          if (!start || !end) return;
          const dy = end.clientY - start.y;
          if (dy > 48 && dy > Math.abs(end.clientX - start.x)) close?.();
        }}>
        {close && <div className="bind-sheet-grabber" aria-hidden="true"><i /></div>}
        <div className="settings-head">
          {desktop && !props.resolved
            ? <button type="button" className="settings-title" aria-expanded={!collapsed}
                onClick={() => setCollapsed(!collapsed)}>{title} {collapsed ? '▸' : '▾'}</button>
            : <span className="settings-title">{title}</span>}
          {!reviewing && props.resolved && <button type="button" className="chat-gate-btn"
            onClick={() => props.onReading?.(null)}>{t('agentConversation.scopeResolved')} · {t('common.done')}</button>}
          {close && <button type="button" className="settings-close" onClick={close}
            aria-label={t('common.close')}><XIcon /></button>}
        </div>
      </div>
      <div className="bind-sheet-body" hidden={collapsed}>
        {reviewing ? (
          <div className="agent-interaction-form">
            {props.review.map(({ prompt, options, answer }, index) => {
              const promptId = dialogTitleId + index;
              const selected = options?.findIndex(label => label === answer);
              return <section key={promptId} className="agent-interaction-field chat-answer-review">
                <div className="chat-gate-prompt" id={promptId}>{prompt}</div>
                {!!options?.length && <div className="chat-gate-options" role="radiogroup" aria-labelledby={promptId}>
                  {options.map((label, i) => <Choice key={i} option={{ id: String(i), label }} active={i === selected} />)}
                </div>}
                {answer === undefined ? <p className="chat-gate-hint">{t('agentConversation.answerUnavailable')}</p>
                  : (selected === undefined || selected < 0) && <div className="agent-interaction-input chat-answer-text on">{answer}</div>}
              </section>;
            })}
          </div>
        ) : <EditableInteraction {...props} promptId={promptId} />}
      </div>
    </div>
  </>;
  return historyQuestion
    ? <DesktopOverlayPortal className="conversation-question-dialog">{content}</DesktopOverlayPortal>
    : content;
}

function EditableInteraction({
  busy, errorCode, onRespond, conversationQuestion = false, initialText = '', lockedText, checkingDelivery = false,
  onOpenTerminal, interaction, promptId, initialOption, onDraft, desktop, resolved,
}: InteractionProps & { promptId: string | undefined }) {
  const [selected, setSelected] = useState<string[]>(() => initialOption ? [initialOption] : []);
  const [text, setText] = useState(initialText);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const responseRef = useRef<{ id: string } | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setSelected(initialOption ? [initialOption] : []);
    setText(initialText);
    setAnswers({});
    setError(null);
  }, [interaction?.id, initialText, initialOption]);
  useEffect(() => {
    if (desktop || !interaction || (interaction.type !== 'text' && interaction.type !== 'editor')) return;
    // A pending interaction can arrive while the user is already typing in the conversation Composer.
    // Native autoFocus would steal that focus during hydration and make mobile browsers dismiss and
    // reopen the keyboard. Help only when the page has no other editor focused.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      || active instanceof HTMLElement && active.isContentEditable) return;
    textInputRef.current?.focus({ preventScroll: true });
  }, [desktop, interaction?.id, interaction?.type]);
  if (!interaction) return null;
  const isResponding = (): boolean => busy || responseRef.current?.id === interaction.id;
  const editingLocked = resolved || busy || lockedText !== undefined;
  const canEdit = (): boolean => lockedText === undefined && !isResponding();
  const clarification = conversationQuestion || isClarification(interaction);
  const value = lockedText === undefined ? responseValue(interaction, selected, text, answers, conversationQuestion)
    : { type: 'text' as const, text: lockedText };
  const standaloneSelectField = interaction.type === 'form'
    && interaction.fields?.length === 1
    && interaction.fields[0]?.type === 'select'
    && !interaction.fields[0].allowOther
    ? interaction.fields[0]
    : null;
  const autoSubmitSelection = (interaction.type === 'select' && !clarification)
    || interaction.type === 'approval'
    || standaloneSelectField !== null;
  const approval = interaction.type === 'approval' || interaction.intent?.endsWith('_approval');
  const needsConfirmation = (option: AgentInteractionOption) => approval
    && option.approvalScope !== 'once' && option.approvalScope !== 'deny';
  const chosen = interaction.options?.find(option => selected.includes(option.id) && needsConfirmation(option));
  const controllerError = errorCode === 'check' ? t('agentConversation.scopeCheck') : errorCode === 'response_failed'
    ? t('agentConversation.interactionResponseFailed')
    : errorCode ? t('agentConversation.interactionUnavailable') : '';
  const inlineError = checkingDelivery ? t('chat.sendRetryExpired')
    : error?.id === interaction.id ? error.message : controllerError;
  const respond = (nextValue: AgentInteractionValue | null): void => {
    if (!nextValue || isResponding()) return;
    const response = { id: interaction.id };
    responseRef.current = response;
    setError(null);
    void onRespond(nextValue).catch((cause: unknown) => {
      if (responseRef.current !== response) return;
      setError({ id: response.id, message: t(isConversationDeliveryUnknown(cause)
        ? 'chat.sendUnknown' : 'agentConversation.interactionResponseFailed') });
    }).finally(() => {
      if (responseRef.current === response) responseRef.current = null;
    });
  };
  const submit = (): void => { respond(value); };
  const chooseOption = (optionId: string): void => {
    if (!canEdit()) return;
    const nextSelected = interaction.type === 'multi_select'
      ? selected.includes(optionId)
        ? selected.filter((id) => id !== optionId)
        : [...selected, optionId]
      : [optionId];
    setSelected(nextSelected);
    if (interaction.options?.some(option => option.id === optionId && needsConfirmation(option))) return;
    if (clarification) {
      setText('');
      onDraft?.({ text: '', option: optionId });
    } else if (interaction.type === 'select') {
      respond({ type: 'selection', optionIds: nextSelected });
    } else if (interaction.type === 'approval') {
      respond({ type: 'approval', optionId });
    }
  };
  const chooseFormOption = (fieldId: string, optionId: string): void => {
    if (busy) return;
    const nextAnswers = { ...answers, [fieldId]: optionId };
    setAnswers(nextAnswers);
    if (standaloneSelectField?.id === fieldId) {
      respond({ type: 'form', answers: nextAnswers });
    }
  };
  const OtherField = conversationQuestion ? 'textarea' : 'input';
  const otherLabel = t('agentConversation.interactionOther');
  const clearSelectedOption = (): void => {
    if (canEdit() && selected.length) {
      setSelected([]);
      onDraft?.({ text });
    }
  };
  const editText = (next: string): void => {
    if (!canEdit()) return;
    if (selected.length) setSelected([]);
    setText(next);
    onDraft?.({ text: next });
  };
  const content = (
    <>
      <div className="chat-gate-prompt" id={promptId}>{conversationQuestion ? interaction.prompt : interactionPrompt(interaction)}</div>
      {approval && interaction.prompt !== interactionPrompt(interaction)
        && !interaction.details?.length
        && <div className="agent-interaction-text">{interaction.prompt}</div>}
      <InteractionDetails interaction={interaction} />
      {interaction.options && (
        <div className="chat-gate-options" role={interaction.type === 'multi_select'
          ? 'group' : 'radiogroup'} aria-labelledby={promptId}>
          {interaction.options.map((option) => {
            const active = lockedText === undefined ? selected.includes(option.id) : lockedText === option.label;
            return <Choice key={option.id} option={option} multiple={interaction.type === 'multi_select'}
              active={active} {...(!editingLocked ? { onChoose: chooseOption } : {})} />;
          })}
        </div>
      )}
      {clarification && interaction.allowOther && (
        <OtherField {...(conversationQuestion ? { rows: 4 } : {})}
          className={conversationQuestion ? 'agent-interaction-input chat-answer-text' : 'agent-interaction-input'}
          aria-label={otherLabel}
          placeholder={otherLabel} value={lockedText === undefined ? text
            : interaction.options?.some((option) => option.label === lockedText) ? '' : lockedText}
          maxLength={MAX_OTHER_LENGTH} aria-readonly={editingLocked}
          onBeforeInput={(event) => { if (!canEdit()) event.preventDefault(); }}
          onFocus={clearSelectedOption} onClick={clearSelectedOption}
          onChange={(event) => editText(event.target.value)} />
      )}
    </>
  );
  return (
    <>
      {clarification ? <div className="agent-interaction-form">{content}</div> : content}
      {(interaction.type === 'text' || interaction.type === 'editor') && (
        <textarea aria-labelledby={promptId} ref={textInputRef} className={conversationQuestion ? 'chat-gate-input chat-answer-text' : 'chat-gate-input'}
          value={lockedText ?? text} aria-readonly={editingLocked}
          rows={conversationQuestion || interaction.type === 'editor' ? 4 : 2}
          onBeforeInput={(event) => { if (!canEdit()) event.preventDefault(); }}
          onChange={(event) => editText(event.target.value)} />
      )}
      {interaction.type === 'form' && interaction.fields && (
        <div className="agent-interaction-form">
          {interaction.fields.map((field) => {
            const Field = field.type === 'secret' ? 'input' : 'textarea';
            const answer = answers[field.id] ?? '';
            const optionIds = new Set(field.options?.map((option) => option.id) ?? []);
            const otherValue = optionIds.has(answer) ? '' : answer;
            const update = (next: string): void => {
              if (isResponding()) return;
              setAnswers((current) => ({ ...current, [field.id]: next }));
            };
            const clearSelectedAnswer = (): void => {
              if (field.type === 'select' && optionIds.has(answer)) update('');
            };
            return (
              <section className="agent-interaction-field" key={field.id}>
                {field.label && <div className="chat-gate-step">{field.label}</div>}
                <div className="chat-gate-prompt">{field.prompt}</div>
                {field.options && <div className="chat-gate-options" role="radiogroup">
                  {field.options.map((option) => (
                    <button key={option.id} type="button" role="radio"
                      aria-checked={answer === option.id}
                      className={`chat-gate-opt${answer === option.id ? ' on' : ''}`}
                      disabled={busy} onClick={() => chooseFormOption(field.id, option.id)}>
                      <span className="chat-gate-opt-label">{option.label}</span>
                      {option.description
                        && <span className="chat-gate-opt-desc">{option.description}</span>}
                    </button>
                  ))}
                </div>}
                {(field.type !== 'select' || field.allowOther) && (
                  <Field aria-label={field.prompt}
                    {...(field.type === 'secret'
                      ? { type: 'password', autoComplete: 'off', className: 'agent-interaction-input' }
                      : { rows: 4, className: 'agent-interaction-input chat-answer-text' })}
                    value={field.type === 'select' ? otherValue : answer}
                    aria-readonly={busy}
                    placeholder={field.type === 'select'
                      ? t('agentConversation.interactionOther')
                      : t('agentConversation.interactionPlaceholder')}
                    onBeforeInput={(event) => { if (isResponding()) event.preventDefault(); }}
                    onFocus={clearSelectedAnswer} onClick={clearSelectedAnswer}
                    onChange={(event) => update(event.target.value)} />
                )}
              </section>
            );
          })}
        </div>
      )}
      {interaction.type === 'local_only' && (
        <div className="chat-gate-hint">{t('agentConversation.interactionTerminal')}</div>
      )}
      {chosen && !resolved && <p role="status">{t(chosen.approvalScope === 'turn' ? 'agentConversation.scopeTurn'
        : chosen.approvalScope === 'session' ? 'agentConversation.scopeSession'
        : chosen.approvalScope === 'policy' ? 'agentConversation.scopePolicy' : 'agentConversation.scopeUnknown')}</p>}
      {inlineError && !resolved && (
        <div className="chat-turn-notice is-warning" role="status">
          {inlineError}
        </div>
      )}
      <div className="chat-gate-actions" onPointerDown={(event) => {
        const active = document.activeElement;
        if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
          && event.currentTarget.parentElement?.contains(active)) event.preventDefault();
      }}>
        {resolved ? null : interaction.type === 'local_only' ? (
          <button type="button" className="chat-gate-btn primary" onClick={onOpenTerminal}>
            {t('agentConversation.openTerminal')}
          </button>
        ) : autoSubmitSelection && !chosen ? null : (
          <>
            {chosen && <button type="button" className="chat-gate-btn" disabled={busy}
              onClick={() => setSelected([])}>{t('common.cancel')}</button>}
            {clarification && interaction.canCancel && (
              <button type="button" className="chat-gate-btn" disabled={busy}
                onClick={() => respond({ type: 'cancel' })}>{t('common.cancel')}</button>
            )}
            <button type="button" className="chat-gate-btn primary" disabled={!value || busy}
              onClick={submit}>{t(busy ? 'common.loading' : checkingDelivery ? 'chat.outgoing.retryUnknown' : 'common.confirm')}</button>
          </>
        )}
      </div>
    </>
  );
}
