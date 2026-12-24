import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { StrictMode, useLayoutEffect, useState } from 'react';
import AgentConversationView, {
  AgentConversationErrorView,
} from '../src/components/AgentConversationView.js';
import AgentConversationComposer from '../src/components/AgentConversationComposer.js';
import { AssistantMarkdown } from '../src/components/ConversationEntry.js';
import AgentModelControl from '../src/components/AgentModelControl.js';
import {
  AgentConversationContextControl,
  AgentConversationPermissionControl,
} from '../src/components/AgentConversationCapabilityControls.js';
import { OverlayPortal, OverlayProvider } from '../src/overlays/OverlayHost.js';
import {
  resolveConversationCopyBlock,
  ToolBody,
  ToolSheet,
} from '../src/components/ConversationTool.js';
import {
  conversationTextMap,
  copyTextForRange,
  domRangeForOffsets,
  paragraphRange,
} from '../src/conversationSelection.js';
import {
  ConversationSendError,
  type AgentConversationController,
} from '../src/hooks/useAgentConversation.js';
import type { AgentConversationControlsController } from '../src/hooks/useAgentConversationControls.js';
import type { AgentSessionControlController } from '../src/hooks/useAgentSessionControl.js';
import * as clipboard from '../src/clipboard.js';
import { projectConversationMessages } from '../src/conversationPresentation.js';
import { getConversationDraft, saveConversationDraft } from '../src/conversationDraftStore.js';
import { revertAgentConversationMessage } from '../src/agentConversationApi.js';

const upload = vi.hoisted(() => ({
  onPaths: (_paths: string[]) => {},
  uploadFiles: vi.fn(async (_files: File[], _isCurrent?: () => boolean) => {}),
}));
const voice = vi.hoisted(() => ({
  state: 'idle',
  partial: '',
  level: 0,
  error: null as string | null,
  onText: (_text: string) => {},
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}));
vi.mock('../src/hooks/useUpload.js', () => ({
  useUpload: ({ onPaths }: { onPaths: (paths: string[]) => void }) => {
    upload.onPaths = onPaths;
    return { uploadFiles: upload.uploadFiles };
  },
}));
vi.mock('../src/voice/usePushToTalk.js', () => ({
  usePushToTalk: ({ onText }: { onText: (text: string) => void }) => {
    voice.onText = onText;
    return voice;
  },
}));

const styles = readFileSync('src/styles.css', 'utf8');
const conversationLongPressSource = readFileSync(
  'src/hooks/useConversationLongPressCopy.tsx',
  'utf8',
);

// Unmount while fake timers still own jsdom's traversal callbacks. Switching timer backends
// first would discard a queued history.back() and leak that overlay into the next test.
function restoreRealTimers() {
  cleanup();
  act(() => vi.advanceTimersByTime(100));
  vi.useRealTimers();
}

let initialHistoryState: unknown;
beforeEach(() => {
  initialHistoryState = history.state;
  vi.stubGlobal('isSecureContext', true);
});
afterEach(async () => {
  cleanup();
  document.querySelector('[data-conversation-font-test-styles]')?.remove();
  voice.state = 'idle';
  voice.partial = '';
  voice.level = 0;
  voice.error = null;
  voice.start.mockClear();
  voice.stop.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await waitFor(() => expect(history.state).toEqual(initialHistoryState));
});

function controller(overrides: Partial<AgentConversationController> = {}): AgentConversationController {
  return {
    status: 'ready', error: null,
    canonicalReady: true,
    descriptor: {
      session: { agentId: 'pi', sessionId: 'session-1' },
      viewId: 'view-1', historyVersion: 'history-1',
      capabilities: {
        history: true, live: 'delta', send: ['prompt', 'steer', 'follow_up'], interrupt: true,
      },
    },
    items: [], hasMore: false, loadingOlder: false, sending: false, interrupting: false,
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), loadOlder: vi.fn(async () => {}),
    downloadResource: vi.fn(async () => {}), retryOutgoing: vi.fn(async () => false),
    ...overrides,
  } as AgentConversationController;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve };
}

function prepareRevertTest() {
  const dialogPrototype = HTMLDialogElement.prototype;
  const mockDialog = typeof dialogPrototype.showModal !== 'function';
  if (mockDialog) Object.defineProperties(dialogPrototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  vi.useFakeTimers();
  const run = { agentId: 'example', sessionId: 'revert-session', paneId: '%2', runId: 'revert-run' };
  const descriptor = { session: run, run, viewId: 'view-1', historyVersion: 'history-1',
    capabilities: { history: true, live: 'delta', sendable: true, revert: true } } as const;
  const request = deferred();
  const revertMessage = vi.fn(async () => {
    await request.promise;
    return { status: 'reverted' as const, text: 'original prompt' };
  });
  const ready = controller({ descriptor, revertMessage, revertHistory: { viewId: 'view-1', historyVersion: 'history-1' },
    items: [{ key: 'old-prompt', provisional: false, item: { id: 'old-prompt', sessionId: run.sessionId,
      groupingId: 'old-turn', kind: 'message', status: 'complete', role: 'user', content: [{ type: 'text', text: 'original prompt' }] } }],
  });
  const restore = vi.fn(() => false);
  const surface = (conversation: AgentConversationController) => <AgentConversationView conversation={conversation}
    onRestoreRevertedPrompt={restore} />;
  const hold = (container: HTMLElement): void => {
    const bubble = container.querySelector('.chat-bubble.chat-me')!;
    firePointer(bubble, 'pointerdown', { pointerType: 'touch', pointerId: 70, clientX: 8, clientY: 8 });
    act(() => vi.advanceTimersByTime(500));
    firePointer(bubble, 'pointerup', { pointerType: 'touch', pointerId: 70, clientX: 8, clientY: 8 });
  };
  const finish = (): void => {
    saveConversationDraft(run.agentId, run.sessionId, '');
    restoreRealTimers();
    if (mockDialog) {
      Reflect.deleteProperty(dialogPrototype, 'showModal');
      Reflect.deleteProperty(dialogPrototype, 'close');
    }
  };
  return { run, descriptor, request, revertMessage, ready, restore, surface, hold, finish };
}

it('uses the confirmed first prompt at a page boundary immediately without fetching older rows', async () => {
  const { ready, surface, hold, finish } = prepareRevertTest();
  const page = { ...ready, hasMore: true, revertMessageIds: new Set(['old-prompt']) };
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    const { container, rerender } = render(surface(page));
    hold(container);
    expect(screen.getByRole('button', { name: '回退并编辑' })).toBeTruthy();
    expect(ready.loadOlder).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    rerender(surface({ ...page, hasMore: false, revertMessageIds: new Set() }));
    expect(screen.queryByRole('button', { name: '回退并编辑' })).toBeNull();
    expect(screen.getByRole('button', { name: '复制' })).toBeTruthy();
  } finally { finish(); }
});

it('keeps the confirmation open during revert and offers a copy if the composer is unavailable', async () => {
  const { run, descriptor, request, revertMessage, ready, restore, surface, hold, finish } = prepareRevertTest();
  const originalClipboard = navigator.clipboard;
  const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    const { container, rerender } = render(surface({ ...ready, descriptor: { ...descriptor,
      capabilities: { history: true, live: 'delta', sendable: true } } }));
    hold(container);
    expect(screen.queryByRole('button', { name: '回退并编辑' })).toBeNull();
    rerender(surface({ ...ready, hasMore: true }));
    hold(container);
    expect(screen.queryByRole('button', { name: '回退并编辑' })).toBeNull();
    rerender(surface({ ...ready, hasMore: true, items: [{ key: 'late-answer', provisional: false,
      item: { id: 'late-answer', sessionId: run.sessionId, groupingId: 'earlier-turn', kind: 'message',
        role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'late reply from an earlier turn' }] } },
    ...ready.items] }));
    hold(container);
    expect(screen.getByRole('button', { name: '复制' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '回退并编辑' })).toBeNull();
    rerender(surface(ready));
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    for (const text of ['这条提问及之后的对话。', '此操作无法撤销。', '项目文件会保持不变。']) {
      expect(screen.getByText(text).tagName).toBe('STRONG');
    }
    expect(screen.queryByText('回退后，现有输入草稿会被覆盖。')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    saveConversationDraft(run.agentId, run.sessionId, 'existing draft');
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    expect(screen.getByText('回退后，现有输入草稿会被覆盖。').tagName).toBe('STRONG');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(revertMessage).not.toHaveBeenCalled();
    expect(getConversationDraft(run.agentId, run.sessionId)).toBe('existing draft');
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    const dialog = screen.getByRole('alertdialog', { name: '回退并编辑' });
    const confirm = screen.getByRole('button', { name: '确认回退' });
    const cancel = screen.getByRole('button', { name: '取消' });
    expect(dialog).toBeInstanceOf(HTMLDialogElement);
    expect((dialog as HTMLDialogElement).open).toBe(true);
    act(() => vi.advanceTimersByTime(50));
    const modalHistory = history.state;
    expect(modalHistory).toEqual(expect.objectContaining({ overlay: true }));
    fireEvent.click(confirm);
    expect(screen.getByRole('alertdialog', { name: '回退并编辑' })).toBe(dialog);
    expect(screen.getByText('正在回退对话…')).toBeTruthy();
    fireEvent.click(dialog);
    fireEvent.click(cancel);
    fireEvent.click(confirm);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await act(async () => { history.back(); vi.advanceTimersByTime(50); });
      act(() => vi.advanceTimersByTime(50));
      expect(history.state).toEqual(modalHistory);
    }
    expect(screen.getByRole('alertdialog', { name: '回退并编辑' })).toBe(dialog);
    expect(revertMessage).toHaveBeenCalledTimes(1);
    expect(revertMessage).toHaveBeenCalledWith({ messageId: 'old-prompt', viewId: 'view-1', historyVersion: 'history-1' });
    expect(restore).not.toHaveBeenCalled();
    await act(async () => { request.resolve(); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(restore).toHaveBeenCalledWith(run, 'original prompt');
    expect(ready.send).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '复制原提问' })); });
    expect(writeText).toHaveBeenCalledWith('original prompt');
  } finally {
    Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true });
    if (originalSecureContext) Object.defineProperty(window, 'isSecureContext', originalSecureContext);
    else Reflect.deleteProperty(window, 'isSecureContext');
    finish();
  }
});

it('keeps a confirmed revert open when the current conversation briefly loses its live attachment', async () => {
  const { descriptor, ready, request, restore, surface, hold, finish } = prepareRevertTest();
  try {
    const { container, rerender } = render(surface(ready));
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '确认回退' }));
    const dialog = screen.getByRole('alertdialog');
    rerender(surface({ ...ready, descriptor: null, displayDescriptor: descriptor, status: 'reconnecting' }));
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    await act(async () => { request.resolve(); });
    expect(restore).toHaveBeenCalledWith(descriptor.run, 'original prompt');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  } finally {
    finish();
  }
});

it('explains when an old connection rejects revert and preserves the draft', async () => {
  const { run, ready, restore, surface, hold, finish } = prepareRevertTest();
  try {
    saveConversationDraft(run.agentId, run.sessionId, 'existing draft');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'rejected', reason: 'reopen_required' }));
    const { container } = render(surface({ ...ready, revertMessage: request => revertAgentConversationMessage(run, request) }));
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认回退' })); });
    expect(screen.getByText('当前窗口不支持回退，请用新版 Handmux CLI 重新打开原对话。')).toBeTruthy();
    expect(restore).not.toHaveBeenCalled();
    expect(getConversationDraft(run.agentId, run.sessionId)).toBe('existing draft');
  } finally {
    finish();
  }
});

it.each(['failure', 'run change'] as const)('releases a pending revert on %s and leaves the draft alone', async (outcome) => {
  const { run, descriptor, request, revertMessage: completeRevert, ready, restore, surface, hold, finish } = prepareRevertTest();
  try {
    saveConversationDraft(run.agentId, run.sessionId, 'existing draft');
    const revertMessage = outcome === 'failure' ? async () => {
      await request.promise;
      throw new Error('lost response');
    } : completeRevert;
    const { container, rerender } = render(surface({ ...ready, revertMessage }));
    hold(container);
    fireEvent.click(screen.getByRole('button', { name: '回退并编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '确认回退' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    if (outcome === 'run change') {
      rerender(surface({ ...ready, descriptor: { ...descriptor, run: { ...run, runId: 'replacement' } } }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
    await act(async () => { request.resolve(); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(restore).not.toHaveBeenCalled();
    expect(getConversationDraft(run.agentId, run.sessionId)).toBe('existing draft');
    if (outcome === 'failure') expect(screen.getByText('回退结果待确认，请刷新对话查看。')).toBeTruthy();
    else expect(screen.queryByRole('status')).toBeNull();
  } finally {
    finish();
  }
});

function firePointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  values: Record<string, unknown>,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, values);
  fireEvent(target, event);
  return event;
}

function touchPoint(identifier: number, clientX: number, clientY: number): Touch {
  return { identifier, clientX, clientY } as Touch;
}

function touchList(points: Touch[]): TouchList {
  return Object.assign([...points], {
    item(index: number) { return points[index] ?? null; },
  }) as unknown as TouchList;
}

function fireTouch(
  target: Element,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  touches: Touch[],
  changedTouches: Touch[] = touches,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    touches: touchList(touches),
    targetTouches: touchList(touches),
    changedTouches: touchList(changedTouches),
  });
  fireEvent(target, event);
  return event;
}

function PortaledComposerControl({ label }: { label: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-label={`打开${label}`} onClick={() => setOpen(true)}>{label}</button>
    {open && <OverlayPortal>
      <div data-portaled-composer-control={label} onClick={() => setOpen(false)} />
    </OverlayPortal>}
  </>;
}

function composerControls(
  overrides: Partial<AgentConversationControlsController> = {},
): AgentConversationControlsController {
  return {
    status: 'ready', error: null, busy: false,
    snapshot: null,
    refresh: vi.fn(async () => {}), queueAction: vi.fn(async () => null),
    goalAction: vi.fn(async () => null),
    setPermission: vi.fn(async () => ({
      mode: 'default' as const, options: ['default' as const],
    })),
    command: vi.fn(async () => {}),
    ...overrides,
  };
}

function composerModelControl(
  overrides: Partial<AgentSessionControlController> = {},
): AgentSessionControlController {
  return {
    status: 'ready', error: null, saving: false,
    modelControl: {
      canUpdate: true,
      models: [{ id: 'provider/model', label: 'Model', efforts: [{ id: 'high' }] }],
      selected: { model: 'provider/model', effort: 'high' },
    },
    refresh: vi.fn(async () => {}), update: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('generic Agent Conversation UI', () => {
  it('allows long table cells to wrap while keeping the complete content in the chat scroll box', () => {
    const stylesheet = document.createElement('style');
    stylesheet.dataset.conversationFontTestStyles = 'true';
    stylesheet.textContent = styles;
    document.head.append(stylesheet);
    const url = `https://example.com/${'long-path'.repeat(15)}`;
    const { container } = render(<AssistantMarkdown copyId="wide-table"
      text={`| 名称 | 说明 |\n| --- | --- |\n| 文档 | ${url} |`} />);

    const link = screen.getByText(url);
    const cell = link.closest('td')!;
    expect(getComputedStyle(cell).whiteSpace).toBe('normal');
    expect(getComputedStyle(cell).overflowWrap).toBe('anywhere');
    expect(cell.style.getPropertyValue('--chat-cell-width')).not.toBe('');
    for (const column of [cell, container.querySelector('th')!]) {
      const style = getComputedStyle(column);
      expect(style.minWidth).toContain('--chat-cell-width');
      expect(['', 'none']).toContain(style.maxWidth);
    }
    expect(link.getAttribute('href')).toBe(url);
    const scroll = container.querySelector('.chat-md .md-table-scroll')!;
    expect(scroll.contains(cell)).toBe(true);
    expect(getComputedStyle(scroll).overflowX).toBe('auto');
  });

  it('keeps the default message geometry identical to the original 15px conversation', () => {
    const stylesheet = document.createElement('style');
    stylesheet.dataset.conversationFontTestStyles = 'true';
    stylesheet.textContent = styles;
    document.head.append(stylesheet);
    const { container } = render(<AgentConversationView conversationFontSize={15} conversation={controller({
      items: [
        {
          key: 'user-font', provisional: false,
          item: {
            id: 'user-font', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'user', sourceCreatedAt: Date.now(), content: [{ type: 'text', text: 'User body' }],
          },
        },
        {
          key: 'assistant-font', provisional: false,
          item: {
            id: 'assistant-font', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', sourceCreatedAt: Date.now(),
            content: [{ type: 'text', text: 'First paragraph.\n\nSecond with `code`.' }],
          },
        },
      ],
    })} />);

    const view = container.querySelector('.agent-conversation-view') as HTMLElement;
    expect(view.style.getPropertyValue('--conversation-font-size')).toBe('');
    expect(container.querySelectorAll('.chat-bubble')).toHaveLength(2);
    const user = container.querySelector('.chat-me') as HTMLElement;
    const assistant = container.querySelector('.chat-them') as HTMLElement;
    const paragraph = assistant.querySelector('p') as HTMLElement;
    expect(user.style.fontSize).toBe('');
    expect(assistant.style.fontSize).toBe('');
    expect(getComputedStyle(assistant).fontSize).toBe('15px');
    expect(getComputedStyle(assistant).padding).toBe('3px 2px');
    expect(getComputedStyle(assistant).borderRadius).toBe('0');
    expect(getComputedStyle(container.querySelector('.chat-scroll') as HTMLElement).gap).toBe('8px');
    expect(getComputedStyle(container.querySelector('.chat-entry-row') as HTMLElement).gap).toBe('8px');
    expect(getComputedStyle(paragraph).marginBottom).toBe('0.5333333333333333em');
    expect(styles).toMatch(/^\.chat-bubble\s*\{[^}]*font-size:\s*15px;[^}]*line-height:\s*1\.4;/m);
    expect(styles).not.toMatch(/\.agent-conversation-view \.chat-bubble/);
    expect(styles).toMatch(/\.chat-them\s*\{[^}]*border-radius:\s*0;[^}]*padding:\s*3px 2px;/s);
    expect(styles).toMatch(/\.chat-md p\s*\{[^}]*margin:\s*0 0 \.5333333333333333em;/s);
    expect(styles).toMatch(/\.chat-scroll\s*\{[^}]*gap:\s*8px;/s);
    expect(styles).toMatch(/\.chat-entry-row\s*\{[^}]*gap:\s*8px;/s);
  });

  it('scales only message bodies and leaves timestamps and tool details at fixed sizes', () => {
    const stylesheet = document.createElement('style');
    stylesheet.dataset.conversationFontTestStyles = 'true';
    stylesheet.textContent = styles;
    document.head.append(stylesheet);
    const { container } = render(<AgentConversationView conversationFontSize={10} conversation={controller({
      items: [
        {
          key: 'user-font', provisional: false,
          item: {
            id: 'user-font', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'user', sourceCreatedAt: Date.now(), content: [{ type: 'text', text: 'User body' }],
          },
        },
        {
          key: 'assistant-font', provisional: false,
          item: {
            id: 'assistant-font', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', sourceCreatedAt: Date.now(),
            content: [{ type: 'text', text: 'First paragraph.\n\nSecond with `code`.' }],
          },
        },
        {
          key: 'edit-font', provisional: false,
          item: {
            id: 'edit-font', sessionId: 'session-1', status: 'complete',
            kind: 'tool_call', callId: 'edit-font', name: 'apply_patch',
            extensions: { 'conversation.tool': {
              name: 'apply_patch', input: { file_path: '/work/file.ts' }, result: 'Done!',
              isError: false, outcome: 'success',
              diff: {
                added: 1, removed: 1,
                hunks: [{ oldStart: 1, newStart: 1, lines: ['-old', '+new'] }],
              },
            } },
          },
        },
        {
          key: 'command-font', provisional: false,
          item: {
            id: 'command-font', sessionId: 'session-1', status: 'complete',
            kind: 'tool_call', callId: 'command-font', name: 'exec_command',
            input: { cmd: 'pwd' },
          },
        },
      ],
    })} />);

    const view = container.querySelector('.agent-conversation-view') as HTMLElement;
    const user = container.querySelector('.chat-me') as HTMLElement;
    const assistant = container.querySelector('.chat-them') as HTMLElement;
    const code = container.querySelector('.chat-md code') as HTMLElement;
    const paragraph = assistant.querySelector('p') as HTMLElement;
    const timestamp = container.querySelector('.chat-ts') as HTMLElement;
    const tools = container.querySelectorAll('.chat-tool-head');
    expect(view.style.getPropertyValue('--conversation-font-size')).toBe('');
    expect(user.style.fontSize).toBe('10px');
    expect(assistant.style.fontSize).toBe('10px');
    expect(getComputedStyle(code).fontSize).toBe('0.92em');
    expect(getComputedStyle(paragraph).marginBottom).toBe('0.5333333333333333em');
    expect(getComputedStyle(timestamp).fontSize).toBe('10.5px');
    expect(getComputedStyle(tools[0]!).fontSize).toBe('12px');

    fireEvent.click(tools[0]!);
    expect(getComputedStyle(container.querySelector('.dv') as HTMLElement).fontSize).toBe('12.5px');
    expect(getComputedStyle(container.querySelector('.dv-row') as HTMLElement).fontSize).not.toBe('10px');
    expect(getComputedStyle(container.querySelector('.dv-code') as HTMLElement).fontSize).not.toBe('10px');
    fireEvent.click(container.querySelector('.tool-sheet-x')!);
    fireEvent.click(tools[1]!);
    expect(getComputedStyle(container.querySelector('.tool-sheet-cmd') as HTMLElement).fontSize).toBe('13px');

    expect(styles).toMatch(/\.chat-md code\s*\{[^}]*font-size:\s*\.92em/s);
    expect(styles).toMatch(/\.chat-ts\s*\{[^}]*font-size:\s*10\.5px/s);
    expect(styles).toMatch(/\.chat-optimistic-state\s*\{[^}]*font-size:\s*10px/s);
    expect(styles).toMatch(/\.chat-turn-notice\s*\{[^}]*font-size:\s*13px/s);
    expect(styles).toMatch(/\.chat-tool-head\s*\{[^}]*font-size:\s*12px/s);
    expect(styles).toMatch(/\.tool-sheet-cmd\s*\{[^}]*font-size:\s*13px/s);
    expect(styles).toMatch(/\.dv\s*\{[^}]*font-size:\s*12\.5px/s);
    expect(styles).not.toContain('--conversation-font-size');
    expect(styles).not.toMatch(/\.chat-ts\s*\{[^}]*conversation-font-size/s);
    expect(styles).not.toMatch(/\.chat-tool-head\s*\{[^}]*conversation-font-size/s);
  });

  it('keeps narrow composer edge controls fixed while only the model label truncates', () => {
    const modelControl = composerModelControl({
      modelControl: {
        canUpdate: true,
        models: [{
          id: 'provider/model', label: 'A very long provider-neutral model name',
          efforts: [{ id: 'xhigh' }], serviceTiers: [{ id: 'priority', label: 'Fast', fast: true }],
        }],
        selected: { model: 'provider/model', effort: 'xhigh', serviceTier: 'priority' },
      },
    });
    const { container } = render(
      <AgentConversationComposer agentId="future-agent" sessionId="narrow-composer" busy={false}
        conversation={controller()} sessionControl={
          <AgentModelControl control={modelControl} busy={false} />
        } />,
    );
    const left = container.querySelector('.cc-actions-left')!;
    expect(left.firstElementChild?.classList.contains('cc-attach')).toBe(true);
    expect(left.querySelector('.cc-config-trigger')).toBeTruthy();
    expect(left.querySelector('.cc-ctx-model')?.textContent)
      .toBe('A very long provider-neutral model name');
    expect(left.querySelector('.cc-ctx-pct')?.textContent).toBe('xhigh');
    expect(left.querySelector('.cc-tier-indicator.fast')).toBeTruthy();
    expect(container.querySelector('.cc-actions-right > .cc-send')).toBeTruthy();

    expect(styles).toMatch(/\.cc-actions-left\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*1 1 auto/);
    expect(styles).toMatch(/\.cc-actions-right\s*\{[^}]*flex:\s*none/);
    expect(styles).toMatch(/\.cc-actions-right\s*>\s*\*\s*\{[^}]*flex:\s*none/);
    expect(styles).toMatch(/\.cc-attach,\s*\.cc-send\s*\{[^}]*flex:\s*none;[^}]*width:\s*32px;[^}]*height:\s*32px;[^}]*padding:\s*0/);
    expect(styles).toMatch(/\.cc-attach svg,\s*\.cc-send svg\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px;[^}]*display:\s*block/);
    expect(styles).toMatch(/\.cc-attach\s*\{[^}]*flex:\s*none/);
    expect(styles).toMatch(/\.cc-config-trigger\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*0 1 auto/);
    expect(styles).toMatch(/\.cc-ctx-model\s*\{[^}]*flex:\s*1 1 auto;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis/);
    expect(styles).toMatch(/\.cc-ctx-pct\s*\{[^}]*flex:\s*none/);
    expect(styles).toMatch(/\.cc-config-trigger svg\s*\{[^}]*flex:\s*none/);
  });

  it('switches between native mouse selection and the touch callout without keeping a stale selection', () => {
    expect(styles).toMatch(/\.chat-scroll,\s*\.tool-sheet\[role="dialog"\]\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none/);
    expect(styles).toMatch(/\.chat-scroll\[data-mouse-selection\],\s*\.tool-sheet\[role="dialog"\]\[data-mouse-selection\]\s*\{[^}]*user-select:\s*text;[^}]*-webkit-user-select:\s*text/);
    expect(styles).toMatch(/\.chat-copy-active \[data-conversation-copy-root\]\s*\{[^}]*user-select:\s*text;[^}]*-webkit-user-select:\s*text/);
    expect(styles).toMatch(/\.chat-copy-active \[data-conversation-copy-root\]::selection\s*\{[^}]*background:\s*rgba\(10,132,255,\.50\)/);
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'mouse', provisional: false,
          item: {
            id: 'mouse', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'mouse selectable text' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
      Object.assign(pointerDown, { pointerType: 'mouse', clientX: 80, clientY: 100 });
      fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 80, clientY: 100 });
      fireEvent(bubble, pointerDown);
      act(() => vi.advanceTimersByTime(500));
      expect(screen.queryByRole('button', {name: '复制'})).toBeNull();

      fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 80, clientY: 100 });
      act(() => vi.advanceTimersByTime(500));
      expect(screen.getByRole('button', {name: '复制'})).toBeTruthy();
      expect(fireEvent(bubble, pointerDown)).toBe(true);
      expect(screen.queryByRole('button', {name: '复制'})).toBeNull();
      expect(container.querySelector('.chat-copy-active')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('copies the touched word from a long-pressed error', async () => {
    vi.useFakeTimers();
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText }, configurable: true,
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'error', provisional: false,
          item: {
            id: 'error', sessionId: 'session-1', status: 'complete', kind: 'notice',
            level: 'error', message: '请求失败，请稍后重试',
          },
        }],
      })} />, { wrapper: OverlayProvider });
      const error = container.querySelector('.chat-turn-error') as HTMLElement;
      Object.defineProperty(error, 'innerText', {
        value: '请求失败，请稍后重试', configurable: true,
      });

      fireEvent.pointerDown(error, { pointerType: 'touch', clientX: 80, clientY: 100 });
      act(() => vi.advanceTimersByTime(480));

      const copy = screen.getByRole('button', { name: '复制' });
      const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
      Object.assign(pointerDown, { pointerType: 'touch', clientX: 80, clientY: 100 });
      fireEvent(copy, pointerDown);
      fireEvent.pointerUp(copy, { pointerType: 'touch', clientX: 80, clientY: 100 });
      expect(screen.getByRole('button', { name: '复制' })).toBe(copy);
      writeText.mockRejectedValueOnce(new Error('denied'));
      await act(async () => { fireEvent.click(copy); });
      expect(screen.getByRole('alert').textContent).toContain('复制失败');
      expect(document.getSelection()?.toString()).toBe('请求');
      await act(async () => { fireEvent.click(copy); });
      expect(writeText).toHaveBeenCalledWith('请求');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: '复制' })).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard, configurable: true,
      });
      restoreRealTimers();
    }
  });

  it('selects all Markdown content and copies structured paragraph breaks', async () => {
    vi.useFakeTimers();
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText }, configurable: true,
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'paragraph', provisional: false,
          item: {
            id: 'paragraph', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text:
              'First **bold phrase** tail.\n\nSecond paragraph.' }],
          },
        }],
      })} />);
      const bold = container.querySelector('.chat-md strong')!;
      fireEvent.pointerDown(bold, { pointerType: 'touch', clientX: 80, clientY: 100 });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('bold');
      fireEvent.click(screen.getByRole('button', { name: '全选' }));
      expect(document.getSelection()?.toString()).toBe('First bold phrase tail.\nSecond paragraph.\n');
      fireEvent.click(screen.getByRole('button', { name: '复制' }));
      await act(async () => { await Promise.resolve(); });
      expect(writeText).toHaveBeenCalledWith('First bold phrase tail.\n\nSecond paragraph.');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard, configurable: true,
      });
      restoreRealTimers();
    }
  });

  it('does not open the copy callout for a short press or a scrolling gesture', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'error', provisional: false,
          item: {
            id: 'error', sessionId: 'session-1', status: 'complete', kind: 'notice',
            level: 'error', message: '请求失败，请稍后重试',
          },
        }],
      })} />);
      const error = container.querySelector('.chat-turn-error') as HTMLElement;
      Object.defineProperty(error, 'innerText', {
        value: '请求失败，请稍后重试', configurable: true,
      });

      fireEvent.pointerDown(error, { pointerType: 'touch', clientX: 80, clientY: 100 });
      fireEvent.pointerUp(error, { pointerType: 'touch', clientX: 80, clientY: 100 });
      act(() => vi.advanceTimersByTime(500));
      expect(container.querySelector('.chat-copy-callout')).toBeNull();

      fireEvent.pointerDown(error, { pointerType: 'touch', clientX: 80, clientY: 100 });
      fireEvent.scroll(container.querySelector('.chat-scroll')!);
      act(() => vi.advanceTimersByTime(500));
      expect(container.querySelector('.chat-copy-callout')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('registers native touch ownership in layout and cleans every StrictMode listener', () => {
    expect(conversationLongPressSource).toMatch(
      /useLayoutEffect\(\(\) => \{[\s\S]*view\.addEventListener\('touchmove', onTouchMove, blockingOptions\)/,
    );
    expect(conversationLongPressSource).toMatch(
      /const blockingOptions: AddEventListenerOptions = \{ passive: false \}/,
    );
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const rendered = render(<StrictMode><AgentConversationView conversation={controller()} /></StrictMode>);
    rendered.unmount();
    const additions = add.mock.calls.map((args, index) => ({
      target: add.mock.contexts[index] as EventTarget, args,
    })).filter(({ target, args }) => target instanceof HTMLElement
      && target.classList.contains('chat-view') && String(args[0]).startsWith('touch'));
    const removals = remove.mock.calls.map((args, index) => ({
      target: remove.mock.contexts[index] as EventTarget, args,
    })).filter(({ target, args }) => target instanceof HTMLElement
      && target.classList.contains('chat-view') && String(args[0]).startsWith('touch'));

    expect(additions.length).toBeGreaterThanOrEqual(8);
    expect(additions.filter(({ args }) => args[0] === 'touchmove')
      .every(({ args }) => (args[2] as AddEventListenerOptions).passive === false)).toBe(true);
    for (const addition of additions) {
      expect(removals.some((removal) => removal.target === addition.target
        && removal.args[0] === addition.args[0]
        && removal.args[1] === addition.args[1]
        && removal.args[2] === addition.args[2])).toBe(true);
    }
  });

  it('keeps an active selection during an outside scroll gesture and dismisses on an outside tap', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'outside-tap', provisional: false,
          item: {
            id: 'outside-tap', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble')!;
      const scroll = container.querySelector('.chat-scroll')!;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 1, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('alpha');

      firePointer(scroll, 'pointerdown', {
        pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 100,
      });
      firePointer(scroll, 'pointermove', {
        pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 120,
      });
      fireEvent.scroll(scroll);
      firePointer(scroll, 'pointerup', {
        pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 120,
      });
      expect(document.getSelection()?.toString()).toBe('alpha');
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();

      firePointer(scroll, 'pointerdown', {
        pointerType: 'touch', pointerId: 3, clientX: 200, clientY: 100,
      });
      firePointer(scroll, 'pointerup', {
        pointerType: 'touch', pointerId: 3, clientX: 200, clientY: 100,
      });
      expect(document.getSelection()?.toString()).toBe('');
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('clears stale JS drag state without releasing a same-target gesture that reuses its pointer id', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'reused-pointer', provisional: false,
          item: {
            id: 'reused-pointer', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const release = vi.fn();
      bubble.setPointerCapture = vi.fn();
      bubble.releasePointerCapture = release;
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!, offset: x < 100 ? 1 : 7,
        }),
      });

      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 1, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('alpha');

      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 1, clientX: 160, clientY: 20,
      });
      expect(release).not.toHaveBeenCalled();
      const up = firePointer(bubble, 'pointerup', {
        pointerType: 'touch', pointerId: 1, clientX: 160, clientY: 20,
      });
      expect(up.defaultPrevented).toBe(true);
      expect(release).not.toHaveBeenCalled();
      expect(document.getSelection()?.toString()).toBe('');
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('portals copy controls outside transformed content while preserving pointer bubbling', () => {
    expect(styles).toMatch(/\.conversation-copy-overlay\s*\{[^}]*z-index:\s*calc\(var\(--z-overlay-detail\) \+ 1\)/);
    expect(styles).toMatch(/--z-overlay-tool:\s*42;/);
    expect(styles).toMatch(/--z-overlay-detail:\s*46;/);
    expect(styles).toMatch(/\.tool-sheet\s*\{[^}]*z-index:\s*var\(--z-overlay-tool\)/);
    vi.useFakeTimers();
    try {
      const { container } = render(<div data-transformed style={{ transform: 'translateY(120px)' }}>
        <AgentConversationView conversation={controller({
          items: [{
            key: 'portal-copy', provisional: false,
            item: {
              id: 'portal-copy', sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
            },
          }],
        })} />
      </div>);
      const bubble = container.querySelector('.chat-bubble')!;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 4, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));

      const overlay = document.querySelector('.conversation-copy-overlay')!;
      const transformed = container.querySelector('[data-transformed]')!;
      expect(transformed.contains(overlay)).toBe(false);
      expect(document.body.contains(overlay)).toBe(true);

      const view = container.querySelector('.chat-view') as HTMLElement;
      const handle = document.querySelector('.chat-copy-handle[data-end="end"]')!;
      (handle as HTMLElement).setPointerCapture = vi.fn();
      (handle as HTMLElement).releasePointerCapture = vi.fn();
      firePointer(handle, 'pointerdown', {
        pointerType: 'touch', pointerId: 5, clientX: 20, clientY: 20,
      });
      expect((handle as HTMLElement).setPointerCapture).toHaveBeenCalledWith(5);
      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 5, clientX: 20, clientY: 20,
      });
      expect((handle as HTMLElement).releasePointerCapture).toHaveBeenCalledWith(5);
    } finally {
      restoreRealTimers();
    }
  });

  it('dismisses from composer and topbar siblings without swallowing their click or focus', () => {
    vi.useFakeTimers();
    const topbarClick = vi.fn();
    const composerClick = vi.fn();
    try {
      const { container } = render(<div>
        <button type="button" data-topbar onClick={topbarClick}>Topbar</button>
        <AgentConversationView conversation={controller({
          items: [{
            key: 'document-outside', provisional: false,
            item: {
              id: 'document-outside', sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
            },
          }],
        })} />
        <button type="button" data-composer onClick={composerClick}>Composer</button>
      </div>);
      const bubble = container.querySelector('.chat-bubble')!;
      const topbar = container.querySelector('[data-topbar]')!;
      const composer = container.querySelector('[data-composer]') as HTMLButtonElement;
      const select = (pointerId: number): void => {
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId, clientX: 20, clientY: 20,
        });
        act(() => vi.advanceTimersByTime(480));
        expect(document.querySelector('.chat-copy-callout')).toBeTruthy();
      };

      select(20);
      firePointer(topbar, 'pointerdown', {
        pointerType: 'touch', pointerId: 21, clientX: 20, clientY: 20,
      });
      firePointer(topbar, 'pointermove', {
        pointerType: 'touch', pointerId: 21, clientX: 20, clientY: 40,
      });
      firePointer(topbar, 'pointerup', {
        pointerType: 'touch', pointerId: 21, clientX: 20, clientY: 40,
      });
      fireEvent.click(topbar);
      expect(topbarClick).toHaveBeenCalledOnce();
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();

      const topbarUp = (() => {
        firePointer(topbar, 'pointerdown', {
          pointerType: 'touch', pointerId: 22, clientX: 20, clientY: 20,
        });
        return firePointer(topbar, 'pointerup', {
          pointerType: 'touch', pointerId: 22, clientX: 20, clientY: 20,
        });
      })();
      fireEvent.click(topbar);
      expect(topbarUp.defaultPrevented).toBe(false);
      expect(topbarClick).toHaveBeenCalledTimes(2);
      expect(document.querySelector('.chat-copy-callout')).toBeNull();

      select(23);
      firePointer(composer, 'pointerdown', {
        pointerType: 'touch', pointerId: 24, clientX: 20, clientY: 20,
      });
      const composerUp = firePointer(composer, 'pointerup', {
        pointerType: 'touch', pointerId: 24, clientX: 20, clientY: 20,
      });
      fireEvent.click(composer);
      composer.focus();
      expect(composerUp.defaultPrevented).toBe(false);
      expect(composerClick).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(composer);
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('releases a stale initial drag from document capture before a callout action stops bubbling', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'stale-drag-callout', provisional: false,
          item: {
            id: 'stale-drag-callout', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const release = vi.fn();
      bubble.setPointerCapture = vi.fn();
      bubble.releasePointerCapture = release;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 70, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('alpha');

      const selectAll = screen.getByRole('button', { name: '全选' });
      firePointer(selectAll, 'pointerdown', {
        pointerType: 'touch', pointerId: 71, clientX: 20, clientY: 20,
      });
      firePointer(selectAll, 'pointerup', {
        pointerType: 'touch', pointerId: 71, clientX: 20, clientY: 20,
      });
      expect(release).toHaveBeenCalledWith(70);
      fireEvent.click(selectAll);
      expect(document.getSelection()?.toString()).toBe('alpha beta\n');

      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 70, clientX: 200, clientY: 200,
      });
      expect(document.getSelection()?.toString()).toBe('alpha beta\n');
    } finally {
      restoreRealTimers();
    }
  });

  it('measures and clamps the localized copy callout instead of assuming a fixed width', () => {
    vi.useFakeTimers();
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left, right: left + width, top, bottom: top + height, width, height,
      x: left, y: top, toJSON: () => ({}),
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function getRect(
      this: HTMLElement,
    ) {
      if (this.classList.contains('chat-copy-callout')) return rect(0, 0, 260, 40);
      if (this.classList.contains('chat-view') || this.classList.contains('chat-scroll')
        || this.classList.contains('chat-bubble')) return rect(10, 0, 300, 400);
      return rect(0, 0, 0, 0);
    });
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect(280, 100, 10, 20)] as unknown as DOMRectList,
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'wide-callout', provisional: false,
          item: {
            id: 'wide-callout', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      firePointer(container.querySelector('.chat-bubble')!, 'pointerdown', {
        pointerType: 'touch', pointerId: 6, clientX: 280, clientY: 100,
      });
      act(() => vi.advanceTimersByTime(480));
      const callout = document.querySelector('.chat-copy-callout') as HTMLElement;
      expect(callout.style.left).toBe('42px');
      expect(callout.style.maxWidth).toBe('284px');
    } finally {
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      restoreRealTimers();
    }
  });

  it('uses the last full-range layout rect when the selected tail character has no rect', () => {
    vi.useFakeTimers();
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left, right: left + width, top, bottom: top + height, width, height,
      x: left, y: top, toJSON: () => ({}),
    });
    const firstLine = rect(10, 20, 40, 18);
    const lastLine = rect(10, 50, 30, 22);
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        if (this.toString() === 'alpha') {
          return [firstLine, lastLine] as unknown as DOMRectList;
        }
        if (this.startOffset === 0 && this.endOffset === 1) {
          return [firstLine] as unknown as DOMRectList;
        }
        return [] as unknown as DOMRectList;
      },
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'wrapped-selection', provisional: false,
          item: {
            id: 'wrapped-selection', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha' }],
          },
        }],
      })} />);
      firePointer(container.querySelector('.chat-bubble')!, 'pointerdown', {
        pointerType: 'touch', pointerId: 62, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));

      const end = document.querySelector('.chat-copy-handle[data-end="end"]') as HTMLElement;
      expect(end.style.left).toBe('40px');
      expect(end.style.top).toBe('50px');
      expect(end.style.getPropertyValue('--h')).toBe('22px');
    } finally {
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      restoreRealTimers();
    }
  });

  it('hides selection handles when neither endpoints nor the full range have layout rects', () => {
    vi.useFakeTimers();
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [] as unknown as DOMRectList,
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'unlaid-selection', provisional: false,
          item: {
            id: 'unlaid-selection', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      bubble.getBoundingClientRect = () => ({
        left: 0, right: 300, top: 0, bottom: 600, width: 300, height: 600,
        x: 0, y: 0, toJSON: () => ({}),
      });
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 63, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));

      const handles = Array.from(document.querySelectorAll<HTMLElement>('.chat-copy-handle'));
      expect(handles).toHaveLength(2);
      expect(handles.every((handle) => handle.style.visibility === 'hidden')).toBe(true);
      expect(handles.every((handle) => handle.style.getPropertyValue('--h') === '1px')).toBe(true);
      expect(handles.some((handle) => handle.style.getPropertyValue('--h') === '600px')).toBe(false);
    } finally {
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      restoreRealTimers();
    }
  });

  it('restores a precise selection after streaming DOM replacement and keeps it while scrolling', () => {
    vi.useFakeTimers();
    const item = (text: string) => ({
      key: 'streaming-answer', provisional: true,
      item: {
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text }],
      },
    });
    try {
      const { container, rerender } = render(<AgentConversationView conversation={controller({
        items: [item('alpha beta')],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 80 });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('alpha');
      expect(screen.getByRole('button', { name: '全选' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '复制' })).toBeTruthy();

      fireEvent.scroll(container.querySelector('.chat-scroll')!);
      expect(document.getSelection()?.toString()).toBe('alpha');

      rerender(<AgentConversationView conversation={controller({
        items: [item('alpha beta, appended output')],
      })} />);
      expect(document.getSelection()?.toString()).toBe('alpha');
      expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);

      rerender(<AgentConversationView conversation={controller({
        items: [item('omega beta, appended output')],
      })} />);
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(document.getSelection()?.toString()).toBe('');
    } finally {
      restoreRealTimers();
    }
  });

  it('lets either handle cross the fixed endpoint and return without an off-by-one jump', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'drag-answer', provisional: false,
          item: {
            id: 'drag-answer', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      bubble.getBoundingClientRect = () => ({
        left: 0, right: 130, top: 0, bottom: 30, width: 130, height: 30,
        x: 0, y: 0, toJSON: () => ({}),
      });
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!, offset: Math.floor(x / 10),
        }),
      });
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 1, clientX: 50, clientY: 15,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('two');

      const start = document.querySelector('.chat-copy-handle[data-end="start"]')!;
      firePointer(start, 'pointerdown', {
        pointerType: 'touch', pointerId: 7, clientX: 40, clientY: 15,
      });
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 7, clientX: 90, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe(' th');
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 7, clientX: 50, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('wo');
      firePointer(container.querySelector('.chat-view')!, 'pointerup', {
        pointerType: 'touch', pointerId: 7, clientX: 50, clientY: 15,
      });

      firePointer(container.querySelector('.chat-view')!, 'pointerdown', {
        pointerType: 'touch', pointerId: 9, clientX: 200, clientY: 200,
      });
      firePointer(container.querySelector('.chat-view')!, 'pointerup', {
        pointerType: 'touch', pointerId: 9, clientX: 200, clientY: 200,
      });
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 2, clientX: 50, clientY: 15,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('two');
      const end = document.querySelector('.chat-copy-handle[data-end="end"]')!;
      firePointer(end, 'pointerdown', {
        pointerType: 'touch', pointerId: 8, clientX: 70, clientY: 15,
      });
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 8, clientX: 10, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('ne ');
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 8, clientX: 50, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('tw');
      firePointer(container.querySelector('.chat-view')!, 'pointerup', {
        pointerType: 'touch', pointerId: 8, clientX: 50, clientY: 15,
      });
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('keeps a handle drag owned by its pointer through foreign move, up, and cancel events', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'owned-handle-drag', provisional: false,
          item: {
            id: 'owned-handle-drag', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      const bounds = {
        left: 0, right: 130, top: 0, bottom: 100, width: 130, height: 100,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect;
      bubble.getBoundingClientRect = () => bounds;
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!, offset: Math.floor(x / 10),
        }),
      });
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 6, clientX: 50, clientY: 50,
      });
      act(() => vi.advanceTimersByTime(480));
      firePointer(bubble, 'pointerup', {
        pointerType: 'touch', pointerId: 6, clientX: 50, clientY: 50,
      });
      fireEvent.click(bubble);
      expect(document.getSelection()?.toString()).toBe('two');

      const end = document.querySelector('.chat-copy-handle[data-end="end"]') as HTMLElement;
      const release = vi.fn();
      end.setPointerCapture = vi.fn();
      end.releasePointerCapture = release;
      firePointer(end, 'pointerdown', {
        pointerType: 'touch', pointerId: 7, clientX: 70, clientY: 50,
      });
      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 8, clientX: 90, clientY: 50,
      });
      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 8, clientX: 90, clientY: 50,
      });
      firePointer(view, 'pointercancel', {
        pointerType: 'touch', pointerId: 8, clientX: 90, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two');
      expect(release).not.toHaveBeenCalled();

      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 7, clientX: 90, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two th');
      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 7, clientX: 90, clientY: 50,
      });
      expect(release).toHaveBeenCalledWith(7);
      expect(document.getSelection()?.toString()).toBe('two th');
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('extends the initial word in either direction while the original long press stays down', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'hold-drag-answer', provisional: false,
          item: {
            id: 'hold-drag-answer', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      const capture = vi.fn();
      const release = vi.fn();
      bubble.setPointerCapture = capture;
      bubble.releasePointerCapture = release;
      bubble.getBoundingClientRect = () => ({
        left: 0, right: 130, top: 0, bottom: 30, width: 130, height: 30,
        x: 0, y: 0, toJSON: () => ({}),
      });
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!, offset: Math.floor(x / 10),
        }),
      });

      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 60, clientX: 50, clientY: 15,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('two');
      expect(capture).toHaveBeenCalledWith(60);

      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 60, clientX: 90, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('two th');
      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 60, clientX: 50, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('two');
      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 60, clientX: 10, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('ne two');
      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 60, clientX: 90, clientY: 15,
      });
      expect(document.getSelection()?.toString()).toBe('two th');

      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 60, clientX: 90, clientY: 15,
      });
      expect(release).toHaveBeenCalledWith(60);
      expect(document.getSelection()?.toString()).toBe('two th');
      expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('owns the first post-hold touchmove and selects freely across horizontal and vertical layout', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'native-touch-drag', provisional: false,
          item: {
            id: 'native-touch-drag', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'zero one two three four five' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      const bounds = {
        left: 0, right: 200, top: 0, bottom: 120, width: 200, height: 120,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect;
      bubble.getBoundingClientRect = () => bounds;
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number, y: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!,
          offset: y < 30 ? 2 : y > 70 ? 20 : x > 70 ? 15 : 10,
        }),
      });
      const initialTouch = touchPoint(800, 50, 50);
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 80, clientX: 50, clientY: 50,
      });
      fireTouch(bubble, 'touchstart', [initialTouch]);
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('two');

      const down = fireTouch(view, 'touchmove', [touchPoint(800, 50, 90)]);
      expect(down.defaultPrevented).toBe(true);
      expect(document.getSelection()?.toString()).toBe('two three fo');
      const up = fireTouch(view, 'touchmove', [touchPoint(800, 50, 10)]);
      expect(up.defaultPrevented).toBe(true);
      expect(document.getSelection()?.toString()).toBe('ro one two');
      const right = fireTouch(view, 'touchmove', [touchPoint(800, 90, 50)]);
      expect(right.defaultPrevented).toBe(true);
      expect(document.getSelection()?.toString()).toBe('two thr');

      fireTouch(view, 'touchend', [], [touchPoint(800, 90, 50)]);
      expect(document.getSelection()?.toString()).toBe('two thr');
      expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
      const laterScroll = fireTouch(view, 'touchmove', [touchPoint(801, 50, 90)]);
      expect(laterScroll.defaultPrevented).toBe(false);
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('keeps a visible callout out of hit testing during initial and handle drags', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'drag-through-callout', provisional: false,
          item: {
            id: 'drag-through-callout', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta gamma' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      bubble.getBoundingClientRect = () => ({
        left: 0, right: 240, top: 0, bottom: 120, width: 240, height: 120,
        x: 0, y: 0, toJSON: () => ({}),
      });
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: (x: number) => ({
          offsetNode: bubble.querySelector('p')!.firstChild!,
          offset: x < 100 ? 1 : x < 200 ? 7 : 12,
        }),
      });

      const held = touchPoint(910, 20, 50);
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 91, clientX: 20, clientY: 50,
      });
      fireTouch(bubble, 'touchstart', [held], [held]);
      act(() => vi.advanceTimersByTime(480));
      const callout = document.querySelector('.chat-copy-callout') as HTMLElement;
      expect(view.contains(callout)).toBe(false);
      expect(callout.style.visibility).not.toBe('hidden');
      expect(callout.style.pointerEvents).toBe('none');

      const crossed = touchPoint(910, 160, 50);
      fireTouch(callout, 'touchmove', [crossed]);
      expect(document.getSelection()?.toString()).toBe('alpha');
      const touchHitTarget = callout.style.pointerEvents === 'none' ? view : callout;
      fireTouch(touchHitTarget, 'touchmove', [crossed]);
      expect(document.getSelection()?.toString()).toBe('alpha be');

      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 91, clientX: 160, clientY: 50,
      });
      fireTouch(view, 'touchend', [], [crossed]);
      expect(callout.style.pointerEvents).toBe('auto');

      const endHandle = document.querySelector('.chat-copy-handle[data-end="end"]') as HTMLElement;
      firePointer(endHandle, 'pointerdown', {
        pointerType: 'touch', pointerId: 92, clientX: 160, clientY: 50,
      });
      expect(callout.style.pointerEvents).toBe('none');
      const pointerHitTarget = callout.style.pointerEvents === 'none' ? view : callout;
      firePointer(pointerHitTarget, 'pointermove', {
        pointerType: 'touch', pointerId: 92, clientX: 220, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('alpha beta ga');
      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 92, clientX: 220, clientY: 50,
      });
      expect(callout.style.pointerEvents).toBe('auto');

      fireEvent.click(screen.getByRole('button', { name: '全选' }));
      expect(document.getSelection()?.toString()).toBe('alpha beta gamma\n');
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('keeps movement before the long-press threshold as ordinary scrolling without capture', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'scroll-before-hold', provisional: false,
          item: {
            id: 'scroll-before-hold', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const capture = vi.fn();
      bubble.setPointerCapture = capture;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 61, clientX: 50, clientY: 30,
      });
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 61, clientX: 50, clientY: 45,
      });
      act(() => vi.advanceTimersByTime(500));
      expect(capture).not.toHaveBeenCalled();
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(document.getSelection()?.toString()).toBe('');
    } finally {
      restoreRealTimers();
    }
  });

  it('leaves pre-hold native touchmove passive to page scrolling and cancels the hold', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'native-scroll-before-hold', provisional: false,
          item: {
            id: 'native-scroll-before-hold', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 81, clientX: 50, clientY: 30,
      });
      fireTouch(bubble, 'touchstart', [touchPoint(810, 50, 30)]);
      const move = fireTouch(view, 'touchmove', [touchPoint(810, 50, 45)]);
      expect(move.defaultPrevented).toBe(false);
      act(() => vi.advanceTimersByTime(500));
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(document.getSelection()?.toString()).toBe('');
    } finally {
      restoreRealTimers();
    }
  });

  it.each(['pointer-before-touch', 'touch-before-pointer'] as const)(
    'cancels every pending hold for %s second-contact order and resets after all lift',
    (order) => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: `native-prehold-multitouch-${order}`, provisional: false,
          item: {
            id: `native-prehold-multitouch-${order}`,
            sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const first = touchPoint(840, 20, 20);
      const second = touchPoint(841, 40, 20);
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 84, clientX: 20, clientY: 20,
      });
      fireTouch(bubble, 'touchstart', [first], [first]);
      const secondPointerDown = (): void => {
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 85, clientX: 40, clientY: 20,
        });
      };
      const secondTouchStart = (): void => {
        fireTouch(bubble, 'touchstart', [first, second], [second]);
      };
      if (order === 'pointer-before-touch') {
        secondPointerDown();
        secondTouchStart();
      } else {
        secondTouchStart();
        secondPointerDown();
      }
      act(() => vi.advanceTimersByTime(500));
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(document.getSelection()?.toString()).toBe('');

      firePointer(bubble, 'pointerup', {
        pointerType: 'touch', pointerId: 85, clientX: 40, clientY: 20,
      });
      fireTouch(bubble, 'touchend', [first], [second]);
      act(() => vi.advanceTimersByTime(500));
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      firePointer(bubble, 'pointerup', {
        pointerType: 'touch', pointerId: 84, clientX: 20, clientY: 20,
      });
      fireTouch(bubble, 'touchend', [], [first]);

      const fresh = touchPoint(842, 20, 20);
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 86, clientX: 20, clientY: 20,
      });
      fireTouch(bubble, 'touchstart', [fresh], [fresh]);
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('alpha');
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();
    } finally {
      restoreRealTimers();
    }
  },
  );

  it.each(['pointer-before-touch', 'touch-before-pointer'] as const)(
    'preserves an active selection for %s second-contact order until every touch lifts',
    (order) => {
      vi.useFakeTimers();
      const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
      try {
        const { container } = render(<AgentConversationView conversation={controller({
          items: [{
            key: `native-active-multitouch-${order}`, provisional: false,
            item: {
              id: `native-active-multitouch-${order}`,
              sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
            },
          }],
        })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const view = container.querySelector('.chat-view') as HTMLElement;
        const release = vi.fn();
        bubble.setPointerCapture = vi.fn();
        bubble.releasePointerCapture = release;
        Object.defineProperty(document, 'caretPositionFromPoint', {
          configurable: true,
          value: (x: number) => ({
            offsetNode: bubble.querySelector('p')!.firstChild!, offset: x < 100 ? 1 : 7,
          }),
        });
        const first = touchPoint(1000, 20, 20);
        const second = touchPoint(1001, 160, 20);
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 100, clientX: 20, clientY: 20,
        });
        fireTouch(bubble, 'touchstart', [first], [first]);
        act(() => vi.advanceTimersByTime(480));
        expect(document.getSelection()?.toString()).toBe('alpha');

        const secondPointerDown = (): void => {
          firePointer(bubble, 'pointerdown', {
            pointerType: 'touch', pointerId: 101, clientX: 160, clientY: 20,
          });
        };
        const secondTouchStart = (): void => {
          fireTouch(bubble, 'touchstart', [first, second], [second]);
        };
        if (order === 'pointer-before-touch') {
          secondPointerDown();
          secondTouchStart();
        } else {
          secondTouchStart();
          secondPointerDown();
        }
        firePointer(bubble, 'pointerup', {
          pointerType: 'touch', pointerId: 101, clientX: 160, clientY: 20,
        });
        fireTouch(bubble, 'touchend', [first], [second]);

        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(100);
        expect(document.getSelection()?.toString()).toBe('alpha');
        expect(document.querySelector('.chat-copy-callout')).toBeTruthy();
        expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);

        firePointer(bubble, 'pointerup', {
          pointerType: 'touch', pointerId: 100, clientX: 20, clientY: 20,
        });
        fireTouch(bubble, 'touchend', [], [first]);
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 102, clientX: 160, clientY: 20,
        });
        firePointer(bubble, 'pointerup', {
          pointerType: 'touch', pointerId: 102, clientX: 160, clientY: 20,
        });
        expect(document.getSelection()?.toString()).toBe('');
        expect(document.querySelector('.chat-copy-callout')).toBeNull();
      } finally {
        if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
        else Reflect.deleteProperty(document, 'caretPositionFromPoint');
        restoreRealTimers();
      }
    },
  );

  it('ends native direct drag on touchcancel while preserving selection and restoring page scroll', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'native-touch-cancel', provisional: false,
          item: {
            id: 'native-touch-cancel', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      const release = vi.fn();
      bubble.setPointerCapture = vi.fn();
      bubble.releasePointerCapture = release;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 82, clientX: 20, clientY: 20,
      });
      fireTouch(bubble, 'touchstart', [touchPoint(820, 20, 20)]);
      act(() => vi.advanceTimersByTime(480));
      fireTouch(view, 'touchcancel', [], [touchPoint(820, 20, 20)]);

      expect(release).toHaveBeenCalledWith(82);
      expect(document.getSelection()?.toString()).toBe('alpha');
      expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
      const laterScroll = fireTouch(view, 'touchmove', [touchPoint(821, 20, 80)]);
      expect(laterScroll.defaultPrevented).toBe(false);
    } finally {
      restoreRealTimers();
    }
  });

  it.each(['identifier-switch', 'multi-touch'] as const)(
    'does not let %s take over an active native direct drag',
    (mode) => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AgentConversationView conversation={controller({
          items: [{
            key: `native-${mode}`, provisional: false,
            item: {
              id: `native-${mode}`, sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
            },
          }],
        })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const view = container.querySelector('.chat-view') as HTMLElement;
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 83, clientX: 20, clientY: 20,
        });
        fireTouch(bubble, 'touchstart', [touchPoint(830, 20, 20)]);
        act(() => vi.advanceTimersByTime(480));
        expect(document.getSelection()?.toString()).toBe('alpha');

        const replacement = touchPoint(831, 100, 80);
        const takeover = mode === 'multi-touch'
          ? fireTouch(view, 'touchstart', [touchPoint(830, 20, 20), replacement], [replacement])
          : fireTouch(view, 'touchmove', [replacement]);
        expect(takeover.defaultPrevented).toBe(false);
        const laterMove = fireTouch(view, 'touchmove', [touchPoint(830, 100, 80)]);
        expect(laterMove.defaultPrevented).toBe(false);
        expect(document.getSelection()?.toString()).toBe('alpha');
      } finally {
        restoreRealTimers();
      }
    },
  );

  it.each(['pointer-first', 'touch-first'] as const)(
    'coalesces %s dual-stream movement into one selection and one edge-scroll frame',
    (order) => {
      vi.useFakeTimers();
      const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 91);
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
      try {
        const { container } = render(<AgentConversationView conversation={controller({
          items: [{
            key: `dual-move-${order}`, provisional: false,
            item: {
              id: `dual-move-${order}`, sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
            },
          }],
        })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const view = container.querySelector('.chat-view') as HTMLElement;
        const scroll = container.querySelector('.chat-scroll') as HTMLElement;
        bubble.getBoundingClientRect = () => ({
          left: 0, right: 130, top: 0, bottom: 300, width: 130, height: 300,
          x: 0, y: 0, toJSON: () => ({}),
        });
        scroll.getBoundingClientRect = () => ({
          left: 0, right: 130, top: 0, bottom: 100, width: 130, height: 100,
          x: 0, y: 0, toJSON: () => ({}),
        });
        Object.defineProperties(scroll, {
          clientHeight: { value: 100, configurable: true },
          scrollHeight: { value: 1_000, configurable: true },
        });
        Object.defineProperty(document, 'caretPositionFromPoint', {
          configurable: true,
          value: (x: number) => ({
            offsetNode: bubble.querySelector('p')!.firstChild!, offset: Math.floor(x / 10),
          }),
        });
        const held = touchPoint(870, 50, 50);
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 87, clientX: 50, clientY: 50,
        });
        fireTouch(bubble, 'touchstart', [held], [held]);
        act(() => vi.advanceTimersByTime(480));
        const pointerMove = (): void => {
          firePointer(view, 'pointermove', {
            pointerType: 'touch', pointerId: 87, clientX: 90, clientY: 96,
          });
        };
        const touchMove = (): Event => fireTouch(view, 'touchmove', [touchPoint(870, 90, 96)]);
        let nativeMove: Event;
        if (order === 'pointer-first') {
          pointerMove();
          nativeMove = touchMove();
        } else {
          nativeMove = touchMove();
          pointerMove();
        }

        expect(nativeMove.defaultPrevented).toBe(true);
        expect(document.getSelection()?.toString()).toBe('two th');
        expect(raf).toHaveBeenCalledTimes(1);
        firePointer(view, 'pointerup', {
          pointerType: 'touch', pointerId: 87, clientX: 90, clientY: 96,
        });
        fireTouch(view, 'touchend', [], [touchPoint(870, 90, 96)]);
      } finally {
        if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
        else Reflect.deleteProperty(document, 'caretPositionFromPoint');
        restoreRealTimers();
      }
    },
  );

  it.each(['pointer-up-first', 'touch-end-first'] as const)(
    'releases capture once for %s dual-stream completion',
    (order) => {
      vi.useFakeTimers();
      try {
        const { container } = render(<AgentConversationView conversation={controller({
          items: [{
            key: `dual-end-${order}`, provisional: false,
            item: {
              id: `dual-end-${order}`, sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }],
            },
          }],
        })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const view = container.querySelector('.chat-view') as HTMLElement;
        const release = vi.fn();
        bubble.setPointerCapture = vi.fn();
        bubble.releasePointerCapture = release;
        const held = touchPoint(880, 20, 20);
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 88, clientX: 20, clientY: 20,
        });
        fireTouch(bubble, 'touchstart', [held], [held]);
        act(() => vi.advanceTimersByTime(480));
        const pointerUp = (): void => {
          firePointer(view, 'pointerup', {
            pointerType: 'touch', pointerId: 88, clientX: 20, clientY: 20,
          });
        };
        const touchEnd = (): void => {
          fireTouch(view, 'touchend', [], [held]);
        };
        if (order === 'pointer-up-first') {
          pointerUp();
          touchEnd();
        } else {
          touchEnd();
          pointerUp();
        }

        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(88);
        expect(document.getSelection()?.toString()).toBe('alpha');
        expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
        const laterScroll = fireTouch(view, 'touchmove', [touchPoint(881, 20, 80)]);
        expect(laterScroll.defaultPrevented).toBe(false);
      } finally {
        restoreRealTimers();
      }
    },
  );

  it.each(['pointer-cancel-first', 'touch-cancel-first'] as const)(
    'keeps cancel suppression and releases once for %s dual-stream cancellation',
    async (order) => {
      vi.useFakeTimers();
      const originalClipboard = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn(async () => {}) }, configurable: true,
      });
      try {
        const onDocLinkTap = vi.fn();
        const { container } = render(<AgentConversationView onDocLinkTap={onDocLinkTap}
          conversation={controller({
            items: [{
              key: `dual-cancel-${order}`, provisional: false,
              item: {
                id: `dual-cancel-${order}`, sessionId: 'session-1', status: 'complete', kind: 'message',
                role: 'assistant', content: [{ type: 'text', text:
                  '[Docs](https://example.com/docs) alpha' }],
              },
            }],
          })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const view = container.querySelector('.chat-view') as HTMLElement;
        const link = container.querySelector('.chat-md a') as HTMLElement;
        const release = vi.fn();
        link.setPointerCapture = vi.fn();
        link.releasePointerCapture = release;
        const held = touchPoint(890, 20, 20);
        firePointer(link, 'pointerdown', {
          pointerType: 'touch', pointerId: 89, clientX: 20, clientY: 20,
        });
        fireTouch(link, 'touchstart', [held], [held]);
        act(() => vi.advanceTimersByTime(480));
        const pointerCancel = (): void => {
          firePointer(view, 'pointercancel', {
            pointerType: 'touch', pointerId: 89, clientX: 20, clientY: 20,
          });
        };
        const touchCancel = (): void => {
          fireTouch(view, 'touchcancel', [], [held]);
        };
        if (order === 'pointer-cancel-first') {
          pointerCancel();
          touchCancel();
        } else {
          touchCancel();
          pointerCancel();
        }

        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(89);
        expect(document.getSelection()?.toString()).toBe('Docs');
        expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
        const laterScroll = fireTouch(view, 'touchmove', [touchPoint(891, 20, 80)]);
        expect(laterScroll.defaultPrevented).toBe(false);
        fireEvent.click(link);
        expect(onDocLinkTap).not.toHaveBeenCalled();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '复制' }));
        });
        firePointer(link, 'pointerdown', {
          pointerType: 'touch', pointerId: 90, clientX: 20, clientY: 20,
        });
        firePointer(link, 'pointerup', {
          pointerType: 'touch', pointerId: 90, clientX: 20, clientY: 20,
        });
        fireEvent.click(link);
        expect(onDocLinkTap).toHaveBeenCalledOnce();
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          value: originalClipboard, configurable: true,
        });
        restoreRealTimers();
      }
    },
  );

  it.each([
    ['initial', 'abnormal-click'],
    ['handle', 'abnormal-click'],
    ['initial', 'dismiss-then-click'],
    ['handle', 'dismiss-then-click'],
  ] as const)(
    'handles %s pointercancel through the %s path',
    async (mode, path) => {
      vi.useFakeTimers();
      const originalClipboard = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn(async () => {}) }, configurable: true,
      });
      try {
        const onDocLinkTap = vi.fn();
        const { container } = render(<AgentConversationView onDocLinkTap={onDocLinkTap}
          conversation={controller({
            items: [{
              key: `cancel-${mode}-drag`, provisional: false,
              item: {
                id: `cancel-${mode}-drag`, sessionId: 'session-1', status: 'complete', kind: 'message',
                role: 'assistant', content: [{ type: 'text', text:
                  '[Docs](https://example.com/docs) alpha' }],
              },
            }],
          })} />);
        const bubble = container.querySelector('.chat-bubble') as HTMLElement;
        const link = container.querySelector('.chat-md a') as HTMLElement;
        const release = vi.fn();
        bubble.setPointerCapture = vi.fn();
        bubble.releasePointerCapture = release;
        firePointer(bubble, 'pointerdown', {
          pointerType: 'touch', pointerId: 64, clientX: 20, clientY: 20,
        });
        act(() => vi.advanceTimersByTime(480));
        if (mode === 'handle') {
          firePointer(bubble, 'pointerup', {
            pointerType: 'touch', pointerId: 64, clientX: 20, clientY: 20,
          });
          fireEvent.click(bubble);
          const end = document.querySelector('.chat-copy-handle[data-end="end"]')!;
          firePointer(end, 'pointerdown', {
            pointerType: 'touch', pointerId: 65, clientX: 40, clientY: 20,
          });
        }
        firePointer(container.querySelector('.chat-view')!, 'pointercancel', {
          pointerType: 'touch', pointerId: mode === 'initial' ? 64 : 65, clientX: 20, clientY: 20,
        });

        if (mode === 'initial') expect(release).toHaveBeenCalledWith(64);
        expect(document.getSelection()?.toString()).toBe('Docs');
        expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
        if (path === 'abnormal-click') {
          fireEvent.click(link);
          expect(onDocLinkTap).not.toHaveBeenCalled();
          expect(document.getSelection()?.toString()).toBe('Docs');
          return;
        }
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '复制' }));
        });
        expect(document.querySelector('.chat-copy-callout')).toBeNull();

        firePointer(link, 'pointerdown', {
          pointerType: 'touch', pointerId: 66, clientX: 20, clientY: 20,
        });
        firePointer(link, 'pointerup', {
          pointerType: 'touch', pointerId: 66, clientX: 20, clientY: 20,
        });
        fireEvent.click(link);
        expect(onDocLinkTap).toHaveBeenCalledOnce();
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          value: originalClipboard, configurable: true,
        });
        restoreRealTimers();
      }
    },
  );

  it('keeps the last drag selection through invalid external or null caret frames', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    const outside = document.createElement('span');
    outside.textContent = 'overlay';
    document.body.append(outside);
    let hit: number | 'outside' | null = 5;
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'stable-drag', provisional: false,
          item: {
            id: 'stable-drag', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const scroll = container.querySelector('.chat-scroll') as HTMLElement;
      const rect = {
        left: 0, right: 140, top: 0, bottom: 100, width: 140, height: 100,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect;
      bubble.getBoundingClientRect = () => rect;
      scroll.getBoundingClientRect = () => rect;
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: () => hit === 'outside'
          ? { offsetNode: outside.firstChild!, offset: 0 }
          : typeof hit === 'number'
            ? { offsetNode: bubble.querySelector('p')!.firstChild!, offset: hit }
            : null,
      });

      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 50, clientX: 50, clientY: 50,
      });
      act(() => vi.advanceTimersByTime(480));
      expect(document.getSelection()?.toString()).toBe('two');
      const end = document.querySelector('.chat-copy-handle[data-end="end"]')!;
      firePointer(end, 'pointerdown', {
        pointerType: 'touch', pointerId: 51, clientX: 70, clientY: 50,
      });

      hit = 9;
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 51, clientX: 90, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two th');
      hit = 'outside';
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 51, clientX: 92, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two th');
      hit = null;
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 51, clientX: 94, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two th');
      hit = 6;
      firePointer(container.querySelector('.chat-view')!, 'pointermove', {
        pointerType: 'touch', pointerId: 51, clientX: 60, clientY: 50,
      });
      expect(document.getSelection()?.toString()).toBe('two');
      firePointer(container.querySelector('.chat-view')!, 'pointerup', {
        pointerType: 'touch', pointerId: 51, clientX: 60, clientY: 50,
      });
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      outside.remove();
      restoreRealTimers();
    }
  });

  it('auto-scrolls the conversation while the native hold touch stays at its edge', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    let frame: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback;
      return 17;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'scroll-select', provisional: false,
          item: {
            id: 'scroll-select', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'one two three' }],
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const scroll = container.querySelector('.chat-scroll') as HTMLElement;
      bubble.getBoundingClientRect = () => ({
        left: 0, right: 130, top: 0, bottom: 300, width: 130, height: 300,
        x: 0, y: 0, toJSON: () => ({}),
      });
      scroll.getBoundingClientRect = () => ({
        left: 0, right: 130, top: 0, bottom: 100, width: 130, height: 100,
        x: 0, y: 0, toJSON: () => ({}),
      });
      Object.defineProperty(scroll, 'clientHeight', { value: 100, configurable: true });
      Object.defineProperty(scroll, 'scrollHeight', { value: 1_000, configurable: true });
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: () => ({ offsetNode: bubble.querySelector('p')!.firstChild!, offset: 5 }),
      });
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 8, clientX: 40, clientY: 40,
      });
      fireTouch(bubble, 'touchstart', [touchPoint(88, 40, 40)]);
      act(() => vi.advanceTimersByTime(480));

      const move = fireTouch(
        container.querySelector('.chat-view')!,
        'touchmove',
        [touchPoint(88, 40, 96)],
      );
      expect(move.defaultPrevented).toBe(true);
      expect(frame).not.toBeNull();
      act(() => { if (frame) (frame as FrameRequestCallback)(16); });
      expect(scroll.scrollTop).toBeGreaterThan(0);
      fireTouch(container.querySelector('.chat-view')!, 'touchend', [], [touchPoint(88, 40, 96)]);
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('keeps the top-edge endpoint stable when an auto-scroll hit frame is temporarily null', () => {
    vi.useFakeTimers();
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    let frame: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback;
      return 18;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'stable-upward-endpoint', provisional: false,
          item: {
            id: 'stable-upward-endpoint', sessionId: 'session-1',
            status: 'complete', kind: 'message', role: 'assistant',
            content: [{ type: 'text', text: 'zero one two three four' }],
          },
        }],
      })} />);
      const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
        left, right: left + width, top, bottom: top + height, width, height,
        x: left, y: top, toJSON: () => ({}),
      });
      const bubble = container.querySelector('.chat-bubble') as HTMLElement;
      const view = container.querySelector('.chat-view') as HTMLElement;
      const scroll = container.querySelector('.chat-scroll') as HTMLElement;
      view.getBoundingClientRect = () => rect(0, 0, 130, 100);
      bubble.getBoundingClientRect = () => rect(0, 0, 130, 300);
      scroll.getBoundingClientRect = () => rect(0, 0, 130, 100);
      let scrollPosition = 120;
      Object.defineProperties(scroll, {
        clientHeight: { value: 100, configurable: true },
        scrollHeight: { value: 1_000, configurable: true },
        scrollTop: {
          get: () => scrollPosition,
          set: (value: number) => { scrollPosition = Math.max(0, value); },
          configurable: true,
        },
      });
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value(this: Range) {
          return [rect(20 + this.startOffset * 5, 60, 10, 20)] as unknown as DOMRectList;
        },
      });
      let hitOffset: number | null = 14;
      const caret = vi.fn((_x: number, _y: number) => hitOffset == null ? null : ({
        offsetNode: bubble.querySelector('p')!.firstChild!, offset: hitOffset,
      }));
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: caret,
      });
      const held = touchPoint(900, 80, 50);
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 90, clientX: 80, clientY: 50,
      });
      fireTouch(bubble, 'touchstart', [held], [held]);
      act(() => vi.advanceTimersByTime(480));
      const callout = document.querySelector('.chat-copy-callout') as HTMLElement;
      expect(document.getSelection()?.toString()).toBe('three');

      const edgeTouch = touchPoint(900, 80, -10);
      const selections: string[] = [];
      const calloutLefts: string[] = [];
      for (let index = 0; index < 2; index += 1) {
        hitOffset = 7;
        firePointer(view, 'pointermove', {
          pointerType: 'touch', pointerId: 90, clientX: 80, clientY: -10,
        });
        fireTouch(view, 'touchmove', [edgeTouch]);
        selections.push(document.getSelection()?.toString() ?? '');
        calloutLefts.push(callout.style.left);

        hitOffset = null;
        const currentFrame = frame;
        expect(currentFrame).not.toBeNull();
        act(() => { if (currentFrame) (currentFrame as FrameRequestCallback)(index * 16); });
        expect(caret).toHaveBeenLastCalledWith(80, 1);
        selections.push(document.getSelection()?.toString() ?? '');
        calloutLefts.push(callout.style.left);
      }
      expect(selections).toEqual(Array(4).fill('e two three'));
      expect(new Set(calloutLefts)).toEqual(new Set(['55px']));
      expect(scroll.scrollTop).toBeLessThan(120);

      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 90, clientX: 80, clientY: -10,
      });
      fireTouch(view, 'touchend', [], [edgeTouch]);
      expect(document.querySelector('.chat-copy-callout')).toBe(callout);
      expect(document.getSelection()?.toString()).toBe('e two three');
      expect(document.querySelectorAll('.chat-copy-handle')).toHaveLength(2);
    } finally {
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      restoreRealTimers();
    }
  });

  it('swallows the link click produced by a long press', () => {
    vi.useFakeTimers();
    try {
      const onDocLinkTap = vi.fn();
      const { container } = render(<AgentConversationView onDocLinkTap={onDocLinkTap}
        conversation={controller({
          items: [{
            key: 'link-answer', provisional: false,
            item: {
              id: 'link-answer', sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text: '[Docs](https://example.com/guide)' }],
            },
          }],
        })} />);
      const link = container.querySelector('.chat-md a')!;
      fireEvent.pointerDown(link, { pointerType: 'touch', clientX: 40, clientY: 80 });
      act(() => vi.advanceTimersByTime(480));
      fireEvent.pointerUp(link, { pointerType: 'touch', clientX: 40, clientY: 80 });
      fireEvent.click(link);
      expect(onDocLinkTap).not.toHaveBeenCalled();
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();
    } finally {
      restoreRealTimers();
    }
  });

  it('dismisses an existing selection without opening a different Markdown link', () => {
    vi.useFakeTimers();
    try {
      const onDocLinkTap = vi.fn();
      const { container } = render(<AgentConversationView onDocLinkTap={onDocLinkTap}
        conversation={controller({
          items: [{
            key: 'two-links', provisional: false,
            item: {
              id: 'two-links', sessionId: 'session-1', status: 'complete', kind: 'message',
              role: 'assistant', content: [{ type: 'text', text:
                '[First](https://example.com/first) and [Second](https://example.com/second)' }],
            },
          }],
        })} />);
      const links = container.querySelectorAll('.chat-md a');
      firePointer(links[0]!, 'pointerdown', {
        pointerType: 'touch', pointerId: 40, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));
      firePointer(links[0]!, 'pointerup', {
        pointerType: 'touch', pointerId: 40, clientX: 20, clientY: 20,
      });
      fireEvent.click(links[0]!);
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();
      expect(onDocLinkTap).not.toHaveBeenCalled();

      firePointer(links[1]!, 'pointerdown', {
        pointerType: 'touch', pointerId: 41, clientX: 120, clientY: 20,
      });
      firePointer(links[1]!, 'pointerup', {
        pointerType: 'touch', pointerId: 41, clientX: 120, clientY: 20,
      });
      fireEvent.click(links[1]!);
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(onDocLinkTap).not.toHaveBeenCalled();
    } finally {
      restoreRealTimers();
    }
  });

  it('dismisses an existing selection without opening a different ToolChip', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'before-tool', provisional: false,
          item: {
            id: 'before-tool', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', content: [{ type: 'text', text: 'select this text' }],
          },
        }, {
          key: 'tap-tool', provisional: false,
          item: {
            id: 'tap-tool', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
            callId: 'tap-tool', name: 'exec_command', input: { cmd: 'pwd' },
          },
        }],
      })} />);
      const bubble = container.querySelector('.chat-bubble')!;
      const tool = container.querySelector('.chat-tool-head')!;
      firePointer(bubble, 'pointerdown', {
        pointerType: 'touch', pointerId: 42, clientX: 20, clientY: 20,
      });
      act(() => vi.advanceTimersByTime(480));
      firePointer(bubble, 'pointerup', {
        pointerType: 'touch', pointerId: 42, clientX: 20, clientY: 20,
      });
      fireEvent.click(bubble);
      expect(document.querySelector('.chat-copy-callout')).toBeTruthy();

      firePointer(tool, 'pointerdown', {
        pointerType: 'touch', pointerId: 43, clientX: 20, clientY: 80,
      });
      firePointer(tool, 'pointerup', {
        pointerType: 'touch', pointerId: 43, clientX: 20, clientY: 80,
      });
      fireEvent.click(tool);
      expect(document.querySelector('.chat-copy-callout')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('notifies the host before opening a ToolChip sheet', () => {
    const onOpenTool = vi.fn(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const { container } = render(<AgentConversationView conversation={controller({
      items: [{
        key: 'open-tool', provisional: false,
        item: {
          id: 'open-tool', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
          callId: 'open-tool', name: 'exec_command', input: { cmd: 'pwd' },
        },
      }],
    })} onOpenTool={onOpenTool} />);

    fireEvent.click(container.querySelector('.chat-tool-head')!);
    expect(onOpenTool).toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('cancels a pending long press when the conversation session changes', () => {
    vi.useFakeTimers();
    try {
      const initial = controller({
        items: [{
          key: 'old-error', provisional: false,
          item: {
            id: 'old-error', sessionId: 'session-1', status: 'complete', kind: 'notice',
            level: 'error', message: '旧会话错误',
          },
        }],
      });
      const { container, rerender } = render(<AgentConversationView conversation={initial} />);
      const oldError = container.querySelector('.chat-turn-error') as HTMLElement;
      Object.defineProperty(oldError, 'innerText', { value: '旧会话错误', configurable: true });
      fireEvent.pointerDown(oldError, { pointerType: 'touch', clientX: 80, clientY: 100 });

      rerender(<AgentConversationView conversation={{
        ...initial,
        descriptor: {
          ...initial.descriptor!,
          session: { ...initial.descriptor!.session, sessionId: 'session-2' },
        },
        items: [],
      }} />);
      act(() => vi.advanceTimersByTime(500));

      expect(container.querySelector('.chat-copy-callout')).toBeNull();
      expect(container.querySelector('.chat-view')?.classList.contains('chat-copy-active')).toBe(false);
    } finally {
      restoreRealTimers();
    }
  });

  it('copies the standalone non-retrying connection error through the shared callout', () => {
    vi.useFakeTimers();
    try {
      const standalone = render(<AgentConversationErrorView message="Agent 连接失败" resetKey="pane-1" />);
      const connectionError = standalone.container.querySelector('.chat-turn-error') as HTMLElement;
      Object.defineProperty(connectionError, 'innerText', { value: 'Agent 连接失败', configurable: true });
      fireEvent.pointerDown(connectionError, { pointerType: 'touch', clientX: 80, clientY: 100 });
      act(() => vi.advanceTimersByTime(480));
      expect(screen.getByRole('button', { name: '复制' })).toBeTruthy();
    } finally {
      restoreRealTimers();
    }
  });

  it('resolves every conversation error surface without regressing bubble or tool copy targets', () => {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="chat-bubble" data-conversation-copy-root data-conversation-copy-id="bubble"><span id="bubble">bubble</span></div>
      <div class="chat-tool" data-conversation-copy-root data-conversation-copy-id="tool"><span id="tool">tool</span></div>
      <small class="agent-conversation-item-error" data-conversation-copy-root data-conversation-copy-id="item-error" id="item-error">attachment failed</small>
      <button class="chat-history-retry" data-conversation-copy-root data-conversation-copy-id="history-error" id="history-error">history failed</button>
      <div class="agent-conversation-empty is-error" data-conversation-copy-root data-conversation-copy-id="empty-error" id="empty-error">unavailable</div>
    `;
    document.body.append(host);
    const target = (id: string): HTMLElement => host.querySelector(`#${id}`) as HTMLElement;

    expect(resolveConversationCopyBlock(target('bubble'))?.el.classList.contains('chat-bubble')).toBe(true);
    expect(resolveConversationCopyBlock(target('tool'))?.el.classList.contains('chat-tool')).toBe(true);
    expect(resolveConversationCopyBlock(target('item-error'))?.el).toBe(target('item-error'));
    expect(resolveConversationCopyBlock(target('history-error'))?.el).toBe(target('history-error'));
    expect(resolveConversationCopyBlock(target('empty-error'))?.el).toBe(target('empty-error'));
    host.remove();
  });

  it('copies signs but not line numbers across rows from the actual expanded diff DOM', () => {
    const { container } = render(<ToolSheet running={false} onClose={() => {}} copyId="diff-tool"
      tool={{
        name: 'apply_patch', input: { file_path: '/work/file.ts' }, result: 'Done!',
        isError: false, outcome: 'success',
        diff: {
          added: 1, removed: 1,
          hunks: [{ oldStart: 7, newStart: 9, lines: ['-old value', '+new value'] }],
        },
      }} />);
    const diff = container.querySelector('.dv') as HTMLElement;
    const map = conversationTextMap(diff);
    expect(map.text).toBe('-old value\n+new value\n');
    const range = domRangeForOffsets(diff, {
      start: 0,
      end: map.text.lastIndexOf('\n'),
    }, map)!;
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(selection.toString()).toBe('-old value\n+new value');
    expect(copyTextForRange(range)).toBe(selection.toString());
    expect(selection.toString()).not.toMatch(/7|9|10/);
  });

  it('treats sign-only rows as paragraph breaks in collapsed and detailed diff DOM', () => {
    const tool = {
      name: 'apply_patch', input: { file_path: '/work/file.ts' }, result: 'Done!',
      isError: false, outcome: 'success' as const,
      diff: {
        added: 2, removed: 2,
        hunks: [{ oldStart: 1, newStart: 1, lines: ['-removed', '-', '+', '+added'] }],
      },
    };
    const { container } = render(<>
      <ToolBody tool={tool} copyId="collapsed-diff" />
      <ToolSheet tool={tool} running={false} onClose={() => {}} copyId="detailed-diff" />
    </>);
    const roots = [
      container.querySelector('.chat-diff') as HTMLElement,
      container.querySelector('.dv') as HTMLElement,
    ];
    for (const root of roots) {
      const map = conversationTextMap(root);
      const removed = map.text.indexOf('-removed');
      const added = map.text.indexOf('+added');
      const removedRange = paragraphRange(root, { start: removed + 2, end: removed + 3 }, map);
      const addedRange = paragraphRange(root, { start: added + 2, end: added + 3 }, map);
      expect(map.text.slice(removedRange.start, removedRange.end)).toBe('-removed');
      expect(map.text.slice(addedRange.start, addedRange.end)).toBe('+added');
    }
  });

  it('refreshes and clips selection controls against an inner tool scroller', () => {
    vi.useFakeTimers();
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left, right: left + width, top, bottom: top + height, width, height,
      x: left, y: top, toJSON: () => ({}),
    });
    let characterTop = 280;
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect(40, characterTop, 8, 18)] as unknown as DOMRectList,
    });
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'scrolling-diff', provisional: false,
          item: {
            id: 'scrolling-diff', sessionId: 'session-1', status: 'complete',
            kind: 'tool_call', callId: 'scrolling-diff', name: 'apply_patch',
            extensions: { 'conversation.tool': {
              name: 'apply_patch', input: { file_path: '/work/file.ts' }, result: 'Done!',
              isError: false, outcome: 'success',
              diff: {
                added: 1, removed: 1,
                hunks: [{ oldStart: 1, newStart: 1, lines: ['-old', '+new'] }],
              },
            } },
          },
        }],
      })} />);
      fireEvent.click(container.querySelector('.chat-tool-head')!);
      const view = container.querySelector('.chat-view') as HTMLElement;
      const transcript = container.querySelector('.chat-scroll') as HTMLElement;
      const sheet = container.querySelector('.tool-sheet') as HTMLElement;
      const sheetBody = container.querySelector('.tool-sheet-body') as HTMLElement;
      const inner = container.querySelector('.es-diff') as HTMLElement;
      const diff = container.querySelector('.dv') as HTMLElement;
      view.getBoundingClientRect = () => rect(0, 0, 300, 400);
      transcript.getBoundingClientRect = () => rect(0, 0, 300, 80);
      sheet.getBoundingClientRect = () => rect(0, 100, 300, 300);
      sheetBody.getBoundingClientRect = () => rect(10, 110, 240, 280);
      inner.getBoundingClientRect = () => rect(20, 150, 200, 200);
      diff.getBoundingClientRect = () => rect(20, 120, 200, 260);
      const hitText = diff.querySelector('.dv-code')!.firstChild!;
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: () => ({ offsetNode: hitText, offset: 1 }),
      });

      firePointer(hitText.parentElement!, 'pointerdown', {
        pointerType: 'touch', pointerId: 12, clientX: 44, clientY: 280,
      });
      act(() => vi.advanceTimersByTime(480));
      const start = document.querySelector('.chat-copy-handle[data-end="start"]') as HTMLElement;
      expect(start.style.visibility).toBe('visible');
      expect(start.style.top).toBe('280px');

      characterTop = 120;
      fireEvent.scroll(inner);
      expect(start.style.visibility).toBe('hidden');
      expect(start.style.top).toBe('120px');
      characterTop = 180;
      fireEvent.scroll(inner);
      expect(start.style.visibility).toBe('visible');
      expect(start.style.top).toBe('180px');
    } finally {
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('auto-scrolls a vertical tool ancestor instead of a horizontal-only copy root or transcript', () => {
    vi.useFakeTimers();
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left, right: left + width, top, bottom: top + height, width, height,
      x: left, y: top, toJSON: () => ({}),
    });
    const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect(40, 300, 8, 18)] as unknown as DOMRectList,
    });
    const originalCaret = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint');
    let frame: FrameRequestCallback | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback;
      return 31;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'wide-command', provisional: false,
          item: {
            id: 'wide-command', sessionId: 'session-1', status: 'complete',
            kind: 'tool_call', callId: 'wide-command', name: 'exec_command',
            input: { cmd: 'alpha beta gamma' },
          },
        }],
      })} />);
      fireEvent.click(container.querySelector('.chat-tool-head')!);
      const view = container.querySelector('.chat-view') as HTMLElement;
      const transcript = container.querySelector('.chat-scroll') as HTMLElement;
      const sheet = container.querySelector('.tool-sheet') as HTMLElement;
      const body = container.querySelector('.tool-sheet-body') as HTMLElement;
      const command = container.querySelector('.tool-sheet-cmd') as HTMLElement;
      view.getBoundingClientRect = () => rect(0, 0, 300, 400);
      transcript.getBoundingClientRect = () => rect(0, 0, 300, 80);
      sheet.getBoundingClientRect = () => rect(0, 100, 300, 300);
      body.getBoundingClientRect = () => rect(10, 100, 280, 250);
      command.getBoundingClientRect = () => rect(20, 270, 240, 60);
      Object.defineProperties(command, {
        clientHeight: { value: 60, configurable: true },
        scrollHeight: { value: 60, configurable: true },
        clientWidth: { value: 240, configurable: true },
        scrollWidth: { value: 800, configurable: true },
      });
      Object.defineProperties(body, {
        clientHeight: { value: 250, configurable: true },
        scrollHeight: { value: 1_000, configurable: true },
      });
      Object.defineProperties(transcript, {
        clientHeight: { value: 80, configurable: true },
        scrollHeight: { value: 1_000, configurable: true },
      });
      Object.defineProperty(document, 'caretPositionFromPoint', {
        configurable: true,
        value: () => ({ offsetNode: command.firstChild!, offset: 2 }),
      });

      firePointer(command, 'pointerdown', {
        pointerType: 'touch', pointerId: 30, clientX: 44, clientY: 300,
      });
      act(() => vi.advanceTimersByTime(480));
      const end = document.querySelector('.chat-copy-handle[data-end="end"]')!;
      firePointer(end, 'pointerdown', {
        pointerType: 'touch', pointerId: 31, clientX: 44, clientY: 300,
      });
      firePointer(view, 'pointermove', {
        pointerType: 'touch', pointerId: 31, clientX: 44, clientY: 345,
      });
      expect(frame).not.toBeNull();
      act(() => { if (frame) (frame as FrameRequestCallback)(16); });
      expect(body.scrollTop).toBeGreaterThan(0);
      expect(command.scrollTop).toBe(0);
      expect(transcript.scrollTop).toBe(0);
      firePointer(view, 'pointerup', {
        pointerType: 'touch', pointerId: 31, clientX: 44, clientY: 345,
      });
    } finally {
      if (originalRects) Object.defineProperty(Range.prototype, 'getClientRects', originalRects);
      else Reflect.deleteProperty(Range.prototype, 'getClientRects');
      if (originalCaret) Object.defineProperty(document, 'caretPositionFromPoint', originalCaret);
      else Reflect.deleteProperty(document, 'caretPositionFromPoint');
      restoreRealTimers();
    }
  });

  it('keeps a status check separate from sending an uncertain message', async () => {
    const retryOutgoing = vi.fn(async (id: string) => id === 'unknown-send');
    const outgoing = (key: string, status: 'failed' | 'unknown') => ({
      key, provisional: true, live: true,
      item: {
        kind: 'message' as const, role: 'user' as const,
        content: [{ type: 'text' as const, text: `保留的消息 ${status}` }],
      },
      outgoing: { clientRequestId: key, text: `保留的消息 ${status}`, status },
    });
    const { container } = render(<AgentConversationView conversation={controller({
      items: [outgoing('failed-send', 'failed'), outgoing('unknown-send', 'unknown')],
      retryOutgoing,
    })} />);

    expect(container.querySelectorAll('.chat-turn-error')).toHaveLength(0);
    expect(container.querySelectorAll('.chat-optimistic-state')).toHaveLength(2);
    expect(container.querySelector('.chat-typing')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    fireEvent.click(screen.getByRole('button', { name: '查询状态' }));
    await waitFor(() => expect(retryOutgoing).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(retryOutgoing).toHaveBeenNthCalledWith(1, 'failed-send');
    expect(retryOutgoing).toHaveBeenNthCalledWith(2, 'unknown-send');
  });

  it('does not offer another send when the status query resolves the uncertainty', async () => {
    const retryOutgoing = vi.fn(async () => false);
    render(<AgentConversationView conversation={controller({
      items: [{
        key: 'unknown-send', provisional: true, live: true,
        item: {
          kind: 'message', role: 'user',
          content: [{ type: 'text', text: 'already resolved' }],
        },
        outgoing: {
          clientRequestId: 'unknown-send', text: 'already resolved', status: 'unknown',
        },
      }],
      retryOutgoing,
    })} />);

    fireEvent.click(screen.getByRole('button', { name: '查询状态' }));
    await waitFor(() => expect(retryOutgoing).toHaveBeenCalledWith('unknown-send'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('renders normalized Plan history after its answer and opens the shared detail sheet', () => {
    const { container } = render(<AgentConversationView conversation={controller({
      items: [
        {
          key: 'plan', provisional: false,
          item: {
            id: 'plan', sessionId: 'session-1', status: 'complete', kind: 'notice',
            level: 'info', code: 'plan_updated', message: '完成实现', correlationId: 'turn-plan',
            extensions: { 'conversation.plan': [
              { step: '确认协议', status: 'completed' },
              { step: '实现界面', status: 'completed' },
            ] },
          },
        },
        {
          key: 'answer', provisional: false,
          item: {
            id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message',
            role: 'assistant', correlationId: 'turn-plan',
            content: [{ type: 'text', text: '已经完成。' }],
          },
        },
      ],
    })} />);
    const summary = screen.getByRole('button', { name: /本轮任务.*2\/2/ });
    const answer = screen.getByText('已经完成。');
    expect(answer.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(summary);
    const sheet = screen.getByRole('dialog', { name: '本轮任务' });
    expect(sheet.textContent).toContain('确认协议');
    expect(sheet.textContent).toContain('实现界面');
  });

  it('renders normalized Goal history and opens its existing detail sheet', async () => {
    const goal = {
      objective: '完成统一对话页面', status: 'complete' as const,
      createdAt: 10, updatedAt: 20, tokensUsed: 500, timeUsedSeconds: 12,
    };
    const goalConversation = controller({
      descriptor: {
        session: { agentId: 'third-party-agent', sessionId: 'session-1' },
        run: { agentId: 'third-party-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-1' },
        viewId: 'view-1', historyVersion: 'history-1',
        capabilities: { history: true, live: 'delta', send: ['prompt'], interrupt: true },
      },
      items: [{
        key: 'goal', provisional: false,
        item: {
          id: 'goal', sessionId: 'session-1', status: 'complete', kind: 'notice',
          level: 'info', code: 'goal_updated', message: goal.objective,
          extensions: { 'conversation.goal': goal, 'conversation.goalEvent': 'complete' },
        },
      }],
    });
    expect(projectConversationMessages(goalConversation.items)).toHaveLength(1);
    render(<AgentConversationView conversation={goalConversation} />);

    fireEvent.click(screen.getByRole('button', { name: /目标已完成.*完成统一对话页面/ }));
    const sheet = await screen.findByRole('dialog', { name: '任务目标' });
    expect(sheet.textContent).toContain('完成统一对话页面');
    expect(sheet.textContent).toContain('Token 500');
  });

  it('shows a compact friendly terminal state without raw connection details', () => {
    const { container, rerender } = render(<AgentConversationView conversation={controller({
      status: 'error', error: '/api/agents/conversation/page -> 404', descriptor: null,
    })} />);

    expect(container.querySelectorAll('.agent-conversation-state')).toHaveLength(1);
    expect(container.querySelector('.agent-conversation-empty')).toBeNull();
    expect(container.querySelector('.chat-scroll')).toBeNull();
    expect(container.querySelectorAll('.agent-conversation-reconnecting')).toHaveLength(1);
    expect(container.querySelector('.lens-boot')).toBeNull();
    expect(container.textContent).toContain('无法连接对话');
    expect(container.textContent).not.toContain('/api/agents');

    rerender(<AgentConversationView conversation={controller({
      status: 'reconnecting', error: null, descriptor: null,
    })} />);
    expect(container.querySelectorAll('.agent-conversation-state')).toHaveLength(1);
    expect(container.querySelector('.agent-conversation-empty')).toBeNull();
    expect(container.querySelectorAll('.agent-conversation-reconnecting')).toHaveLength(1);
  });

  it('keeps LensBoot and Composer during a first timeout without exposing the timeout text', () => {
    const timedOut = controller({
      status: 'loading', canonicalReady: false, error: null, descriptor: null,
    });
    const { container } = render(<>
      <AgentConversationView conversation={timedOut} />
      <AgentConversationComposer agentId="pi" sessionId="first-timeout" busy={false}
        conversation={timedOut} />
    </>);

    expect(container.querySelector('.lens-boot')).toBeTruthy();
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect((container.querySelector('button.cc-send') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('.agent-conversation-empty.is-error')).toBeNull();
    expect(container.textContent).not.toContain('timeout');
  });

  it('keeps existing history with only the compact reconnect pill after a timeout', () => {
    const { container } = render(<AgentConversationView conversation={controller({
      status: 'reconnecting', canonicalReady: true, error: 'stream timeout',
      items: [{
        key: 'durable-1', provisional: false,
        item: {
          id: 'durable-1', sessionId: 'session-1', status: 'complete', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: '保留已有历史' }],
        },
      }],
    })} />);

    expect(screen.getByText('保留已有历史')).toBeTruthy();
    expect(container.querySelectorAll('.agent-conversation-reconnecting')).toHaveLength(1);
    expect(container.querySelector('.agent-conversation-empty.is-error')).toBeNull();
    expect(container.textContent).not.toContain('stream timeout');
  });

  it('keeps one canonical loading surface regardless of activity or stale session content', () => {
    const staleItems = [{
      key: 'old-user', provisional: false,
      item: {
        id: 'old-user', sessionId: 'session-old', status: 'complete' as const,
        kind: 'message' as const, role: 'user' as const,
        content: [{ type: 'text' as const, text: '旧会话消息' }],
      },
    }, {
      key: 'old-outgoing', provisional: true,
      item: {
        kind: 'message' as const, role: 'user' as const,
        content: [{ type: 'text' as const, text: '旧发送消息' }],
      },
      outgoing: {
        clientRequestId: 'old-outgoing', text: '旧发送消息', status: 'accepted' as const,
      },
    }];
    const loading = controller({
      status: 'loading', canonicalReady: false,
      descriptor: {
        ...controller().descriptor!,
        session: { agentId: 'claude', sessionId: 'session-new' },
      },
      items: staleItems,
    });
    const view = render(<AgentConversationView conversation={loading} working activity="working" />);

    expect(view.container.querySelector('.agent-conversation-state')).toBeTruthy();
    expect(view.container.querySelector('.chat-scroll')).toBeNull();
    expect(view.container.textContent).not.toContain('旧会话消息');
    expect(view.container.textContent).not.toContain('旧发送消息');
    expect(view.container.querySelector('.chat-typing')).toBeNull();

    view.rerender(<AgentConversationView conversation={{
      ...loading, status: 'reconnecting',
      descriptor: {
        ...loading.descriptor!, session: { agentId: 'pi', sessionId: 'session-other' },
      },
    }} activity="compacting" />);
    expect(view.container.querySelector('.agent-conversation-state')).toBeTruthy();
    expect(view.container.querySelector('.chat-scroll')).toBeNull();
    expect(view.container.querySelector('.chat-compacting')).toBeNull();
    expect(view.container.querySelector('.agent-conversation-reconnecting')).toBeNull();
  });

  it('hides a compaction summary behind the shared half-sheet disclosure', () => {
    const summary = '## Pi 保留摘要\n\n继续检查实现。';
    const conversation = controller({
      items: [{
        key: 'compact', provisional: false,
        item: {
          id: 'item-compact', sessionId: 'session-1', status: 'complete',
          kind: 'compaction', summary,
        },
      }],
    });
    const { container } = render(<AgentConversationView conversation={conversation} />);

    expect(container.textContent).not.toContain('继续检查实现');
    fireEvent.click(screen.getByRole('button', { name: /上下文已压缩.*查看详情/ }));
    expect(screen.getByRole('dialog', { name: '上下文压缩' })).toBeTruthy();
    expect(document.querySelector('.compaction-detail-body pre')?.textContent).toBe(summary);
  });

  it('projects normalized durable and provisional item kinds without provider-specific data', () => {
    const conversation = controller({
      items: [
        {
          key: 'message', provisional: false,
          item: {
            id: 'item-1', sessionId: 'session-1', status: 'complete', kind: 'message', role: 'assistant',
            content: [{ type: 'text', text: 'Hello from Pi' }],
          },
        },
        {
          key: 'tool', provisional: false,
          item: {
            id: 'item-2', sessionId: 'session-1', status: 'complete', kind: 'tool_call',
            callId: 'call-1', name: 'bash', input: { command: 'pwd' },
          },
        },
        {
          key: 'live', provisional: true,
          item: { kind: 'reasoning_summary', text: 'Checking the workspace' },
        },
      ],
    });

    const { container } = render(<AgentConversationView conversation={conversation} />);
    expect(screen.getByText('Hello from Pi')).toBeTruthy();
    expect(screen.getByText('调用工具 bash')).toBeTruthy();
    expect(screen.queryByText(/Checking the workspace/)).toBeNull();
    expect(container.querySelector('.chat-typing')).toBeTruthy();
  });

  it('renders assistant GFM tables while keeping user input literal', () => {
    const markdown = [
      '| Name | State |',
      '| --- | --- |',
      '| Pi | Ready |',
    ].join('\n');
    const conversation = controller({
      items: [
        {
          key: 'assistant-table', provisional: false,
          item: {
            id: 'assistant-table', sessionId: 'session-1', status: 'complete',
            kind: 'message', role: 'assistant', content: [{ type: 'text', text: markdown }],
          },
        },
        {
          key: 'user-table', provisional: false,
          item: {
            id: 'user-table', sessionId: 'session-1', status: 'complete',
            kind: 'message', role: 'user', content: [{ type: 'text', text: markdown }],
          },
        },
      ],
    });

    const { container } = render(<AgentConversationView conversation={conversation} />);
    const assistant = container.querySelector('.chat-them')!;
    expect(assistant.querySelectorAll('table')).toHaveLength(1);
    expect(Array.from(assistant.querySelectorAll('th')).map((cell) => cell.textContent))
      .toEqual(['Name', 'State']);
    expect(Array.from(assistant.querySelectorAll('td')).map((cell) => cell.textContent))
      .toEqual(['Pi', 'Ready']);
    expect(container.querySelector('.chat-me table')).toBeNull();
    expect(container.querySelector('.chat-me')?.textContent).toContain('| Name | State |');
  });

  it('copies code blocks from assistant response messages', async () => {
    const originalClipboard = navigator.clipboard;
    const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText }, configurable: true,
    });
    try {
      const { container } = render(<AgentConversationView conversation={controller({
        items: [{
          key: 'assistant-code', provisional: false,
          item: {
            id: 'assistant-code', sessionId: 'session-1', status: 'complete',
            kind: 'message', role: 'assistant', content: [{ type: 'text', text:
              'Example:\n\n```js\nconst answer = 42;\n```' }],
          },
        }],
      })} />);

      const button = container.querySelector('.chat-them .doc-code-copy') as HTMLButtonElement;
      expect(button).toBeTruthy();
      expect(button.classList.contains('chat-copy-ignore')).toBe(true);
      expect(button.parentElement?.classList.contains('doc-code-block')).toBe(true);
      expect(button.previousElementSibling?.classList.contains('doc-code-scroll')).toBe(true);
      fireEvent.click(button);
      await act(async () => { await Promise.resolve(); });

      expect(writeText).toHaveBeenCalledWith('const answer = 42;\n');
      expect(button.classList.contains('is-copied')).toBe(true);
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard, configurable: true,
      });
      if (originalSecureContext) Object.defineProperty(window, 'isSecureContext', originalSecureContext);
      else Reflect.deleteProperty(window, 'isSecureContext');
    }
  });

  it('routes sanitized Markdown links through the shared delegated handler', () => {
    const conversation = controller({
      items: [{
        key: 'assistant-links', provisional: false,
        item: {
          id: 'assistant-links', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'assistant', content: [{ type: 'text', text:
            '[Docs](https://example.com/guide) ![Plot](https://example.com/plot.png)' }],
        },
      }],
    });

    const onDocLinkTap = vi.fn();
    const { container } = render(<AgentConversationView conversation={conversation}
      onDocLinkTap={onDocLinkTap} />);
    const assistant = container.querySelector('.chat-them')!;
    const link = assistant.querySelector('a')!;
    expect(link.textContent).toBe('Docs');
    // Bubbles strip inline images (terminal agents don't emit them) — alt text survives instead.
    expect(assistant.querySelector('img')).toBeNull();
    expect(assistant.textContent).toContain('Plot');
    fireEvent.click(link, { clientX: 12, clientY: 18 });
    expect(onDocLinkTap).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'url', raw: 'https://example.com/guide',
    }), 12, 18);
  });

  it('opens a cited text file through the existing link handler without changing its path', () => {
    const conversation = controller({
      items: [{
        key: 'assistant-citation', provisional: false,
        item: {
          id: 'assistant-citation', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'assistant', content: [{ type: 'text', text:
            '见 **:codex-file-citation{purpose="source" path="/work/！开发 计划#50% & 更新.md"}**。' }],
        },
      }],
    });
    const onDocLinkTap = vi.fn();
    const { getByRole, queryByText } = render(<AgentConversationView conversation={conversation}
      onDocLinkTap={onDocLinkTap} />);
    expect(queryByText(/codex-file-citation/)).toBeNull();
    expect(onDocLinkTap).not.toHaveBeenCalled();
    fireEvent.click(getByRole('link', { name: '！开发 计划#50% & 更新.md' }), { clientX: 12, clientY: 18 });
    expect(onDocLinkTap).toHaveBeenCalledWith({ kind: 'doc', path: '/work/！开发 计划#50% & 更新.md' }, 12, 18);
  });

  it('sanitizes executable Markdown HTML and unsafe destinations', () => {
    const conversation = controller({
      items: [{
        key: 'assistant-xss', provisional: false,
        item: {
          id: 'assistant-xss', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'assistant', content: [{ type: 'text', text: [
            '<script>globalThis.__xss = true</script>',
            '<img src="https://example.com/x.png" onerror="globalThis.__xss = true" alt="Safe alt">',
            '[Unsafe](javascript:globalThis.__xss=true)',
          ].join('\n') }],
        },
      }],
    });

    const { container } = render(<AgentConversationView conversation={conversation} />);
    const assistant = container.querySelector('.chat-them')!;
    expect(assistant.querySelector('script, a')).toBeNull();
    // Images are stripped in bubbles entirely (alt text survives) — no src to load at all.
    expect(assistant.querySelector('img')).toBeNull();
    expect(assistant.textContent).toContain('Safe alt');
    expect(assistant.innerHTML).not.toContain('onerror');
    expect(assistant.innerHTML).not.toContain('href=');
    expect(assistant.textContent).toContain('Unsafe');
  });

  it('downloads an opaque resource through the authenticated Conversation facade', async () => {
    const conversation = controller({
      items: [{
        key: 'resource', provisional: false,
        item: {
          id: 'item-resource', sessionId: 'session-1', status: 'complete',
          kind: 'message', role: 'assistant', content: [{
            type: 'resource', resourceId: 'opaque-resource-id-0001', name: 'result.txt',
          }],
        },
      }],
    });
    render(<AgentConversationView conversation={conversation} />);
    fireEvent.click(screen.getByRole('button', { name: 'result.txt' }));
    await waitFor(() => expect(conversation.downloadResource).toHaveBeenCalledWith({
      type: 'resource', resourceId: 'opaque-resource-id-0001', name: 'result.txt',
    }));
  });

  it('keeps projected-empty orphan results pageable instead of stranding a blank view', async () => {
    const loadOlder = vi.fn(async () => {});
    const conversation = controller({
      hasMore: true,
      loadOlder,
      items: [{
        key: 'result-first', provisional: false,
        item: {
          id: 'result-first', sessionId: 'session-1', status: 'complete',
          kind: 'tool_result', callId: 'call-on-older-page',
          content: [{ type: 'text', text: 'latent result' }],
        },
      }],
    });
    const { container } = render(<AgentConversationView conversation={conversation} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;

    expect(scroll).toBeTruthy();
    expect(container.textContent).not.toContain('latent result');
    await act(async () => {
      fireEvent.wheel(scroll, { deltaY: -20 });
      await Promise.resolve();
    });
    expect(loadOlder).toHaveBeenCalledOnce();
  });

  it('continues across an older page made only of hidden tool results', async () => {
    const loadOlder = vi.fn(async () => {});
    const visible = {
      key: 'visible-tool', provisional: false,
      item: {
        id: 'visible-tool', sessionId: 'session-1', status: 'complete' as const,
        kind: 'tool_call' as const, callId: 'visible-call', name: 'exec_command', input: { cmd: 'pwd' },
      },
    };
    const initial = controller({ hasMore: true, loadOlder, items: [visible] });
    const { container, rerender } = render(<AgentConversationView conversation={initial} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;

    await act(async () => {
      fireEvent.wheel(scroll, { deltaY: -20 });
      await Promise.resolve();
    });
    expect(loadOlder).toHaveBeenCalledOnce();

    const hiddenResult = {
      key: 'hidden-result', provisional: false,
      item: {
        id: 'hidden-result', sessionId: 'session-1', status: 'complete' as const,
        kind: 'tool_result' as const, callId: 'older-call',
        content: [{ type: 'text' as const, text: 'older output' }],
      },
    };
    rerender(<AgentConversationView conversation={controller({
      hasMore: true, loadOlder, items: [hiddenResult, visible],
    })} />);

    await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(2));
  });

  it('looks up the exact answer key only after confirmation when its turn began on an earlier page', async () => {
    const resolveAnswerPrompt = vi.fn(async () => 'go on');
    render(<AgentConversationView conversation={controller({ hasMore: true, resolveAnswerPrompt, items: [
      { key: 'durable:answer', provisional: false, item: {
        id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message', groupingId: 'turn',
        role: 'assistant', content: [{ type: 'text', text: '回答' }],
      } },
    ] })} />, { wrapper: OverlayProvider });
    expect(resolveAnswerPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '分享会话' }));
    expect(await screen.findByRole('switch', { name: '包含我的提问' })).toBeTruthy();
    expect(resolveAnswerPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '生成长截图' }));
    expect(resolveAnswerPrompt).toHaveBeenCalledWith('durable:answer', expect.any(AbortSignal));
  });

  it.each(['turn', 'other'])('always offers the include option before resolving the question (%s)', (groupingId) => {
    render(<AgentConversationView conversation={controller({ items: [
      { key: 'ask', provisional: false, item: {
        id: 'ask', sessionId: 'session-1', status: 'complete', kind: 'message', groupingId: 'turn',
        role: 'user', content: [{ type: 'text', text: '问题' }],
      } },
      { key: 'answer', provisional: false, item: {
        id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message', groupingId,
        role: 'assistant', content: [{ type: 'text', text: '回答' }],
      } },
    ] })} />, { wrapper: OverlayProvider });
    fireEvent.click(screen.getByRole('button', { name: '分享会话' }));
    expect(screen.getByRole<HTMLInputElement>('switch', { name: '包含我的提问' }).checked).toBe(true);
  });

  it('copies the original final Markdown and shows only reported answer facts in a dismissible popover', async () => {
    const markdown = '**结果** [文档](https://example.com)\n\n```js\n1 + 2\n```\n';
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { container } = render(<AgentConversationView conversation={controller({
      items: [{ key: 'answer', provisional: false, item: {
        id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message',
        role: 'assistant', content: [{ type: 'text', text: markdown }], sourceCreatedAt: Date.now(),
        extensions: { 'conversation.answerInfo': { phase: 'final_answer', turnStartedAtMs: new Date(2026, 11, 17, 20, 30, 12).getTime(), durationMs: 12345, status: 'completed' } },
      } }],
    })} />, { wrapper: OverlayProvider });
    const button = screen.getByRole('button', { name: '复制回答 Markdown' });
    fireEvent.click(button);
    expect(await screen.findByText('复制失败，请再试一次。')).toBeTruthy();
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: '已复制' })).toBe(button);
    expect(copy).toHaveBeenCalledWith(markdown);
    const info = screen.getByRole('button', { name: '回答信息' });
    const scroll = container.querySelector('.chat-scroll') as HTMLElement;
    scroll.scrollTop = 42;
    fireEvent.click(info);
    const panel = screen.getByRole('group', { name: '回答信息' });
    expect(panel.textContent).toMatch(/本轮开始时间.*20:30:12/);
    expect(panel.textContent).toContain('本轮耗时12秒');
    expect(panel.textContent).toContain('状态已完成');
    expect(panel.textContent).not.toContain('完成时间');
    expect(scroll.scrollTop).toBe(42);
    fireEvent.click(document.querySelector('.cc-context-backdrop')!);
    expect(panel.isConnected).toBe(false);
    await waitFor(() => expect(history.state).toEqual(initialHistoryState));
    fireEvent.click(info);
    history.back();
    await waitFor(() => expect(info.getAttribute('aria-expanded')).toBe('false'));
  });

  it.each([
    [0, '0秒'], [59_500, '1分钟'], [65_000, '1分钟5秒'],
    [3_599_999, '1小时'], [3_723_400, '1小时2分钟3秒'],
  ] as const)('formats turn duration %i ms in whole units', (durationMs, expected) => {
    render(<AgentConversationView conversation={controller({
      items: [{ key: 'answer', provisional: false, item: {
        id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message',
        role: 'assistant', content: [{ type: 'text', text: 'Done' }],
        extensions: { 'conversation.answerInfo': { durationMs } },
      } }],
    })} />);
    fireEvent.click(screen.getByRole('button', { name: '回答信息' }));
    expect(screen.getByRole('group', { name: '回答信息' }).textContent).toBe('本轮耗时' + expected);
  });

  it('jumps to the start during output and only follows new text again after returning to the bottom', () => {
    const reply = (text: string) => controller({ items: [{
      key: 'stream', provisional: true, live: true,
      item: { kind: 'message', role: 'assistant', content: [{ type: 'text', text }] },
    }] });
    const { container, rerender } = render(<AgentConversationView conversation={reply('first')} />);
    const viewport = container.querySelector<HTMLElement>('.chat-scroll')!;
    const row = viewport.querySelector<HTMLElement>('[data-completed-entry-key="stream"]')!;
    let height = 900;
    Object.defineProperties(viewport, { clientHeight: { value: 300 }, scrollHeight: { get: () => height + 112 } });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 300, 300);
    row.getBoundingClientRect = () => new DOMRect(0, 100 - viewport.scrollTop, 300, height);
    row.querySelector('.chat-them')!.getBoundingClientRect = row.getBoundingClientRect;
    viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
    fireEvent.scroll(viewport);
    expect(row.querySelector('.chat-answer-actions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '跳转到开头' }));
    expect(viewport.scrollTop).toBe(92);
    height += 200;
    rerender(<AgentConversationView conversation={reply('first second')} />);
    expect(viewport.scrollTop).toBe(92);
    expect(container.querySelector('.chat-answer-start')).toBeNull();
    fireEvent.click(container.querySelector('.new-output')!);
    height += 200;
    rerender(<AgentConversationView conversation={reply('first second third')} />);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight);
  });

  it('floats a jump control only while reading inside a completed long answer and keeps the reading anchor', () => {
    const observed = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) { observed.set(element, this.callback); }
      unobserve(element: Element) { observed.delete(element); }
      disconnect() { observed.clear(); }
    });
    try {
      const setReadingAnchor = vi.fn();
      const conversation = controller({ setReadingAnchor, items: ['question', 'answer'].map(key => ({
        key, provisional: false, item: {
          id: key, sessionId: 'session-1', status: 'complete', kind: 'message',
          role: key === 'question' ? 'user' : 'assistant', content: [{ type: 'text', text: key }],
          sourceCreatedAt: Date.now(), extensions: { 'conversation.answerInfo': { status: 'completed' } },
        },
      })) });
      const { container, rerender } = render(<AgentConversationView conversation={conversation} />);
      const viewport = container.querySelector<HTMLElement>('.chat-scroll')!;
      const row = container.querySelector<HTMLElement>('[data-completed-entry-key="answer"]')!;
      let height = 300;
      let shift = 0;
      let viewportHeight = 300;
      Object.defineProperties(viewport, { clientHeight: { get: () => viewportHeight }, scrollHeight: { get: () => 1230 + shift } });
      viewport.getBoundingClientRect = () => new DOMRect(0, 50, 100, viewportHeight);
      row.getBoundingClientRect = () => new DOMRect(0, 350 + shift - viewport.scrollTop, 100, height + 18);
      row.querySelector('.chat-them')!.getBoundingClientRect = () =>
        new DOMRect(0, 350 + shift - viewport.scrollTop, 100, height);
      const resize = observed.get(viewport)!;
      const jump = () => container.querySelector('.chat-answer-start');
      const move = (top: number) => {
        viewport.scrollTop = top;
        fireEvent.scroll(viewport);
      };
      move(400);
      expect(observed.get(row)).toBe(resize);
      expect(jump()).toBeNull();
      height = 900;
      move(300);
      expect(jump()).toBeNull();
      move(301);
      expect(jump()?.parentElement).toBe(viewport.parentElement);
      viewportHeight = 900;
      act(() => resize([], {} as ResizeObserver));
      expect(jump()).toBeNull();
      viewportHeight = 300;
      act(() => resize([], {} as ResizeObserver));
      expect(jump()).toBeTruthy();
      const actions = row.querySelector('.chat-answer-actions')!;
      expect(actions.firstElementChild?.classList.contains('chat-ts')).toBe(true);
      expect(Array.from(actions.querySelectorAll('button'), button => button.getAttribute('aria-label')))
        .toEqual(['复制回答 Markdown', '分享会话', '回答信息']);
      move(900); // The answer ends exactly at the bottom, with the footer still below.
      expect(jump()).toBeTruthy();
      move(918); // The action bar is visible.
      expect(jump()).toBeTruthy();
      move(930); // At the scroll limit, including bottom padding.
      expect(jump()).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '跳转到开头' }));
      expect(jump()).toBeNull();
      expect(viewport.scrollTop).toBe(292);
      expect(setReadingAnchor).toHaveBeenLastCalledWith('answer');
      shift = 70;
      rerender(<AgentConversationView conversation={{ ...conversation, items: [...conversation.items] }} />);
      expect(viewport.scrollTop).toBe(362);
      expect(observed.get(row)).toBe(resize);
      fireEvent.click(container.querySelector('.new-output')!);
      expect(setReadingAnchor).toHaveBeenLastCalledWith(null);
      expect(viewport.scrollTop).toBe(1300);
      const following = document.createElement('div');
      following.getBoundingClientRect = () => new DOMRect(0, row.getBoundingClientRect().bottom + 12, 100, 400);
      row.after(following);
      move(900);
      expect(jump()).toBeTruthy();
      move(1231); // Only 39px remain above the next message.
      expect(jump()).toBeNull();
      move(900);
      viewport.scrollTop = 1270; // The scroll event can arrive after the tap.
      fireEvent.click(jump()!);
      expect(viewport.scrollTop).toBe(1270);
      expect(jump()).toBeNull();
      move(900);
      expect(jump()).toBeTruthy();
      const next = controller({ descriptor: {
        ...conversation.descriptor!, session: { agentId: 'pi', sessionId: 'session-2' },
      } });
      rerender(<AgentConversationView conversation={next} />);
      expect(jump()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the timestamp without answer actions on an interrupted legacy turn', () => {
    const { container } = render(<AgentConversationView conversation={controller({
      items: [
        { key: 'ask', provisional: false, item: {
          id: 'ask', sessionId: 'session-1', status: 'complete', kind: 'message',
          role: 'user', content: [{ type: 'text', text: '检查一下' }],
        } },
        { key: 'progress', provisional: false, item: {
          id: 'progress', sessionId: 'session-1', status: 'complete', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: '正在检查' }], sourceCreatedAt: Date.now(),
        } },
        { key: 'stop', provisional: false, item: {
          id: 'stop', sessionId: 'session-1', status: 'complete', kind: 'interrupt', actor: 'user',
        } },
      ],
    })} />);
    expect(container.querySelector('[data-completed-entry-key="progress"] .chat-ts')).toBeTruthy();
    expect(container.querySelector('.chat-answer-actions')).toBeNull();
  });

  it('only offers copy on the last completed reply without a phase, never on partial or failed answers', () => {
    const reply = (id: string, facts: Record<string, string> = {}) => ({
      key: id, provisional: false,
      item: {
        id, sessionId: 'session-1', status: 'complete' as const, kind: 'message' as const,
        role: 'assistant' as const, content: [{ type: 'text' as const, text: id }],
        extensions: { 'conversation.answerInfo': facts },
      },
    });
    const user = (id: string) => {
      const { item, ...rest } = reply(id);
      return { ...rest, item: { ...item, role: 'user' as const } };
    };
    const { container } = render(<AgentConversationView conversation={controller({
      items: [
        reply('note'), reply('done'), user('a'), reply('comment', { phase: 'commentary' }),
        user('b'), reply('partial', { phase: 'partial_answer' }),
        user('c'), reply('error', { status: 'failed' }), user('d'),
        { ...reply('live', { phase: 'final_answer' }), provisional: true },
      ],
    })} />);
    const copy = screen.getByRole('button', { name: '复制回答 Markdown' });
    expect(container.querySelectorAll('.chat-answer-actions')).toHaveLength(1);
    expect(copy.closest('[data-completed-entry-key]')?.getAttribute('data-completed-entry-key')).toBe('done');
    expect(screen.queryByRole('button', { name: '回答信息' })).toBeNull();
  });

  it('uses the shared working state when no provider provisional item exists', () => {
    const createdAt = new Date(2026, 7, 29, 9, 7).getTime();
    const message = (key: string, role: 'user' | 'assistant', text: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const, sourceCreatedAt: createdAt,
        kind: 'message' as const, role, content: [{ type: 'text' as const, text }],
      },
    });
    const { container } = render(<AgentConversationView working conversation={controller({
      items: [message('user-working', 'user', '继续'), message('assistant-working', 'assistant', '阶段结果')],
    })} />);

    expect(container.querySelector('.chat-typing')).toBeTruthy();
    expect(container.querySelector('[data-completed-entry-key="user-working"] .chat-ts')).toBeTruthy();
    expect(container.querySelector('[data-completed-entry-key="assistant-working"] .chat-ts')).toBeNull();
  });

  it('renders live compaction as one public status row without inline compact content', () => {
    const { container } = render(<AgentConversationView activity="compacting"
      conversation={controller()} />);
    expect(container.querySelector('.chat-compacting')?.textContent).toContain('正在压缩上下文');
    expect(container.querySelector('.chat-compacting .chat-typing-dots')).toBeTruthy();
    expect(container.querySelector('.chat-typing')).toBeNull();
  });

  it('keeps an open tool sheet live and lets one Back action close only that sheet', async () => {
    const call = (provisional: boolean) => ({
      key: 'live-tool', provisional,
      item: provisional ? {
        kind: 'tool_call' as const, callId: 'live-call', name: 'exec_command',
        input: { cmd: 'printf ready' },
      } : {
        id: 'live-tool', sessionId: 'session-1', status: 'complete' as const,
        kind: 'tool_call' as const, callId: 'live-call', name: 'exec_command',
        input: { cmd: 'printf ready' },
      },
    });
    const initial = controller({ items: [call(true)] });
    const { container, rerender } = render(<AgentConversationView conversation={initial} />);
    expect(container.querySelector('.chat-tool-head')?.hasAttribute('data-conversation-copy-root')).toBe(true);
    fireEvent.click(container.querySelector('.chat-tool-head')!);
    expect(screen.getByRole('dialog').textContent).toContain('执行中');
    expect(container.querySelector<HTMLElement>('.tool-sheet-cmd')?.dataset.conversationCopyId)
      .toContain(':input');

    rerender(<AgentConversationView conversation={controller({
      items: [call(false), {
        key: 'live-result', provisional: false,
        item: {
          id: 'live-result', sessionId: 'session-1', status: 'complete',
          kind: 'tool_result', callId: 'live-call',
          content: [{ type: 'text', text: 'ready from settled result' }],
        },
      }],
    })} />);
    expect(screen.getByRole('dialog').textContent).toContain('ready from settled result');
    expect(container.querySelector<HTMLElement>('.chat-tool-body')?.dataset.conversationCopyId)
      .toContain(':output');

    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(container.querySelector('.chat-scroll')).toBeTruthy();
  });

  it.each(['list', 'table', 'paragraph', 'quoted list', 'nested list'] as const)(
    'keeps the visible %s inside a streaming reply steady across repeated reflow', kind => {
      const part = kind === 'table' ? 'tbody tr' : kind === 'paragraph' ? 'p'
        : kind === 'nested list' ? 'li li' : 'li';
      const prefix = kind === 'table' ? '| name | value |\n|---|---|\n' : kind === 'nested list' ? '- Heading\n' : '';
      const rows = Array.from({length: 20}, (_, i) => {
        if (kind === 'table') return '| item | ' + i + ' |\n';
        if (kind === 'paragraph') return 'item ' + i + '\n\n';
        const indent = kind === 'quoted list' ? '> ' : kind === 'nested list' ? '  ' : '';
        return indent + '- item ' + i + '\n';
      });
      const reply = (suffix: string) => controller({items: [{
        key: 'stream', provisional: true, live: true,
        item: {kind: 'message', role: 'assistant', content: [{type: 'text', text: prefix + rows.join('') + suffix}]},
      }]});
      const {container, rerender} = render(<AgentConversationView conversation={reply('')} />);
      const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
      Object.defineProperties(scroll, {clientHeight: {value: 300}, scrollHeight: {value: 1200}});
      // jsdom has no layout. Only content above item 8 changes height, not the message origin.
      let shift = 0;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
        if (this === scroll) return new DOMRect(0, 0, 300, 300);
        if (this.matches('thead, thead tr, .chat-copy-ignore')) return new DOMRect(0, -scroll.scrollTop, 300, 30);
        if (this.matches(part)) {
          const index = Array.from(this.parentElement!.children).indexOf(this);
          return new DOMRect(0, index * 50 + (index >= 8 ? shift : 0) - scroll.scrollTop, 300, 50);
        }
        return new DOMRect(0, -scroll.scrollTop, 300, 1200);
      });
      const visibleTop = () => scroll.querySelectorAll(part)[8]!.getBoundingClientRect().top;
      scroll.scrollTop = 900;
      fireEvent.scroll(scroll);
      scroll.scrollTop = 410;
      fireEvent.scroll(scroll);
      expect(visibleTop()).toBe(-10);
      const marker = kind === 'nested list' ? '\n  ' : '\n';
      shift = 64;
      rerender(<AgentConversationView conversation={reply(marker + '-')} />);
      expect(visibleTop()).toBe(-10);
      shift = 0;
      rerender(<AgentConversationView conversation={reply(marker + '--')} />);
      expect(visibleTop()).toBe(-10);
      // In the gap above item 8, keep that first visible item, not the entire list.
      if (kind === 'list') {
        shift = 64;
        scroll.scrollTop = 459;
        fireEvent.scroll(scroll);
        expect(visibleTop()).toBe(5);
        shift = 0;
        rerender(<AgentConversationView conversation={reply(marker + '----')} />);
        expect(visibleTop()).toBe(5);
        scroll.scrollTop = 410;
        fireEvent.scroll(scroll);
      }
      // The browser already applied part of the next displacement.
      shift = 90;
      scroll.scrollTop += 30;
      rerender(<AgentConversationView conversation={reply(marker + '---')} />);
      expect(visibleTop()).toBe(-10);
    },
  );

  it('does not jump to an adjacent paragraph when Markdown turns the current paragraph into a heading', () => {
    const reply = (tail: string) => controller({items: [{
      key: 'stream', provisional: true, live: true,
      item: {kind: 'message', role: 'assistant', content: [{type: 'text', text: 'Previous\n\nReading' + tail}]},
    }]});
    const {container, rerender} = render(<AgentConversationView conversation={reply('')} />);
    const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
    Object.defineProperties(scroll, {clientHeight: {value: 300}, scrollHeight: {value: 1200}});
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
      if (this === scroll) return new DOMRect(0, 0, 300, 300);
      if (this.matches('p, h2')) return new DOMRect(0, (this.previousElementSibling ? 400 : 0) - scroll.scrollTop, 300, 400);
      return new DOMRect(0, -scroll.scrollTop, 300, 1200);
    });
    scroll.scrollTop = 900;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 410;
    fireEvent.scroll(scroll);
    rerender(<AgentConversationView conversation={reply('\n---')} />);
    expect(scroll.querySelector('h2')?.textContent).toBe('Reading');
    expect(scroll.scrollTop).toBe(410);
  });

  it.each(['header', 'browser scroll', 'scroll up', 'scroll down'] as const)(
    'preserves reading position when a streamed table changes the %s', mode => {
      const reply = (tail: string) => controller({items: [{
        key: 'stream', provisional: true, live: true,
        item: {kind: 'message', role: 'assistant', content: [{type: 'text',
          text: '| a | b |\n|---|---|\n' + '| A | B |\n'.repeat(25) + tail}]},
      }]});
      const {container, rerender} = render(<AgentConversationView conversation={reply('')} />);
      const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
      let top = 0;
      let adjusted = false;
      const patched = () => scroll.textContent!.includes('next');
      Object.defineProperties(scroll, {
        clientHeight: {value: 300}, scrollHeight: {value: 1400},
        scrollTop: {
          get() {
            // WebKit can move the viewport during DOM mutation, before the scroll event.
            if (mode === 'browser scroll' && !adjusted && patched()) {
              adjusted = true;
              top += 333;
            }
            return top;
          },
          set(value: number) { top = value; },
        },
      });
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
        if (this === scroll) return new DOMRect(0, 0, 300, 300);
        if (this.matches('thead, .chat-copy-ignore')) return new DOMRect(0, 100 - scroll.scrollTop, 300, 50);
        if (this instanceof HTMLTableRowElement) {
          const extra = mode !== 'browser scroll' && patched() ? 36 : 0;
          return new DOMRect(0, 100 + this.rowIndex * 50 + (this.rowIndex ? extra : 0) - scroll.scrollTop,
            300, this.rowIndex ? 50 : 50 + extra);
        }
        return new DOMRect(0, -scroll.scrollTop, 300, 1400);
      });
      scroll.scrollTop = 1100;
      fireEvent.scroll(scroll);
      const reading = mode === 'header' ? 110 : 410;
      scroll.scrollTop = reading;
      fireEvent.scroll(scroll);
      // The compositor moved before the scroll event, just as the header grew.
      const movement = mode === 'scroll up' ? -8 : mode === 'scroll down' ? 12 : 0;
      scroll.scrollTop += movement;
      rerender(<AgentConversationView conversation={reply('| next | row |')} />);
      expect(scroll.scrollTop).toBe(reading + movement + (movement ? 36 : 0));
    },
  );

  it('holds the visible message across layout shifts until the reader returns to latest', () => {
    const setReadingAnchor = vi.fn();
    const first = controller({ setReadingAnchor, items: ['above', 'reading', 'latest'].map(key => ({
      key, provisional: false, item: {
        id: key, sessionId: 'session-1', status: 'complete', kind: 'message', role: 'assistant',
        content: [{ type: 'text', text: key }],
      },
    })) });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
    Object.defineProperties(scroll, { clientHeight: { value: 300 }, scrollHeight: { value: 1200 } });
    let shift = 0;
    scroll.querySelectorAll<HTMLElement>('.chat-entry-row').forEach((row, i) => {
      row.getBoundingClientRect = () => {
        const top = 300 * i + (i ? shift : 0) - scroll.scrollTop;
        return new DOMRect(0, top, 100, 300);
      };
    });
    scroll.scrollTop = 900;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 340;
    fireEvent.scroll(scroll);
    // The compositor can scroll ahead of the next main-thread scroll event.
    scroll.scrollTop = 400;
    rerender(<AgentConversationView conversation={{ ...first, items: [...first.items] }} />);
    expect(scroll.scrollTop).toBe(400);
    shift = 85;
    rerender(<AgentConversationView conversation={{ ...first, items: [...first.items] }} />);
    expect(scroll.scrollTop).toBe(485);
    expect(setReadingAnchor).toHaveBeenLastCalledWith('reading');
    shift = 50;
    const img = document.createElement('img');
    scroll.querySelector('.chat-md')!.append(img);
    fireEvent.load(img);
    expect(scroll.scrollTop).toBe(450);
    fireEvent.click(container.querySelector('.new-output')!);
    expect(setReadingAnchor).toHaveBeenLastCalledWith(null);
    expect(scroll.scrollTop).toBe(1200);
  });

  it.each(['idle', 'held', 'scrolled', 'native anchor'])('keeps the reading position when an older page is prepended (%s)', (gesture) => {
    const current = {
      key: 'current', provisional: false,
      item: {
        id: 'current', sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: 'current message' }],
      },
    };
    const older = {
      key: 'older', provisional: false,
      item: {
        id: 'older', sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: 'older message' }],
      },
    };
    const first = controller({
      items: [current], hasMore: true, loadOlder: vi.fn(() => new Promise<void>(() => {})),
    });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroll, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scroll, 'scrollHeight', { value: 600, configurable: true });
    const anchor = screen.getByText('current message').closest('.chat-entry-row') as HTMLElement;
    let anchorTop = 100;
    anchor.getBoundingClientRect = () => ({
      top: anchorTop, bottom: anchorTop + 30, left: 0, right: 100,
      width: 100, height: 30, x: 0, y: anchorTop, toJSON: () => ({}),
    });
    scroll.scrollTop = 100;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 0;
    fireEvent.scroll(scroll);
    expect(first.loadOlder).toHaveBeenCalledOnce();

    if (gesture !== 'idle') firePointer(anchor, 'pointerdown', { pointerType: 'mouse' });
    anchorTop = 350;
    Object.defineProperty(scroll, 'scrollHeight', { value: 850, configurable: true });
    rerender(<AgentConversationView conversation={{
      ...first, items: [older, current], hasMore: false,
    }} />);

    if (gesture !== 'idle') {
      expect(scroll.scrollTop).toBe(0);
      if (gesture === 'native anchor') {
        scroll.scrollTop = 250;
        anchorTop = 100;
      } else if (gesture === 'scrolled') {
        scroll.scrollTop = 175;
        anchorTop = 175;
        fireEvent.scroll(scroll);
      }
      firePointer(anchor, 'pointerup', { pointerType: 'mouse' });
    }
    expect(scroll.scrollTop).toBe(gesture === 'scrolled' ? 175 : 250);
  });

  it('drops an older-page scroll anchor when the conversation is replaced', () => {
    const item = (key: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: key }],
      },
    });
    const first = controller({
      items: [item('shared')], hasMore: true, loadOlder: vi.fn(() => new Promise<void>(() => {})),
    });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroll, 'scrollHeight', { value: 600, configurable: true });
    scroll.scrollTop = 100;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 0;
    fireEvent.scroll(scroll);
    expect(first.loadOlder).toHaveBeenCalledOnce();

    Object.defineProperty(scroll, 'scrollHeight', { value: 800, configurable: true });
    rerender(<AgentConversationView conversation={controller({ items: [item('other')] })} />);
    expect(scroll.scrollTop).toBe(0);

    Object.defineProperty(scroll, 'scrollHeight', { value: 1_000, configurable: true });
    rerender(<AgentConversationView conversation={controller({
      items: [item('newer'), item('shared')],
    })} />);
    expect(scroll.scrollTop).toBe(0);
  });

  it('follows updates before paint while pinned to the bottom', () => {
    const first = controller({ items: [{ key: 'reply', provisional: false, item: {
      id: 'reply', sessionId: 'session-1', status: 'complete', kind: 'message', role: 'assistant',
      content: [{ type: 'text', text: 'reply' }],
    } }] });
    let scroll: HTMLDivElement | null = null;
    let duringLayout = 0;
    function Probe() {
      useLayoutEffect(() => { duringLayout = scroll?.scrollTop ?? 0; });
      return <AgentConversationView conversation={{ ...first, items: [...first.items] }} />;
    }
    const { container, rerender } = render(<Probe />);
    scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
    Object.defineProperty(scroll, 'scrollHeight', { value: 900 });
    rerender(<Probe />);
    expect(duringLayout).toBe(900);
  });

  it('reflows the draft and keeps the reading position when sidebars change the column width', () => {
    const observed = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) { observed.set(element, this.callback); }
      disconnect() {
        for (const [element, callback] of observed) if (callback === this.callback) observed.delete(element);
      }
    });
    vi.stubGlobal('innerWidth', 1440);
    try {
      const conversation = controller({ items: [{ key: 'reply', provisional: false, item: {
        id: 'reply', sessionId: 'session-1', status: 'complete', kind: 'message', role: 'assistant',
        content: [{ type: 'text', text: 'reply' }],
      } }] });
      const { container, unmount } = render(<div className="conversation-page">
        <AgentConversationView conversation={conversation} />
        <AgentConversationComposer agentId="pi" sessionId="column-resize" busy={false} conversation={conversation} />
      </div>);
      const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
      const draft = container.querySelector<HTMLTextAreaElement>('.cc-text')!;
      let width = 560;
      Object.defineProperties(scroll, {
        clientWidth: { get: () => width },
        clientHeight: { value: 400 },
        scrollHeight: { value: 900 },
      });
      Object.defineProperties(draft, {
        clientWidth: { get: () => width },
        scrollHeight: { get: () => width < 600 ? 100 : 60 },
      });
      draft.focus();
      fireEvent.change(draft, { target: { value: 'unfinished' } });
      const resize = () => act(() => {
        for (const element of [draft, scroll]) observed.get(element)!([], {} as ResizeObserver);
      });
      resize();
      expect(draft.style.height).toBe('100px');
      expect(scroll.scrollTop).toBe(900);
      scroll.scrollTop = 200;
      fireEvent.scroll(scroll);
      width = 740;
      resize();
      expect(scroll.scrollTop).toBe(200);
      expect(draft.style.height).toBe('60px');
      expect(draft.value).toBe('unfinished');
      expect(document.activeElement).toBe(draft);
      unmount();
      expect(observed.has(draft)).toBe(false);
      expect(observed.has(scroll)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['image', 'math'])('keeps following layout changes for %s while respecting readers', media => {
    const first = controller({ hasMore: true, loadOlder: vi.fn(async () => {}), items: [{
      key: 'reply', provisional: false,
      item: {
        id: 'reply', sessionId: 'session-1', status: 'complete',
        kind: 'message', role: 'assistant', content: [{ type: 'text', text: 'reply' }],
      },
    }] });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    let height = 900;
    let top = 500;
    Object.defineProperties(scroll, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (n: number) => { top = Math.min(n, height - 400); } },
    });
    fireEvent.scroll(scroll);
    height = 400;
    top = 0;
    fireEvent.scroll(scroll);
    expect(first.loadOlder).not.toHaveBeenCalled();
    height = 650;
    rerender(<AgentConversationView conversation={{ ...first, items: [...first.items] }} />);
    expect(top).toBe(250);
    const img = document.createElement('img');
    container.querySelector('.chat-md')!.append(img);
    const resize = () => media === 'image' ? fireEvent.load(img)
      : fireEvent(img.parentElement!, new Event('handmux-math-rendered', { bubbles: true }));
    height = 800;
    resize();
    expect(top).toBe(400);
    top = 200;
    fireEvent.scroll(scroll);
    height = 950;
    resize();
    expect(top).toBe(200);
  });

  it('keeps generic live updates from taking a reader viewport until explicitly requested', () => {
    const item = (key: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: key }],
      },
    });
    const first = controller({ items: [item('current')] });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroll, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scroll, 'scrollHeight', { value: 1_000, configurable: true });
    scroll.scrollTop = 700;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 680;
    fireEvent.scroll(scroll);
    expect(container.querySelector('.new-output')).toBeNull();

    Object.defineProperty(scroll, 'scrollHeight', { value: 1_200, configurable: true });
    rerender(<AgentConversationView conversation={{ ...first, items: [item('current'), item('live')] }} />);
    expect(scroll.scrollTop).toBe(680);
    expect(container.querySelector('.new-output')).toBeTruthy();

    rerender(<AgentConversationView followLatestRequest={1}
      conversation={{ ...first, items: [item('current'), item('live')] }} />);
    expect(scroll.scrollTop).toBe(1_200);
  });

  it('waits for the user before loading older history when the latest messages fit the screen', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    const loadOlder = vi.fn(async () => {});
    await act(async () => render(<AgentConversationView conversation={controller({
      hasMore: true,
      loadOlder,
      items: [{
        key: 'latest', provisional: false,
        item: {
          id: 'latest', sessionId: 'session-1', status: 'complete', kind: 'message',
          role: 'assistant', content: [{ type: 'text', text: 'Latest answer' }],
        },
      }],
    })} />));
    expect(screen.getByText('Latest answer')).toBeTruthy();
    expect(loadOlder).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '加载更早的消息' })); });
    expect(loadOlder).toHaveBeenCalledOnce();
  });

  it('opens a completed generic turn at its final assistant text and positions it only once', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(
      this: HTMLElement,
    ) {
      if (this.classList.contains('chat-scroll')) {
        return { top: 100, bottom: 400, height: 300 } as DOMRect;
      }
      if (this.classList.contains('chat-entry-row')) {
        const tops: Record<string, number> = {
          user: 160, intermediate: 220, tool: 260, final: 300, later: 360,
        };
        const top = tops[this.dataset.completedEntryKey ?? ''] ?? 160;
        return { top, bottom: top + 60, height: 60 } as DOMRect;
      }
      return { top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    const item = (key: string, role: 'user' | 'assistant', text: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role, content: [{ type: 'text' as const, text }],
      },
    });
    const user = item('user', 'user', '最后一个问题');
    const intermediate = item('intermediate', 'assistant', '中间回复');
    const tool = {
      key: 'tool', provisional: false,
      item: {
        id: 'tool', sessionId: 'session-1', status: 'complete' as const,
        kind: 'tool_call' as const, callId: 'call-1', name: 'read',
        input: { path: 'README.md' },
      },
    };
    const final = item('final', 'assistant', '最终回复开头');
    const later = item('later', 'assistant', '迟到内容');
    const consumed = vi.fn();
    const first = controller({
      items: [user, intermediate, tool, final],
      loadLatest: vi.fn(async () => {}),
    });
    const { container, rerender } = render(<AgentConversationView conversation={first}
      completedEntryRequest={3} onCompletedEntryConsumed={consumed} />);

    await waitFor(() => expect(consumed).toHaveBeenCalledWith(3));
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    expect(scroll.scrollTop).toBe(188);
    rerender(<AgentConversationView conversation={{
      ...first, items: [user, intermediate, tool, final, later],
    }}
      completedEntryRequest={3} onCompletedEntryConsumed={consumed} />);
    expect(scroll.scrollTop).toBe(188);
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('falls back when a completed entry has no authoritative latest reader', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    const final = {
      key: 'final', provisional: false,
      item: {
        id: 'final', sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: 'must not be treated as refreshed' }],
      },
    };
    const consumed = vi.fn();
    const { container } = render(<AgentConversationView conversation={controller({ items: [final] })}
      completedEntryRequest={8} onCompletedEntryConsumed={consumed} />);

    await waitFor(() => expect(consumed).toHaveBeenCalledWith(8));
    expect((container.querySelector('.chat-scroll') as HTMLDivElement).scrollTop).toBe(1000);
  });

  it('waits for an existing latest read before positioning a completed entry', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(
      this: HTMLElement,
    ) {
      if (this.classList.contains('chat-scroll')) {
        return { top: 100, bottom: 400, height: 300 } as DOMRect;
      }
      if (this.classList.contains('chat-entry-row')) {
        const top = this.dataset.completedEntryKey === 'final' ? 300 : 160;
        return { top, bottom: top + 60, height: 60 } as DOMRect;
      }
      return { top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    const existingRead = deferred();
    const forcedRead = deferred();
    const loadLatest = vi.fn((options?: { force?: boolean }) => (
      options?.force
        ? existingRead.promise.then(() => forcedRead.promise)
        : existingRead.promise
    ));
    const existingLatest = loadLatest();
    const item = (key: string, role: 'user' | 'assistant') => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role, content: [{ type: 'text' as const, text: key }],
      },
    });
    const oldUser = item('old-user', 'user');
    const oldAnswer = item('old-answer', 'assistant');
    const user = item('user', 'user');
    const final = item('final', 'assistant');
    const consumed = vi.fn();
    const initial = controller({ items: [oldUser, oldAnswer, user], loadLatest });
    const { container, rerender } = render(<AgentConversationView conversation={initial}
      completedEntryRequest={4} onCompletedEntryConsumed={consumed} />);
    expect(loadLatest).toHaveBeenCalledWith({ force: true });
    expect(loadLatest).toHaveBeenCalledTimes(2);
    expect(consumed).not.toHaveBeenCalled();

    await act(async () => {
      existingRead.resolve();
      await existingLatest;
    });
    expect(consumed).not.toHaveBeenCalled();

    rerender(<AgentConversationView completedEntryRequest={4} onCompletedEntryConsumed={consumed}
      conversation={{ ...initial, items: [oldUser, oldAnswer, user, final] }} />);
    await act(async () => { forcedRead.resolve(); await forcedRead.promise; });

    expect((container.querySelector('.chat-scroll') as HTMLDivElement).scrollTop).toBe(188);
    expect(consumed).toHaveBeenCalledWith(4);
    expect(loadLatest).toHaveBeenCalledTimes(2);
  });

  it('does not let an older completed request settle over a newer request', async () => {
    const firstRead = deferred();
    const secondRead = deferred();
    const loadLatest = vi.fn()
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise);
    const final = {
      key: 'final', provisional: false,
      item: {
        id: 'final', sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: 'final answer' }],
      },
    };
    const consumed = vi.fn();
    const conversation = controller({ items: [final], loadLatest });
    const { rerender } = render(<AgentConversationView conversation={conversation}
      completedEntryRequest={6} onCompletedEntryConsumed={consumed} />);
    rerender(<AgentConversationView conversation={conversation}
      completedEntryRequest={7} onCompletedEntryConsumed={consumed} />);

    await act(async () => { secondRead.resolve(); await secondRead.promise; });
    expect(consumed).toHaveBeenCalledOnce();
    expect(consumed).toHaveBeenCalledWith(7);

    await act(async () => { firstRead.resolve(); await firstRead.promise; });
    expect(consumed).toHaveBeenCalledOnce();
  });

  it('never anchors against a bounded older window before latest is restored', async () => {
    const latest = deferred();
    const loadLatest = vi.fn(() => latest.promise);
    const item = (key: string, role: 'user' | 'assistant') => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role, content: [{ type: 'text' as const, text: key }],
      },
    });
    const consumed = vi.fn();
    const olderWindow = controller({
      items: [item('old-user', 'user'), item('old-answer', 'assistant')],
      atLatest: false,
      loadLatest,
    });
    const { rerender } = render(<AgentConversationView conversation={olderWindow}
      completedEntryRequest={5} onCompletedEntryConsumed={consumed} />);
    expect(consumed).not.toHaveBeenCalled();

    rerender(<AgentConversationView completedEntryRequest={5} onCompletedEntryConsumed={consumed}
      conversation={{
        ...olderWindow,
        atLatest: true,
        items: [item('current-user', 'user'), item('current-final', 'assistant')],
      }} />);
    await act(async () => { latest.resolve(); await latest.promise; });

    expect(consumed).toHaveBeenCalledWith(5);
    expect(loadLatest).toHaveBeenCalledOnce();
  });

  it('resumes generic live following after a touch gesture reaches the true bottom', () => {
    const item = (key: string) => ({
      key, provisional: false,
      item: {
        id: key, sessionId: 'session-1', status: 'complete' as const,
        kind: 'message' as const, role: 'assistant' as const,
        content: [{ type: 'text' as const, text: key }],
      },
    });
    const first = controller({ items: [item('current')] });
    const { container, rerender } = render(<AgentConversationView conversation={first} />);
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroll, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scroll, 'scrollHeight', { value: 1_200, configurable: true });
    scroll.scrollTop = 900;
    fireEvent.scroll(scroll);
    scroll.scrollTop = 680;
    fireEvent.scroll(scroll);
    expect(container.querySelector('.new-output')).toBeTruthy();

    fireEvent.pointerDown(scroll, { pointerType: 'touch', clientY: 200 });
    fireEvent.pointerMove(scroll, { pointerType: 'touch', clientY: 150 });
    scroll.scrollTop = 900;
    fireEvent.scroll(scroll);
    fireEvent.pointerUp(scroll, { pointerType: 'touch' });
    expect(container.querySelector('.new-output')).toBeNull();

    Object.defineProperty(scroll, 'scrollHeight', { value: 1_300, configurable: true });
    rerender(<AgentConversationView conversation={{
      ...first, items: [item('current'), item('live')],
    }} />);
    expect(scroll.scrollTop).toBe(1_300);
  });

  it('returns to the conversation bottom without taking focus from the input', () => {
    const conversation = controller({ items: [{
      key: 'answer', provisional: false,
      item: {
        id: 'answer', sessionId: 'session-1', status: 'complete', kind: 'message',
        role: 'assistant', content: [{ type: 'text', text: 'Answer' }],
      },
    }] });
    const { container } = render(<><textarea aria-label="消息输入" />
      <AgentConversationView conversation={conversation} /></>);
    const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
    Object.defineProperty(scroll, 'clientHeight', { value: 300 });
    Object.defineProperty(scroll, 'scrollHeight', { value: 1_000 });
    scroll.scrollTop = 300;
    fireEvent.scroll(scroll);
    const input = screen.getByRole('textbox', { name: '消息输入' });
    const button = screen.getByRole('button', { name: '回到最新' });
    expect(button.textContent).toBe('回到底部');
    expect(button.querySelector('svg')).toBeTruthy();
    input.focus();
    expect(fireEvent.pointerDown(button)).toBe(false);
    fireEvent.click(button);
    expect(document.activeElement).toBe(input);
    expect(scroll.scrollTop).toBe(1_000);
  });

  it.each([
    { switched: false, failed: false }, { switched: false, failed: true },
    { switched: true, failed: false }, { switched: true, failed: true },
  ])('owns a pending manual jump by session across discovery refresh ($switched, $failed)', async ({ switched, failed }) => {
    const pending = deferred();
    const loadLatest = vi.fn(async () => {
      await pending.promise;
      if (failed) throw new Error('offline');
    });
    const initial = controller({ atLatest: false, loadLatest, items: [{
      key: 'history', provisional: false, item: {
        id: 'history', sessionId: 'session-1', status: 'complete', kind: 'message',
        role: 'assistant', content: [{ type: 'text', text: 'History' }],
      },
    }] });
    const { container, rerender } = render(<AgentConversationView conversation={initial} />, { wrapper: OverlayProvider });
    const scroll = container.querySelector<HTMLDivElement>('.chat-scroll')!;
    Object.defineProperty(scroll, 'scrollHeight', { value: 1_000 });
    scroll.scrollTop = 320;
    fireEvent.scroll(scroll);
    fireEvent.click(screen.getByRole('button', { name: '回到最新' }));
    expect(loadLatest).toHaveBeenCalledOnce();
    const sessionId = switched ? 'session-2' : 'session-1';
    rerender(<AgentConversationView conversation={{
      ...initial, descriptor: { ...initial.descriptor!, session: { agentId: 'pi', sessionId } },
      loadLatest: switched ? loadLatest : vi.fn(async () => {}),
    }} />);
    await act(async () => pending.resolve());
    expect(scroll.scrollTop).toBe(!switched && !failed ? 1_000 : 320);
    expect(!!screen.queryByRole('alert')).toBe(!switched && failed);
  });

  it('keeps the jump available after a failed manual request and clears the error on retry', async () => {
    const loadLatest = vi.fn(async () => {}).mockRejectedValueOnce(new Error('private'));
    const conversation = controller({ atLatest: false, loadLatest, items: [{
      key: 'history', provisional: false, item: {
        id: 'history', sessionId: 'session-1', status: 'complete', kind: 'message',
        role: 'assistant', content: [{ type: 'text', text: 'History' }],
      },
    }] });
    const { container } = render(<AgentConversationView conversation={conversation} />, { wrapper: OverlayProvider });
    const scroll = container.querySelector('.chat-scroll') as HTMLDivElement;
    Object.defineProperty(scroll, 'scrollHeight', { value: 1_000 });
    scroll.scrollTop = 320;
    fireEvent.scroll(scroll);
    const button = screen.getByRole('button', { name: '回到最新' });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole('alert').textContent).toContain('未能加载最新消息');
    expect(scroll.scrollTop).toBe(320);
    await act(async () => { fireEvent.click(button); });
    expect(scroll.scrollTop).toBe(1_000);
    expect(loadLatest).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps return-to-latest available when the bounded history window no longer owns the tail', async () => {
    const loadLatest = vi.fn(async () => {});
    const conversation = controller({ atLatest: false, loadLatest });
    render(<AgentConversationView conversation={conversation} />);

    const button = screen.getByRole('button', { name: '回到最新' });
    expect(button.textContent).toBe('回到最新');
    expect(button.querySelector('svg')).toBeTruthy();
    await act(async () => { fireEvent.click(button); });
    expect(loadLatest).toHaveBeenCalledOnce();
  });

  it('submits a normal prompt to the public queue while busy and exposes working interrupt', async () => {
    const conversation = controller();
    const onSendStart = vi.fn();
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="session-1" busy={true}
        conversation={conversation} onSendStart={onSendStart} />,
    );
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'keep going' } });
    fireEvent.click(container.querySelector('button.cc-send:not(.cc-stop)')!);
    await waitFor(() => expect(conversation.send).toHaveBeenCalledWith('keep going', expect.objectContaining({ queueHint: true })));
    expect(onSendStart).toHaveBeenCalledOnce();
    expect((input as HTMLTextAreaElement).value).toBe('');

    fireEvent.click(container.querySelector('button.cc-stop')!);
    const dialog = screen.getByRole('alertdialog', { name: '停止当前任务？' });
    expect(dialog).toBeTruthy();
    expect(conversation.interrupt).not.toHaveBeenCalled();
    fireEvent.click(dialog.querySelector('button.danger')!);
    await waitFor(() => expect(conversation.interrupt).toHaveBeenCalledOnce());
  });

  it('keeps the same focused draft and send control through loading and reconnecting', () => {
    const loading = controller({
      status: 'loading', canonicalReady: false, descriptor: null,
    });
    const view = render(<AgentConversationComposer agentId="pi" sessionId="loading-draft"
      busy={false} conversation={loading} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.focus();
    fireEvent.change(input, { target: { value: 'keep this draft' } });
    const send = view.container.querySelector('button.cc-send') as HTMLButtonElement;
    expect(input.disabled).toBe(false);
    expect(input.value).toBe('keep this draft');
    expect(send.disabled).toBe(false);

    view.rerender(<AgentConversationComposer agentId="pi" sessionId="loading-draft"
      busy={false} conversation={controller()} />);
    expect(input.value).toBe('keep this draft');
    expect(send.disabled).toBe(false);

    view.rerender(<AgentConversationComposer agentId="pi" sessionId="loading-draft"
      busy={false} conversation={controller({ status: 'reconnecting' })} />);
    expect(input.value).toBe('keep this draft');
    expect(screen.getByRole('textbox')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(send.disabled).toBe(false);
    expect(view.container.querySelector('.agent-conversation-composer-status')).toBeNull();
    expect(view.container.textContent).not.toContain('正在重连');
  });

  it('keeps unavailable send controls visible and consistently disabled', () => {
    const conversation = controller({ descriptor: {
      session: { agentId: 'pi', sessionId: 'read-only-session' },
      viewId: 'read-only-view', historyVersion: 'read-only-history',
      capabilities: { history: true, live: 'poll', branching: true },
    } });
    const { container } = render(<AgentConversationComposer agentId="pi"
      sessionId="read-only-session" busy={false} conversation={conversation}
      shortcuts={{
        command: [],
        chat: [
          { type: 'text', text: 'send now', enter: true },
          { type: 'text', text: 'draft only', enter: false },
        ],
      }} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'keep this available' } });
    const send = container.querySelector('button.cc-send') as HTMLButtonElement;
    const quickSend = screen.getByRole('button', { name: 'send now' }) as HTMLButtonElement;
    const fillDraft = screen.getByRole('button', { name: 'draft only' }) as HTMLButtonElement;

    expect(send).toBeTruthy();
    expect(send.disabled).toBe(true);
    expect(quickSend.disabled).toBe(true);
    expect(fillDraft.disabled).toBe(false);
    fireEvent.click(quickSend);
    expect(conversation.send).not.toHaveBeenCalled();
    expect(input.value).toBe('keep this available');
    fireEvent.click(fillDraft);
    expect(input.value).toBe('draft only');
    expect(conversation.send).not.toHaveBeenCalled();
  });

  it('renders queued messages outside the conversation input card', () => {
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="queue-outside-card" busy={false}
        conversation={controller()} queueContent={
          <div data-testid="conversation-queue">queued message</div>
        } />,
    );
    const card = container.querySelector('.cc-card')!;
    const queue = screen.getByTestId('conversation-queue');
    expect(card.contains(queue)).toBe(false);
    expect(queue.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('keeps v4 Pi send available while showing the reload notice', () => {
    const conversation = controller({ descriptor: {
      session: { agentId: 'pi', sessionId: 'stale-v4-session' },
      run: {
        agentId: 'pi', paneId: '%1', runId: 'run-v4', sessionId: 'stale-v4-session',
      },
      viewId: 'stale-v4-view', historyVersion: 'stale-v4-history',
      capabilities: {
        history: true, live: 'delta', sendable: true, steer: true,
        send: ['prompt'], interrupt: true, branching: true,
      },
      implementation: { version: 4, reloadRequired: true },
    } });
    const { container } = render(<>
      <AgentConversationView conversation={conversation} />
      <AgentConversationComposer agentId="pi" sessionId="stale-v4-session"
        busy={false} conversation={conversation} />
    </>);
    expect(screen.getByText(/请切换到终端运行 \/reload/)).toBeTruthy();
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'send before reload' } });
    expect((container.querySelector('button.cc-send') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'ok' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('never converts a normal busy send into Adapter steer', async () => {
    const conversation = controller({ descriptor: {
      session: { agentId: 'future-agent', sessionId: 'session-steer' },
      run: { agentId: 'future-agent', paneId: '%1', runId: 'run-1', sessionId: 'session-steer' },
      viewId: 'view-steer', historyVersion: 'history-steer',
      capabilities: { history: true, live: 'poll', send: ['prompt', 'steer'] },
    } });
    const { container } = render(<AgentConversationComposer agentId="future-agent"
      sessionId="session-steer" busy conversation={conversation} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'redirect' } });
    fireEvent.click(container.querySelector('button.cc-send:not(.cc-stop)')!);
    await waitFor(() => expect(conversation.send).toHaveBeenCalledWith('redirect', expect.objectContaining({ queueHint: true })));
  });

  it('uses desktop Enter to send, Shift+Enter for a newline, and Escape only to blur', async () => {
    const conversation = controller();
    render(<AgentConversationComposer agentId="pi" sessionId="session-keys" busy={false}
      desktop conversation={conversation} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.focus();
    fireEvent.change(input, { target: { value: 'keep this draft' } });

    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(conversation.send).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).not.toBe(input);
    expect(input.value).toBe('keep this draft');
    expect(conversation.interrupt).not.toHaveBeenCalled();

    input.focus();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(conversation.send).toHaveBeenCalledWith(
      'keep this draft', expect.objectContaining({ queueHint: false }),
    ));
  });

  it.each([
    ['Goal / Plan', 'header'],
    ['Queue edit / delete', 'queue'],
    ['Context / Permission', 'action'],
    ['Model', 'session'],
  ] as const)('ignores %s portal pointer events instead of focusing the composer', (label, slot) => {
    const control = <PortaledComposerControl label={label} />;
    const content = slot === 'header' ? { headerContent: control }
      : slot === 'queue' ? { queueContent: control }
        : slot === 'session' ? { sessionControl: control } : { actionContent: control };
    const { container } = render(<>
      <button type="button" data-testid="focus-owner">outside focus owner</button>
      <AgentConversationComposer agentId="pi" sessionId={`portal-${label}`} busy={false}
        conversation={controller()} {...content} />
    </>);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const inputFocus = vi.spyOn(input, 'focus');
    const focusOwner = screen.getByTestId('focus-owner');
    focusOwner.focus();
    fireEvent.click(screen.getByRole('button', { name: `打开${label}` }));
    const backdrop = document.querySelector(`[data-portaled-composer-control="${label}"]`)!;

    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(pointerDown, { clientX: 20, clientY: 20 });
    fireEvent(backdrop, pointerDown);
    fireEvent.pointerUp(backdrop, { clientX: 20, clientY: 20 });
    fireEvent.click(backdrop);

    expect(pointerDown.defaultPrevented).toBe(true);
    expect(inputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focusOwner);
    expect(container.querySelector(`[data-portaled-composer-control="${label}"]`)).toBeNull();
    expect(document.querySelector(`[data-portaled-composer-control="${label}"]`)).toBeNull();
  });

  it('ignores the real Context backdrop when it closes inside the composer card', () => {
    const controls = composerControls({
      snapshot: { context: { activity: 'idle', usedTokens: 20, totalTokens: 100 } },
    });
    const { container } = render(<>
      <button type="button" data-testid="focus-owner">outside focus owner</button>
      <AgentConversationComposer agentId="pi" sessionId="real-context" busy={false}
        conversation={controller()} actionContent={
          <AgentConversationContextControl controller={controls} sessionId="real-context" />
        } />
    </>);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const inputFocus = vi.spyOn(input, 'focus');
    const focusOwner = screen.getByTestId('focus-owner');
    focusOwner.focus();
    fireEvent.click(screen.getByRole('button', { name: '对话状态，上下文占用 20%' }));
    const backdrop = container.querySelector('.cc-context-backdrop')!;
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(pointerDown, { clientX: 20, clientY: 20 });
    fireEvent(backdrop, pointerDown);
    fireEvent.pointerUp(backdrop, { clientX: 20, clientY: 20 });
    fireEvent.click(backdrop);

    expect(pointerDown.defaultPrevented).toBe(true);
    expect(inputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focusOwner);
    expect(screen.queryByRole('dialog', { name: '对话状态' })).toBeNull();
  });

  it('preserves an already-focused composer through the real Context close without refocusing it', () => {
    const controls = composerControls({
      snapshot: { context: { activity: 'idle', usedTokens: 20, totalTokens: 100 } },
    });
    const { container } = render(<AgentConversationComposer agentId="pi"
      sessionId="focused-context" busy={false} conversation={controller()} actionContent={
        <AgentConversationContextControl controller={controls} sessionId="focused-context" />
      } />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    input.focus();
    const inputFocus = vi.spyOn(input, 'focus');

    const trigger = screen.getByRole('button', { name: '对话状态，上下文占用 20%' });
    fireEvent.pointerDown(trigger, { clientX: 20, clientY: 20 });
    fireEvent.click(trigger);
    const backdrop = container.querySelector('.cc-context-backdrop')!;
    fireEvent.pointerDown(backdrop, { clientX: 20, clientY: 20 });
    fireEvent.pointerUp(backdrop, { clientX: 20, clientY: 20 });
    fireEvent.click(backdrop);

    expect(inputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('dialog', { name: '对话状态' })).toBeNull();
  });

  it('ignores the real Permission overlay through its asynchronous close', async () => {
    let resolvePermission!: () => void;
    const permissionResult = new Promise<void>((resolve) => { resolvePermission = resolve; });
    const controls = composerControls({
      snapshot: {
        permission: { mode: 'default', options: ['default', 'auto-review'] },
        permissionCanUpdate: true,
      },
      setPermission: vi.fn(async () => {
        await permissionResult;
        return {
          mode: 'auto-review' as const,
          options: ['default' as const, 'auto-review' as const],
        };
      }),
    });
    render(<>
      <button type="button" data-testid="focus-owner">outside focus owner</button>
      <AgentConversationComposer agentId="pi" sessionId="real-permission" busy={false}
        conversation={controller()} actionContent={
          <AgentConversationPermissionControl controller={controls} />
        } />
    </>);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const inputFocus = vi.spyOn(input, 'focus');
    const focusOwner = screen.getByTestId('focus-owner');
    focusOwner.focus();
    fireEvent.click(screen.getByRole('button', { name: '权限模式' }));
    const option = screen.getByRole('radio', { name: /^自动/ });
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(pointerDown, { clientX: 20, clientY: 20 });
    fireEvent(option, pointerDown);
    fireEvent.pointerUp(option, { clientX: 20, clientY: 20 });
    fireEvent.click(option);
    await act(async () => { resolvePermission(); await permissionResult; });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '权限模式' })).toBeNull());

    expect(pointerDown.defaultPrevented).toBe(true);
    expect(inputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focusOwner);
  });

  it('does not focus after the real Model overlay closes from a control effect', async () => {
    const ready = composerModelControl();
    const unavailable = composerModelControl({ status: 'unavailable', modelControl: null });
    const view = render(<>
      <button type="button" data-testid="focus-owner">outside focus owner</button>
      <AgentConversationComposer agentId="pi" sessionId="real-model" busy={false}
        conversation={controller()} sessionControl={
          <AgentModelControl control={ready} busy={false} />
        } />
    </>);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const inputFocus = vi.spyOn(input, 'focus');
    const focusOwner = screen.getByTestId('focus-owner');
    focusOwner.focus();
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByRole('dialog', { name: '模型设置' })
      .hasAttribute('data-conversation-overlay')).toBe(true);

    view.rerender(<>
      <button type="button" data-testid="focus-owner">outside focus owner</button>
      <AgentConversationComposer agentId="pi" sessionId="real-model" busy={false}
        conversation={controller()} sessionControl={
          <AgentModelControl control={unavailable} busy={false} />
        } />
    </>);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '模型设置' })).toBeNull());
    expect(inputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focusOwner);
  });

  it('opens the keyboard from the completed blank tap and preserves the existing textarea focus at controls', () => {
    const { container } = render(<AgentConversationComposer agentId="pi" sessionId="card-focus"
      busy={false} conversation={controller()} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const blank = container.querySelector('.cc-actions-left')!;
    fireEvent.pointerDown(blank, { clientX: 50, clientY: 100 });
    fireEvent.pointerUp(blank, { clientX: 50, clientY: 100 });
    expect(document.activeElement).not.toBe(input);
    fireEvent.click(blank);
    expect(document.activeElement).toBe(input);

    const attach = container.querySelector('.cc-attach')!;
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    fireEvent(attach, pointerDown);
    fireEvent.pointerUp(attach, { clientX: 20, clientY: 100 });
    expect(pointerDown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('does not take focus after an immediate quick send completes', async () => {
    const pending = deferred();
    const conversation = controller({ send: vi.fn(() => pending.promise) });
    render(<>
      <button type="button">outside owner</button>
      <AgentConversationComposer agentId="pi" sessionId="quick-focus-owner"
        busy={false} conversation={conversation} />
    </>);
    const outside = screen.getByRole('button', { name: 'outside owner' });
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const focus = vi.spyOn(input, 'focus');
    outside.focus();

    fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    await waitFor(() => expect(conversation.send).toHaveBeenCalledWith('ok', expect.objectContaining({ queueHint: false })));
    await act(async () => { pending.resolve(); await pending.promise; });

    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
  });

  it('preserves the existing focus owner when the send button completes', async () => {
    const outsideSend = deferred();
    const outsideConversation = controller({ send: vi.fn(() => outsideSend.promise) });
    const first = render(<>
      <button type="button">outside owner</button>
      <AgentConversationComposer agentId="pi" sessionId="button-focus-owner"
        busy={false} conversation={outsideConversation} />
    </>);
    const outside = screen.getByRole('button', { name: 'outside owner' });
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const focus = vi.spyOn(input, 'focus');
    fireEvent.change(input, { target: { value: 'send without focus' } });
    outside.focus();
    fireEvent.click(first.container.querySelector('button.cc-send')!);
    await waitFor(() => expect(outsideConversation.send).toHaveBeenCalledOnce());
    await act(async () => { outsideSend.resolve(); await outsideSend.promise; });
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
    first.unmount();

    const focusedSend = deferred();
    const focusedConversation = controller({ send: vi.fn(() => focusedSend.promise) });
    const second = render(<AgentConversationComposer agentId="pi" sessionId="focused-owner"
      busy={false} conversation={focusedConversation} />);
    const focusedInput = screen.getByRole('textbox') as HTMLTextAreaElement;
    focusedInput.focus();
    const focusedInputFocus = vi.spyOn(focusedInput, 'focus');
    fireEvent.change(focusedInput, { target: { value: 'keep current focus' } });
    fireEvent.click(second.container.querySelector('button.cc-send')!);
    await waitFor(() => expect(focusedConversation.send).toHaveBeenCalledOnce());
    await act(async () => { focusedSend.resolve(); await focusedSend.promise; });
    expect(focusedInputFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focusedInput);
  });

  it('reports unavailable sends and attachments in place during a connection failure', () => {
    const conversation = controller({
      status: 'error', error: 'temporary disconnect', descriptor: null,
    });
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="session-1" busy={false}
        conversation={conversation} deliveryPaused attachmentAccess={{ key: 'outage', allowed: false }}
        shortcuts={{ command: [], chat: [{ type: 'text', text: 'quick send', enter: true }] }} />,
    );
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    input.focus();
    fireEvent.change(input, { target: { value: 'retry now' } });
    const send = container.querySelector('button.cc-send') as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    const quick = screen.getByRole('button', { name: 'quick send' }) as HTMLButtonElement;
    expect(quick.disabled).toBe(false);
    fireEvent.click(quick);
    const attach = container.querySelector('button.cc-attach') as HTMLButtonElement;
    expect(attach.disabled).toBe(false);
    fireEvent.click(attach);
    expect(conversation.send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('正在重连…');
    expect(input.value).toBe('retry now');
    expect(document.activeElement).toBe(input);
  });

  it.each([
    ['queue_full', 'queueFull', '队列已满（最多 20 条），请处理待发消息后重试'],
    ['provider_rejected', 'sendFailed', '消息没有发送成功'],
    ['terminal_draft_conflict', 'terminalDraftConflict', '终端有未确认的草稿，请先在终端处理后重试'],
  ] as const)('shows localized send copy for %s and preserves the draft', async (reason, publicMessage, expected) => {
    const conversation = controller({
      send: vi.fn(async () => {
        throw new ConversationSendError(reason, false, publicMessage);
      }),
    });
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="stable-reason" busy={false}
        conversation={conversation} />,
    );
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'restore me' } });
    fireEvent.click(container.querySelector('button.cc-send')!);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(expected);
    expect(document.body.textContent).not.toContain(reason);
    expect(input.value).toBe('restore me');
  });

  it('automatically dismisses a send error without waiting for another request', async () => {
    vi.useFakeTimers();
    try {
      const conversation = controller({
        send: vi.fn(async () => { throw new Error('temporary send failure'); }),
      });
      const { container } = render(
        <AgentConversationComposer agentId="pi" sessionId="auto-dismiss-error" busy={false}
          conversation={conversation} />,
      );
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'retry me' } });
      await act(async () => {
        fireEvent.click(container.querySelector('button.cc-send')!);
        await Promise.resolve();
      });
      expect(screen.getByRole('alert').textContent).toBe('消息没有发送成功');

      await act(async () => { vi.advanceTimersByTime(3_999); });
      expect(screen.getByRole('alert')).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      restoreRealTimers();
    }
  });

  it('freezes every draft mutation entry while a send is pending and restores on definitive failure', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, nextReject) => { reject = nextReject; });
    const conversation = controller({ send: vi.fn(() => pending) });
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="send-lock" busy={false}
        conversation={conversation} />,
    );
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'do not lose this' } });
    fireEvent.click(container.querySelector('button.cc-send')!);
    await waitFor(() => expect(conversation.send).toHaveBeenCalledOnce());

    const quick = screen.getByRole('button', { name: 'ok' }) as HTMLButtonElement;
    expect(quick.disabled).toBe(true);
    fireEvent.click(quick);
    fireEvent.change(input, { target: { value: 'programmatic overwrite' } });
    act(() => upload.onPaths(['/work/late-file.ts']));
    expect(input.value).toBe('do not lose this');

    await act(async () => { reject(new Error('definitive failure')); await pending.catch(() => {}); });
    await waitFor(() => expect(input.value).toBe('do not lose this\n/work/late-file.ts'));
    expect(screen.getByRole('alert').textContent).not.toContain('programmatic overwrite');
  });

  it('uploads a pasted clipboard item into the conversation draft without submitting it', () => {
    upload.uploadFiles.mockClear();
    const conversation = controller();
    const props = { agentId: 'pi', sessionId: 'paste-image', busy: false, conversation };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'See screenshot' } });

    const image = new File(['image'], '', { type: 'image/png' });
    const clipboardData = { files: [], items: [{ kind: 'file', type: image.type, getAsFile: () => image }] };
    expect(fireEvent.paste(input, { clipboardData })).toBe(false);
    expect(upload.uploadFiles).toHaveBeenCalledOnce();
    const [files, isCurrent] = upload.uploadFiles.mock.lastCall!;
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: 'clipboard.png', type: 'image/png' });
    expect(isCurrent?.()).toBe(true);
    act(() => upload.onPaths(['/uploads/clipboard.png']));
    expect(input.value).toBe('See screenshot /uploads/clipboard.png');
    expect(conversation.send).not.toHaveBeenCalled();

    view.rerender(<AgentConversationComposer {...props} sessionId="other-session" />);
    expect(isCurrent?.()).toBe(false);
  });

  it('keeps an async upload result as the next draft after a successful send', async () => {
    const pending = deferred();
    const conversation = controller({ send: vi.fn(() => pending.promise) });
    const { container } = render(
      <AgentConversationComposer agentId="pi" sessionId="send-upload" busy={false}
        conversation={conversation} />,
    );
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'sent message' } });
    fireEvent.click(container.querySelector('button.cc-send')!);
    await waitFor(() => expect(conversation.send).toHaveBeenCalledOnce());
    act(() => upload.onPaths(['/work/late-file.ts']));
    await act(async () => { pending.resolve(); await pending.promise; });
    await waitFor(() => expect(input.value).toBe('/work/late-file.ts'));
  });

  it('blocks button, desktop Enter, and immediate quick sends while voice is recording or finalizing', () => {
    const conversation = controller();
    const props = {
      agentId: 'pi', sessionId: 'voice-send-lock', busy: false, desktop: true,
      micAvailable: true, voiceMode: 'sentence' as const, conversation,
    };
    const view = render(<AgentConversationComposer {...props} />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'original body' } });
    const mic = screen.getByRole('button', { name: '语音输入' });
    fireEvent.pointerDown(mic, { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(mic, { clientX: 10, clientY: 10 });

    voice.state = 'recording';
    voice.level = 0.52;
    view.rerender(<AgentConversationComposer {...props} />);
    expect(view.container.querySelector('.cc-card')?.classList.contains('recording')).toBe(true);
    expect(view.container.querySelector('.input-mic-wave')?.getAttribute('data-level')).toBe('0.52');
    expect(styles).toMatch(/\.cc-card\.recording\s*\{[^}]*background:\s*rgba\(var\(--green-rgb\),\.14\)[^}]*border:\s*2px solid var\(--green\)[^}]*animation:\s*rec-breathe 1\.3s/);
    expect(styles).toMatch(/prefers-reduced-motion:\s*reduce\)[^{]*\{\s*\.cc-card\.recording\s*\{\s*animation:\s*none/);
    expect((view.container.querySelector('button.cc-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    expect(conversation.send).not.toHaveBeenCalled();

    voice.state = 'finalizing';
    view.rerender(<AgentConversationComposer {...props} />);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'ok' }));
    expect(conversation.send).not.toHaveBeenCalled();
    act(() => voice.onText(' spoken'));
    expect(input.value).toBe('original body spoken');
  });

  it.each([
    ['textarea', '.cc-text'],
    ['card blank area', '.cc-actions-left'],
  ])('finishes voice normally when tapping the conversation %s', (_label, selector) => {
    const conversation = controller();
    const props = {
      agentId: 'pi', sessionId: `voice-card-stop-${selector}`, busy: false,
      micAvailable: true, voiceMode: 'sentence' as const, conversation,
    };
    const view = render(<AgentConversationComposer {...props} />);
    const mic = screen.getByRole('button', { name: '语音输入' });
    fireEvent.pointerDown(mic); fireEvent.pointerUp(mic);
    voice.state = 'recording';
    voice.partial = '识别中';
    view.rerender(<AgentConversationComposer {...props} />);

    const target = view.container.querySelector(selector)!;
    firePointer(target, 'pointerdown', { clientX: 20, clientY: 20 });
    firePointer(target, 'pointerup', { clientX: 20, clientY: 20 });
    expect(voice.stop).toHaveBeenCalledOnce();
    expect(conversation.send).not.toHaveBeenCalled();

    act(() => voice.onText('最终识别结果'));
    voice.state = 'idle';
    voice.partial = '';
    view.rerender(<AgentConversationComposer {...props} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('最终识别结果');
  });

  it('shows a voice failure in the existing composer notice', () => {
    voice.error = '请给腾讯云授权';
    const conversation = controller();
    render(<AgentConversationComposer agentId="pi" sessionId="voice-error" busy={false}
      micAvailable conversation={conversation} />);
    expect(screen.getByRole('alert').textContent).toContain('请给腾讯云授权');
  });

  it('restores a definitively failed send after the composer unmounts', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, nextReject) => { reject = nextReject; });
    const conversation = controller({ send: vi.fn(() => pending) });
    const first = render(
      <AgentConversationComposer agentId="pi" sessionId="unmounted-send-failure" busy={false}
        conversation={conversation} />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'recover after unmount' } });
    fireEvent.click(first.container.querySelector('button.cc-send')!);
    await waitFor(() => expect(conversation.send).toHaveBeenCalledOnce());
    first.unmount();
    await act(async () => { reject(new Error('definitive failure')); await pending.catch(() => {}); });

    render(<AgentConversationComposer agentId="pi" sessionId="unmounted-send-failure" busy={false}
      conversation={controller()} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('recover after unmount');
  });

  it('keeps mobile Enter as a newline gesture and only sends on desktop', async () => {
    const mobileConversation = controller();
    const { rerender } = render(
      <AgentConversationComposer agentId="pi" sessionId="session-1" busy={false}
        conversation={mobileConversation} />,
    );
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'two lines' } });
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    expect(mobileConversation.send).not.toHaveBeenCalled();

    const desktopConversation = controller();
    rerender(<AgentConversationComposer agentId="pi" sessionId="session-1" busy={false} desktop={true}
      conversation={desktopConversation} />);
    fireEvent.change(input, { target: { value: 'send now' } });
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    await waitFor(() => expect(desktopConversation.send).toHaveBeenCalledWith(
      'send now', expect.objectContaining({ queueHint: false }),
    ));
  });

  it('restores an unsent draft after a transient run gap without sharing it across Agent sessions', async () => {
    const conversation = controller();
    const first = render(
      <AgentConversationComposer agentId="pi" sessionId="draft-session" busy={false}
        conversation={conversation} />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep this draft' } });
    first.unmount();

    const restored = render(
      <AgentConversationComposer agentId="pi" sessionId="draft-session" busy={false}
        conversation={conversation} />,
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('keep this draft');

    restored.rerender(
      <AgentConversationComposer agentId="other-agent" sessionId="draft-session" busy={false}
        conversation={conversation} />,
    );
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(''));
  });

  it('does not let a completed send from the previous keyed session clear the new draft', async () => {
    const pending = deferred();
    const first = controller({ send: vi.fn(() => pending.promise) });
    const second = controller();
    const { container, rerender } = render(
      <AgentConversationComposer key="pi:async-session-1" agentId="pi" sessionId="async-session-1"
        busy={false} conversation={first} />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'first message' } });
    fireEvent.click(container.querySelector('button.cc-send')!);
    await waitFor(() => expect(first.send).toHaveBeenCalledOnce());

    rerender(
      <AgentConversationComposer key="pi:async-session-2" agentId="pi" sessionId="async-session-2"
        busy={false} conversation={second} />,
    );
    const nextInput = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(nextInput, { target: { value: 'keep second draft' } });
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });

    expect(nextInput.value).toBe('keep second draft');
    expect(second.send).not.toHaveBeenCalled();
  });
});

it('exposes the same guarded revert through desktop message actions and never reverts on menu open', () => {
  const { ready, restore, revertMessage, finish } = prepareRevertTest();
  try {
    const { container } = render(<AgentConversationView desktop conversation={ready} onRestoreRevertedPrompt={restore} />);
    fireEvent.click(screen.getByRole('button', {name:'更多操作'}));
    fireEvent.click(screen.getByRole('button', {name:'回退并编辑'}));
    expect(screen.getByText('项目文件会保持不变。')).toBeTruthy();
    expect(revertMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name:'取消'}));
    fireEvent.contextMenu(container.querySelector('.chat-me')!);
    expect(screen.getByRole('button', {name:'回退并编辑'})).toBeTruthy();
  } finally { finish(); }
});
