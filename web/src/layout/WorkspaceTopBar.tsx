import type { ReactNode } from 'react';
import type { BrowserEntryKind } from '../browserState.js';
import type { useWorkspaceLayout } from './useWorkspaceLayout.js';
import type { WorkspaceTool } from './workspaceToolPresentation.js';
import { BulbIcon, FolderIcon, GaugeIcon, GitIcon, GlobeIcon } from '../components/icons.jsx';
import { t } from '../i18n';
import { ToolbarButton } from '../ui/ToolbarButton.js';

interface Props {
  layout: Pick<ReturnType<typeof useWorkspaceLayout>,
    'device' | 'wide' | 'mode' | 'tools' | 'enter' | 'leave' | 'toggle' | 'drawerMenuRef' | 'drawerVisible' | 'openDrawer'>;
  title: ReactNode;
  inbox: ReactNode;
  ideas: { count: number; disabled: boolean; open: () => void } | null;
  openUsage: () => void;
  browserStatus: BrowserEntryKind | null;
  activeTool: WorkspaceTool | undefined;
  onTool: (kind: WorkspaceTool) => void;
}

export function WorkspaceTopBar({
  layout, title, inbox, ideas, openUsage,
  browserStatus, activeTool, onTool,
}: Props) {
  const { drawerMenuRef, drawerVisible, openDrawer } = layout;
  const pressed = (tool: WorkspaceTool) => layout.tools ? activeTool === tool : undefined;
  const usage = <ToolbarButton label={t('usage.title')} className="usage-entry" onClick={openUsage}>
    <GaugeIcon />
  </ToolbarButton>;
  const browser = <ToolbarButton label={t('app.browser')} pressed={pressed('browser')}
    className={browserStatus ? `browser-entry ${browserStatus}` : 'browser-entry'} onClick={() => onTool('browser')}>
    <GlobeIcon />
  </ToolbarButton>;
  return (
    <header className="topbar">
      {layout.wide ? <div className="desktop-navigation">
        <button ref={drawerMenuRef} type="button" className="desktop-sidebar-toggle"
          aria-label={t(layout.mode === 'pinned' ? 'drawer.unpin' : 'drawer.pin')}
          title={t(layout.mode === 'pinned' ? 'drawer.unpin' : 'drawer.pin')}
          aria-expanded={drawerVisible} aria-pressed={layout.mode === 'pinned'} aria-controls="session-drawer"
          onPointerEnter={event => { if (event.pointerType === 'mouse') layout.enter(); }}
          onPointerLeave={layout.leave} onClick={layout.toggle}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="2" y="4" width="20" height="16" rx="3" />
            <path d="M10 4v16" />
            {layout.mode === 'pinned' && <path fill="currentColor" stroke="none" d="M5 7h3v10H5z" />}
          </svg>
        </button>
      </div> : <button ref={drawerMenuRef} className="hamburger" onClick={openDrawer}
        aria-label={t('drawer.title')} aria-expanded={drawerVisible} aria-controls="session-drawer"><span className="hamburger-glyph" aria-hidden="true"><i /><i /><i /></span></button>}
      <div className="topbar-title">{title}</div>
      {layout.device === 'desktop' && <div id="desktop-window-slot" />}
      {ideas && <ToolbarButton label={t('app.ideas')} onClick={ideas.open} disabled={ideas.disabled}>
        <BulbIcon />
        {ideas.count > 0 && <span className="idea-badge">{ideas.count}</span>}
      </ToolbarButton>}
      {layout.wide && usage}
      {inbox}
      {!layout.wide && usage}
      {!layout.tools && browser}
      <ToolbarButton label="Git" pressed={pressed('git')} onClick={() => onTool('git')}><GitIcon /></ToolbarButton>
      <ToolbarButton label={t('app.files')} pressed={pressed('files')} onClick={() => onTool('files')}><FolderIcon /></ToolbarButton>
      {layout.tools && browser}
    </header>
  );
}
