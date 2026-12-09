import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n';
import type { AgentInteractionController } from '../hooks/useAgentInteraction.js';
import type { AgentInteractionValue, PendingAgentInteraction } from '../agentInteractionTypes.js';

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
): AgentInteractionValue | null {
  if (interaction.type === 'approval') {
    return selected[0] ? { type: 'approval', optionId: selected[0] } : null;
  }
  if (isClarification(interaction)) {
    if (interaction.allowOther && text.trim() && text.length <= MAX_OTHER_LENGTH
      && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)) return { type: 'text', text };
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
  onOpenTerminal?: () => void;
}

export default function AgentInteractionLayer(props: AgentInteractionLayerProps) {
  const interaction = props.controller.pending[0] ?? null;
  return <InteractionForm key={interaction && isClarification(interaction) ? interaction.id : undefined}
    interaction={interaction} busy={props.controller.respondingId === interaction?.id}
    errorCode={props.controller.error}
    onRespond={(value) => props.controller.respond(interaction!, value)}
    {...(props.onOpenTerminal ? { onOpenTerminal: props.onOpenTerminal } : {})} />;
}

export function InteractionForm({
  busy, errorCode, onRespond, textQuestion = false,
  onOpenTerminal,
  interaction,
}: {
  interaction: InteractionFormData | null;
  busy: boolean;
  errorCode?: AgentInteractionController['error'];
  onRespond(value: AgentInteractionValue): Promise<void>;
  onOpenTerminal?: () => void;
  textQuestion?: boolean;
}) {
  const dialogTitleId = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setSelected([]);
    setText('');
    setAnswers({});
    setError('');
  }, [interaction?.id]);
  useEffect(() => {
    if (!interaction || (interaction.type !== 'text' && interaction.type !== 'editor')) return;
    // A pending interaction can arrive while the user is already typing in the conversation Composer.
    // Native autoFocus would steal that focus during hydration and make mobile browsers dismiss and
    // reopen the keyboard. Help only when the page has no other editor focused.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      || active instanceof HTMLElement && active.isContentEditable) return;
    textInputRef.current?.focus({ preventScroll: true });
  }, [interaction?.id, interaction?.type]);
  if (!interaction) return null;
  const clarification = textQuestion || isClarification(interaction);
  const promptId = clarification ? dialogTitleId : undefined;
  const value = responseValue(interaction, selected, text, answers);
  const standaloneSelectField = interaction.type === 'form'
    && interaction.fields?.length === 1
    && interaction.fields[0]?.type === 'select'
    && !interaction.fields[0].allowOther
    ? interaction.fields[0]
    : null;
  const autoSubmitSelection = (interaction.type === 'select' && !clarification)
    || interaction.type === 'approval'
    || standaloneSelectField !== null;
  const controllerError = errorCode === 'response_failed'
    ? t('agentConversation.interactionResponseFailed')
    : errorCode ? t('agentConversation.interactionUnavailable') : '';
  const respond = (nextValue: AgentInteractionValue | null): void => {
    if (!nextValue || busy) return;
    setError('');
    void onRespond(nextValue).catch(() => {
      setError(t('agentConversation.interactionResponseFailed'));
    });
  };
  const submit = (): void => { respond(value); };
  const chooseOption = (optionId: string): void => {
    if (busy) return;
    const nextSelected = interaction.type === 'multi_select'
      ? selected.includes(optionId)
        ? selected.filter((id) => id !== optionId)
        : [...selected, optionId]
      : [optionId];
    setSelected(nextSelected);
    if (clarification) {
      setText('');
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
  const otherLabel = t('agentConversation.interactionOther');
  const clearSelectedOption = (): void => {
    if (selected.length) setSelected([]);
  };
  const content = (
    <>
      <div className="chat-gate-prompt" id={promptId}>{textQuestion ? interaction.prompt : interactionPrompt(interaction)}</div>
      <InteractionDetails interaction={interaction} />
      {interaction.options && (
        <div className="chat-gate-options" role={interaction.type === 'multi_select'
          ? 'group' : 'radiogroup'} aria-labelledby={promptId}>
          {interaction.options.map((option) => {
            const active = selected.includes(option.id);
            return (
              <button key={option.id} type="button"
                role={interaction.type === 'multi_select' ? 'checkbox' : 'radio'}
                aria-checked={active} className={`chat-gate-opt${active ? ' on' : ''}`}
                disabled={busy} onClick={() => chooseOption(option.id)}>
                <span className="chat-gate-opt-label">{option.label}</span>
                {option.description
                  && <span className="chat-gate-opt-desc">{option.description}</span>}
              </button>
            );
          })}
        </div>
      )}
      {clarification && interaction.allowOther && (
        <input type="text" className="agent-interaction-input" aria-label={otherLabel}
          placeholder={otherLabel} value={text} maxLength={MAX_OTHER_LENGTH} disabled={busy}
          onFocus={clearSelectedOption} onClick={clearSelectedOption}
          onChange={(event) => {
            clearSelectedOption();
            setText(event.target.value);
          }} />
      )}
    </>
  );
  return (
    <div className="chat-gate agent-interaction-layer" role="dialog" aria-modal="true"
      aria-labelledby={promptId}>
      {clarification ? <div className="agent-interaction-form">{content}</div> : content}
      {(interaction.type === 'text' || interaction.type === 'editor') && (
        <textarea aria-labelledby={promptId} ref={textInputRef} className="chat-gate-input" value={text} disabled={busy}
          rows={interaction.type === 'editor' ? 4 : 2}
          onChange={(event) => setText(event.target.value)} />
      )}
      {interaction.type === 'form' && interaction.fields && (
        <div className="agent-interaction-form">
          {interaction.fields.map((field) => {
            const answer = answers[field.id] ?? '';
            const optionIds = new Set(field.options?.map((option) => option.id) ?? []);
            const otherValue = optionIds.has(answer) ? '' : answer;
            const update = (next: string): void => setAnswers((current) => ({
              ...current, [field.id]: next,
            }));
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
                  <input className="agent-interaction-input"
                    aria-label={field.prompt}
                    type={field.type === 'secret' ? 'password' : 'text'}
                    autoComplete={field.type === 'secret' ? 'off' : undefined}
                    value={field.type === 'select' ? otherValue : answer}
                    disabled={busy}
                    placeholder={field.type === 'select'
                      ? t('agentConversation.interactionOther')
                      : t('agentConversation.interactionPlaceholder')}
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
      {(error || errorCode) && (
        <div className="chat-turn-notice is-warning" role="status">
          {error || controllerError}
        </div>
      )}
      <div className="chat-gate-actions">
        {interaction.type === 'local_only' ? (
          <button type="button" className="chat-gate-btn primary" onClick={onOpenTerminal}>
            {t('agentConversation.openTerminal')}
          </button>
        ) : autoSubmitSelection ? null : (
          <>
            {clarification && interaction.canCancel && (
              <button type="button" className="chat-gate-btn" disabled={busy}
                onClick={() => respond({ type: 'cancel' })}>{t('common.cancel')}</button>
            )}
            <button type="button" className="chat-gate-btn primary" disabled={!value || busy}
              onClick={submit}>{busy ? t('common.loading') : t('common.confirm')}</button>
          </>
        )}
      </div>
    </div>
  );
}
