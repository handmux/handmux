import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clearShareFlag, takeShare, type SharedItem } from '../../shareIntake.js';
import { getIdeas, setIdeas } from '../../storage.js';
import { newIdea } from '../../ideas.js';
import { useUpload } from '../../hooks/useUpload.js';
import { wrapModalTab } from '../../hooks/useModalFocusTrap.js';
import { useBackButton } from '../../hooks/useBackButton.js';
import { useToast } from '../../overlays/Toast.js';
import { OverlayPortal, useDesktopOverlay } from '../../overlays/OverlayHost.js';
import { t } from '../../i18n';
import type { useWindowIdeas } from '../ideas/useWindowIdeas.js';
import type { useWorkspaceRefs } from '../../app/useWorkspaceRefs.js';
import type { CurrentWorkspace } from '../../workspace/types.js';
import type { useWorkspaceFiles } from './useWorkspaceFiles.js';

interface Props {
  current: CurrentWorkspace | null;
  handles: ReturnType<typeof useWorkspaceRefs>;
  ideas: ReturnType<typeof useWindowIdeas>;
  openDrawer(): void;
  directory: ReturnType<typeof useWorkspaceFiles>['shareToDirectory'];
  onAuthFail(): void;
}

type LaunchWindow = Window & { launchQueue?: { setConsumer(handler: (launch: { targetURL?: string }) => void): void } };

export function ShareDestination(props: Props) {
  const [items, setItems] = useState<Array<{id:number;item:SharedItem}>>([]);
  const serial = useRef(0);
  const toast = useToast();
  const intake = useRef(Promise.resolve());
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    const receive = (url: URL) => {
      const ticket = url.searchParams.get('share');
      if (ticket === null || url.origin !== location.origin) return;
      intake.current = intake.current.then(async () => {
        if (!active.current) return;
        const next = await takeShare(ticket);
        if (!active.current) return;
        if (!next.length) toast.warning(t('share.unavailable'));
        else {
          const entries = next.map(item => ({id:++serial.current,item}));
          setItems(previous => [...previous, ...entries]);
        }
      }).catch(() => { toast.error(t('share.unavailable')); });
    };
    const initial = new URL(location.href);
    if (initial.searchParams.has('share')) { clearShareFlag(); receive(initial); }
    const queue = (window as LaunchWindow).launchQueue;
    queue?.setConsumer(({targetURL}) => {
      if (!targetURL || targetURL === initial.href) return;
      receive(new URL(targetURL, location.href));
    });
    return () => { active.current = false; queue?.setConsumer(() => {}); };
  }, [toast]);
  // Files owns the current item (including Back) until upload succeeds or the user skips it.
  if (props.directory.pending) {
    return props.directory.resume ? <OverlayPortal>
      <button type="button" className="share-resume" onClick={props.directory.resume}>{t('share.destination')}</button>
    </OverlayPortal> : null;
  }
  const item = items[0];
  if (!item) return null;
  return <ShareChoice key={item.id} {...props} item={item.item} count={items.length}
    next={() => setItems(previous => previous.filter(entry => entry !== item))} />;
}

function ShareChoice({item,count,next,ideas,current,handles,openDrawer,directory,onAuthFail}: Props & {
  item: SharedItem; count: number; next(): void;
}) {
  const [choosing, setChoosing] = useState(false);
  const desktop = useDesktopOverlay();
  const [busy, setBusy] = useState(false);
  const [uploaded, setUploaded] = useState<{item: SharedItem; path: string} | null>(null);
  const toast = useToast();
  const pane = current?.panes.find(entry => entry.id === current.paneId);
  const {ideaSession,ideaWin,label} = ideas;
  const target = JSON.stringify([ideaSession,ideaWin,current?.session.id,current?.window.id,pane?.id]);
  const owner = useRef<string | null>(target);
  owner.current = target;
  useEffect(() => { owner.current = target; return () => { owner.current = null; }; }, [target]);
  const flight = useRef(false);
  const close = () => { if (!flight.current) next(); };
  // A full-screen file sheet covers both this dialog and the work drawer. Retire its
  // history before the visible choice takes Back, including shares received mid-upload.
  const minimize = !choosing && directory.minimize;
  useLayoutEffect(() => { if (minimize) minimize(); }, [minimize]);
  useBackButton(!choosing && !minimize,close,false,() => flight.current);
  const editorIdentity = () => handles.agentComposerRef.current?.insert ?? handles.dockRef.current?.insertOwner;
  const uploadOwner = useRef<object | undefined>(undefined);
  const saveAsIdea = useRef(false);
  const commit = (text: string) => {
    if (owner.current !== target) return;
    if (saveAsIdea.current) {
      const idea = newIdea(text);
      if (!idea || !ideaSession || !ideaWin) return;
      try {
        const list = setIdeas(ideaSession,ideaWin,[idea,...getIdeas(ideaSession,ideaWin)]);
        ideas.setIdeaOpen(false);
        ideas.setIdeaCount(list.length);
      } catch { toast.error(t('common.localSaveFailed')); return; }
    } else if (!pane || !(handles.agentComposerRef.current ?? handles.dockRef.current)?.insert?.(text)) {
      toast.warning(t('app.workspaceTargetUnavailable'));
      return;
    }
    next();
  };
  const {uploadFiles,upload} = useUpload({cwd:pane?.cwd ?? null,onAuthFail,onPaths:paths => {
    if (!paths[0]) return;
    setUploaded({item,path:paths[0]});
    if (!saveAsIdea.current && (!uploadOwner.current || uploadOwner.current !== editorIdentity())) {
      toast.warning(t('app.workspaceTargetUnavailable'));
      return;
    }
    commit(paths[0]);
  }});
  const choose = async (idea: boolean) => {
    if (flight.current) return;
    saveAsIdea.current = idea;
    if ('text' in item) return commit(item.text);
    if (uploaded?.item === item) return commit(uploaded.path);
    uploadOwner.current = editorIdentity();
    flight.current = true;
    setBusy(true);
    try { await uploadFiles([item.file], () => owner.current === target); }
    finally { flight.current = false; setBusy(false); }
  };
  if (minimize) return null;
  const title = t('share.destination') + (count > 1 ? ' · ' + count : '');
  return <OverlayPortal>
    {choosing ? <button type="button" className="share-resume" onClick={() => setChoosing(false)}>{title}</button>
      : <div className="settings-confirm-backdrop share-destination">
        <div className="settings-confirm" onKeyDown={event => {
          if (event.key === 'Tab') wrapModalTab(event.currentTarget,event,{navigateWithin:desktop});
        }} role="dialog"  aria-modal="true" aria-label={title}>
          <h2>{title}</h2>
          <p>{'file' in item ? item.name : item.text}</p>
          {uploaded?.item === item && <p>{uploaded.path}</p>}
          {upload && <p role="alert">{upload.label}</p>}
          <strong>{[ideaSession === '\0project' ? label : current?.session.name,current?.window.name,
            pane && current && current.panes.length > 1 ? '#' + (current.panes.indexOf(pane)+1) : ''].filter(Boolean).join(' / ')}</strong>
          <button type="button" disabled={!pane || busy} onClick={() => void choose(false)}>
            {'file' in item ? t('share.insertFile') : t('idea.fillInput')}</button>
          <button type="button" disabled={busy} onClick={() => { setChoosing(true); openDrawer(); }}>{t('share.choose')}</button>
          <button type="button" disabled={!ideaWin || busy} onClick={() => void choose(true)}>
            {'file' in item ? t('share.fileIdea') : t('share.idea')}</button>
          {'file' in item && <button type="button" disabled={busy}
            onClick={() => directory.open(item.file, next)}>{t('share.directory')}</button>}
          <button type="button" disabled={busy} autoFocus onClick={close}>{t('common.cancel')}</button>
        </div>
      </div>}
  </OverlayPortal>;
}
