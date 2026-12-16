import { useEffect, useState } from 'react';
import { t } from '../i18n';

export function SourceSizeNotice({ diff = false }: { diff?: boolean }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 3000);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <div className="doc-info-note" role="status">
    {t(diff ? 'doc.largeDiff' : 'doc.largeSource')}
  </div> : null;
}
