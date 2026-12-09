import { describe, expect, it, vi } from 'vitest';
import { createCodeBuddyInteractionAdapter } from '../src/agents/codebuddyInteraction.js';
import type { CodeBuddyInteractionControl } from '../src/agents/codebuddyInteraction.js';
import { serializePaneInput } from '../src/paneInput.js';
import { sendPaneMenuChoice, sendPaneQuestionResponse } from '../src/paneInput.js';
import { parsePendingPrompt } from '../src/pendingPrompt.js';
import { InteractionService } from '../src/agent-runtime/interaction.js';
import type { InteractionEvent } from '../src/agent-runtime/interactionTypes.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';
import type { HookStateRow } from '../src/agents/hookEvents.js';

// CodeBuddy's gates are read with the SAME parser Claude's are (src/pendingPrompt.ts): the cursor-marked
// numbered option list is shared, and so is the keystroke that drives it — the option's own digit. These
// fixtures are the machine's own bytes, not a transcription, because that is what this reader got wrong
// before: an invented empty-editor shape let the pane reader look correct while refusing every real send.
// Only the naming differs between providers, and one test below pins that too.
//
// Captured verbatim from a live CodeBuddy 2.156.0 pane (2026-09-21), the AskUserQuestion menu.
const realQuestionScreen = [
  "←  ☐ 颜色偏好  ✔ Submit  →",
  "",
  "喜欢红色还是蓝色？",
  "",
  "❯ 1. 红色",
  "     喜欢红色",
  "  2. 蓝色",
  "     喜欢蓝色",
  "  3. Type something",
  "  Submit",
  "",
  "",
  "  Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join('\n');


// Same pane, the multi-question review screen the digit advanced to.
const realReviewScreen = [
  "Review your answers",
  "",
  "●  喜欢红色还是蓝色？",
  "  → 红色",
  "",
  "Ready to submit your answers?",
  "",
  "❯ 1. Submit answers",
  "  2. Cancel",
  "",
  "Enter to select · Tab/Arrow keys to navigate",
].join('\n');


// Same pane, the Bash permission gate (its cursor is `>`, not `❯`).
const realPermissionScreen = [
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  " Bash command",
  "",
  "   touch /private/tmp/perm-probe-2.txt",
  "   Create empty file in /private/tmp",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  " Do you want to proceed?",
  "",
  " > 1. Yes",
  "   2. Yes, and don't ask again for session (shift + tab)",
  "   3. No, and tell CodeBuddy what to do differently (escape)",
].join('\n');

// The bottom of test_cb's live CodeBuddy 2.190.0 permission dialog. The viewport cuts off the top border.
const truncatedBoxedPermissionScreen = [
  '│   });", description: "问用户本次任务方向"                                    │',
  '│                                                                              │',
  '│ Are you sure you want to do this?                                            │',
  '│                                                                              │',
  '│ > 1. Yes                                                                     │',
  "│   2. Yes, and don't ask again this session (shift + tab)                     │",
  '│   3. No, and tell CodeBuddy what to do differently (escape)                  │',
  '│                                                                              │',
  '╰──────────────────────────────────────────────────────────────────────────────╯',
  '',
].join('\n');

// Full preview from the live dialog, with a synthetic operation and request identifiers.
const replCode = [
  'return await AskUserQuestion({',
  '  questions: [{ question: "蓝色还是绿色？", options: [',
  '    { label: "蓝色", description: "选择蓝色" }',
  '  ] }]',
  '});',
].join('\n');
const replDescription = '弹出授权测试问题';
const boxedPermissionScreen = [
  '│                                                                              │',
  '│   REPL                                                                       │',
  '│   code: "return await AskUserQuestion({                                      │',
  '│     questions: [{ question: "蓝色还是绿色？", options: [                     │',
  '│       { label: "蓝色", description: "选择蓝色" }                            │',
  '│     ] }]                                                                   │',
  `│   });", description: "${replDescription}"                                      │`,
  ...truncatedBoxedPermissionScreen.split('\n').slice(1),
].join('\n');
const codebuddyProcess = { pid: 401, startedAt: 1000, tty: '/dev/ttys002' };

function boxedPermissionHook(overrides: Partial<HookStateRow> = {}): HookStateRow {
  return {
    agent: 'codebuddy', src: 'permreq', ts: 2000, process: codebuddyProcess,
    payload: {
      hook_event_name: 'PermissionRequest', session_id: 'session-1', tool_name: 'REPL',
      tool_use_id: 'call_first', call_id: 'call_first', generation_id: 'generation_first',
      tool_input: { code: replCode, description: replDescription },
      transcript_path: '/private/user/transcript.jsonl',
    },
    ...overrides,
  };
}

const normalEditor = [
  '────────────────────────────────────────────────────────────────────────────────────────────────────────',
  '>',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────',
  '? for shortcuts  ← for agents',
].join('\n');

async function lease(runtime = new AgentRunRuntime({ newRunId: () => 'run-codebuddy' })) {
  return runtime.controller('codebuddy', async () => true).attach({
    paneId: '%1', attachmentId: 'codebuddy-hooks', sessionId: 'session-1', process: codebuddyProcess,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve };
}

// The real question menu with its cursor moved onto `row` — the machine's own shape, only the mark moved.
function questionScreenAt(screen: string, row: number): string {
  const lines = screen.split('\n').map((line) => line.replace(/^[❯>] /, '  '));
  const target = lines.findIndex((line) => new RegExp(`^  ${row}\\. `).test(line));
  if (target >= 0) lines[target] = lines[target]!.replace(/^  /, '❯ ');
  return lines.join('\n');
}

// The same picker with the model's prose inserted above its question — the part a streaming turn retypes,
// and the shape %5's picker really had (the wording is that interaction's own record).
function withProse(screen: string, prose: readonly string[]): string {
  const lines = screen.split('\n');
  const question = lines.findIndex((line) => line.includes('？'));
  return [...lines.slice(0, question), ...prose, '', ...lines.slice(question)].join('\n');
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

// A fake pane whose capture follows the keys it is sent, so a step can be verified the way a real menu is.
function menuCommands(initial: string, { moves = true }: { moves?: boolean } = {}) {
  let row = 1;
  const keys: Array<[string, string]> = [];
  return {
    keys,
    capturePlain: async () => (row === 1 ? initial : questionScreenAt(initial, row)),
    exitCopyModeIfActive: vi.fn(async () => {}),
    sendText: vi.fn(async () => {}),
    sendEnter: vi.fn(async () => {}),
    paneInfo: vi.fn(async () => ({ cursorX: 0, cursorY: 0, width: 120 })),
    sendKey: vi.fn(async (pane: string, key: string) => {
      keys.push([pane, key]);
      if (!moves) return;
      if (key === 'Down') row += 1;
      if (key === 'Up') row = Math.max(1, row - 1);
    }),
  };
}

describe('CodeBuddy Interaction adapter', () => {
  it('does not offer a desktop draft as a model option when first observing the question', async () => {
    const run = await lease();
    const screen = questionScreenAt(realQuestionScreen, 3).replace('Type something', '我的终端草稿');
    const sendChoice = vi.fn(async () => {});
    const adapter = createCodeBuddyInteractionAdapter({ capturePlain: async () => screen, sendChoice }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending.options?.map((option) => option.id)).toEqual(['choice:1', 'choice:2']);
      expect(await adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:3'] },
      })).toEqual({ status: 'rejected', reason: 'invalid_value' });
      expect(sendChoice).not.toHaveBeenCalled();
    } finally { await handle.close(); }
  });

  it.each([
    { type: 'text', text: '紫色也可以' },
    { type: 'cancel' },
  ] as const)('offers and dispatches $type from the current question', async (value) => {
    const run = await lease();
    const sendQuestionResponse = vi.fn(async () => 'sent' as const);
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => realQuestionScreen,
      sendChoice: vi.fn(async () => {}),
      sendQuestionResponse,
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending).toMatchObject({ type: 'select', intent: 'input_request', allowOther: true, canCancel: true });
      expect(await adapter.dispatchResponse(run, { interactionId: pending.id, value }))
        .toEqual({ status: 'accepted' });
      expect(sendQuestionResponse).toHaveBeenCalledOnce();
    } finally { await handle.close(); }
  });

  it.each([
    ['the paste lands in the focused editor', '紫色也可以', 'sent', ['Down', 'Down', 'Enter']],
    ['the paste was swallowed', '', 'unknown', ['Down', 'Down']],
    ['the editor already has a local draft', 'local draft', 'conflict', ['Down', 'Down']],
  ])('commits a free-text answer only when %s', async (_name, value, outcome, keys) => {
    let row = 1;
    let pasted = false;
    const sent: string[] = [];
    const commands = {
      exitCopyModeIfActive: async () => {},
      capturePlain: async () => row === 0 ? realReviewScreen : row < 3 ? questionScreenAt(realQuestionScreen, row)
        : questionScreenAt(realQuestionScreen, 3).replace('❯ 3. Type something',
          value === 'local draft' || pasted ? `❯ 3. ${value}` : '❯ 3.'),
      sendText: async (_pane: string, _text: string, beforeWrite?: () => Promise<void>) => {
        await beforeWrite?.();
        pasted = true;
      },
      sendEnter: async () => { sent.push('Enter'); row = 0; },
      sendKey: async (_pane: string, key: string) => { sent.push(key); if (key === 'Down') row++; },
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'text', text: '紫色也可以' }, () => true)).toBe(outcome);
    expect(sent).toEqual(keys);
    expect(pasted).toBe(outcome !== 'conflict');
  });

  it('does not send Escape to a different question', async () => {
    const commands = menuCommands(realQuestionScreen.replace('喜欢红色还是蓝色？', '是否继续？'));
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'cancel' }, () => true)).toBe('conflict');
    expect(commands.keys).toEqual([]);
  });

  it('sends Escape once to the current question and leaves normal input alone', async () => {
    let screen = realQuestionScreen;
    const keys: string[] = [];
    const commands = {
      ...menuCommands(realQuestionScreen),
      capturePlain: async () => screen,
      sendKey: async (_pane: string, key: string) => { keys.push(key); screen = normalEditor; },
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'cancel' }, () => true)).toBe('sent');
    expect(keys).toEqual(['Escape']);
    expect(commands.sendText).not.toHaveBeenCalled();
    expect(commands.sendEnter).not.toHaveBeenCalled();
  });

  it('keeps cancellation unknown when one partial redraw briefly obscures a still-open question', async () => {
    let afterEscape = false;
    let frames = 0;
    const commands = {
      ...menuCommands(realQuestionScreen),
      capturePlain: async () => afterEscape && ++frames === 1 ? '喜欢红色还是蓝色？' : realQuestionScreen,
      sendKey: async () => { afterEscape = true; },
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'cancel' }, () => true)).toBe('unknown');
    expect(frames).toBeGreaterThan(1);
  });

  it('verifies the pasted answer after a transient incomplete frame', async () => {
    const selected = questionScreenAt(realQuestionScreen, 3).replace('❯ 3. Type something', '❯ 3.');
    let screen = selected;
    let afterPaste = false;
    const commands = {
      ...menuCommands(realQuestionScreen),
      capturePlain: async () => {
        if (!afterPaste) return screen;
        afterPaste = false;
        return '喜欢红色还是蓝色？';
      },
      sendText: async (_pane: string, text: string, beforeWrite?: () => Promise<void>) => {
        await beforeWrite?.();
        afterPaste = true;
        screen = selected.replace('❯ 3.', `❯ 3. ${text}`);
      },
      sendEnter: async () => { screen = realReviewScreen; },
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'text', text: '绿色' }, () => true)).toBe('sent');
  });

  it('reports unknown if the native editor stays focused after Enter', async () => {
    let screen = questionScreenAt(realQuestionScreen, 3).replace('❯ 3. Type something', '❯ 3.');
    const commands = {
      ...menuCommands(realQuestionScreen),
      capturePlain: async () => screen,
      sendText: async (_pane: string, text: string, beforeWrite?: () => Promise<void>) => {
        await beforeWrite?.();
        screen = screen.replace('❯ 3.', `❯ 3. ${text}`);
      },
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'text', text: '紫色' }, () => true)).toBe('unknown');
    expect(commands.sendEnter).toHaveBeenCalledOnce();
  });

  it('rejects a wide answer before pasting it into a narrow native editor', async () => {
    const screen = questionScreenAt(realQuestionScreen, 3).replace('❯ 3. Type something', '❯ 3.');
    const commands = {
      ...menuCommands(realQuestionScreen),
      capturePlain: async () => screen,
      paneInfo: async () => ({ width: 22 }),
    };
    expect(await sendPaneQuestionResponse(commands, '%1', parsePendingPrompt(realQuestionScreen)!,
      { type: 'text', text: '用中文写一个超过这里宽度的答案' }, () => true)).toBe('conflict');
    expect(commands.sendText).not.toHaveBeenCalled();
  });

  it('uses the selected option after a redraw changed only the descriptions and preceding prose', async () => {
    const expected = parsePendingPrompt(realQuestionScreen)!;
    const redraw = withProse(realQuestionScreen.replace('     喜欢红色', '     红色的描述已更新'), ['新的说明']);
    const commands = menuCommands(redraw);
    expect(await sendPaneMenuChoice(commands, '%1', '2', expected)).toBe('sent');
    expect(commands.keys).toEqual([['%1', 'Down'], ['%1', 'Enter']]);
  });

  it('rejects safely when a different question appeared before choosing an option', async () => {
    const expected = parsePendingPrompt(realQuestionScreen)!;
    const commands = menuCommands(realQuestionScreen.replace('喜欢红色还是蓝色？', '选择包装？'));
    expect(await sendPaneMenuChoice(commands, '%1', '2', expected)).toBe('conflict');
    expect(commands.keys).toEqual([]);
  });

  it('reads the real question menu, with the answers the model actually offered', async () => {
    const run = await lease();
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => realQuestionScreen, sendChoice: vi.fn(async () => {}),
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    const pending = handle.checkpoint.pending[0];
    expect(pending).toMatchObject({
      type: 'select',
      prompt: '喜欢红色还是蓝色？',
      options: [
        { id: 'choice:1', label: '红色 — 喜欢红色' },
        { id: 'choice:2', label: '蓝色 — 喜欢蓝色' },
      ],
    });
    // "Type something" / "Chat about this" / the Submit row are the TUI's own furniture, never answers,
    // and the interaction carries this provider's name so it cannot be mistaken for another Agent's gate.
    expect(pending?.options).toHaveLength(2);
    expect(pending?.id).toMatch(/^codebuddy-prompt:/);
    await handle.close();
  });

  it('shows a terminal-only card for the live checkbox question without a numbered cursor', async () => {
    // CodeBuddy 2.190.0 runs this picker with checkbox markers and no visible cursor on a numbered row.
    const checkboxScreen = [
      '────────────────────────────────',
      '←  ☐ Colors  ✔ Submit  →',
      '',
      'Which colors do you want?',
      '',
      '☐ 1. Red',
      '     Select the color Red',
      '☐ 2. Blue',
      '     Select the color Blue',
      '☐ 3. Green',
      '     Select the color Green',
      '☐ 4. Type something',
      '  Submit',
      '',
      '  Chat about this',
      '',
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ].join('\n');
    const run = await lease();
    let screen = checkboxScreen;
    const events = vi.fn();
    const sendChoice = vi.fn();
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => screen, sendChoice,
    }, 10);
    const handle = await adapter.observeNative(run, events);
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending).toMatchObject({ type: 'local_only', prompt: 'Which colors do you want?' });
      expect(pending.options).toBeUndefined();
      expect(await adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:1'] },
      })).toEqual({ status: 'rejected', reason: 'local_only' });
      expect(sendChoice).not.toHaveBeenCalled();
      screen = `${checkboxScreen}\n${normalEditor}`;
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({
        type: 'resolved', interactionId: pending.id,
      })));
    } finally { await handle.close(); }
  });

  it('reads the permission gate, whose cursor is `>` rather than `❯`', async () => {
    const run = await lease();
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => realPermissionScreen, sendChoice: vi.fn(async () => {}),
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    const pending = handle.checkpoint.pending[0];
    expect(pending?.type).toBe('select');
    expect(pending?.prompt).toContain('Do you want to proceed?');
    expect(pending?.options?.map((option) => option.label)).toEqual([
      'Yes',
      "Yes, and don't ask again for session (shift + tab)",
      'No, and tell CodeBuddy what to do differently (escape)',
    ]);
    await handle.close();
  });

  // Which key answers a CodeBuddy menu depends on the screen — measured against live panes on 2.156.0, each
  // shape on its own so one screen's success can never be credited to another:
  //
  //   AskUserQuestion picker  the digit is IGNORED (sent repeatedly, and as a literal), `↓` moves the cursor,
  //                           Enter selects
  //   review screen           the digit works AND `↓`/`↑` + Enter work
  //   permission gate         the digit works (`1` approved the command and it really ran)
  it.each([
    ['the question, cursor already on the answer', realQuestionScreen, '红色'],
    ['the review screen, cursor already on Submit', realReviewScreen, 'Submit answers'],
  ])('answers %s by pressing Enter on it', async (_label, screen, first) => {
    const run = await lease();
    const commands = menuCommands(screen);
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: commands.capturePlain,
      sendChoice: (pane, choice) => sendPaneMenuChoice(commands, pane, choice),
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending.options?.[0]?.label).toContain(first);
      const gate = deferred<void>();
      const preceding = serializePaneInput('%1', () => gate.promise);
      const response = adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:1'] },
      });
      await Promise.resolve();
      expect(commands.keys).toEqual([]); // waits for the shared pane critical section
      gate.resolve(); await preceding;
      expect(await response).toEqual({ status: 'accepted' });
      expect(commands.keys).toEqual([['%1', 'Enter']]);
      expect(commands.sendText).not.toHaveBeenCalled();
      expect(commands.sendEnter).not.toHaveBeenCalled();
    } finally { await handle.close(); }
  });

  it.each([
    ['plain', realPermissionScreen],
    ['boxed', boxedPermissionScreen],
  ])('answers the %s permission gate with its digit, the key that names the row', async (_label, screen) => {
    const run = await lease();
    const commands = menuCommands(screen);
    const control = {
      capturePlain: commands.capturePlain,
      sendChoice: (...args: Parameters<CodeBuddyInteractionControl['sendChoice']>) => (
        sendPaneMenuChoice(commands, ...args)
      ),
      readPermissionRequest: () => boxedPermissionHook(),
      verifyPermissionProcess: async () => true,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0];
      expect(pending).toMatchObject({ type: 'select', options: [
        { id: 'choice:1', label: 'Yes' },
        { id: 'choice:2', label: expect.stringMatching(/^Yes,/) },
        { id: 'choice:3', label: expect.stringMatching(/^No,/) },
      ] });
      expect(await adapter.dispatchResponse(run, {
        interactionId: pending!.id, value: { type: 'selection', optionIds: ['choice:1'] },
      })).toEqual({ status: 'accepted' });
      // The gate takes the digit, and the digit is what it should get: it names the row instead of walking
      // to it, so on a gate — where the wrong row means approving something else — a misread cursor can
      // never change which answer is committed.
      expect(commands.keys).toEqual([['%1', '1']]);
    } finally { await handle.close(); }
  });

  it('projects the complete operation through the shared Interaction service', async () => {
    const runtime = new AgentRunRuntime({ newRunId: () => 'run-codebuddy' });
    const run = await lease(runtime);
    const control = {
      capturePlain: async () => boxedPermissionScreen,
      sendChoice: async () => {},
      readPermissionRequest: () => boxedPermissionHook(),
      verifyPermissionProcess: async () => true,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const service = new InteractionService({ runs: runtime, adapters: { codebuddy: adapter } });
    const live = await service.open(run, () => {});
    try {
      expect(live.pending[0]).toMatchObject({
        intent: 'permission_approval', type: 'select',
        details: [
          { kind: 'context', type: 'text', text: 'REPL' },
          { kind: 'reason', type: 'text', text: '弹出授权测试问题' },
          { kind: 'command', type: 'code', text: replCode },
        ],
      });
      expect(JSON.stringify(live.pending)).not.toMatch(/call_first|generation_first|transcript\.jsonl/);
    } finally { await live.close(); }
  });

  it.each([
    ['missing request', boxedPermissionScreen, null],
    ['different process', boxedPermissionScreen, boxedPermissionHook({ process: { ...codebuddyProcess, startedAt: 900 } })],
    ['different session', boxedPermissionScreen, boxedPermissionHook({ payload: { ...boxedPermissionHook().payload, session_id: 'session-2' } })],
    ['unsupported tool', boxedPermissionScreen, boxedPermissionHook({ payload: { ...boxedPermissionHook().payload, tool_name: 'Edit' } })],
    ['ambiguous request id', boxedPermissionScreen, boxedPermissionHook({ payload: { ...boxedPermissionHook().payload, call_id: 'call_other' } })],
    ['different operation', boxedPermissionScreen.replace('蓝色还是绿色', '白色还是黄色'), boxedPermissionHook()],
    ['missing operation prefix', truncatedBoxedPermissionScreen.replace('问用户本次任务方向', replDescription), boxedPermissionHook()],
    ['credential in operation', boxedPermissionScreen.replace(replDescription, 'apiKey=synthetic-secret'), boxedPermissionHook({
      payload: { ...boxedPermissionHook().payload, tool_input: { code: replCode, description: 'apiKey=synthetic-secret' } },
    })],
    ['quoted credential key', boxedPermissionScreen.replace(replDescription, '"Authorization": "Bearer synthetic-secret"'), boxedPermissionHook({
      payload: { ...boxedPermissionHook().payload, tool_input: { code: replCode, description: '"Authorization": "Bearer synthetic-secret"' } },
    })],
  ] as const)('keeps boxed approval in the terminal for %s', async (_label, screen, hook) => {
    const run = await lease();
    const sendChoice = vi.fn(async () => {});
    const control = {
      capturePlain: async () => screen, sendChoice,
      readPermissionRequest: () => hook,
      verifyPermissionProcess: async () => true,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending).toMatchObject({ type: 'local_only' });
      expect(pending.details).toBeUndefined();
      expect(pending.options).toBeUndefined();
      await expect(adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:1'] },
      })).resolves.toEqual({ status: 'rejected', reason: 'local_only' });
      expect(sendChoice).not.toHaveBeenCalled();
    } finally { await handle.close(); }
  });

  it('does not send the digit if the foreground process generation cannot be reverified', async () => {
    const run = await lease();
    const commands = menuCommands(boxedPermissionScreen);
    const control = {
      capturePlain: commands.capturePlain,
      sendChoice: (...args: Parameters<CodeBuddyInteractionControl['sendChoice']>) => (
        sendPaneMenuChoice(commands, ...args)
      ),
      readPermissionRequest: () => boxedPermissionHook(),
      verifyPermissionProcess: async () => false,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      await expect(adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:1'] },
      })).resolves.toEqual({ status: 'rejected', reason: 'temporarily_unavailable' });
      expect(commands.keys).toEqual([]);
    } finally { await handle.close(); }
  });

  it('opens a remotely actionable card after the matching request arrives', async () => {
    const run = await lease();
    let hook: HookStateRow | null = null;
    const events = vi.fn();
    const control = {
      capturePlain: async () => boxedPermissionScreen,
      sendChoice: async () => {},
      readPermissionRequest: () => hook,
      verifyPermissionProcess: async () => true,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 10);
    const handle = await adapter.observeNative(run, events);
    try {
      expect(handle.checkpoint.pending[0]?.type).toBe('local_only');
      hook = boxedPermissionHook();
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({
        type: 'opened', interaction: expect.objectContaining({ type: 'select', intent: 'permission_approval' }),
      })));
    } finally { await handle.close(); }
  });

  it('does not send the digit if the request is replaced with an identical preview during dispatch', async () => {
    const run = await lease();
    let hook = boxedPermissionHook();
    let captures = 0;
    const commands = {
      ...menuCommands(boxedPermissionScreen),
      capturePlain: async () => {
        if (++captures === 3) hook = boxedPermissionHook({
          payload: { ...hook.payload, tool_use_id: 'call_second', call_id: 'call_second' },
        });
        return boxedPermissionScreen;
      },
    };
    const control = {
      capturePlain: commands.capturePlain,
      sendChoice: (...args: Parameters<CodeBuddyInteractionControl['sendChoice']>) => (
        sendPaneMenuChoice(commands, ...args)
      ),
      readPermissionRequest: () => hook,
      verifyPermissionProcess: async () => true,
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending.type).toBe('select');
      await expect(adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:1'] },
      })).resolves.toEqual({ status: 'rejected', reason: 'temporarily_unavailable' });
      expect(commands.keys).toEqual([]);
    } finally { await handle.close(); }
  });

  it('does not answer a replacement boxed permission with the same title and choices', async () => {
    const expected = parsePendingPrompt(boxedPermissionScreen)!;
    const commands = menuCommands(boxedPermissionScreen.replace(replDescription, '询问另一件事'));
    await expect(sendPaneMenuChoice(commands, '%1', '1', expected)).resolves.toBe('conflict');
    expect(commands.keys).toEqual([]);
  });

  it.each([
    ['the question menu', realQuestionScreen],
    ['the review screen', realReviewScreen],
  ])('walks the cursor to the chosen option on %s, whose digit it ignores', async (_label, screen) => {
    const run = await lease();
    // The real screen with the cursor on row 1; the answer asked for is the second row.
    const commands = menuCommands(questionScreenAt(screen, 1));
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: commands.capturePlain,
      sendChoice: (pane, choice) => sendPaneMenuChoice(commands, pane, choice),
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(await adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:2'] },
      })).toEqual({ status: 'accepted' });
      expect(commands.keys).toEqual([['%1', 'Down'], ['%1', 'Enter']]);
    } finally { await handle.close(); }
  });

  it('reports a failure rather than claiming success when the menu does not move', async () => {
    const run = await lease();
    // A menu that ignores the arrows: the sender must not press Enter on the WRONG row.
    const commands = menuCommands(questionScreenAt(realQuestionScreen, 1), { moves: false });
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: commands.capturePlain,
      sendChoice: (pane, choice) => sendPaneMenuChoice(commands, pane, choice),
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(await adapter.dispatchResponse(run, {
        interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:2'] },
      })).toEqual({ status: 'rejected', reason: 'temporarily_unavailable' });
      expect(commands.keys).not.toContainEqual(['%1', 'Enter']);
    } finally { await handle.close(); }
  });

  it('refuses an option the gate is not offering', async () => {
    const run = await lease();
    const sendChoice = vi.fn(async () => {});
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => realQuestionScreen, sendChoice,
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    const pending = handle.checkpoint.pending[0]!;
    await expect(adapter.dispatchResponse(run, {
      interactionId: pending.id, value: { type: 'selection', optionIds: ['choice:7'] },
    })).resolves.toEqual({ status: 'rejected', reason: 'invalid_value' });
    expect(sendChoice).not.toHaveBeenCalled();
    await handle.close();
  });

  // CodeBuddy fires no Hook when a gate is answered, so its permission row can outlive the menu.
  it.each([
    ['running with an interrupt hint', [
      '● Bash(sleep 90)',
      '  ⎿  ...running 49s ago(ctrl+b to background execution)',
      '✹ Mimicking… (esc to interrupt)',
      normalEditor,
    ].join('\n')],
    ['running in Auto mode without having shown a permission menu', [
      '● Bash(sleep 90)',
      '  ⎿  ...running 49s ago(ctrl+b to background execution)',
      normalEditor.replace('? for shortcuts', '⏵⏵ auto mode on'),
    ].join('\n')],
    ['asking an ordinary question in the conversation', [
      '● 接下来要先检查日志吗？',
      normalEditor,
    ].join('\n')],
    ['a previous boxed permission is above the current editor', `${boxedPermissionScreen}\n${normalEditor}`],
    ['the screen capture is empty', ''],
  ])('has no pending interaction with stale permission while %s', async (_label, screen) => {
    const run = await lease();
    const control = {
      capturePlain: async () => screen,
      pendingKind: () => 'permission',
      sendChoice: async () => {},
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      expect(handle.checkpoint.pending).toEqual([]);
    } finally { await handle.close(); }
  });

  it('resolves a real permission menu when it leaves the screen while the permission row is stale', async () => {
    const run = await lease();
    let screen = realPermissionScreen;
    const control = {
      capturePlain: async () => screen,
      pendingKind: () => 'permission',
      sendChoice: async () => {},
    };
    const adapter = createCodeBuddyInteractionAdapter(control, 10);
    const events = vi.fn();
    const handle = await adapter.observeNative(run, events);
    try {
      const pending = handle.checkpoint.pending[0]!;
      expect(pending.type).toBe('select');
      screen = normalEditor;
      await vi.waitFor(() => expect(events.mock.calls).toEqual([[{
        type: 'resolved', interactionId: pending.id, sourceCursor: expect.any(String),
      }]]));
    } finally { await handle.close(); }
  });

  // The live sequence that left pane %5 stuck on its review screen (2026-09-21): the review card was up, the
  // phone left, and by the time it reconnected the pane was back on the question menu — which retired the
  // review card as "already answered, off screen". Answering that question advanced the pane to the SAME
  // review screen, and because that screen's shape is identical every time it carried the id of the card the
  // service had just retired. The service refused the re-opened id and failed the whole observation closed, so
  // the phone was left with no card at all while the pane waited for a Submit nobody could press.
  it('surfaces the review screen again after answering, though its shape was just retired', async () => {
    const runtime = new AgentRunRuntime({ newRunId: () => 'run-codebuddy' });
    const run = await runtime.controller('codebuddy', async () => true).attach({
      paneId: '%5', attachmentId: 'codebuddy-hooks', sessionId: 'session-1', process: { pid: 401 },
    });
    let screen = realReviewScreen;
    const adapter = createCodeBuddyInteractionAdapter({
      capturePlain: async () => screen, sendChoice: async () => {},
    }, 20);
    const service = new InteractionService({ runs: runtime, adapters: { codebuddy: adapter } });

    const first = await service.open(run, () => {});
    expect(first.pending.map((item) => item.prompt)).toEqual([
      expect.stringContaining('Ready to submit your answers?'),
    ]);
    await first.close();

    screen = realQuestionScreen;
    const events: InteractionEvent[] = [];
    const second = await service.open(run, (event) => { events.push(event); });
    const question = second.pending[0]!;
    expect(question.prompt).toContain('喜欢红色还是蓝色？');

    // Answering the question is what advances this pane to its review screen.
    expect(await service.respond(run, {
      interactionId: question.id, resolutionToken: question.resolutionToken,
      value: { type: 'selection', optionIds: ['choice:1'] },
    })).toEqual({ status: 'accepted' });
    screen = realReviewScreen;

    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      type: 'opened',
      interaction: expect.objectContaining({
        prompt: expect.stringContaining('Ready to submit your answers?'),
      }),
    })), { timeout: 2_000 });
    await second.close();
  });
});
