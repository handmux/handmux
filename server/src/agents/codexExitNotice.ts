const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const DIRECT = new RegExp(`(?:^|\\n)[ \\t]*(?:To continue this session|To reconnect),? run:?[ \\t]*(?:\\n[ \\t]*)?codex resume[ \\t]+(${UUID})[ \\t]*(?=\\n)`, 'gi');
const PICKER = new RegExp(`(?:^|\\n)[ \\t]*To continue this session, run codex resume, then select [^\\n]+\\((${UUID})\\)[ \\t]*(?=\\n)`, 'gi');
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

// Only the fresh bytes armed at the control connection's C-c %end may reach this parser.
// Transport framing is arbitrary. Concatenate first, then accept only complete native lines.
export function codexExitNoticeSessionId(frames: readonly Buffer[] | null): string | null {
  if (!frames?.length || frames.length > 4096) return null;
  const candidates = new Set<string>();
  const collect = (bytes: Buffer): void => {
    const plain = bytes.toString('utf8').replace(OSC, '').replace(CSI, '').replace(/\r\n?/g, '\n');
    for (const expression of [DIRECT, PICKER]) {
      expression.lastIndex = 0;
      for (const match of plain.matchAll(expression)) candidates.add(match[1]!.toLowerCase());
    }
  };
  const all = Buffer.concat(frames);
  if (all.length > 256 * 1024) return null;
  collect(all);
  return candidates.size === 1 ? [...candidates][0]! : null;
}
