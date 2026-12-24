import { useUploadJob, cancelUpload } from '../uploadJob.js';
import { t } from '../i18n';
import { useEscapeLayer } from '../hooks/useEscapeLayer.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import type { ReactNode } from 'react';

// A single transfer owns cancellation. Desktop leaves other panes interactive.
export default function UploadOverlay({desktop = false}: {desktop?: boolean}): ReactNode {
  const job = useUploadJob();
  useEscapeLayer(job.active && !desktop, cancelUpload);
  if (!job.active) return null;
  const sending = job.phase === 'sending';
  const pct = Math.round((job.pct || 0) * 100);
  return (
    <OverlayPortal>
      <div className={desktop ? 'upload-progress' : 'upload-overlay'} role={desktop ? 'status' : 'alertdialog'}
        aria-modal={desktop ? undefined : true} aria-label={t('upload.title')}>
        <div className="upload-card">
          {job.label && <div className="upload-card-label">{job.label}</div>}
          {sending ? (
            <>
              <div className="upload-bar"><div className="upload-bar-fill" style={{ width: `${pct}%` }} /></div>
              <div className="upload-card-sub">{pct}%</div>
            </>
          ) : (
            <>
              <div className="upload-spinner" aria-hidden="true" />
              <div className="upload-card-sub">{t('upload.processing')}</div>
            </>
          )}
          <button type="button" className="upload-cancel" onClick={cancelUpload}>{t('common.cancel')}</button>
        </div>
      </div>
    </OverlayPortal>
  );
}
