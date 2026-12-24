import {useLayoutEffect, useRef} from 'react';

// All visible terminals share one local scale. Xterm still owns its original
// column count, cursor and mouse coordinates. No host resize occurs on reflow.
export function useDesktopScale(enabled: boolean, identity: string) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = host.current;
    if (!enabled || !root || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      let scale = 1;
      for (const screen of root.querySelectorAll<HTMLElement>('.terminal .xterm-screen')) {
        const width = screen.closest<HTMLElement>('.terminal-wrap')?.clientWidth;
        if (width && screen.offsetWidth) scale = Math.min(scale,width / screen.offsetWidth);
      }
      root.style.setProperty('--terminal-scale',String(scale));
    };
    const invalidate = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(invalidate);
    resize.observe(root);
    const observeScreens = () => {
      resize.disconnect();
      resize.observe(root);
      root.querySelectorAll('.terminal-wrap,.terminal .xterm-screen').forEach(element => resize.observe(element));
      invalidate();
    };
    observeScreens();
    const changes = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes,...record.removedNodes].some(node =>
        node instanceof Element && (node.matches('.terminal-wrap,.xterm-screen') || node.querySelector('.terminal-wrap,.xterm-screen'))))) observeScreens();
    });
    changes.observe(root,{childList:true,subtree:true});
    return () => { changes.disconnect(); resize.disconnect(); cancelAnimationFrame(frame);root.style.removeProperty('--terminal-scale'); };
  },[enabled,identity]);
  return host;
}
