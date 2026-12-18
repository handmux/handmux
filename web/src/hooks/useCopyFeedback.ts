import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard.js';
import { useToast } from '../overlays/Toast.js';
import { t } from '../i18n';

export function useCopyFeedback(scope?: string | null, revisionKey?: unknown, onManual?: (text: string) => void) {
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const revision = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const cancel = useCallback(() => {
    revision.current++;
    clearTimeout(timer.current);
    toast.dismiss();
  }, [toast]);
  const reset = useCallback(() => { cancel(); setCopied(null); }, [cancel]);
  useLayoutEffect(() => { setCopied(null); return cancel; }, [scope, revisionKey, cancel]);
  const copy = useCallback(async (text: string, key: string | null = 'copy') => {
    reset();
    const request = revision.current;
    const ok = await copyText(text);
    if (request !== revision.current) return false;
    if (!ok) {
      if (onManual) onManual(text);
      else toast.error(t('common.copyFailed'));
      return false;
    }
    if (key === null) { toast.success(t('common.copied')); return true; }
    setCopied(key);
    timer.current = setTimeout(() => setCopied(null), 1500);
    return true;
  }, [reset, toast, onManual]);
  return { copied, copy, reset };
}
