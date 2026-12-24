import { useEffect, useState, useCallback, useRef } from 'react';
import type { useNavigationState } from '../../workspace/useNavigationState.js';

interface CompletedChatEntryRequest {
  paneId: string;
  session: string;
  window: string;
  request: number;
}

interface Inputs {
  workspace: Pick<ReturnType<typeof useNavigationState>, 'current'>;
}

export function useEntryRequests({ workspace }: Inputs) {
  const { current } = workspace;

  const [chatFollowLatest, setChatFollowLatest] = useState({ paneId: '', request: 0 });
  const [completedChatEntry, setCompletedChatEntry] = useState<CompletedChatEntryRequest | null>(null);
  const completedChatEntrySeqRef = useRef(0);

  const requestChatFollowLatest = useCallback((paneId: string): void => {
    setChatFollowLatest((currentRequest) => ({
      paneId,
      request: currentRequest.request + 1,
    }));
  }, []);

  const consumeCompletedChatEntry = useCallback((request: number): void => {
    setCompletedChatEntry((currentRequest) => (
      currentRequest?.request === request ? null : currentRequest
    ));
  }, []);
  const completedEntryRequest = completedChatEntry
    && completedChatEntry.paneId === current?.paneId
    && completedChatEntry.window === current?.window.id
    && completedChatEntry.session === current?.session.name
    ? completedChatEntry.request : 0;
  useEffect(() => {
    if (!completedChatEntry || !current) return;
    if (completedChatEntry.paneId !== current.paneId
      || completedChatEntry.window !== current.window.id
      || completedChatEntry.session !== current.session.name) setCompletedChatEntry(null);
  }, [completedChatEntry, current]);

  return {
    setCompletedChatEntry, completedChatEntrySeqRef, completedEntryRequest, consumeCompletedChatEntry,
    chatFollowLatest, requestChatFollowLatest,
  };
}
