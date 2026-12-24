import { useEffect, useState, useCallback, useRef } from 'react';
import { getInboxSeen, getInboxReadTs, setInboxReadTs } from '../../storage.js';
import { maxTs } from '../../inbox.js';
import type { PaneInboxState } from '../../inbox.js';

export function useInboxState() {
  const [states, setStates] = useState<Record<string, PaneInboxState>>({}); // pane → {session,window,kind,…} from /api/states
  const [activityTick, setActivityTick] = useState(0);
  const terminalActivityOwnerRef = useRef<{paneId: string | null; allowed: boolean}>({paneId:null,allowed:false});
  const noteActivity = useCallback((paneId: string) => {
    const owner = terminalActivityOwnerRef.current;
    if (owner.allowed && owner.paneId === paneId) setActivityTick(tick => tick + 1);
  }, []);
  const [inboxOpen, setInboxOpen] = useState(false); // inbox dropdown open
  const [seen, setSeen] = useState(getInboxSeen); // pane → last-viewed ts (inbox read state)
  const [readTs, setReadTs] = useState(getInboxReadTs); // server-ts high-water mark for done history (null=unset)

  // First non-empty /states with no stored read-ts: treat everything already there as history (seed the
  // high-water mark to the current max ts) so a cold start doesn't flood the inbox with old completions.
  useEffect(() => {
    if (readTs != null) return;
    const m = maxTs(states);
    if (m > 0) { setInboxReadTs(m); setReadTs(m); }
  }, [states, readTs]);

  return {
    noteActivity, inboxOpen, setInboxOpen, setStates, setSeen, states, seen, readTs, setReadTs,
    terminalActivityOwnerRef, activityTick,
  };
}
