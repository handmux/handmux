import {useRef, useState, type MouseEvent} from 'react';
import {getLangCode, t} from '../../i18n';
import { MoreHorizontalIcon, PencilIcon, SplitHIcon, SplitVIcon, XIcon } from '../../components/icons.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap.js';
import { OverlayPortal } from '../../overlays/OverlayHost.js';
import type { WorkspaceLens } from '../../components/LensSwitch.js';
import type { useTerminalManagement } from '../terminal/useTerminalManagement.js';

const words = {
  zh:['最大化窗格','恢复窗格','编辑终端草稿','关闭此窗格后，其中的进程可能终止。'],
  'zh-TW':['最大化窗格','還原窗格','編輯終端草稿','關閉此窗格後，其中的程序可能終止。'],
  en:['Maximize pane','Restore pane','Edit terminal draft','Closing this pane may stop its running processes.'],
  ja:['ペインを最大化','元に戻す','端末の下書きを編集','このペインを閉じると実行中のプロセスが停止することがあります。'],
  ko:['창 최대화','창 복원','터미널 초안 편집','창을 닫으면 실행 중인 프로세스가 종료될 수 있습니다.'],
} as const;

interface Props {
  id: string; label: string; chat: boolean; canChange: boolean;
  change: (lens: WorkspaceLens) => void;
  edit?: (() => void) | undefined;
  actions?: ReturnType<typeof useTerminalManagement>['paneManagement'] | undefined;
  maximized?: boolean; maximize?: (() => void) | undefined;
}

function MaximizeIcon({restore}: {restore: boolean}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
    <path d={restore ? 'M3 9h6V3m6 0v6h6m0 6h-6v6M9 21v-6H3' : 'M9 4H4v5m16 0V4h-5m0 16h5v-5M4 15v5h5'}/>
  </svg>;
}

export function usePaneTools({id,label,chat,canChange,change,edit,actions,maximized=false,maximize}: Props) {
  const [menu,setMenu] = useState<{x:number;y:number;confirm?:boolean;id:string} | null>(null);
  const [expand,restore,compose,warning] = words[getLangCode()];
  const maxLabel = maximized ? restore : expand;
  const dialogRef = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = !!menu && menu.id === id;
  const dismiss = () => setMenu(null);
  useBackButton(open,dismiss);
  useModalFocusTrap({active:open,dialogRef,initialFocusRef:cancel,returnFocusRef:trigger,onClose:dismiss});
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!actions || event.defaultPrevented || !(event.target instanceof Element)
      || event.target.closest('textarea,input,button,a,[contenteditable],.chat-msg,.chat-md,.chat-bubble')
      || window.getSelection()?.toString()) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({id,x:event.clientX,y:event.clientY});
  };
  const toolbar = <div className="pane-tools" role="group" aria-label={label}>
    {canChange && <span className="pane-lens">
      <button type="button" aria-pressed={!chat} onClick={() => change('terminal')}>{t('settings.group_terminal')}</button>
      <button type="button" aria-pressed={chat} onClick={() => change('chat')}>{t('settings.group_chat')}</button>
    </span>}
    {!chat && edit && <button type="button" title={compose} aria-label={compose} onClick={edit}><PencilIcon/></button>}
    {maximize && <button type="button" aria-label={maxLabel} title={maxLabel} onClick={maximize}>
      <MaximizeIcon restore={maximized}/></button>}
    {actions && <button type="button" ref={trigger} title={t('pane.manage')} aria-label={t('pane.manage')}
      aria-expanded={open} onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        setMenu({id,x:rect.right - 196,y:rect.bottom+4});
      }}><MoreHorizontalIcon/></button>}
    {actions && open && menu && <OverlayPortal>
      <div className={menu.confirm ? 'auth-logout-backdrop' : 'pane-menu-backdrop'} role="presentation"
        onClick={event => { if (event.currentTarget === event.target) dismiss(); }}>
        <section ref={dialogRef} className={menu.confirm ? 'auth-logout-dialog' : 'pane-menu'}
          tabIndex={-1} role={menu.confirm ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label={label}
          style={menu.confirm ? undefined : {left:Math.max(6,Math.min(menu.x,window.innerWidth-204)),top:Math.max(6,Math.min(menu.y,window.innerHeight-180))}}>
          {menu.confirm ? <>
            <h3>{t('pane.close')} · {label}</h3>
            <p>{warning}</p>
            <div className="auth-logout-actions">
              <button type="button" ref={cancel} onClick={dismiss}>{t('common.cancel')}</button>
              <button type="button" onClick={() => {dismiss(); void actions.closeManagedPane(id);}}>{t('pane.close')}</button>
            </div>
          </> : <>
            <button type="button" ref={cancel} onClick={() => {dismiss();void actions.splitPaneAction(id,'h',false);}}><SplitHIcon/>{t('pane.splitH')}</button>
            <button type="button" onClick={() => {dismiss();void actions.splitPaneAction(id,'v',false);}}><SplitVIcon/>{t('pane.splitV')}</button>
            {maximize && <>
              <button type="button" onClick={() => {dismiss();maximize();}}><MaximizeIcon restore={maximized}/>{maxLabel}</button>
              <button type="button" className="danger" onClick={() => {setMenu({...menu,confirm:true});requestAnimationFrame(() => cancel.current?.focus());}}><XIcon/>{t('pane.close')}</button>
            </>}
          </>}
        </section>
      </div>
    </OverlayPortal>}
  </div>;
  return {toolbar,onContextMenu};
}
