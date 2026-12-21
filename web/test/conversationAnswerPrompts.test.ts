import { describe, expect, it } from 'vitest';
import { answerTurnCrossesPage, conversationAnswerPrompts } from '../src/conversationPresentation.js';
import type { AgentConversationViewItem } from '../src/hooks/useAgentConversation.js';

function message(key: string, role: 'user' | 'assistant', groupingId?: string) {
  return { key, provisional: false, item: {
    id: key, sessionId: 'session', kind: 'message', role, status: 'complete',
    ...(groupingId ? { groupingId } : {}),
    content: [{ type: 'text', text: key }],
  } } satisfies AgentConversationViewItem;
}

const question = message('  原问题\n**内容**', 'user', 'a');
const answer = message('reply', 'assistant', 'a');
const plain = message('plain', 'user');
const reply = message('answer', 'assistant');
const tool = { key: 'tool', provisional: false, item: {
  id: 'tool', sessionId: 'session', kind: 'tool_call', status: 'complete', name: 'read', callId: 'c',
} } satisfies AgentConversationViewItem;

describe('conversationAnswerPrompts', () => {
  it('preserves original text and uses native groups across intermediate assistant messages and tools', () => {
    const rows = [question, message('progress', 'assistant', 'a'), tool, answer];
    expect(conversationAnswerPrompts(rows, false).get(answer.key)).toBe(question.key);
  });

  it('crosses ungrouped compactions and progress markers only with an explicit matching group', () => {
    const markers: AgentConversationViewItem[] = [
      { key: 'compact', provisional: false, item: { id: 'compact', sessionId: 'session', kind: 'compaction', status: 'complete' } },
      ...['plan_updated', 'goal_updated'].map(code => ({ key: code, provisional: false, item: {
        id: code, sessionId: 'session', status: 'complete' as const, kind: 'notice' as const, level: 'info' as const, code, message: code,
      } })),
    ];
    expect(conversationAnswerPrompts([question, ...markers, answer], false).get(answer.key)).toBe(question.key);
    expect(conversationAnswerPrompts([plain, ...markers, reply], false).size).toBe(0);
    expect(answerTurnCrossesPage([...markers, answer], answer.key)).toBe(true);
    expect(answerTurnCrossesPage([message('other', 'user', 'b'), ...markers, answer], answer.key)).toBe(false);
    expect(answerTurnCrossesPage([question, ...markers, question, answer], answer.key)).toBe(true);
    expect(answerTurnCrossesPage([reply], reply.key)).toBe(false);
  });

  it('keeps the first prompt across follow-ups and never substitutes a partial page’s first steer', () => {
    const rows = [question, message('progress', 'assistant', 'a'), message('steer', 'user', 'a'),
      tool, message('more', 'user', 'a'), answer];
    expect(conversationAnswerPrompts(rows, false).get(answer.key)).toBe(question.key);
    expect(conversationAnswerPrompts(rows.slice(2), true).has(answer.key)).toBe(false);
    expect(answerTurnCrossesPage(rows.slice(2), answer.key)).toBe(true);
  });

  it('keeps the original prompt across a clarification card and its answer', () => {
    const card = message('clarify', 'assistant', 'a');
    const choice = message('private choice', 'user', 'a');
    const rows = [
      { ...card, item: { ...card.item, questions: [{ id: 'id', prompt: 'clarify' }] } },
      { ...choice, item: { ...choice.item, extensions: { 'conversation.answeredQuestions': ['id'] } } },
      answer,
    ];
    expect(conversationAnswerPrompts([question, ...rows], false).get(answer.key)).toBe(question.key);
    expect(conversationAnswerPrompts(rows, false).size).toBe(0);
    expect(answerTurnCrossesPage(rows, answer.key)).toBe(true);
  });

  it('supports a single ungrouped question with tools and a send receipt', () => {
    const rows = [{ ...plain, item: { ...plain.item, correlationId: 'send' } }, tool, reply];
    expect(conversationAnswerPrompts(rows, false).get(reply.key)).toBe(plain.key);
    expect(conversationAnswerPrompts([...rows, message('extra', 'assistant')], false).has('extra')).toBe(false);
  });

  it('does not treat a user steer during ungrouped work as a new question', () => {
    const steer = message('补充', 'user');
    const progress = message('处理中', 'assistant');
    const cases: AgentConversationViewItem[][] = [
      [plain, progress, tool, steer, reply],
      [plain, progress, tool, { ...tool, item: { ...tool.item, kind: 'tool_result', content: [], isError: false } }, steer, reply],
      ...['commentary', 'partial_answer'].map(phase => [plain, { ...progress, item: {
        ...progress.item, extensions: { 'conversation.answerInfo': { phase } },
      } }, steer, reply]),
    ];
    for (const rows of cases) expect(conversationAnswerPrompts(rows, false).has(reply.key)).toBe(false);
  });

  it('recognizes another ordinary question after a completed ungrouped tool-assisted reply', () => {
    const rows = [plain, tool, reply, message('下一问', 'user'), message('下一答', 'assistant')];
    expect([...conversationAnswerPrompts(rows, false)]).toEqual([[reply.key, plain.key], ['下一答', '下一问']]);
  });

  it('requires an unambiguous visible page boundary', () => {
    expect(conversationAnswerPrompts([answer], true).size).toBe(0);
    expect(conversationAnswerPrompts([question, answer], true).size).toBe(0);
    expect(conversationAnswerPrompts([message('progress', 'assistant', 'a'), question, answer], true).size).toBe(0);
    const previousTool: AgentConversationViewItem = { ...tool, item: {
      ...tool.item, groupingId: 'previous', kind: 'tool_result', content: [],
    } };
    expect(conversationAnswerPrompts([previousTool, question, answer], true).get(answer.key)).toBe(question.key);
    expect(conversationAnswerPrompts([reply, question, answer], true).get(answer.key)).toBe(question.key);
  });

  it('omits ambiguous, noncanonical or unavailable questions', () => {
    const cases: AgentConversationViewItem[][] = [
      [question, reply], [plain, answer], [question, message('other', 'assistant', 'b')],
      [plain, message('second', 'user'), reply],
      [{ ...question, item: { ...question.item, status: 'truncated' } }, message('steer', 'user', 'a'), answer],
      [question, { ...answer, item: { ...answer.item, sessionId: 'elsewhere' } }],
      [question, { ...tool, item: { ...tool.item, groupingId: 'b' } }, answer],
      [plain, { ...tool, item: { ...tool.item, kind: 'interrupt', actor: 'user' } }, reply],
      [{ ...plain, provisional: true }, reply],
      [{ ...plain, outgoing: { status: 'failed', clientRequestId: 'x', text: 'x' } }, reply],
      [{ ...plain, item: { ...plain.item, extensions: { 'conversation.answeredQuestions': ['q'] } } }, reply],
      [{ ...plain, item: { ...plain.item, status: 'truncated' } }, reply],
      [{ ...plain, item: { ...plain.item, content: [{ type: 'resource', name: 'private', resourceId: 'r' }] } }, reply],
      [message('   ', 'user'), reply],
    ];
    for (const rows of cases) expect(conversationAnswerPrompts(rows, false).size).toBe(0);
  });
});
