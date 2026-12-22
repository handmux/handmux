import type { AnswerPrompt } from './AnswerActions.js';
import { useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useBackButton } from '../hooks/useBackButton.js';
import { t } from '../i18n';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap.js';
import { downloadImage, shareImage } from '../imageActions.js';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { useToast } from '../overlays/Toast.js';
import { ChevronRightIcon, DownloadIcon, ShareIcon, XIcon } from './icons.js';

// Portal gestures still bubble up the React tree to the transcript.
const stopGesture = (event: SyntheticEvent) => event.stopPropagation();

function ImagePage({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState('');
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  useLayoutEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  const save = () => {
    try {
      downloadImage(url, name);
      toast.info(t('doc.downloadStarted'));
    } catch { toast.error(t('doc.downloadFailed')); }
  };
  const share = async () => {
    if (sharing) return;
    setError('');
    setSharing(true);
    try {
      if (!await shareImage(blob, name)) setError(t('chat.answerImage.noShare'));
    } catch (reason) {
      if (!(reason && typeof reason === 'object' && 'name' in reason && reason.name === 'AbortError')) {
        setError(t('doc.shareFailed'));
      }
    } finally { setSharing(false); }
  };
  return <>
    <div className="answer-image-scroll" tabIndex={0}>
      {url && <img src={url} alt={name} onError={() => setError(t('imageviewer.loadFailed'))} />}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="answer-image-actions">
      <button type="button" onClick={save}><DownloadIcon />{t('imageviewer.saveImage')}</button>
      <button type="button" disabled={sharing} onClick={() => void share()}><ShareIcon />{t('imageviewer.shareImage')}</button>
    </div>
  </>;
}

function Preview({ pages, close }: { pages: Blob[]; close: () => void }) {
  const [index, setIndex] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => closeRef.current?.focus({ preventScroll: true }), []);
  const many = pages.length > 1;
  return <div className="file-sheet open answer-image-preview" role="dialog" aria-modal="true"
    aria-label={t('chat.answerImage.title')}>
    <div className="file-tabs">
      <strong>{t('chat.answerImage.title')}</strong>
      {many && <>
        <button type="button" aria-label={t('chat.answerImage.previous')} disabled={!index}
          onClick={() => setIndex(index - 1)}><ChevronRightIcon /></button>
        <span aria-live="polite">{index + 1} / {pages.length}</span>
        <button type="button" aria-label={t('chat.answerImage.next')} disabled={index === pages.length - 1}
          onClick={() => setIndex(index + 1)}><ChevronRightIcon /></button>
      </>}
      <button type="button" className="file-min" ref={closeRef} aria-label={t('common.close')} onClick={close}><XIcon /></button>
    </div>
    <ImagePage key={index} blob={pages[index]!} name={many ? `handmux-${index + 1}.png` : 'handmux.png'} />
  </div>;
}

export function AnswerImageDialog({ text, prompt, close }: {
  text: string;
  prompt: AnswerPrompt | undefined;
  close: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useModalFocusTrap({ active: true, dialogRef: dialog, initialFocusRef: cancelRef, returnFocusRef: trigger, preventFocusScroll: true });
  const toast = useToast();
  const source = useRef({ text, prompt });
  const question = useRef<string | undefined>(undefined);
  const [include, setInclude] = useState(true);
  const [pages, setPages] = useState<Blob[]>();
  const [status, setStatus] = useState<'ready' | 'busy' | 'failed'>('ready');
  const pending = useRef<AbortController | null>(null);
  const cancel = () => {
    pending.current?.abort();
    close();
  };
  useBackButton(true, cancel);
  useLayoutEffect(() => {
    const original = source.current.prompt;
    // A history refresh may replace a cross-page lookup with a local match.
    // Keep the current preview only if the question still agrees.
    const changed = typeof original === 'function'
      ? typeof prompt !== 'function' && prompt !== question.current
      : original !== prompt;
    if (text !== source.current.text || (include && status === 'busy' && changed)) cancel();
  }, [text, prompt, include, status]);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const generate = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    source.current = { text, prompt };
    pending.current = controller;
    const { signal } = controller;
    cancelRef.current?.focus({ preventScroll: true });
    setStatus('busy');
    try {
      const requested = include ? prompt : undefined;
      const resolved = typeof requested === 'function' ? await requested(signal) : requested;
      if (signal.aborted) return;
      question.current = resolved;
      const { exportAnswerImage } = await import('../answerImage.js');
      if (signal.aborted) return;
      const images = await exportAnswerImage({ text, ...(resolved ? { prompt: resolved } : {}), signal });
      if (signal.aborted) return;
      if (!images.length) throw new Error();
      setPages(images);
      if (include && !question.current) toast.info(t('chat.answerImage.onlyAnswer'));
    } catch {
      if (!signal.aborted) setStatus('failed');
    } finally { pending.current = null; }
  };
  const busy = status === 'busy';
  return <OverlayPortal>
    <div data-conversation-overlay ref={dialog}
      onPointerDown={stopGesture} onPointerMove={stopGesture} onPointerUp={stopGesture}
      onPointerCancel={stopGesture} onPointerLeave={stopGesture} onWheel={stopGesture} onClick={stopGesture}>
      {pages ? <Preview pages={pages} close={close} /> : (
        <div className="settings-confirm-backdrop cc-queue-dialog-backdrop" onClick={event => {
          if (event.target === event.currentTarget) cancel();
        }}>
          <div className="settings-confirm cc-confirm-dialog answer-image-confirm" role="dialog" aria-modal="true"
            aria-label={t('chat.answerImage.title')}>
            <h2>{t('chat.answerImage.title')}</h2>
            {busy ? <p role="status">{t('chat.answerImage.busy')}</p> : <>
              {status === 'ready' && <p>{t('chat.answerImage.hint')}</p>}
              <label>
                {t('chat.answerImage.include')}
                <span className="cmd-switch">
                  <input type="checkbox" role="switch" checked={include} onChange={event => setInclude(event.target.checked)} />
                  <span className="cmd-switch-track" aria-hidden="true" />
                  <span className="cmd-switch-knob" aria-hidden="true" />
                </span>
              </label>
            </>}
            {status === 'failed' && <p role="alert" className="cc-queue-dialog-error">{t('chat.answerImage.failed')}</p>}
            <div className="settings-confirm-actions">
              <button type="button" ref={cancelRef} onClick={cancel}>{t('common.cancel')}</button>
              {!busy && <button type="button" onClick={() => void generate()}>
                {t(status === 'failed' ? 'common.retry' : 'chat.answerImage.generate')}
              </button>}
            </div>
          </div>
        </div>
      )}
    </div>
  </OverlayPortal>;
}
