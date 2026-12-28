import { PaneToolButton } from './PaneToolButton.js';
import {useMemo, useRef, useState, type MouseEvent} from 'react';
import {getLangCode, t} from '../../i18n';
import { MoreHorizontalIcon, SplitHIcon, SplitVIcon, XIcon } from '../../components/icons.js';
import ActionSheet from '../../components/ActionSheet.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap.js';
import { OverlayPortal } from '../../overlays/OverlayHost.js';
import type { WorkspaceLens } from '../../components/LensSwitch.js';
import type { useTerminalManagement } from '../terminal/useTerminalManagement.js';

const words = {
  zh:['最大化窗格','恢复窗格','关闭此窗格后，其中的进程可能终止。'],
  'zh-TW':['最大化窗格','還原窗格','關閉此窗格後，其中的程序可能終止。'],
  en:['Maximize pane','Restore pane','Closing this pane may stop its running processes.'],
  ja:['ペインを最大化','元に戻す','このペインを閉じると実行中のプロセスが停止することがあります。'],
  ko:['창 최대화','창 복원','창을 닫으면 실행 중인 프로세스가 종료될 수 있습니다.'],
} as const;

interface Props {
  id: string; label: string; chat: boolean; canChange: boolean;
  change: (lens: WorkspaceLens) => void;
  actions?: ReturnType<typeof useTerminalManagement>['paneManagement'] | undefined;
  maximized?: boolean; maximize?: (() => void) | undefined;
}

function MaximizeIcon({restore}: {restore: boolean}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
    <path d={restore ? 'M3 9h6V3m6 0v6h6m0 6h-6v6M9 21v-6H3' : 'M9 4H4v5m16 0V4h-5m0 16h5v-5M4 15v5h5'}/>
  </svg>;
}

export function usePaneTools({id,label,chat,canChange,change,actions,maximized=false,maximize}: Props) {
  const [statusHost,setStatusHost] = useState<HTMLDivElement | null>(null);
  const [draftHost,setDraftHost] = useState<HTMLDivElement | null>(null);
  const hosts = useMemo(() => ({status:statusHost,draft:draftHost}),[statusHost,draftHost]);
  const [menu,setMenu] = useState<{confirm?:boolean;id:string;showMax:boolean} | null>(null);
  const [expand,restore,warning] = words[getLangCode()];
  const maxLabel = maximized ? restore : expand;
  const dialogRef = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = !!menu && menu.id === id;
  const dismiss = () => setMenu(null);
  useBackButton(open,dismiss);
  useModalFocusTrap({active:open && !!menu.confirm,dialogRef,initialFocusRef:cancel,returnFocusRef:trigger,onClose:dismiss});
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!actions || event.defaultPrevented || !(event.target instanceof Element)
      || event.target.closest('textarea,input,button,a,[contenteditable],.chat-msg,.chat-md,.chat-bubble')
      || window.getSelection()?.toString()) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({id,showMax:true});
  };
  const current = t('terminal.transport_detail_current') + ' · ';
  const splitHint = [t('pane.splitH'), t('pane.splitV'), ...(maximize ? [t('pane.close')] : [])].join(' · ');
  const terminalLabel = t('settings.group_terminal');
  const chatLabel = t('settings.group_chat');
  const toolbar = <div className="pane-tools" role="group" aria-label={label} data-open={open || undefined}>
    {!chat && <div className="pane-status" ref={setStatusHost}/>}
    {!chat && <div className="pane-draft-slot" ref={setDraftHost}/>}
    {canChange && <span className="pane-lens">
      <PaneToolButton type="button" hint={chat ? t('lens.toTerminal') : current + terminalLabel} aria-label={terminalLabel} aria-pressed={!chat} onClick={() => change('terminal')}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m3 5 5 5-5 5m7 0h7"/>
        </svg>
      </PaneToolButton>
      <PaneToolButton type="button" hint={chat ? current + chatLabel : t('lens.toChat')} aria-label={chatLabel} aria-pressed={chat} onClick={() => change('chat')}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.2 13.8a7.4 7.4 0 1 1 3.3 2.6L3 17.5Z"/>
        </svg>
      </PaneToolButton>
    </span>}
    {maximize && <PaneToolButton type="button" className="pane-max" aria-label={maxLabel} hint={maxLabel} onClick={maximize}>
      <MaximizeIcon restore={maximized}/></PaneToolButton>}
    {actions && <PaneToolButton type="button" className="pane-more" ref={trigger} hint={splitHint} aria-label={t('pane.manage')}
      aria-haspopup="dialog" aria-expanded={open} onClick={e => {
        const hidden = (selector:string) => !e.currentTarget.parentElement?.querySelector(selector)?.getClientRects().length;
        setMenu({id,showMax:hidden('.pane-max')});
      }}><MoreHorizontalIcon/></PaneToolButton>}
    {actions && open && menu && <OverlayPortal>
      {menu.confirm ? <div className="auth-logout-backdrop" role="presentation"
        onClick={event => { if (event.currentTarget === event.target) dismiss(); }}>
        <section ref={dialogRef} className="auth-logout-dialog"
          tabIndex={-1} role="alertdialog" aria-modal="true" aria-label={label}>
          <h3>{t('pane.close')} · {label}</h3>
          <p>{warning}</p>
          <div className="auth-logout-actions">
            <button type="button" ref={cancel} onClick={dismiss}>{t('common.cancel')}</button>
            <button type="button" onClick={() => {dismiss(); void actions.closeManagedPane(id);}}>{t('pane.close')}</button>
          </div>
        </section>
      </div> : <ActionSheet open management className="pane-menu" title={t('pane.manageTitle')}
        subtitle={label === t('pane.manage') ? '' : label} onClose={dismiss} actions={[
          [
            {key:'split-h',icon:<SplitHIcon/>,label:t('pane.splitH'),onClick:() => {dismiss();void actions.splitPaneAction(id,'h',false);}},
            {key:'split-v',icon:<SplitVIcon/>,label:t('pane.splitV'),onClick:() => {dismiss();void actions.splitPaneAction(id,'v',false);}},
          ],
          ...(maximize && menu.showMax ? [{key:'maximize',icon:<MaximizeIcon restore={maximized}/>,label:maxLabel,
            onClick:() => {dismiss();maximize();}}] : []),
          ...(maximize ? [{key:'close',icon:<XIcon/>,label:t('pane.close'),danger:true,
            onClick:() => setMenu({...menu,confirm:true})}] : []),
        ]}/>}
    </OverlayPortal>}
  </div>;
  return {toolbar,onContextMenu,hosts};
}
