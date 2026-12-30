import { useEffect, useRef, useState } from 'react';
import type { ChangelogEntry } from '../changelog.js';
import { t, getLangCode } from '../i18n';
import { DesktopOverlayPortal, useDesktopOverlay } from '../overlays/OverlayHost.js';
import { useDesktopPanelFocus } from '../hooks/usePanelFocus.js';

interface Props {
  open: boolean;
  onClose: () => void;
  onRead?: () => void;
}

export default function Changelog({ open, onClose, onRead }: Props) {
  const desktop = useDesktopOverlay();
  return open ? <DesktopOverlayPortal>
    {desktop && <div className="management-page-backdrop" aria-hidden="true" onClick={onClose} />}
    <ReleasePage onClose={onClose} onRead={onRead} />
  </DesktopOverlayPortal> : null;
}

function ReleasePage({ onClose, onRead }: { onClose: () => void; onRead: Props['onRead'] }) {
  const panel = useDesktopPanelFocus<HTMLDivElement>();
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null);
  const read = useRef(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void import('../changelog.js').then(
      ({ CHANGELOG }) => { if (active) setEntries(CHANGELOG); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (entries && !read.current) {
      read.current = true;
      onRead?.();
    }
  }, [entries, onRead]);
  return (
    <div {...panel} className="settings-page changelog-page" role="dialog" aria-label={t('changelog.title')} aria-modal="true">
      <header className="settings-page-head">
        <button type="button" className="settings-page-back" onClick={onClose} aria-label={t('common.back')}>‹</button>
        <h1>{t('changelog.title')}</h1>
        <span className="settings-page-head-spacer" aria-hidden="true" />
      </header>
      <div className="settings-page-body">
        <main className="settings-page-content detail changelog-page-content">
          <div className="changelog-list settings-page-list">
            {failed ? <div role="alert">
              <p>{t('changelog.load_error')}</p>
              <button type="button" className="fontbtn" onClick={() => window.location.reload()}>
                {t('settings.reload_app')}
              </button>
            </div> : !entries ? <p role="status">{t('common.loading')}</p> : entries.map((rel) => {
              // items is { zh, en }; fall back across locales so a partly-translated entry still shows.
              const items = rel.items[getLangCode()] || rel.items.en || rel.items.zh || [];
              // Header: "v0.9.1 · 2026-07-06" for public releases; the localized label ("早期内测") for
              // the merged internal builds, which carry no version.
              const label = rel.version ? `v${rel.version}` : (rel.label?.[getLangCode()] || rel.label?.en);
              return (
                <div key={rel.version || rel.date} className="rel">
                  <div className="rel-date">
                    {label && <span className="rel-ver">{label}</span>}
                    <span className="rel-day">{rel.date}</span>
                  </div>
                  <ul className="rel-items">
                    {items.map((it, i) => <li key={i}>{it}</li>)}
                  </ul>
                </div>
              );
            })}
          </div>
        </main>
      </div>
    </div>
  );
}
