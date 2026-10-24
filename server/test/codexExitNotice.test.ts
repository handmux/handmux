import { describe, expect, it } from 'vitest';
import { codexExitNoticeSessionId } from '../src/agents/codexExitNotice.js';
const ID = '12345678-1234-1234-1234-123456789abc';
const OTHER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
describe('fresh native Codex exit notice', () => {
  it.each([
    `To continue this session, run codex resume ${ID}\r\n`,
    `To continue this session, run:\n  codex resume ${ID}\n`,
    `Disconnected from this task. Any running work continues.\r\nTo reconnect, run:\r\n  codex resume ${ID}\r\n`,
    `To continue this session, run codex resume, then select My task (${ID})\n`,
  ])('accepts the full native notice %j', (text) => {
    expect(codexExitNoticeSessionId([Buffer.from(text)])).toBe(ID);
  });
  it('takes the final picker UUID while ignoring UUIDs in its title', () => {
    expect(codexExitNoticeSessionId([Buffer.from(
      `To continue this session, run codex resume, then select 调查 (${OTHER}) (${ID})\n`,
    )])).toBe(ID);
  });
  it('never crosses a hard logical-line boundary to complete a UUID', () => {
    for (let split = 1; split < ID.length; split += 1) {
      const wrapped = `${ID.slice(0, split)}\n${ID.slice(split)}`;
      for (const notice of [
        `To continue this session, run codex resume ${wrapped}\n`,
        `To continue this session, run codex resume, then select 调查 (${wrapped})\n`,
      ]) expect(codexExitNoticeSessionId([Buffer.from(notice)])).toBeNull();
    }
  });
  it('enforces complete capture budgets without treating a frame as a native line boundary', () => {
    const notice = `To reconnect, run:\n codex resume ${ID}\n`;
    expect(codexExitNoticeSessionId([Buffer.from('shutdown status'), Buffer.from(notice)])).toBeNull();
    expect(codexExitNoticeSessionId([Buffer.alloc(256 * 1024), Buffer.from(notice)])).toBeNull();
    expect(codexExitNoticeSessionId(Array.from({ length: 4097 }, () => Buffer.from(notice)))).toBeNull();
  });
  it('handles split UTF8/ANSI notices using actual line boundaries', () => {
    const text = `Disconnected from this task.\r\n\x1b[36mTo reconnect, run:\r\n  codex resume ${ID}\x1b[39m\r\n`;
    expect(codexExitNoticeSessionId([Buffer.from('old TUI status'), ...[...Buffer.from(text)].map((b) => Buffer.from([b]))])).toBe(ID);
  });
  it('does not turn an embedded notice into native output by changing transport frame boundaries', () => {
    const text = `model says To reconnect, run:\n codex resume ${ID}\n`;
    expect(codexExitNoticeSessionId([Buffer.from(text)])).toBeNull();
    expect(codexExitNoticeSessionId([Buffer.from('model says '), Buffer.from(text.slice('model says '.length))])).toBeNull();
    expect(codexExitNoticeSessionId([...Buffer.from(text)].map((byte) => Buffer.from([byte])))).toBeNull();
  });
  it.each([
    `codex resume ${ID}\n`, `model says To reconnect, run:\n codex resume ${ID}\n`,
    `Session ID: ${ID}\n`, `To reconnect, run:\n codex --remote unix:///other resume ${ID}\n`,
    `To reconnect, run:\n codex resume ${ID}`,
    `To reconnect, run:\n codex resume ${ID}\nTo reconnect, run:\n codex resume ${OTHER}\n`,
  ])('rejects unrelated, incomplete or ambiguous evidence %j', (text) => {
    expect(codexExitNoticeSessionId([Buffer.from(text)])).toBeNull();
  });
});
