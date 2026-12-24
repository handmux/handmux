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
    const start = revisions.get(windowId);
    const active = () => alive.current && revisions.get(windowId) === start;
    let observed: HostPane[] | undefined;
    try {
      const fresh = await getPanes(windowId,{fresh:true});
      if (!active()) return;
      if (signature(current.panes) !== signature(fresh)) {
        observed = fresh;
        toast.warning(t('resize.splitChanged'));
        return;
      }
      if ('size' in intent) {
        await resizePane(pane,axis === 'width' ? intent.size : null,axis === 'height' ? intent.size : undefined);
      } else {
        // The Rex grid contract accepts at most ten character cells per write.
        // Each write validates its divider identity, size lock and live membership.
        let remaining = intent.delta;
        while (remaining && active()) {
          const delta = Math.max(-10,Math.min(10,remaining));
          const result = await resizeRexGrid(pane,{axis,id:intent.id,delta});
          remaining -= delta;
          if (!remaining || !active()) break;
          const check = await getPanes(windowId,{fresh:true});
          if (!active()) return;
          const actual = check.find(p => p.id === pane)?.splitRatios?.[axis];
          const expected = 'dividers' in result ? result.dividers.find(d => d.id === intent.id) : null;
          if (!actual || !expected || actual.id !== intent.id || Math.abs(actual.beforeRatio - expected.expectedRatio) > 1e-6
            || check.length !== fresh.length || check.some((p,i) => p.id !== fresh[i]?.id || p.splitSizeOwner?.dividerIds.includes(intent.id))) {
            observed = check;
            toast.warning(t('resize.splitChanged'));
            return;
          }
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
      try {
        if (active()) {
          bump();
          const revision = revisions.get(windowId);
          const result = observed ?? await getPanes(windowId,{fresh:true});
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
