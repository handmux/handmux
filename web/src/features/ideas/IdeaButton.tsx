import { SparkPenIcon } from '../../components/icons.js';
import { createContext, useContext } from 'react';
import { t } from '../../i18n';

export const IdeaEntry = createContext<(() => void) | null>(null);
export function IdeaButton() {
  const open = useContext(IdeaEntry);
  return open ? <button type="button" className="quick-fix idea-entry"
    aria-label={t('app.ideas')} title={t('app.ideas')} onClick={open}><SparkPenIcon /></button> : null;
}
