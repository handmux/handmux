import { describe, expect, it, vi } from 'vitest';
import { createClaudeInteractionAdapter } from '../src/agents/claudeInteraction.js';
import { sendPaneMenuChoice, sendPaneQuestionResponse, serializePaneInput } from '../src/paneInput.js';
import { parsePendingPrompt } from '../src/pendingPrompt.js';
import { AgentRunRuntime } from '../src/agent-runtime/run.js';

async function lease() {
  const runtime = new AgentRunRuntime({ newRunId: () => 'run-claude' });
  return runtime.controller('claude', async () => true).attach({
    paneId: '%1', attachmentId: 'claude-hooks', sessionId: 'session-1', process: { pid: 101 },
  });
}

const menu = ['Pick one', '❯ 1. Continue', '  2. Cancel', 'Esc to cancel'].join('\n');
const question = [
  '☐ Scope', '', 'Proceed?', '❯ 1. Yes', '  2. No', '  3. Type something.', '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

// The model picker the way the pane draws it, with the cursor on `row`; the fake follows the keys it is sent
// so a walk can be verified the way a real menu verifies it.
function modelMenuAt(row: number): string {
  return ['Select model', ...['1. Default', '2. Sonnet'].map((line, index) => (
    index + 1 === row ? `❯ ${line}` : `  ${line}`
  )), 'Enter to confirm · Esc to cancel'].join('\n');
}

function modelMenuCommands() {
  let row = 1;
  const keys: Array<[string, string]> = [];
  return {
    keys,
    capturePlain: async () => modelMenuAt(row),
    exitCopyModeIfActive: vi.fn(async () => {}),
    sendText: vi.fn(async () => {}),
    sendEnter: vi.fn(async () => {}),
    sendKey: vi.fn(async (pane: string, key: string) => {
      keys.push([pane, key]);
      if (key === 'Down') row += 1;
      if (key === 'Up') row = Math.max(1, row - 1);
    }),
  };
}

describe('Claude Interaction adapter', () => {
  it('normalizes a terminal choice and dispatches it through the shared pane control', async () => {
    const run = await lease();
    const sendChoice = vi.fn(async () => {});
    const adapter = createClaudeInteractionAdapter({
      capturePlain: vi.fn(async () => menu), sendChoice,
    }, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    const pending = handle.checkpoint.pending[0];
    expect(pending).toMatchObject({
      type: 'select', prompt: 'Pick one',
      options: [{ id: 'choice:1' }, { id: 'choice:2' }],
    });
    await expect(adapter.dispatchResponse(run, {
      interactionId: pending!.id,
      value: { type: 'selection', optionIds: ['choice:1'] },
    })).resolves.toEqual({ status: 'accepted' });
    expect(sendChoice).toHaveBeenCalledWith('%1', '1', expect.objectContaining({ title: 'Pick one' }), expect.any(Function));
    await handle.close();
  });

  it.each([
    ['faint placeholder', '\x1b[7mT\x1b[0;2mype something.\x1b[0m', 'sent'],
    ['local text that spells the placeholder', '\x1b[7mT\x1b[0mype something.', 'conflict'],
  ])('types in an empty Claude editor and preserves %s appropriately', async (_label, nativeOther, outcome) => {
    let row = 1;
    let submitted = false;
    const keys: string[] = [];
    let value = nativeOther;
    const capture = () => submitted ? '❯\n? for shortcuts' : question.replace(/[❯ ] (\d)\. (.+)/g, (_line, number, label) => (
      `${row === Number(number) ? '❯' : ' '} ${number}. ${row === 3 && number === '3' ? value : label}`
    ));
    const commands = {
      capturePlain: async () => capture().replace(/\x1b\[[\d;]*m/g, ''),
      captureStyled: async () => capture(),
      exitCopyModeIfActive: async () => {},
      sendKey: async (_pane: string, key: string) => { keys.push(key); if (key === 'Down') row++; },
      sendText: async (_pane: string, text: string, beforeWrite?: () => Promise<void>) => {
        await beforeWrite?.();
        keys.push('paste');
        value = text;
      },
      sendEnter: async () => { keys.push('Enter'); submitted = true; },
    };
    const parsed = parsePendingPrompt(question)!;
    expect(parsed.kind).toBe('question');
    expect(await sendPaneQuestionResponse(commands, '%1', parsed, { type: 'text', text: 'More detail' }, () => true)).toBe(outcome);
    expect(keys).toEqual(outcome === 'sent' ? ['Down', 'Down', 'paste', 'Enter'] : ['Down', 'Down']);
  });

  // Claude's own picker takes a digit, but only to MOVE the highlight — its bundle (2.1.278) sends `1`-`9`
  // through the same `nme` that ↑/↓ use, and commits only on `return`. So the answer is delivered the way its
  // footer advertises: walk to the option, then Enter. (Measured live on CodeBuddy, whose picker ignores the
  // digit outright; the shared sender is the same code for both.)
  it('walks the model picker to the answer and presses Enter, not a digit or a paste', async () => {
    const run = await lease();
    const commands = modelMenuCommands();
    const adapter = createClaudeInteractionAdapter({
      capturePlain: commands.capturePlain,
      sendChoice: (pane, choice) => sendPaneMenuChoice(commands, pane, choice),
    }, 1000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      const gate = deferred<void>();
      const preceding = serializePaneInput('%1', () => gate.promise);
      const response = adapter.dispatchResponse(run, {
        interactionId: handle.checkpoint.pending[0]!.id,
        value: { type: 'selection', optionIds: ['choice:2'] },
      });
      await Promise.resolve();
      expect(commands.keys).toEqual([]); // waits for the shared pane critical section
      gate.resolve(); await preceding;
      expect(await response).toEqual({ status: 'accepted' });
      expect(commands.exitCopyModeIfActive).toHaveBeenCalledWith('%1');
      expect(commands.keys).toEqual([['%1', 'Down'], ['%1', 'Enter']]);
      expect(commands.sendText).not.toHaveBeenCalled();
      expect(commands.sendEnter).not.toHaveBeenCalled();
    } finally { await handle.close(); }
  });

  it.each(['10', 'Enter', '2\n'])('refuses invalid choice key sequences (%s)', (choice) => {
    const commands = modelMenuCommands();
    expect(() => sendPaneMenuChoice(commands, '%1', choice)).toThrow('single option digit');
    expect(commands.exitCopyModeIfActive).not.toHaveBeenCalled();
    expect(commands.keys).toEqual([]);
  });

  it('has no pending interaction when a stale permission row has no matching menu', async () => {
    const run = await lease();
    const control = {
      capturePlain: async () => '❯\n  ? for shortcuts',
      pendingKind: () => 'permission',
      sendChoice: async () => {},
    };
    const adapter = createClaudeInteractionAdapter(control, 1_000);
    const handle = await adapter.observeNative(run, () => {});
    try {
      expect(handle.checkpoint.pending).toEqual([]);
    } finally { await handle.close(); }
  });

  it('keeps last-good pending through one failure, then degrades and cancels stale state', async () => {
    const run = await lease();
    const firstFailure = deferred<string>();
    const secondFailure = deferred<string>();
    const capture = vi.fn()
      .mockResolvedValueOnce(menu)
      .mockReturnValueOnce(firstFailure.promise)
      .mockReturnValueOnce(secondFailure.promise)
      .mockResolvedValue('');
    const health = vi.fn();
    const events: Array<{ type: string; reason?: string }> = [];
    const adapter = createClaudeInteractionAdapter({
      capturePlain: capture, sendChoice: vi.fn(async () => {}),
    }, 5, health);
    const handle = await adapter.observeNative(run, (event) => { events.push(event); });
    expect(handle.checkpoint.pending).toHaveLength(1);

    await vi.waitFor(() => expect(capture.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(events).toEqual([]);
    expect(health).not.toHaveBeenCalledWith('degraded', expect.anything());
    firstFailure.reject(new Error('/Users/private/provider.sock capture failed once'));
    await vi.waitFor(() => expect(capture.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(events).toEqual([]);
    expect(health).not.toHaveBeenCalledWith('degraded', expect.anything());
    secondFailure.reject(new Error('/Users/private/provider.sock capture failed twice'));

    await vi.waitFor(() => expect(events).toContainEqual({
      type: 'cancelled', sourceCursor: expect.any(String),
      interactionId: handle.checkpoint.pending[0]!.id, reason: 'temporarily_unavailable',
    }));
    expect(health).toHaveBeenCalledWith('degraded', 'Interaction polling is temporarily unavailable');
    expect(JSON.stringify(health.mock.calls)).not.toContain('/Users/private');
    await vi.waitFor(() => expect(health).toHaveBeenCalledWith('ready'));
    await handle.close();
  });
});
