// 把 `git diff` 的 unified 文本解析成 [{ path, hunks: [{ header, lines: [{type,text}] }] }]。
// type: 'add'(+) | 'del'(-) | 'ctx'(空格)。文件头杂项(index/---/+++)忽略。
// 纯函数,无副作用,供 DiffView 渲染。
export type GitDiffLineType = 'add' | 'del' | 'ctx';

export interface GitDiffLine {
  type: GitDiffLineType;
  text: string;
}

export interface GitDiffHunk {
  header: string;
  lines: GitDiffLine[];
}

export interface GitDiffFile {
  path: string;
  hunks: GitDiffHunk[];
}

export function parseDiff(text: string | null | undefined): GitDiffFile[] {
  if (!text) return [];
  const files: GitDiffFile[] = [];
  let file: GitDiffFile | null = null;
  let hunk: GitDiffHunk | null = null;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git')) {
      // "diff --git a/<path> b/<path>" — 取 b 侧路径作为文件名。
      const match = raw.match(/ b\/(.*)$/);
      file = { path: match?.[1] ?? raw.slice(11), hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('@@')) {
      hunk = { header: raw, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue; // 文件头部杂项(index/---/+++) 跳过
    const prefix = raw[0];
    if (prefix === '+') hunk.lines.push({ type: 'add', text: raw.slice(1) });
    else if (prefix === '-') hunk.lines.push({ type: 'del', text: raw.slice(1) });
    else if (prefix === ' ') hunk.lines.push({ type: 'ctx', text: raw.slice(1) });
    // '\'(No newline at end of file) 等忽略
  }
  return files;
}

// Number each side independently. In particular a removed line never advances the new side.
export function numberHunk(hunk: GitDiffHunk) {
  const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
  let old = Number(start?.[1]);
  let next = Number(start?.[2]);
  return hunk.lines.map(line => ({
    ...line,
    before: start && line.type !== 'add' ? old++ : null,
    after: start && line.type !== 'del' ? next++ : null,
  }));
}

type NumberedLine = ReturnType<typeof numberHunk>[number];
export interface DiffPair { left: NumberedLine | null; right: NumberedLine | null }

// Unified patches emit the removals for an edit before its additions. Pair
// them only within that edit so subsequent context always shares one row.
export function pairDiffLines(lines: readonly NumberedLine[]): DiffPair[] {
  const rows: DiffPair[] = [];
  let addition = 0;
  for (const line of lines) {
    if (line.type === 'ctx') {
      rows.push({left: line, right: line});
      addition = rows.length;
    } else if (line.type === 'del') {
      rows.push({left: line, right: null});
    } else {
      const row = rows[addition++];
      if (row) row.right = line;
      else rows.push({left: null, right: line});
    }
  }
  return rows;
}
