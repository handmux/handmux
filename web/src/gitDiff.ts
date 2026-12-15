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

// A diff can start halfway through a statement. Limit highlighting to complete tokens
// on a single line, and leave generated lines and unknown file types as plain text.
const keywords = /^(?:as|async|await|break|case|catch|class|const|continue|def|default|defer|do|else|enum|export|extends|false|finally|fn|for|from|func|function|if|impl|import|in|interface|let|match|new|None|null|package|private|pub|public|raise|return|self|static|struct|switch|this|throw|true|try|type|undefined|use|var|void|while|yield)$/;
const languages = /\.(?:[cm]?[jt]sx?|jsonc?|css|scss|html?|vue|svelte|py|sh|rb|go|java|kt|rs|swift|c|h|cpp|cs|php)$/i;
const tokens = /\/\/.*|#.*|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b[\w$]+\b/g;

export function diffTokens(path: string, text: string) {
  if (text.length > 1024 || !languages.test(path)) return null;
  const hashComment = /\.(py|sh|rb)$/i.test(path);
  const css = /\.s?css$/i.test(path);
  const parts: {start: number; end: number; style: string}[] = [];
  for (const match of text.matchAll(tokens)) {
    const value = match[0];
    const start = match.index;
    if (value.startsWith('#') && !hashComment) continue;
    if (value.startsWith('//') && hashComment) continue;
    const style = /^[#\/]/.test(value) ? 'comment'
      : /^['"`]/.test(value) ? 'string'
      : /^\d/.test(value) ? 'number'
      : keywords.test(value) || (css && text[start + value.length] === ':') ? 'keyword' : null;
    if (style) parts.push({ start, end: start + value.length, style });
    if (parts.length > 80) return null;
  }
  return parts;
}
