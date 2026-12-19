import type {
  ConversationDelta,
  ConversationEvent,
  ConversationItem,
  ConversationItemDraft,
} from './agentConversationTypes.js';

export interface AgentConversationProjectionSlot {
  key: string;
  item?: ConversationItem | ConversationItemDraft;
  provisionalId?: string;
  durableItemId?: string;
  /** Durable contents to restore if an in-place draft cannot be continued. */
  durableItem?: ConversationItem;
  provisional: boolean;
  live: boolean;
  historyGrace?: true;
}

export interface AgentConversationProjection {
  slots: AgentConversationProjectionSlot[];
  lastSequence: number;
}

function durableSlot(item: ConversationItem, key = `durable:${item.id}`): AgentConversationProjectionSlot {
  return {
    key,
    item: structuredClone(item),
    provisional: false,
    live: false,
  };
}

interface GoalSlotIdentity {
  objective: string;
  status: string;
  lifecycle: string;
  createdAt: number | null;
}

function goalSlotIdentity(item: ConversationItem | ConversationItemDraft): GoalSlotIdentity | null {
  if (item.kind !== 'notice' || item.code !== 'goal_updated') return null;
  const goal = item.extensions?.['conversation.goal'];
  const event = item.extensions?.['conversation.goalEvent'];
  if (!goal || typeof goal !== 'object' || Array.isArray(goal) || typeof event !== 'string') return null;
  const objective = typeof goal.objective === 'string' ? goal.objective : null;
  const status = typeof goal.status === 'string' ? goal.status : null;
  if (!objective || !status) return null;
  const createdAt = typeof goal.createdAt === 'number' && Number.isFinite(goal.createdAt)
    ? goal.createdAt : null;
  const lifecycle = status === 'active' && ['set', 'restarted', 'active'].includes(event)
    ? 'active' : event;
  return { objective, status, lifecycle, createdAt };
}

function sameGoalSlot(
  left: ConversationItem | ConversationItemDraft,
  right: ConversationItem | ConversationItemDraft,
): boolean {
  const leftGoal = goalSlotIdentity(left);
  const rightGoal = goalSlotIdentity(right);
  return leftGoal !== null && rightGoal !== null
    && leftGoal.objective === rightGoal.objective
    && leftGoal.status === rightGoal.status
    && leftGoal.lifecycle === rightGoal.lifecycle
    && (leftGoal.createdAt === null || rightGoal.createdAt === null
      || leftGoal.createdAt === rightGoal.createdAt);
}

function sameSettledLiveOccurrence(
  left: ConversationItem | ConversationItemDraft,
  right: ConversationItem,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'tool_call' && right.kind === 'tool_call') return left.callId === right.callId;
  if (left.kind === 'tool_result' && right.kind === 'tool_result') return left.callId === right.callId;
  return left.kind === 'message' && right.kind === 'message'
    && left.role === right.role
    && 'sourceCreatedAt' in left && left.sourceCreatedAt !== undefined
    && right.sourceCreatedAt !== undefined
    && left.sourceCreatedAt === right.sourceCreatedAt;
}

export function emptyAgentConversationProjection(): AgentConversationProjection {
  return { slots: [], lastSequence: 0 };
}

function discardDraft(slot: AgentConversationProjectionSlot): AgentConversationProjectionSlot[] {
  if (!slot.provisional) return [slot];
  return slot.durableItem ? [durableSlot(slot.durableItem, slot.key)] : [];
}

export function discardAgentConversationDrafts(
  state: AgentConversationProjection,
  lastSequence = state.lastSequence,
): AgentConversationProjection {
  return { slots: state.slots.flatMap(discardDraft), lastSequence };
}

/** On disconnect an in-place update can fall back to its row; independent drafts remain readable. */
export function restoreConversationDurableRows(state: AgentConversationProjection): AgentConversationProjection {
  if (!state.slots.some(slot => slot.provisional && slot.durableItem)) return state;
  return { ...state, slots: state.slots.flatMap(slot => slot.durableItem ? discardDraft(slot) : [slot]) };
}

/** Apply answers from the canonical page to questions already loaded in this view. */
export function applyCanonicalConversationAnswers(
  state: AgentConversationProjection,
  items: readonly ConversationItem[],
): AgentConversationProjection {
  const questionIds = new Set<string>();
  const messageIds = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'message' || item.role !== 'user') continue;
    const questions = item.extensions?.['conversation.answeredQuestions'];
    const messages = item.extensions?.['conversation.answeredQuestionMessages'];
    if (Array.isArray(questions)) {
      for (const id of questions) if (typeof id === 'string') questionIds.add(id);
    }
    if (Array.isArray(messages)) {
      for (const id of messages) if (typeof id === 'string') messageIds.add(id);
    }
  }
  if (!questionIds.size && !messageIds.size) return state;
  const apply = <Item extends ConversationItem | ConversationItemDraft>(item: Item, messageId?: string): Item => {
    if (item.kind !== 'message' || !item.questions) return item;
    const wholeMessage = messageId !== undefined && messageIds.has(messageId);
    let changed = false;
    const questions = item.questions.map((question) => {
      if (question.answered || (!wholeMessage && !questionIds.has(question.id))) return question;
      changed = true;
      return { ...question, answered: true as const };
    });
    return changed ? { ...item, questions } : item;
  };
  let changed = false;
  const slots = state.slots.map((slot) => {
    const messageId = slot.item && 'id' in slot.item ? slot.item.id : slot.durableItem?.id ?? slot.provisionalId;
    const item = slot.item && apply(slot.item, messageId);
    const durableItem = slot.durableItem && apply(slot.durableItem, messageId);
    if (item === slot.item && durableItem === slot.durableItem) return slot;
    changed = true;
    return { ...slot, ...(item ? { item } : {}), ...(durableItem ? { durableItem } : {}) };
  });
  return changed ? { ...state, slots } : state;
}

/** Seed an authoritative page and keep the keys of already known rows. */
export function seedAgentConversationProjection(
  items: ConversationItem[],
  streamSequence: number,
  previous?: AgentConversationProjection,
  options: { retainDurableUpdates?: boolean } = {},
): AgentConversationProjection {
  const seen = new Set<string>();
  const uniqueItems = items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const previousSlots = previous?.slots ?? [];
  const claimedPrevious = new Set<number>();
  const inheritedSlots = new Map<number, AgentConversationProjectionSlot>();

  // Exact durable identity always wins globally. Besides preserving an already handed-off slot across
  // later epochs, this reserves exact occurrences before the Goal-only semantic fallback runs.
  uniqueItems.forEach((item, itemIndex) => {
    const previousIndex = previousSlots.findIndex((slot, slotIndex) => (
      !claimedPrevious.has(slotIndex) && (slot.provisional
        ? slot.durableItem?.id === item.id
        : slot.durableItemId === item.id || (slot.item && 'id' in slot.item && slot.item.id === item.id))
    ));
    if (previousIndex < 0) return;
    claimedPrevious.add(previousIndex);
    inheritedSlots.set(itemIndex, previousSlots[previousIndex]!);
  });

  // A Connector can settle a low-latency live item before its native durable id exists. Transfer
  // that row to the authoritative occurrence once the history barrier exposes it. Matching is limited
  // to provider-stable identities (callId or an exact native message timestamp), newest-to-newest.
  for (let itemIndex = uniqueItems.length - 1; itemIndex >= 0; itemIndex--) {
    if (inheritedSlots.has(itemIndex)) continue;
    const item = uniqueItems[itemIndex]!;
    for (let slotIndex = previousSlots.length - 1; slotIndex >= 0; slotIndex--) {
      const slot = previousSlots[slotIndex];
      if (!slot || claimedPrevious.has(slotIndex) || slot.provisional || slot.live !== true
        || !slot.item || !sameSettledLiveOccurrence(slot.item, item)) continue;
      claimedPrevious.add(slotIndex);
      inheritedSlots.set(itemIndex, slot);
      break;
    }
  }

  // App Server's immediate Goal card and the later injected rollout context intentionally have
  // different ids. Transfer only settled live slots, newest occurrence to newest occurrence, once.
  // A slot that was already made authoritative (`live: false`) may keep its key only by exact id;
  // otherwise a later identical Goal could steal an older occurrence's position.
  for (let itemIndex = uniqueItems.length - 1; itemIndex >= 0; itemIndex--) {
    if (inheritedSlots.has(itemIndex)) continue;
    const item = uniqueItems[itemIndex]!;
    if (!goalSlotIdentity(item)) continue;
    for (let slotIndex = previousSlots.length - 1; slotIndex >= 0; slotIndex--) {
      const slot = previousSlots[slotIndex];
      if (!slot || claimedPrevious.has(slotIndex) || slot.provisional || slot.live !== true
        || !slot.item || !sameGoalSlot(slot.item, item)) continue;
      claimedPrevious.add(slotIndex);
      inheritedSlots.set(itemIndex, slot);
      break;
    }
  }

  return {
    slots: uniqueItems.map((item, itemIndex) => {
      const prior = inheritedSlots.get(itemIndex);
      return options.retainDurableUpdates && prior?.durableItem
        ? { ...prior, durableItem: structuredClone(item) }
        : durableSlot(item, prior?.key);
    }),
    lastSequence: streamSequence,
  };
}

/** Prepend durable history, moving only live rows that the page identifies exactly. */
export function prependAgentConversationItems(
  state: AgentConversationProjection,
  items: ConversationItem[],
): AgentConversationProjection {
  const seen = new Set<string>();
  const liveById = new Map<string, AgentConversationProjectionSlot>();
  for (const slot of state.slots) {
    const id = slot.item && 'id' in slot.item ? slot.item.id
      : slot.durableItem?.id ?? slot.durableItemId ?? slot.provisionalId;
    if (!id) continue;
    if (slot.live) liveById.set(id, slot);
    else seen.add(id);
  }

  const moved = new Set<AgentConversationProjectionSlot>();
  const older = items.flatMap((item) => {
    if (seen.has(item.id)) return [];
    seen.add(item.id);
    const live = liveById.get(item.id);
    if (!live) return [durableSlot(item)];

    // The page determines position. The live event may already contain a newer version of the row.
    moved.add(live);
    if (live.provisional) return [{ ...live, durableItem: structuredClone(item), live: false }];
    const settled = live.item && 'id' in live.item ? live.item : item;
    return [durableSlot(settled, live.key)];
  });
  return older.length
    ? { ...state, slots: [...older, ...state.slots.filter((slot) => !moved.has(slot))] }
    : state;
}

function nextDraft(current: ConversationItemDraft, delta: ConversationDelta): ConversationItemDraft {
  if (delta.op === 'item.replace') {
    if (current.kind !== delta.draft.kind
      || (current.kind === 'message' && delta.draft.kind === 'message' && current.role !== delta.draft.role)
      || (current.kind === 'tool_call' && delta.draft.kind === 'tool_call'
        && current.callId !== delta.draft.callId)
      || (current.kind === 'tool_result' && delta.draft.kind === 'tool_result'
        && current.callId !== delta.draft.callId)) {
      throw new Error('Conversation delta changed provisional identity');
    }
    return structuredClone(delta.draft);
  }
  const next = structuredClone(current);
  if (delta.target === 'reasoning_summary.text' && next.kind === 'reasoning_summary') {
    next.text += delta.text;
    return next;
  }
  if ((delta.target === 'message.content' && next.kind === 'message')
    || (delta.target === 'tool_result.content' && next.kind === 'tool_result')) {
    const index = delta.blockIndex ?? next.content.length - 1;
    const block = next.content[index];
    if (!block || block.type !== 'text') throw new Error('Conversation delta has no text target');
    block.text += delta.text;
    return next;
  }
  throw new Error('Conversation delta target does not match its item');
}

function provisionalIndex(state: AgentConversationProjection, provisionalId: string): number {
  return state.slots.findIndex((slot) => (
    slot.provisional && slot.provisionalId === provisionalId
  ));
}

export function applyAgentConversationEvent(
  state: AgentConversationProjection,
  event: ConversationEvent,
): AgentConversationProjection {
  if (event.sequence <= state.lastSequence) return state;
  if (event.type === 'item.opened') {
    if (provisionalIndex(state, event.provisionalId) >= 0) {
      throw new Error('Conversation item.opened reused a provisional id');
    }
    const snapshotIndex = state.slots.findIndex((slot) => (
      !slot.provisional && slot.item && 'id' in slot.item && slot.item.id === event.provisionalId
    ));
    if (snapshotIndex >= 0) {
      // Updates and replay can open a row already present in a durable page. Keep the known
      // row's history position and its last durable contents while applying the live draft.
      const slots = [...state.slots];
      const current = slots[snapshotIndex];
      if (!current?.item || !('id' in current.item)) throw new Error('Conversation snapshot item lost its slot');
      slots[snapshotIndex] = {
        ...current,
        ...(current.live ? {} : { durableItem: current.item }),
        item: structuredClone(event.draft),
        provisionalId: event.provisionalId,
        provisional: true,
      };
      return { slots, lastSequence: event.sequence };
    }
    return {
      slots: [...state.slots, {
        key: `live:${event.provisionalId}`,
        provisionalId: event.provisionalId,
        item: structuredClone(event.draft),
        provisional: true,
        live: true,
      }],
      lastSequence: event.sequence,
    };
  }
  if (event.type === 'item.delta') {
    const index = provisionalIndex(state, event.provisionalId);
    if (index < 0) throw new Error('Conversation delta arrived before item.opened');
    const current = state.slots[index];
    if (!current?.item || 'id' in current.item) {
      throw new Error('Conversation delta arrived after item.settled');
    }
    const slots = [...state.slots];
    slots[index] = { ...current, item: nextDraft(current.item, event.delta) };
    return { slots, lastSequence: event.sequence };
  }
  if (event.type === 'item.settled') {
    const index = provisionalIndex(state, event.provisionalId);
    if (index < 0) throw new Error('Conversation settlement arrived before item.opened');
    if (!event.item) {
      const slots = [...state.slots];
      const current = slots[index];
      if (!current || !event.durableItemId) {
        throw new Error('Conversation settlement has no durable identity');
      }
      // An id-only settlement keeps the existing durable contents or an ordered placeholder
      // until the authoritative page arrives.
      slots[index] = current.durableItem?.id === event.durableItemId
        ? durableSlot(current.durableItem, current.key)
        : { key: current.key, durableItemId: event.durableItemId, provisional: false, live: true };
      return {
        slots,
        lastSequence: event.sequence,
      };
    }
    const durableIndex = state.slots.findIndex((slot, slotIndex) => (
      slotIndex !== index && slot.item && 'id' in slot.item && slot.item.id === event.item?.id
    ));
    if (durableIndex >= 0) {
      // A reconnect can read a page that is ahead of the shared stream replay. In that race the page
      // already owns the item's canonical position. Transfer the live slot identity to that position
      // before discarding the redundant copy, so an optimistic steer anchored to it does not jump.
      const current = state.slots[index];
      const durable = state.slots[durableIndex];
      if (!current || !durable) throw new Error('Conversation settlement lost its slot');
      const slots = state.slots.map((slot, slotIndex) => (
        slotIndex === durableIndex ? { ...slot, key: current.key } : slot
      ));
      return {
        slots: slots.filter((_, slotIndex) => slotIndex !== index),
        lastSequence: event.sequence,
      };
    }
    const slots = [...state.slots];
    const current = slots[index];
    if (!current) throw new Error('Conversation settlement lost its provisional slot');
    const { durableItem, ...slot } = current;
    slots[index] = {
      ...slot,
      item: structuredClone(event.item),
      durableItemId: event.item.id,
      provisional: false,
      live: durableItem?.id !== event.item.id,
    };
    return { slots, lastSequence: event.sequence };
  }
  if (event.type === 'item.cancelled') {
    const index = provisionalIndex(state, event.provisionalId);
    if (index < 0) throw new Error('Conversation cancellation arrived before item.opened');
    return {
      slots: state.slots.flatMap((slot, slotIndex) => slotIndex === index ? discardDraft(slot) : [slot]),
      lastSequence: event.sequence,
    };
  }
  if (event.type === 'stream.gap') {
    return discardAgentConversationDrafts(state, event.sequence);
  }
  return { ...state, lastSequence: event.sequence };
}
