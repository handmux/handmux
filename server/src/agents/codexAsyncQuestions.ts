import { createHash } from 'node:crypto';
import type { ConversationQuestion } from '../agent-runtime/conversationTypes.js';

export const ASYNC_QUESTION_TOOL = 'request_user_input_async';
const OPEN = '<send_user_message_question_reply>';
const CLOSE = '</send_user_message_question_reply>';

export interface CodexAnswerGuard {
  validate(): Promise<boolean>;
  isCurrent(): boolean;
}

export interface CodexQuestion extends ConversationQuestion {
  nativeId: string;
  messageId: string;
}

function publicId(nativeId: string): string {
  return createHash('sha256').update(nativeId).digest('hex');
}

function questionId(nativeId: string, sourceViewId?: string): string {
  // A revert can keep the question and remove its answer. Give that view a new submission identity
  // without changing the ID Codex uses to match the answer or the row ID used by history.
  return publicId(sourceViewId === undefined ? nativeId : JSON.stringify([sourceViewId, nativeId]));
}

// Old desktop clients replied to the source item. Modern clients identify a single question.
export function answeredQuestionIdentity(nativeId: string, sourceViewId?: string): { id: string } | { messageId: string } {
  try {
    const parts: unknown = JSON.parse(nativeId);
    if (Array.isArray(parts) && parts.length === 3 && parts[0] === ASYNC_QUESTION_TOOL
      && typeof parts[1] === 'string' && parts[1] && Number.isSafeInteger(parts[2]) && parts[2] >= 0
      && JSON.stringify(parts) === nativeId) return { id: questionId(nativeId, sourceViewId) };
  } catch { /* Earlier clients used the raw tool call ID. */ }
  return { messageId: 'codex:questions:' + publicId(JSON.stringify([ASYNC_QUESTION_TOOL, nativeId, 0])) };
}

export function codexQuestions(itemId: unknown, value: unknown, sourceViewId?: string): CodexQuestion[] | undefined {
  if (typeof itemId !== 'string' || !itemId || !Array.isArray(value) || !value.length) return;
  const questions: CodexQuestion[] = [];
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry.title !== 'string' || !entry.title.trim()
      || (entry.options != null && (!Array.isArray(entry.options) || !entry.options.length
        || !entry.options.every((label: unknown) => typeof label === 'string' && label.trim())))) return;
    const nativeId = JSON.stringify([ASYNC_QUESTION_TOOL, itemId, index]);
    // Codex falls back to identity-free quoted text for oversize IDs. They cannot be reconciled.
    if (Buffer.byteLength(nativeId) > 512) return;
    const options: string[] = (entry.options ?? []).slice(0, 32)
      .filter((label: string) => Buffer.byteLength(label) <= 512);
    questions.push({
      id: questionId(nativeId, sourceViewId), nativeId, messageId: itemId,
      prompt: entry.title, ...(options.length ? { options } : {}),
    });
  }
  return questions;
}

export function questionMessageId(questions: CodexQuestion[]): string {
  return 'codex:questions:' + publicId(questions[0]!.nativeId);
}

export function publicQuestions(questions: CodexQuestion[]): ConversationQuestion[] {
  return questions.map(({ id, prompt, options, answered }) => ({
    id, prompt, ...(options ? { options } : {}), ...(answered ? { answered } : {}),
  }));
}

export function encodeCodexAnswer(question: CodexQuestion, answer: string): string {
  const title = Buffer.from(question.prompt);
  let end = Math.min(title.length, 512);
  while (end < title.length && (title[end]! & 0xc0) === 0x80) end--;
  const framing = title.toString('utf8', 0, end).replace(/[\r\n]/g, ' ');
  return OPEN + '\n' + JSON.stringify([{
    answer: answer.trim(), question: framing, questionItemId: question.nativeId,
  }]) + '\n' + CLOSE;
}

export interface CodexAnswerEntry { questionItemId: string; question: string; answer: string }

export function publicQuestionReply(reply: CodexAnswerEntry, sourceViewId?: string) {
  const target = answeredQuestionIdentity(reply.questionItemId, sourceViewId);
  return {
    ...('id' in target ? { questionId: target.id } : { messageId: target.messageId }),
    prompt: reply.question, answer: reply.answer,
  };
}

export function codexAnswerEntries(text: string): CodexAnswerEntry[] | null {
  let body = text.trim();
  if (body.startsWith('# Context from my IDE setup:\n')) {
    const marker = '\n## My request for Codex:\n';
    const offset = body.lastIndexOf(marker);
    if (offset < 0) return null;
    body = body.slice(offset + marker.length).trim();
  }
  if (!body.startsWith(OPEN) || !body.endsWith(CLOSE)) return null;
  try {
    const value: unknown = JSON.parse(body.slice(OPEN.length, -CLOSE.length));
    const entries = Array.isArray(value) ? value : [value];
    if (entries.length && entries.every((entry) => entry
      && typeof entry.questionItemId === 'string' && entry.questionItemId
      && typeof entry.question === 'string' && typeof entry.answer === 'string' && entry.answer.trim())) {
      return entries;
    }
  } catch { /* A quoted or malformed envelope is ordinary conversation text. */ }
  return null;
}

export function codexAnswerInput(content: unknown, textType: 'text' | 'input_text') {
  if (!Array.isArray(content)) return null;
  const parts = content.filter((part) => part?.type !== 'skill' && part?.type !== 'mention');
  return parts.length === 1 && parts[0]?.type === textType && typeof parts[0].text === 'string'
    ? codexAnswerEntries(parts[0].text) : null;
}

// App Server can see a terminal reply before the rollout writer flushes it. Reuse its current
// thread snapshot so delivery checks also work while no browser is observing Conversation.
export function currentCodexQuestion(
  turns: readonly { items?: { type?: string; id?: string; [key: string]: unknown }[] }[],
  id: string,
  durable?: CodexQuestion,
  sourceViewId?: string,
): CodexQuestion | undefined {
  if (durable?.answered) return;
  let question = durable;
  const answered = new Set<string>();
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (!question && item.type === 'agentMessage' && item.delivery === 'async') {
        question = codexQuestions(item.id, item.questions, sourceViewId)?.find((q) => q.id === id);
      }
      if (item.type === 'userMessage') {
        for (const reply of codexAnswerInput(item.content, 'text') ?? []) answered.add(reply.questionItemId);
      }
    }
  }
  return question && !answered.has(question.nativeId) && !answered.has(question.messageId) ? question : undefined;
}
