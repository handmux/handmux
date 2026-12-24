import type { InboxRow } from '../../inbox.js';

// Use only the work inbox. The notification list may contain several pushes for one item.
export function pendingCount(rows: readonly InboxRow[]): number {
  return new Set(rows.filter(row => row.view !== 'working').map(row =>
    row.terminalNotificationId ? 'event:' + row.terminalNotificationId : 'pane:' + row.pane)).size;
}

let writes = Promise.resolve();
export function syncBadge(count: number): Promise<void> {
  // Serialize writes so an old count cannot land after a newer clear.
  writes = writes.then(async () => {
    if (count) await navigator.setAppBadge?.(count);
    else await navigator.clearAppBadge?.();
  }).catch(() => { /* OS policy may disable badges independently of notifications. */ });
  return writes;
}
