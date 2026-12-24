// Sidebar drags can reflow the conversation without resizing the window.
// A growing draft also resizes the transcript, but must not resize itself again.
export function observeConversationColumn(element: HTMLElement | null, sync: () => void) {
  if (!element?.closest('.conversation-page') || typeof ResizeObserver === 'undefined') return;
  const widthOnly = element instanceof HTMLTextAreaElement;
  let width = element.clientWidth;
  let height = element.clientHeight;
  let wide = window.innerWidth >= 735;
  const observer = new ResizeObserver(() => {
    const changed = width !== element.clientWidth || (!widthOnly && height !== element.clientHeight);
    width = element.clientWidth;
    height = element.clientHeight;
    const wasWide = wide;
    wide = window.innerWidth >= 735;
    if (changed && (wasWide || wide)) sync();
  });
  observer.observe(element);
  return () => observer.disconnect();
}
