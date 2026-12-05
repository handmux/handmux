// What the interaction poller last SAW on a pane: a parsed menu, or no menu at all. The Inbox uses this as
// "current evidence" for a Hook permission gate, because the Hook cannot answer that question by itself:
// CodeBuddy fires PermissionRequest for every tool call it evaluates — including the ones its mode
// auto-approves, where no dialog is ever drawn (measured on 2.187.0: "don't ask again this session" still
// emitted `permreq` with no dialog on screen). A parsed menu is the only local proof that the pane is
// actually blocked waiting for a human, and the interaction adapter already polls for exactly that.
//
// One process owns this: the interaction adapter writes, the CodeBuddy Hook connector reads. Both live in
// the server process, so a plain map is enough — and it must stay advisory: a pane nobody is polling has no
// evidence, which is NOT the same as "no menu" (the reader falls back to its own timing rule).
export interface PendingMenuObservation {
  hasMenu: boolean;
  at: number;
}

export interface PendingMenuEvidence {
  record(paneId: string, hasMenu: boolean, at?: number): void;
  read(paneId: string): PendingMenuObservation | null;
}

const MAX_PANES = 128;

export function createPendingMenuEvidence(): PendingMenuEvidence {
  // Insertion-ordered so the oldest pane is evicted first; a pane is re-inserted on every record.
  const seen = new Map<string, PendingMenuObservation>();
  return {
    record(paneId, hasMenu, at = Date.now()) {
      seen.delete(paneId);
      seen.set(paneId, { hasMenu, at });
      if (seen.size > MAX_PANES) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
    },
    read(paneId) {
      return seen.get(paneId) ?? null;
    },
  };
}
