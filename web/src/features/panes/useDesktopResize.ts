import { useEffect, useRef, useState } from 'react';
import { ApiError, getPanes, resizePane, resizeRexGrid } from '../../api.js';
import { useToast } from '../../overlays/Toast.js';
import { t } from '../../i18n';
import type { CurrentWorkspace, HostPane } from '../../workspace/types.js';
import type { ResizeIntent } from './desktopGeometry.js';

function signature(panes: HostPane[]) {
  return JSON.stringify(panes.map(p => [p.id,p.width,p.height,p.left,p.top,p.layout,p.splitRatios,p.splitSizeOwner]));
}

export function useDesktopResize(current: CurrentWorkspace, revisions: Map<string,number>,
  refresh: (windowId: string, panes: HostPane[]) => void, handledAuth: (error: unknown) => boolean) {
  const toast = useToast();
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const windowId = current.window.id;
  const resize = async (intent: ResizeIntent) => {
    if (pending.current || !alive.current) return;
    pending.current = true;
    setBusy(true);
    const {pane,axis} = intent;
    const bump = () => revisions.set(windowId,(revisions.get(windowId) ?? 0) + 1);
    bump();
    try {
      const fresh = await getPanes(windowId,{fresh:true});
      if (!alive.current) return;
      if (signature(current.panes) !== signature(fresh)) {
        refresh(windowId,fresh);
        toast.warning(t('resize.splitChanged'));
        return;
      }
      if ('size' in intent) {
        await resizePane(pane,axis === 'width' ? intent.size : null,axis === 'height' ? intent.size : undefined);
      } else {
        // The Rex grid contract accepts at most ten character cells per write.
        // Each write validates its divider identity, size lock and live membership.
        let remaining = intent.delta;
        while (remaining && alive.current) {
          const delta = Math.max(-10,Math.min(10,remaining));
          await resizeRexGrid(pane,{axis,id:intent.id,delta});
          remaining -= delta;
        }
      }
    } catch (e) {
      if (!handledAuth(e)) {
        const code = e instanceof ApiError ? e.code : null;
        toast.error(t(code === 'REX_GRID_OWNED' ? 'resize.rexSizeUnknown' :
          code === 'REX_GRID_LIMIT' ? 'resize.rexSizeLimit' :
          code === 'REX_TOPOLOGY_CHANGED' ? 'resize.splitChanged' : 'resize.splitFailed'));
      }
    } finally {
      bump();
      const revision = revisions.get(windowId);
      try {
        if (alive.current) {
          const result = await getPanes(windowId,{fresh:true});
          if (alive.current && revisions.get(windowId) === revision) {
            bump();
            refresh(windowId,result);
          }
        }
      } catch (error) {
        if (!handledAuth(error)) toast.warning(t('resize.splitFailed'));
      }
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return {busy,resize};
}
