import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { copyText } from '../clipboard.js';
import type { ConversationTimelineMessage } from '../conversationTimelineTypes.js';
import { shouldKeepKeyboard } from '../dockKeyboard.js';
import { useBackButton } from '../hooks/useBackButton.js';
import { getLangCode, t } from '../i18n';
import { OverlayPortal } from '../overlays/OverlayHost.js';
import { CheckIcon, CopyIcon, InfoIcon } from './icons.js';

type AnswerInfo = NonNullable<ConversationTimelineMessage['answerInfo']>;

function formatTurnDuration(ms: number, locale: string): string {
  const seconds = Math.round(ms / 1000);
  const parts: [string, number][] = [
    ['hour', Math.floor(seconds / 3600)],
    ['minute', Math.floor(seconds / 60) % 60],
    ['second', seconds % 60],
  ];
  return parts.filter(([unit, value]) => value || (unit === 'second' && !seconds))
    .map(([unit, value]) => new Intl.NumberFormat(locale, { style: 'unit', unit }).format(value))
    .join(locale.startsWith('en') ? ' ' : '');
}

function AnswerPopover({ anchor, info, close }: {
  anchor: RefObject<HTMLButtonElement | null>;
  info: AnswerInfo;
  close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useBackButton(true, close);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const position = () => {
      const rect = anchor.current?.getBoundingClientRect();
      const el = panel.current;
      if (!rect || !el) return;
      const inset = parseFloat(getComputedStyle(el).getPropertyValue('--overlay-keyboard-inset')) || 0;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const bottom = Math.min(window.innerHeight - inset,
        (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight)) - 8;
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const right = left + (viewport?.width ?? window.innerWidth) - 16;
      const y = rect.top - el.offsetHeight - 4;
      el.style.top = `${Math.max(top, y >= top ? y : Math.min(rect.bottom + 4, bottom - el.offsetHeight))}px`;
      el.style.left = `${Math.max(left, Math.min(rect.left, right - el.offsetWidth))}px`;
    };
    position();
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [anchor, info]);
  const locale = getLangCode();
  const dateTime = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return <OverlayPortal>
    <div className="cc-context-backdrop" onClick={close} />
    <div className="cc-context-popover chat-answer-info" role="group" aria-label={t('chat.answer.info')} ref={panel}>
      {info.turnStartedAtMs !== undefined && <div className="cc-context-row">
        <span>{t('chat.answer.turnStartedAt')}</span>
        <strong>{dateTime.format(info.turnStartedAtMs)}</strong>
      </div>}
      {info.completedAtMs !== undefined && <div className="cc-context-row">
        <span>{t('chat.answer.completedAt')}</span>
        <strong>{dateTime.format(info.completedAtMs)}</strong>
      </div>}
      {info.durationMs !== undefined && <div className="cc-context-row">
        <span>{t('chat.answer.duration')}</span>
        <strong>{formatTurnDuration(info.durationMs, locale)}</strong>
      </div>}
      {info.status === 'completed' && <div className="cc-context-row">
        <span>{t('chat.answer.status')}</span><strong>{t('chat.plan.status.completed')}</strong>
      </div>}
    </div>
  </OverlayPortal>;
}

export function AnswerActions({ text, info, children }: {
  text: string;
  info: AnswerInfo | undefined;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(() => setCopied(null), copied ? 1500 : 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const showInfo = info && (info.turnStartedAtMs !== undefined || info.completedAtMs !== undefined || info.durationMs !== undefined || info.status === 'completed');
  return <div className="chat-answer-actions chat-copy-ignore" onPointerDown={event => {
    if (shouldKeepKeyboard(document.activeElement)) event.preventDefault();
  }}>
    {children}
    {showInfo && <button type="button" ref={anchor} aria-label={t('chat.answer.info')}
      aria-expanded={open} onClick={() => setOpen(!open)}><InfoIcon /></button>}
    <button type="button" aria-label={t(copied ? 'common.copied' : 'chat.answer.copy')}
      onClick={async () => setCopied(await copyText(text))}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
    {showInfo && open && <AnswerPopover info={info} anchor={anchor} close={() => setOpen(false)} />}
    {copied === false && <OverlayPortal><div role="status" className="doc-toast">{t('common.copyFailed')}</div></OverlayPortal>}
  </div>;
}
