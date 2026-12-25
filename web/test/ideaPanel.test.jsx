import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// Voice is stubbed idle — these tests cover the add/edit/delete/send paths, not dictation.
const voice = vi.hoisted(() => ({ state: 'idle', partial: '', level: 0, error: null, start: vi.fn(), stop: vi.fn(), onText: null }));
vi.mock('../src/voice/usePushToTalk.js', () => ({
  usePushToTalk: ({ onText }) => { voice.onText = onText; return voice; },
}));

import IdeaPanel from '../src/components/IdeaPanel.jsx';
import { getIdeas } from '../src/storage.js';

let container;
let root;

beforeEach(() => {
  localStorage.clear();
  voice.state = 'idle'; voice.partial = ''; voice.level = 0; voice.error = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const base = { open: true, session: 's', window: 'w', micAvailable: true, onClose: vi.fn(), onSend: vi.fn() };
const render = (props = {}) => act(() => root.render(<IdeaPanel {...base} {...props} />));
const $ = (sel) => container.querySelector(sel);
const $$ = (sel) => [...container.querySelectorAll(sel)];
const click = (node) => act(() => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const tap = (node) => act(() => {
  node.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  node.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
});
const typeInto = (node, text) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(node, text);
  node.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('IdeaPanel', () => {
  it('keeps unsaved text available when storage is full', () => {
    render();
    typeInto($('.idea-input'), 'keep');
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try {
      click($('.idea-act'));
      expect($('.idea-input').value).toBe('keep');
    } finally { write.mockRestore(); }
  });
  it('renders nothing when closed', () => {
    render({ open: false });
    expect($('.idea-panel')).toBeNull();
  });

  it('shows the standard header with the owner separate from the title', () => {
    const onClose = vi.fn();
    render({ onClose });
    expect($('.idea-panel.standard-tool-panel[aria-modal="true"] .tool-sheet-grip')).toBeTruthy();
    expect($('.standard-tool-header .tool-sheet-title').textContent).toBe('想法');
    expect($('.standard-tool-header .tool-sheet-ic svg')).toBeTruthy();
    expect($('.standard-tool-subtitle').textContent).toBe('w');
    expect($('.standard-tool-header .cmd-close svg')).toBeTruthy();
    click($('.cmd-close'));
    expect(onClose).toHaveBeenCalledOnce();
    expect($('.cmd-empty')).not.toBeNull();
  });

  it('retains a multiline edit and ignores late voice input across close and reopen', () => {
    render();
    typeInto($('.idea-input'), 'saved');
    click($('.idea-act'));
    expect($('.standard-tool-header .idea-head-count').textContent).toBe('1');
    click($('button.idea-text'));
    const draft = 'line one\nline two';
    typeInto($('.idea-input'), draft);
    click($('button.idea-text'));
    expect(document.activeElement).toBe($('.idea-input'));
    expect($('.idea-input').value).toBe(draft);
    const stale = voice.onText;
    render({ open: false });
    render();
    act(() => { stale('late'); });
    expect($('.idea-input').value).toBe(draft);
    expect($('.idea-input').style.height).not.toBe('');
    expect($('.idea-act').getAttribute('aria-label')).toBe('保存');
    expect(getIdeas('s', 'w')[0].text).toBe('saved');
  });

  it('reverts a cancelled drag without saving the temporary order', () => {
    render();
    for (const value of ['a','b']) {
      typeInto($('.idea-input'), value);
      click($('.idea-act'));
    }
    const handle = $('.idea-handle');
    const pointer = type => act(() => handle.dispatchEvent(new MouseEvent(type, { bubbles:true,clientY:200 })));
    const rows = () => $$('.idea-text').map(node => node.textContent);
    pointer('pointerdown');
    pointer('pointermove');
    expect(rows()).toEqual(['b', 'a']);
    pointer('pointercancel');
    expect(rows()).toEqual(['a', 'b']);
    expect(getIdeas('s', 'w').map(item=>item.text)).toEqual(['a', 'b']);
  });

  it('contains keyboard focus and restores the opening button without focusing a text field', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      render({ micAvailable: false });
      const close = $('.cmd-close');
      expect(document.activeElement).toBe(close);
      const tab = shiftKey => act(() => document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key:'Tab', shiftKey, bubbles:true, cancelable:true })));
      tab(true);
      expect(document.activeElement).toBe($('.idea-input'));
      tab(false);
      expect(document.activeElement).toBe(close);
      render({ open:false });
      expect(document.activeElement).toBe(opener);
    } finally { opener.remove(); }
  });

  it('keeps the field and add action in one input bar with or without voice', () => {
    render({ micAvailable: false });
    const bar = $('.idea-compose .input-wrap');
    expect(bar.firstElementChild).toBe($('.idea-input'));
    expect(bar.lastElementChild).toBe($('.idea-act'));
    expect(bar.querySelector('.input-mic')).toBeNull();
    render({ micAvailable: true });
    expect(bar.querySelector('.idea-input + .input-mic + .idea-act')).toBeTruthy();
  });

  it('shows an actionable voice error', () => {
    voice.error = '请给腾讯云授权';
    render();
    expect($('.voice-error').textContent).toBe('请给腾讯云授权');
  });

  it('一句话定稿补入已有内容，并且实时模式也显示音量波形', () => {
    render({ voiceMode: 'sentence' });
    const input = $('.idea-input');
    typeInto(input, '前后');
    act(() => { input.selectionStart = input.selectionEnd = 1; });
    tap($('.input-mic'));
    act(() => { voice.onText('语音'); });
    expect($('.idea-input').value).toBe('前语音后');

    voice.state = 'recording'; voice.level = 0.41;
    render({ voiceMode: 'streaming' });
    expect($('.input-mic-wave')?.dataset.level).toBe('0.41');
  });

  it('adds an idea (persists per session+window) and clears the box', () => {
    render();
    typeInto($('.idea-input'), '写测试');
    click($('.idea-act'));
    expect($$('.idea-row').map((r) => r.querySelector('.idea-text').textContent)).toEqual(['写测试']);
    expect(getIdeas('s', 'w').map((i) => i.text)).toEqual(['写测试']);
    expect($('.idea-input').value).toBe('');
  });

  it('ignores a blank add (button disabled / no row)', () => {
    render();
    typeInto($('.idea-input'), '   ');
    expect($('.idea-act').disabled).toBe(true);
    click($('.idea-act'));
    expect($$('.idea-row')).toHaveLength(0);
  });

  it('seeds from storage on open and 发送 fills via onSend', () => {
    const onSend = vi.fn();
    render({ onSend });
    typeInto($('.idea-input'), 'deploy');
    click($('.idea-act'));
    click($('.idea-send'));
    expect(onSend).toHaveBeenCalledWith('deploy');
  });

  it('edits a row in place (tap text → save) keeping its id', () => {
    render();
    typeInto($('.idea-input'), 'old');
    click($('.idea-act'));
    const id = getIdeas('s', 'w')[0].id;
    click($('.idea-text'));            // load into compose, switch to edit mode
    expect($('.idea-act').getAttribute('aria-label')).toBe('保存');
    expect($('.idea-cancel')).not.toBeNull();
    typeInto($('.idea-input'), 'new');
    click($('.idea-act'));
    const ideas = getIdeas('s', 'w');
    expect(ideas).toEqual([{ id, text: 'new' }]);
    expect($$('.idea-row')).toHaveLength(1);
  });

  it('deletes a row', () => {
    render();
    typeInto($('.idea-input'), 'gone');
    click($('.idea-act'));
    click($('.idea-del'));
    expect($$('.idea-row')).toHaveLength(1);
    click($('.settings-confirm-actions button'));
    expect(getIdeas('s', 'w')).toHaveLength(1);
    click($('.idea-del'));
    click($('.settings-confirm-actions .danger'));
    expect($$('.idea-row')).toHaveLength(0);
    expect(getIdeas('s', 'w')).toEqual([]);
  });
});
