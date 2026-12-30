import { useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { DesktopOverlayPortal, useDesktopOverlay } from '../overlays/OverlayHost.js';
import { placeDesktopMenu } from '../overlays/desktopMenu.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';

interface Props {
  anchor: RefObject<HTMLButtonElement>;
  align?: 'start' | 'end';
  label: string;
  className: string;
  backdrop: string;
  close: () => void;
  children: ReactNode;
}

// A split may be narrower than the menu. Desktop positions the portal from
// the actual trigger. Touch layouts keep their original composer-relative CSS.
export function ConversationPopover({ anchor, align = 'end', label, className, backdrop, close, children }: Props) {
  const desktop = useDesktopOverlay();
  const focus = useDesktopPanelFocus<HTMLElement>();
  const { ref } = focus;
  useLayoutEffect(() => {
    const panel = ref.current;
    const button = anchor.current;
    if (!desktop || !panel || !button) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const above = rect.top - panel.offsetHeight - 9;
      const below = rect.bottom + 9;
      const y = above < 8 && below + panel.offsetHeight <= window.innerHeight - 8 ? below : above;
      placeDesktopMenu(panel, align === 'start' ? rect.left : rect.right - panel.offsetWidth, y);
    };
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    observer?.observe(button);
    observer?.observe(panel);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor, align, desktop, ref]);
  return <DesktopOverlayPortal className="conversation-popover-layer">
    <div className={backdrop} data-conversation-overlay onClick={close} />
    <section {...focus}
      className={className} data-conversation-overlay role="dialog" aria-modal="true" aria-label={label}>
      {children}
    </section>
  </DesktopOverlayPortal>;
}
