import { DeleteConfirmation } from './DeleteConfirmation.js';
import { useToast } from '../overlays/Toast.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getIdeas as loadIdeas, setIdeas as saveIdeas } from '../storage.js';
import { newIdea, moveItem } from '../ideas.js';
import { usePushToTalk } from '../voice/usePushToTalk.js';
import { useScreenWakeLock } from '../hooks/useScreenWakeLock.js';
import MicButton from './MicButton.jsx';
import { StandardToolPanel } from './StandardToolPanel.js';
import { PlusIcon, CheckIcon, SparkPenIcon } from './icons.jsx';
import { t } from '../i18n';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import { parseIdeas } from '../ideas.js';
import type { Idea } from '../ideas.js';
import type { AsrMode } from '../voice/usePushToTalk.js';

interface IdeaPanelProps {
  open: boolean;
  session: string;
  window: string;
  label?: string;
  onClose: () => void;
  onSend?: (text: string) => void;
  onCountChange?: (count: number) => void;
  micAvailable?: boolean;
  voiceMode?: AsrMode;
}

type DragState = { active: false } | { active: true; pointerId: number; id: string };

// Keep only the draft when hidden. Unmounting the sheet releases the microphone
// (including pending permission requests), wake lock and in-progress drag.
export default function IdeaPanel({ open, ...props }: IdeaPanelProps) {
  const [value, setValue] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  return open ? <OpenIdeas {...props} value={value} setValue={setValue}
    editingId={editingId} setEditingId={setEditingId} /> : null;
}

function OpenIdeas({
  session, window: win, label = win, onClose, onSend, onCountChange, micAvailable = false,
  voiceMode = 'streaming', value, setValue, editingId, setEditingId,
}: Omit<IdeaPanelProps, 'open'> & {
  value: string;
  setValue(value: string): void;
  editingId: string | null;
  setEditingId(id: string | null): void;
}) {
  const [list, setList] = useState<Idea[]>(() => parseIdeas(loadIdeas(session, win)));
  const [deleting, setDeleting] = useState<Idea | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Voice: anchor at the caret on start, write partial/final there, with the iOS focus guard.
  const anchorRef = useRef({ head: '', tail: '' });
  const caretRef = useRef<number | null>(null);
  const suppressVoiceRef = useRef(false);
  const dragRef = useRef<DragState>({ active: false });

  const toast = useToast();
  const persist = (next: Idea[]): boolean => {
    try { saveIdeas(session, win, next); }
    catch { toast.error(t('common.localSaveFailed')); return false; }
    toast.dismiss();
    setList(next);
    return true;
  };

  // Grow the compose box to fit content (CSS max-height caps it, then it scrolls) — so multi-line
  // ideas show as you type/dictate. The wrapper owns the border.
  const autoGrow = (element: HTMLTextAreaElement | null): void => {
    if (element) { element.style.height = 'auto'; element.style.height = `${element.scrollHeight}px`; }
  };

  useLayoutEffect(() => {
    suppressVoiceRef.current = false;
    return () => { suppressVoiceRef.current = true; };
  }, []);
  useEffect(() => {
    onCountChange?.(list.length);
    if (editingId && !list.some(item => item.id === editingId)) setEditingId(null);
  }, [list, editingId, onCountChange, setEditingId]);

  const commitVoice = (text: string): boolean => {
    if (suppressVoiceRef.current) return false;
    const { head, tail } = anchorRef.current;
    setValue(head + text + tail);
    caretRef.current = head.length + text.length;
    return true;
  };
  const voice = usePushToTalk({ onText: commitVoice, mode: voiceMode });
  const recording = voice.state === 'recording' || voice.state === 'finalizing';
  const capturing = voice.state === 'recording';
  const recognizing = voice.state === 'finalizing';
  useScreenWakeLock(recording);

  // Live partial → write at the anchor while recording (unless a send already suppressed write-back).
  useEffect(() => {
    if (voice.state !== 'recording' && voice.state !== 'finalizing') return;
    if (suppressVoiceRef.current) {
      if (voice.state === 'recording') void voice.stop();
      return;
    }
    const { head, tail } = anchorRef.current;
    setValue(head + voice.partial + tail);
    caretRef.current = head.length + voice.partial.length;
  }, [voice.partial, voice.state, voice.stop]);

  // Restore the caret after a programmatic value change — but ONLY when the box is truly focused
  // (setSelectionRange on an unfocused input traps it as activeElement without a keyboard; see BottomDock).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    autoGrow(el); // resize for the new content (typing, voice, or loading a row to edit)
    if (caretRef.current == null) return;
    const pos = caretRef.current; caretRef.current = null;
    if (document.activeElement === el) { try { el.setSelectionRange(pos, pos); } catch {} }
  }, [value]);

  const toggleMic = (): void => {
    if (recording) { void voice.stop(); return; }
    const el = inputRef.current;
    const sel = el ? el.selectionStart : value.length;
    suppressVoiceRef.current = false;
    anchorRef.current = { head: value.slice(0, sel), tail: value.slice(sel) };
    void voice.start();
  };
  const stopVoiceIfRecording = (): void => {
    if (recording || voice.state === 'requesting') suppressVoiceRef.current = true;
    if (capturing) void voice.stop();
  };

  // Add (or save an edit). Empty text is ignored; voice mid-record is stopped + suppressed first.
  const submit = (): void => {
    stopVoiceIfRecording();
    const text = value.trim();
    if (!text) return;
    if (editingId) {
      if (!persist(list.map(it => it.id === editingId ? { ...it, text } : it))) return;
    } else {
      const idea = newIdea(text);
      if (!idea || !persist([...list, idea])) return;
    }
    setValue('');
    setEditingId(null);
  };

  const startEdit = (idea: Idea): void => {
    if (editingId !== idea.id) {
      stopVoiceIfRecording();
      setEditingId(idea.id);
      setValue(idea.text);
    }
    // Keep focus inside the tap handler for iOS keyboard activation.
    inputRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = (): void => {
    stopVoiceIfRecording();
    setEditingId(null);
    setValue('');
  };

  const remove = (id: string): void => {
    if (!persist(list.filter(it => it.id !== id))) return;
    if (id === editingId) cancelEdit();
  };

  // Drag-reorder by the ≡ handle. setPointerCapture redirects move/up to the handle, so the pointer
  // can roam over other rows; we compute the target slot from each row's mid-line and reorder live.
  const onHandleDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string): void => {
    if (event.cancelable) event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { active: true, pointerId: event.pointerId, id };
    setDragId(id);
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const d = dragRef.current;
    if (!d.active || event.pointerId !== d.pointerId) return;
    const rows = event.currentTarget.closest('.idea-list')?.querySelectorAll<HTMLElement>('[data-idea]');
    if (!rows || !rows.length) return;
    const y = event.clientY;
    let to = rows.length - 1;
    for (let i = 0; i < rows.length; i++) {
      const row = rows.item(i);
      if (!row) continue;
      const r = row.getBoundingClientRect();
      if (y < r.top + r.height / 2) { to = i; break; }
    }
    setList((cur) => {
      const from = cur.findIndex((it) => it.id === d.id);
      if (from < 0 || from === to) return cur; // same ref → React bails, no churn
      return moveItem(cur, from, to);
    });
  };
  const onHandleUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const d = dragRef.current;
    if (!d.active || event.pointerId !== d.pointerId) return;
    dragRef.current = { active: false };
    setDragId(null);
    if (event.type === 'pointercancel' || !persist(list)) setList(parseIdeas(loadIdeas(session, win)));
  };

  const editing = editingId != null;
  return (
    <>
      {deleting && <DeleteConfirmation kind="idea" subject={[label,deleting.text].filter(Boolean).join(' · ')}
        onClose={() => setDeleting(null)} onConfirm={() => remove(deleting.id)} />}
      <div className="cmd-backdrop" onClick={onClose} />
      <StandardToolPanel kind="ideas" label={t('idea.title')} title={t('idea.title')} onClose={onClose}
        leading={<span className="tool-sheet-ic"><SparkPenIcon /></span>}
        actions={list.length > 0 && <span className="idea-head-count">{list.length}</span>}
        subtitle={label}>
        {voice.error && <div className="voice-error voice-error-idea" role="alert">{voice.error}</div>}
        <div className="idea-compose">
          <div className={`input-wrap${capturing ? ' recording' : ''}${recognizing ? ' recognizing' : ''}`}>
            <textarea
              ref={inputRef}
              className="idea-input"
              rows={1}
              aria-label={editing ? t('idea.editPlaceholder') : t('idea.addPlaceholder')}
              placeholder={editing ? t('idea.editPlaceholder') : t('idea.addPlaceholder')}
              value={value}
              readOnly={recording || voice.state === 'requesting'}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setValue(event.target.value)}
            />
            {micAvailable && <MicButton active={capturing} recognizing={recognizing}
              waveform level={voice.level}
              disabled={voice.state === 'requesting'} onToggle={toggleMic} />}
            <button className="idea-act" onClick={submit} disabled={!value.trim()} aria-label={editing ? t('common.save') : t('idea.add')}>
              {editing ? <CheckIcon /> : <PlusIcon />}
            </button>
          </div>
          {editing && <button className="idea-cancel" onClick={cancelEdit}>{t('common.cancel')}</button>}
        </div>

        <div className="idea-list">
          {list.length === 0 ? (
            <div className="cmd-empty">{t('idea.empty')}</div>
          ) : list.map((idea) => (
            <div
              key={idea.id}
              data-idea={idea.id}
              className={`idea-row${idea.id === dragId ? ' dragging' : ''}${idea.id === editingId ? ' editing' : ''}`}
            >
              <button
                type="button"
                className="idea-handle"
                aria-label={t('idea.dragSort')}
                onPointerDown={(e) => onHandleDown(e, idea.id)}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
              >≡</button>
              <button type="button" className="idea-text" onClick={() => startEdit(idea)}>{idea.text}</button>
              {onSend && <button className="idea-send" onClick={() => onSend(idea.text)} aria-label={t('idea.fillInput')}>{t('idea.send')}</button>}
              <button className="idea-del" onClick={() => setDeleting(idea)} aria-label={t('common.delete')}>{t('common.delete')}</button>
            </div>
          ))}
        </div>
      </StandardToolPanel>
    </>
  );
}
