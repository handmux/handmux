import {useId, useRef, useState, type KeyboardEvent} from 'react';
import {t} from '../i18n';

const TABS = [
  {id: 'tasks', label: 'project.tasks'},
  {id: 'board', label: 'project.page.board'},
  {id: 'settings', label: 'project.page.settings'},
] as const;
type ProjectTab = typeof TABS[number]['id'];

export default function ProjectPage() {
  const [tab, setTab] = useState<ProjectTab>('tasks');
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % TABS.length; break;
      case 'ArrowLeft': next = (index + TABS.length - 1) % TABS.length; break;
      case 'Home': next = 0; break;
      case 'End': next = TABS.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setTab(TABS[next]!.id);
    buttons.current[next]?.focus();
  };

  return (
    <div className="pane-surface-page project-content">
      <div className="cmd-seg project-content-tabs" role="tablist" aria-label={t('project.page.title')}>
        {TABS.map((item, index) => <button key={item.id} type="button"
          ref={button => {buttons.current[index] = button;}}
          id={`${id}-tab-${item.id}`} role="tab" aria-selected={tab === item.id}
          aria-controls={`${id}-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
          className={`cmd-seg-btn${tab === item.id ? ' on' : ''}`}
          onClick={() => setTab(item.id)} onKeyDown={event => onKeyDown(event, index)}>
          {t(item.label)}
        </button>)}
      </div>
      {TABS.map(item => <div key={item.id} id={`${id}-panel-${item.id}`}
        className="project-content-panel" role="tabpanel" aria-labelledby={`${id}-tab-${item.id}`}
        hidden={tab !== item.id} tabIndex={tab === item.id ? 0 : -1}>
        <div className="agent-conversation-state project-content-placeholder">{t('project.comingSoonHint')}</div>
      </div>)}
    </div>
  );
}
