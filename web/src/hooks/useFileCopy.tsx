import { useLayoutEffect, useState } from 'react';
import { useCopyFeedback } from './useCopyFeedback.js';
import { t } from '../i18n';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import ActionSheet from '../components/ActionSheet.js';
import { useBackButton } from './useBackButton.js';

// A menu may disappear after a tap, but a failed copy must remain selectable.
export function useFileCopy(scope: string | null, revision?: unknown) {
  const [manual, setManual] = useState<string | null>(null);
  const feedback = useCopyFeedback(scope, revision, setManual);
  useBackButton(manual !== null, () => setManual(null));
  useLayoutEffect(() => setManual(null), [scope, revision]);

  const copy = (text: string, button?: string) => feedback.copy(text, button ?? null);
  const fallback = manual !== null && <OverlayPortal className="file-copy-overlay">
    <ActionSheet open centered title={t('doc.manualCopy')} onClose={() => setManual(null)}>
      <textarea className="file-copy-text" aria-label={t('doc.manualCopy')} value={manual} readOnly rows={5}
        autoFocus onFocus={event => event.currentTarget.select()} />
    </ActionSheet>
  </OverlayPortal>;
  return { copy, copied: feedback.copied, fallback };
}
