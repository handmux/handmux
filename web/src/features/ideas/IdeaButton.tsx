import { createContext, useContext } from 'react';
import { BulbIcon } from '../../components/icons.js';
import { t } from '../../i18n';

export const IdeaEntry = createContext<(() => void) | null>(null);
export function IdeaButton() {
  const open = useContext(IdeaEntry);
  return open ? <button type="button" className="quick-fix idea-entry"
    onClick={open}><BulbIcon /><span>{t('app.ideas')}</span></button> : null;
}
