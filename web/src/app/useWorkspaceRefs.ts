import type { ScheduledClock } from '../scheduledMessagesPresentation.js';
import { useState, useRef } from 'react';
import type { TerminalHandle } from '../components/Terminal.jsx';
import type { BottomDockHandle } from '../components/BottomDock.jsx';
import type { AgentConversationComposerHandle } from '../components/AgentConversationComposer.jsx';

export function useWorkspaceRefs() {
  const termRef = useRef<TerminalHandle | null>(null);
  const dockRef = useRef<BottomDockHandle | null>(null); // imperative handle into BottomDock — idea panel fills its input box
  const [scheduledClock, setScheduledClock] = useState<ScheduledClock | null>(null);
  const agentComposerRef = useRef<AgentConversationComposerHandle | null>(null);

  return {
    termRef, dockRef, scheduledClock, agentComposerRef, setScheduledClock,
  };
}
