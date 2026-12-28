import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';

type Props = ComponentPropsWithoutRef<'button'> & { hint: string };

// Render outside the clipped, sometimes dimmed pane without changing the toolbar layout.
export const PaneToolButton = forwardRef<HTMLButtonElement, Props>(function PaneToolButton(
  {hint, onPointerDown, onClick, ...props}, ref,
) {
  const id = useId();
  const tip = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [visible, setVisible] = useState(false);
  const hide = () => { setAnchor(null); setVisible(false); };

  useEffect(() => {
    if (!anchor) return;
    const timer = window.setTimeout(() => setVisible(true), 300);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    // Keyboard focus may stay on one tool while the pointer moves to another.
    const leave = (event: Event) => { if (event.target instanceof Node && !anchor.contains(event.target)) hide(); };
    window.addEventListener('pointerover', leave, true);
    window.addEventListener('focusin', leave, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerover', leave, true);
      window.removeEventListener('focusin', leave, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', hide);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const node = tip.current;
    if (!node || !anchor) return;
    const box = anchor.getBoundingClientRect();
    const left = box.left + (box.width - node.offsetWidth) / 2;
    node.style.left = Math.max(8, Math.min(left, window.innerWidth - node.offsetWidth - 8)) + 'px';
    node.style.top = (box.bottom + node.offsetHeight + 14 <= window.innerHeight
      ? box.bottom + 6 : Math.max(8, box.top - node.offsetHeight - 6)) + 'px';
  }, [anchor, visible, hint]);

  return <>
    <button {...props} ref={ref} aria-describedby={visible ? id : undefined}
      onPointerEnter={e => { if (e.pointerType === 'mouse' && !e.buttons) setAnchor(e.currentTarget); }}
      onPointerLeave={hide} onPointerCancel={hide}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setAnchor(e.currentTarget); }}
      onBlur={hide} onPointerDown={e => { hide(); onPointerDown?.(e); }}
      onClick={e => { hide(); onClick?.(e); }}/>
    {visible && createPortal(<div id={id} ref={tip} role="tooltip" className="pane-tool-tip">{hint}</div>, document.body)}
  </>;
});
