import { useState, useCallback, useRef } from 'react';
import type { useConversationAccess } from './useConversationAccess.js';
import type { useConversationControls } from './useConversationControls.js';

interface Inputs {
  conversationAccess: Pick<ReturnType<typeof useConversationAccess>, 'normalizedConversationIdentity'>;
  conversationControls: Pick<ReturnType<typeof useConversationControls>,
    'conversationControlCapabilities' | 'agentSessionControl' | 'agentConversationControls'
  >;
}

export function useConversationCommands({ conversationAccess, conversationControls }: Inputs) {
  const { normalizedConversationIdentity } = conversationAccess;
  const { conversationControlCapabilities, agentSessionControl, agentConversationControls } = conversationControls;

  const conversationControlRequestSequence = useRef(0);
  const [conversationControlRequest, setConversationControlRequest] = useState({
    identity: '', goal: 0, goalEdit: 0, model: 0,
  });
  const conversationRequestIdentity = normalizedConversationIdentity
    ? `${normalizedConversationIdentity.agentId}\0${normalizedConversationIdentity.sessionId}` : '';
  const requestForCurrentConversation = conversationControlRequest.identity === conversationRequestIdentity
    ? conversationControlRequest : { identity: conversationRequestIdentity, goal: 0, goalEdit: 0, model: 0 };
  const consumeModelOpenRequest = useCallback((requestId: number): void => {
    setConversationControlRequest((current) => current.identity === conversationRequestIdentity
      && current.model === requestId ? { ...current, model: 0 } : current);
  }, [conversationRequestIdentity]);
  const consumeGoalOpenRequest = useCallback((requestId: number): void => {
    setConversationControlRequest((current) => current.identity === conversationRequestIdentity
      && current.goal === requestId ? { ...current, goal: 0, goalEdit: 0 } : current);
  }, [conversationRequestIdentity]);
  const handleConversationSlash = useCallback(async (text: string): Promise<boolean> => {
    const match = text.trim().match(/^\/(model|effort|goal|compact|clear)(?:\s+([\s\S]+))?$/i);
    if (!match) return false;
    const command = match[1]!.toLowerCase();
    const argument = match[2]?.trim() ?? '';
    if (command === 'model' || command === 'effort') {
      if (!conversationControlCapabilities?.sessionControl) return false;
      if (!argument) {
        const requestId = ++conversationControlRequestSequence.current;
        setConversationControlRequest((current) => ({
          ...(current.identity === conversationRequestIdentity
            ? current : { goal: 0, goalEdit: 0, model: 0 }),
          identity: conversationRequestIdentity, model: requestId,
        }));
        return true;
      }
      await agentSessionControl.update(command === 'model' ? { model: argument } : { effort: argument });
      return true;
    }
    if (command === 'goal') {
      if (!conversationControlCapabilities?.conversationGoal) return false;
      const action = argument.toLowerCase();
      if (!argument || action === 'edit') {
        const request = ++conversationControlRequestSequence.current;
        setConversationControlRequest((current) => {
          return {
            ...(current.identity === conversationRequestIdentity
              ? current : { goal: 0, goalEdit: 0, model: 0 }),
            identity: conversationRequestIdentity, goal: request,
            goalEdit: action === 'edit' ? request : 0,
          };
        });
        return true;
      }
      const goalActions = agentConversationControls.snapshot?.goalActions ?? [];
      if (action === 'clear') {
        if (!goalActions.includes('clear')) return false;
        await agentConversationControls.goalAction('clear');
      }
      else if (action === 'pause' || action === 'resume') {
        if (!goalActions.includes('update')) return false;
        await agentConversationControls.goalAction('update', {
          status: action === 'pause' ? 'paused' : 'active',
        });
      } else {
        if (!goalActions.includes('start')) return false;
        await agentConversationControls.goalAction('start', { objective: argument });
      }
      return true;
    }
    if (!conversationControlCapabilities?.conversationCommands
      || !agentConversationControls.snapshot?.commands?.includes(command as 'compact' | 'clear')) return false;
    await agentConversationControls.command(command as 'compact' | 'clear');
    return true;
  }, [agentConversationControls, agentSessionControl, conversationControlCapabilities,
    conversationRequestIdentity]);

  return {
    handleConversationSlash, requestForCurrentConversation, consumeGoalOpenRequest,
    consumeModelOpenRequest,
  };
}
