import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { downloadImage, shareImage } from '../imageActions.js';
import { mimeFromName } from '../mime.js';
import ActionSheet from './ActionSheet.jsx';
import { DesktopOverlayPortal } from '../overlays/OverlayHost.js';
import { useToast } from '../overlays/Toast.js';
import { t } from '../i18n';
import { MoreHorizontalIcon } from './icons.js';
import { useBackButton } from '../hooks/useBackButton.js';
import './desktopToolContents.css';

const MAX = 6;            // max zoom multiplier over fit-to-width
const LONG_PRESS_MS = 500; // hold this long (single finger, no drag) → save
const MOVE_TOL = 10;       // px of movement that cancels a long-press / counts as a drag
const DBL_TAP_MS = 300;    // two taps within this → double-tap (toggle 2× / 复位)

interface Point { x: number; y: number }
interface ImageView extends Point { s: number }
interface PinchState { dist: number; s: number }
interface PendingPress { start: Point; timer: ReturnType<typeof setTimeout> }

export interface ImageViewerProps {
  url?: string | null;
  name: string;
  overlayActive?: boolean;
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

// Inline image viewer with touch gestures. The app's viewport disables native pinch (it's tuned for
// the terminal), so we implement our own: two-finger pinch zooms, one-finger drag pans when zoomed,
// double-tap toggles 2×/复位, and the +/− pill is a no-touch fallback. Long-press (single still finger)
// hands the image to the OS share/save sheet (navigator.share) — the web can't write the photo album
// directly, so "保存到相册" goes through that sheet; unsupported browsers fall back to a download.
//
// `url` is the already-fetched object-URL (revoked by the tab on close, never here). Transform is
// applied to the <img> (layout-size untouched), so offsetWidth/Height give the fitted size for pan
// clamping. GIF animates on its own; SVG via <img> can't run scripts.
export default function ImageViewer({ url, name, overlayActive = true }: ImageViewerProps) {
  const [view, setView] = useState<ImageView>({ s: 1, x: 0, y: 0 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null); // scale + pan (px)
  const toast = useToast();
  const [shareError, setShareError] = useState('');
  const sharing = useRef(false);
  const generation = useRef(0);
  const [menuOpen, setMenuOpen] = useState(false); // long-press → 保存图片 / 分享图片 sheet
  const viewRef = useRef(view); viewRef.current = view;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const pointers = useRef<Map<number, Point>>(new Map()); // pointerId → {x,y}
  const pinch = useRef<PinchState | null>(null); // distance + scale at gesture start
  // Only a stationary, single-pointer press is eligible for a tap or long press.
  const press = useRef<PendingPress | null>(null);
  const lastTap = useRef(0);
  const cancelPress = (): void => {
    if (!press.current) return;
    clearTimeout(press.current.timer);
    press.current = null;
  };
  useBackButton(overlayActive && menuOpen, () => setMenuOpen(false));
  useEffect(() => {
    if (overlayActive) return;
    cancelPress();
    setMenuOpen(false);
  }, [overlayActive]);
  useEffect(() => {
    setMenuOpen(false);
    setView({ s: 1, x: 0, y: 0 });
    setShareError('');
    return () => {
      ++generation.current;
      sharing.current = false;
      toast.dismiss();
      cancelPress();
    };
  }, [url, name, toast]);

  if (!url) return <div className="doc-image-msg">{t('imageviewer.loadFailed')}</div>;

  // Clamp pan so the (scaled) image can't be dragged off the viewport. offsetW/H are the FITTED size
  // (transform doesn't affect layout), so overflow = fitted*scale − container, split each side.
  const clampPan = (scale: number, x: number, y: number): Point => {
    const wrap = wrapRef.current; const img = imgRef.current;
    if (!wrap || !img) return { x, y };
    const ox = Math.max(0, (img.offsetWidth * scale - wrap.clientWidth) / 2);
    const oy = Math.max(0, (img.offsetHeight * scale - wrap.clientHeight) / 2);
    return { x: Math.min(ox, Math.max(-ox, x)), y: Math.min(oy, Math.max(-oy, y)) };
  };
  const apply = (requestedScale: number, x: number, y: number): void => {
    const scale = Math.min(MAX, Math.max(1, requestedScale));
    if (scale <= 1) { setView({ s: 1, x: 0, y: 0 }); return; } // back to fit → recenter
    const point = clampPan(scale, x, y);
    setView({ s: scale, x: point.x, y: point.y });
  };
  const zoomBy = (factor: number): void => apply(viewRef.current.s * factor, viewRef.current.x, viewRef.current.y);

  // Long-press opens a 保存图片 / 分享图片 menu (the user picks). 保存 = download → lands in the
  // gallery on Android / the Files/Downloads on others (the web can't write the photo album directly).
  // 分享 = the OS share sheet (on iOS that's where "存储图像" lives).
  const download = (): void => {
    setMenuOpen(false);
    try {
      downloadImage(url, name);
      toast.info(t('doc.downloadStarted'));
    } catch { toast.error(t('doc.downloadFailed')); }
  };
  const share = async (): Promise<void> => {
    if (sharing.current) return;
    const current = generation.current;
    sharing.current = true;
    setMenuOpen(false);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (current !== generation.current) return;
      if (await shareImage(blob, name, mimeFromName(name) || blob.type)) return;
      if (current !== generation.current) return;
      setShareError(t('imageviewer.shareUnsupported'));
    } catch (error) {
      if (current !== generation.current || (typeof error === 'object' && error && 'name' in error && error.name === 'AbortError')) return;
      setShareError(t('doc.shareFailed'));
    } finally {
      if (current === generation.current) sharing.current = false;
    }
    setMenuOpen(true);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    cancelPress();
    const n = pointers.current.size;
    if (n === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) pinch.current = { dist: dist(a, b) || 1, s: viewRef.current.s };
    } else if (n === 1) {
      const timer = setTimeout(() => {
        press.current = null;
        setShareError('');
        setMenuOpen(true);
      }, LONG_PRESS_MS);
      press.current = { start: point, timer };
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) apply(pinch.current.s * (dist(a, b) / pinch.current.dist), viewRef.current.x, viewRef.current.y);
      return;
    }
    // Measure drift from pointer-down, but pan by just the latest step.
    const start = press.current?.start;
    if (start && (Math.abs(point.x - start.x) > MOVE_TOL || Math.abs(point.y - start.y) > MOVE_TOL)) cancelPress();
    if (viewRef.current.s > 1) {
      const dx = point.x - previous.x; const dy = point.y - previous.y;
      apply(viewRef.current.s, viewRef.current.x + dx, viewRef.current.y + dy);
    }
  };

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size < 2) pinch.current = null;
    const tap = event.type === 'pointerup' && press.current !== null;
    cancelPress();
    if (!tap) {
      lastTap.current = 0;
    } else if (lastTap.current && event.timeStamp - lastTap.current < DBL_TAP_MS) {
      lastTap.current = 0;
      viewRef.current.s > 1 ? apply(1, 0, 0) : apply(2, 0, 0); // double-tap: 复位 ↔ 2×
    } else {
      lastTap.current = event.timeStamp;
    }
  };

  return <>
    <div
      ref={wrapRef}
      className="doc-image-wrap"
      style={naturalSize ? { aspectRatio: `${naturalSize.width} / ${naturalSize.height}` } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onContextMenu={(e) => e.preventDefault()} // our long-press owns the gesture, not the OS callout
    >
      <img
        ref={imgRef}
        className="doc-image"
        src={url}
        alt={name}
        onLoad={(event) => { const image = event.currentTarget; if (image.naturalWidth > 0 && image.naturalHeight > 0) setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight }); }}
        draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
      />
      <div className="doc-image-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button onClick={() => zoomBy(1 / 1.5)} disabled={view.s <= 1} aria-label={t('imageviewer.zoomOut')}>−</button>
        <span className="doc-image-zoom-val" aria-hidden="true">{Math.round(view.s * 100)}%</span>
        <button type="button" className="doc-image-zoom-val" aria-label={t('bind.reset')}
          title={t('bind.reset')} onClick={() => apply(1, 0, 0)}>{Math.round(view.s * 100)}%</button>
        <button onClick={() => zoomBy(1.5)} disabled={view.s >= MAX} aria-label={t('imageviewer.zoomIn')}>＋</button>
        <button type="button" className="doc-image-more" aria-label={t('common.more')} aria-haspopup="dialog" aria-expanded={menuOpen}
          onClick={() => { setShareError(''); setMenuOpen(true); }}><MoreHorizontalIcon /></button>
      </div>
    </div>
    {/* Menu coordinates use the viewport. Keep menu clicks outside the
        image's pointer capture, including when the viewer is in a dialog. */}
    {overlayActive && menuOpen && <DesktopOverlayPortal className="image-actions-overlay">
      <ActionSheet
        open
        subtitle={shareError}
        title={name || t('imageviewer.imageTitle')}
        actions={[
          { key: 'save', label: t('imageviewer.saveImage'), onClick: download },
          { key: 'share', label: t('imageviewer.shareImage'), onClick: share },
        ]}
        onClose={() => setMenuOpen(false)}
      />
    </DesktopOverlayPortal>}
  </>;
}
