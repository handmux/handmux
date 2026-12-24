import type { RootView } from '../../storage.js';
import { useToast } from '../../overlays/Toast.js';
import { useCallback, useRef, useState } from 'react';
import { reportBound } from '../../push.js';
import { t } from '../../i18n';
import { getBoundSessions, removeBoundSession, reorderBoundSessions } from '../../storage.js';

export function useBoundSessions() {
  const binding = useToast();
  const noticePerspective = useRef<RootView>();
  const setBindToast = useCallback((notice: { text: string; perspective?: RootView } | null) => {
    noticePerspective.current = notice?.perspective;
    if (!notice) binding.dismiss();
    else if (notice.perspective) binding.info(notice.text);
    else binding.success(notice.text);
  }, [binding]);
  const [bound, setBound] = useState(getBoundSessions); // session names pinned on this device
  const [drawerWindowOrderVersion, setDrawerWindowOrderVersion] = useState(0);
  const [drawerRevealRevision, setDrawerRevealRevision] = useState(0);
  const [drawerBoundRevealRevision, setDrawerBoundRevealRevision] = useState(0);

  const forgetDeletedSession = useCallback((name: string, feedback: ReturnType<typeof useToast>, message: string) => {
    try {
      setBound(removeBoundSession(name));
      void reportBound();
    } catch {
      setBound(items => items.filter(item => item !== name));
      feedback.warning(t('app.bindingNotSaved'));
      return;
    }
    feedback.success(message);
  }, [setBound]);

  const reorderSessions = (visible: string[], name: string, destination: number) => {
    try {
      setBound(reorderBoundSessions(visible, name, destination));
      void reportBound();
    } catch { binding.warning(t('app.bindingNotSaved')); }
  };

  return {
    reorderSessions, noticePerspective, setBindToast, forgetDeletedSession, setBound, setDrawerWindowOrderVersion, setDrawerRevealRevision,
    setDrawerBoundRevealRevision, bound, drawerRevealRevision, drawerBoundRevealRevision,
    drawerWindowOrderVersion,
  };
}
