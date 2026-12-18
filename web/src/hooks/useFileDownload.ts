import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../apiErrors.js';
import { downloadFile } from '../api.js';
import { useToast } from '../overlays/Toast.js';
import { t } from '../i18n';

export function useFileDownload(scope: string | null) {
  const toast = useToast();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<{ controller: AbortController; name: string; percent: number | null } | null>(null);
  useEffect(() => {
    setPending(null);
    // Let the download finish, but never report its result on a different document.
    return () => { active.current = null; toast.dismiss(); };
  }, [scope, toast]);

  const start = async (path: string, name: string) => {
    if (!scope || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    toast.dismiss();
    setPending({ controller, name, percent: null });
    try {
      await downloadFile(path, fraction => {
        if (active.current === controller) setPending({ controller, name, percent: Math.round(fraction * 100) });
      }, controller.signal);
      if (active.current === controller && !controller.signal.aborted) toast.info(t('doc.downloadStarted'));
    } catch (error) {
      if (active.current === controller && !controller.signal.aborted) {
        toast.error(t(error instanceof ApiError && error.status === 404 ? 'app.docNotFound' : 'doc.downloadFailed'));
      }
    } finally {
      if (active.current === controller) { active.current = null; setPending(null); }
    }
  };

  return { pending, start };
}
