import { useState, useRef } from 'react';
import type { BrowserMode } from '../../browserState.js';
import type { useBrowser } from '../../hooks/useBrowser.js';
import { t } from '../../i18n';
import DocLinkPopover from '../../components/DocLinkPopover.jsx';
import { GlobeIcon } from '../../components/icons.jsx';

interface LocalUrlPrompt { raw: string; x: number; y: number }

export function useWebLink(
  browser: ReturnType<typeof useBrowser>,
  handledAuth: (error: unknown) => boolean,
  onOpened: () => void,
) {
  const [localUrlPrompt, setLocalUrlPrompt] = useState<LocalUrlPrompt | null>(null); // { raw, x, y } for a tapped web URL
  // Confirm a terminal web link → open it as a new built-in browser tab.
  const [localUrlError, setLocalUrlError] = useState<string | null>(null);
  const [localUrlOpening, setLocalUrlOpening] = useState(false);
  const [localUrlBusyMode, setLocalUrlBusyMode] = useState<BrowserMode | null>(null);
  const localUrlAbortRef = useRef<AbortController | null>(null);
  const localUrlRequestRef = useRef(0);
  const confirmLocalUrl = async (_path: string, mode: BrowserMode = 'direct'): Promise<void> => {
    const p = localUrlPrompt;
    if (!p) return;
    localUrlAbortRef.current?.abort();
    const requestId = ++localUrlRequestRef.current;
    const controller = new AbortController();
    localUrlAbortRef.current = controller;
    setLocalUrlBusyMode(mode);
    setLocalUrlOpening(true);
    try {
      const opened = await browser.openUrl(p.raw, { mode, signal: controller.signal });
      if (requestId !== localUrlRequestRef.current) return;
      if (!opened) { setLocalUrlError(t('localurl.failed')); return; }
      onOpened();
      setLocalUrlPrompt(null);
      setLocalUrlError(null);
    } catch (e) {
      if (requestId !== localUrlRequestRef.current) return;
      if (handledAuth(e)) return;
      setLocalUrlError(e instanceof Error && e.message ? e.message : t('localurl.failed'));
    } finally {
      if (requestId === localUrlRequestRef.current) {
        localUrlAbortRef.current = null;
        setLocalUrlBusyMode(null);
        setLocalUrlOpening(false);
      }
    }
  };
  const closeLocalUrl = () => {
    localUrlRequestRef.current += 1;
    localUrlAbortRef.current?.abort();
    localUrlAbortRef.current = null;
    setLocalUrlBusyMode(null);
    setLocalUrlOpening(false);
    setLocalUrlPrompt(null);
    setLocalUrlError(null);
  };

  return {
    open: !!localUrlPrompt,
    show: (raw: string, point: { x: number; y: number }) => setLocalUrlPrompt({ raw, x: point.x, y: point.y }),
    close: closeLocalUrl,
    prompt: localUrlPrompt && (
      <DocLinkPopover
        icon={<GlobeIcon />}
        name={t('localurl.title')}
        path={localUrlPrompt.raw}
        openLabel={t('localurl.open')}
        {...(localUrlError ? { note: localUrlError } : {})}
        x={localUrlPrompt.x}
        y={localUrlPrompt.y}
        busy={localUrlOpening}
        busyMode={localUrlBusyMode}
        allowRepeat={true}
        modeChoices={true}
        proxyAvailable={browser.proxyAvailable}
        copyable
        onOpen={confirmLocalUrl}
        onClose={closeLocalUrl}
      />
    ),
  };
}
