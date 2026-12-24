import { useState, useRef, useEffect } from 'react';
import { uploadFile, UnauthorizedError, UploadAbort } from '../api.js';
import { startUpload, updateUpload, finishUpload } from '../uploadJob.js';
import { useToast } from '../overlays/Toast.js';
import { splitUploadable, uploadedPath, uploadOutcomeUnknown } from '../uploadTypes.js';
import { t } from '../i18n';
import type { UploadPhase } from '../uploadJob.js';

export interface UploadNote {
  label: string;
  error?: boolean;
}

export interface UseUploadOptions {
  cwd?: string | null;
  onAuthFail?: () => void;
  onPaths: (paths: string[]) => void;
}

export interface UploadController {
  upload: UploadNote | null;
  uploadFiles: (files: File[], isCurrent?: () => boolean) => Promise<void>;
}

interface FailedUpload {
  name: string;
  reason: string;
}

// The dock's ＋ multi-select upload pipeline, lifted out of BottomDock verbatim. It owns only the transient
// post-run note state (`upload` = { label, pct, error } | null) and its auto-dismiss timer; the active-
// transfer progress lives in the app-wide UploadOverlay (uploadJob store). Deliberately independent of the
// dock's gesture/keyboard/composer state machine — composer integration is one callback, `onPaths(paths[])`,
// which BottomDock implements (append the uploaded absolute paths into the box). `cwd` = the pane's dir the
// files land under; `onAuthFail` bubbles a 401.
export function useUpload({ cwd, onAuthFail, onPaths }: UseUploadOptions): UploadController {
  const toast = useToast();
  const [upload, setUpload] = useState<UploadNote | null>(null);
  const upTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUploadTimer = (): void => {
    if (upTimerRef.current !== null) clearTimeout(upTimerRef.current);
    upTimerRef.current = null;
  };
  useEffect(() => () => clearUploadTimer(), []); // 卸载时清掉上传提示自动消失的定时器

  // ＋ upload: native multi-select → upload each file sequentially into this cwd's space under
  // ~/.handmux/uploads (server creates it; kept out of the project tree so nothing gets committed).
  // Progress shows per-file with an (n/total) counter; a partial failure leaves a red note that
  // self-clears. Succeeded paths (absolute) get pasted into the box via onPaths.
  const uploadFiles = async (files: File[], isCurrent: () => boolean = () => true): Promise<void> => {
    if (!isCurrent()) return;
    const { allowed: list, rejected } = splitUploadable(files);
    if (!list.length) {
      if (rejected.length) {
        clearUploadTimer();
        setUpload({ label: t('dock.upload.rejected', { names: rejected.join(t('common.listSeparator')) }), error: true });
        upTimerRef.current = setTimeout(() => setUpload(null), 3500);
      }
      return;
    }
    const total = list.length;
    let unknown = false;
    const paths: string[] = [];
    const failed: FailedUpload[] = [];
    // One AbortController for the whole batch → the overlay's Cancel aborts the in-flight file and we
    // break out of the loop. Active-transfer feedback lives in the app-wide overlay (uploadJob store).
    const ac = new AbortController();
    const firstFile = list[0];
    if (!firstFile) return;
    if (!startUpload(ac, t('dock.upload.progress', { name: firstFile.name, tag: total > 1 ? t('common.batchProgress', { done: 1, total }) : '' }))) {
      toast.warning(t('upload.busy'));
      return;
    }
    clearUploadTimer();
    toast.dismiss();
    setUpload(null);
    try {
      for (let i = 0; i < total; i++) {
        if (ac.signal.aborted || !isCurrent()) break;
        const f = list[i];
        if (!f) continue;
        const tag = total > 1 ? t('common.batchProgress', { done: i + 1, total }) : '';
        updateUpload({ label: t('dock.upload.progress', { name: f.name, tag }), phase: 'sending', pct: 0 });
        try {
          if (!isCurrent()) break;
          const response: unknown = await uploadFile(
            cwd || '',
            f,
            (pct: number, phase: UploadPhase) => updateUpload({ pct, phase }),
            true,
            { signal: ac.signal },
          );
          if (!isCurrent()) break;
          const path = uploadedPath(response);
          if (path) paths.push(path);
          else unknown = true;
        } catch (error: unknown) {
          if (error instanceof UploadAbort) break;      // user canceled → stop the batch, keep done files
          if (uploadOutcomeUnknown(error)) { unknown = true; continue; }
          if (error instanceof UnauthorizedError) { onAuthFail?.(); setUpload(null); return; }
          // Keep the SPECIFIC reason (uploadFile maps it: too large / bad type / …) so the note explains why.
          failed.push({
            name: f.name,
            reason: error instanceof Error && error.message ? error.message : t('api.uploadFailed'),
          });
        }
      }
    } finally {
      finishUpload();
    }
    if (!isCurrent()) return;
    if (paths.length) onPaths(paths);
    if (unknown) toast.warning(t('doc.uploadUnconfirmed'));
    if (failed.length || rejected.length) {
      // Each failure carries its own reason (which file, and why); rejected types keep their one-line note.
      const parts = failed.map((x) => t('common.nameWithReason', { name: x.name, reason: x.reason }));
      if (rejected.length) parts.push(t('dock.upload.rejected', { names: rejected.join(t('common.listSeparator')) }));
      setUpload({ label: parts.join(t('common.messageSeparator')), error: true });
      upTimerRef.current = setTimeout(() => setUpload(null), 5000);
    } else {
      setUpload(null);
    }
  };

  return { upload, uploadFiles };
}
