// Parse a pending interactive PROMPT (an AskUserQuestion menu — single OR multi-question — or a tool-
// permission menu) out of a Claude Code pane's `capture-pane` text. This is deliberately screen-scraping: a
// pending prompt's options exist ONLY in the rendered TUI — they are NOT written to the session .jsonl until
// AFTER the user answers (verified live), so the transcript can't be the source. Same approach amux/
// VibeTunnel/Conductor use for the "attach to a running TUI" model; there is no structured channel short of
// relaunching Claude via the SDK.
//
// Verified against a live Claude Code (2026-07-17):
//
//  SINGLE question / permission menu:            MULTI-question (tabbed):        REVIEW / submit screen:
//    ☐ 颜色         ← header (optional)             ←  ☒ 水果  ☐ 颜色  ✔ Submit  →   ←  ☒ 水果  ☒ 颜色 ✔ Submit →
//   你喜欢哪个?      ← question                      选个颜色?      ← current tab     Review your answers
//   ❯ 1. 红色       ← ❯ marks the cursor            ❯ 1. 红                          ❯ 1. Submit answers
//        热情、醒目   ← description (optional)          2. 蓝                            2. Cancel
//     2. 蓝色                                       Enter to select · Tab/… · Esc    (NO footer line)
//     4. Type something.  ← built-in meta (dropped)
//   Enter to select · ↑/↓ to navigate · Esc to cancel
//
// Each question and the review screen are separate menus. paneInput owns the keystrokes and checks
// the current menu before answering.
//
// The parser ANCHORS on the ❯ cursor line, NOT a footer: the review screen has options but no footer.
//
// CodeBuddy's gates parse with this same reader (hookInteraction binds both providers to it). It frames a
// tool's input in a drawn box — "│ … │" rows closed by a "╰───╯" border — so a captured gate usually has that
// box directly above the question. The border and the rows are chrome: they are never taken as the question
// and never scraped as the lead-in prose.

// Cursor-selected option line: ❯ (or ›»>) then "N.".
const CURSOR_RE = /^\s*[❯›»>]\s*\d+\.(?:\s|$)/;
// Any option row: optional cursor, then "N. label".
const OPTION_RE = /^\s*[❯›»>]?\s*(\d+)\.(?: (.*))?$/;
// A description row: indented, not itself an option.
const isDesc = (line: string): boolean => /^\s{3,}\S/.test(line) && !OPTION_RE.test(line);
// A horizontal rule Claude draws inside/around the card (kept within an option block so meta rows past it
// are still seen and dropped).
const RULE_RE = /^[\s─━—–\-_=·⎯]{8,}$/;
// The multi-question tab strip: "←  ☒ 水果  ☐ 颜色  ✔ Submit  →".
const TAB_BAR_RE = /✔\s*Submit|[☐☒].*[☐☒]/;
// Claude's built-in trailing meta-options — not real answers.
const OTHER_LABEL_RE = /^type something\.?$/i;
const CHAT_LABEL_RE = /^chat about this\.?$/i;
const ASK_FOOTER_RE = /^\s*Enter to select\s*·\s*(?:↑\/↓|Tab\/(?:Arrow keys|←\/→)) to navigate\s*·\s*(?:ctrl\+g to edit in [^·]+·\s*)?Esc to cancel\s*$/i;
const ASK_CHROME_RE = /^\s*(?:[❯›»>]\s*)?(?:Next|Submit|Chat about this|Skip interview and plan immediately)?\s*$/i;
const ASK_ADVANCE_RE = /^\s*(?:[❯›»>]\s*)?(?:Next|Submit)\s*$/i;
const MODE_HINT_RE = /^\s*(?:[⏵»>]+\s*)?[\w -]+ mode on(?:\s+·\s+.*)?\s*$/i;
const CHECKBOX_OPTION_RE = /^\s*(?:[❯›»>]\s*)?[☐☑☒□■]\s*\d+\./;
const CHECKBOX_TAB_RE = /^\s*←\s+.*✔\s*Submit\s+→\s*$/;
// Leading decoration on the header line.
const HEADER_DECOR_RE = /^[\s☐☑☒◯●○·•\-*]+/;
// A menu footer (single-question / permission), used only as a title boundary — NOT required to detect a menu.
const FOOTER_RE = /enter to select|esc to (cancel|reject)/i;
// A Claude activity/spinner line — the top edge of the card, above which is prior transcript.
const ACTIVITY_RE = /^\s*[✻✳✶✽⏺]\s|worked for|cogitated|crafting|cooked for|crunched for|esc to interrupt/i;
// The input cursor ❯ leading the user's echoed prompt (above the card).
const PROMPT_ECHO_RE = /^\s*[❯›»>]\s*\D/; // ❯ NOT followed by a digit (that would be an option)
// A drawn box. CodeBuddy frames a tool's input in one (Write/Edit previews, diffs) and draws its own rows as
// "│ … │", so its border and its interior are chrome rather than text — the lead-in walk used to descend into
// one and surface an empty row plus the bottom border as the gate's context (measured on pane %5's
// "Do you want to create ai-news-2026-09.md?" card, 2026-09-22).
const BOX_CHARS_RE = /[\u2500-\u257F\u2580-\u259F]/;
const BOX_ONLY_RE = /^[\s\u2500-\u257F\u2580-\u259F]+$/;
const BOX_EDGE_RE = /^\s*[\u2502\u2503]/; // │ ┃ — the vertical edge of a drawn box
const BOX_BOTTOM_RE = /^\s*╰─+╯$/;
const BOX_ROW_RE = /^\s*│ (.*?)\s*│$/;
const BOXED_PERMISSION_TITLE = 'Are you sure you want to do this?';
const isBoxFrame = (line: string): boolean => BOX_CHARS_RE.test(line) && BOX_ONLY_RE.test(line);
const isBoxChrome = (line: string): boolean => isBoxFrame(line) || BOX_EDGE_RE.test(line);
const isTitleBoundary = (line: string): boolean =>
  ACTIVITY_RE.test(line) || RULE_RE.test(line) || TAB_BAR_RE.test(line) || FOOTER_RE.test(line)
  || PROMPT_ECHO_RE.test(line) || isBoxFrame(line);

const stripRight = (value: unknown): string => String(value == null ? '' : value).replace(/\s+$/, '');
// Strip ANSI/OSC escapes so a capture taken WITH `-e` (SGR) still parses — belt-and-suspenders even though
// the endpoint captures plain.
const stripAnsi = (value: unknown): string => String(value || '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b[[0-9;?]*[ -/]*[@-~]/g, '');

// Claude paints the placeholder in faint text, apart from the character under its caret. A local
// draft can spell the very same words, so matching the plain capture would let us append to it.
function hasFaintPlaceholder(line: string): boolean {
  let faint = false;
  let visible = '';
  for (const match of line.matchAll(/\x1b\[([\d;]*)m|([^\x1b]+)/g)) {
    const parameters = match[1];
    if (parameters === undefined) {
      const text = match[2] ?? '';
      visible += faint ? text : text.replace(/\S/g, '\x00');
      continue;
    }
    const codes = parameters.split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 38 || code === 48 || code === 58) {
        if (codes[i + 1] === 5) i += 2;
        else if (codes[i + 1] === 2) i += 4;
      } else if (code === 2) faint = true;
      else if (code === 0 || code === 22) faint = false;
    }
  }
  return visible.trimEnd().endsWith('ype something.');
}

// The assistant text immediately PRECEDING the menu, scraped because the turn (text + AskUserQuestion) is NOT
// flushed to the session jsonl until AFTER the user answers (verified live: probe + out-of-order line
// timestamps) — so the 对话 lens's transcript view structurally can't show it while the gate is up. The title
// walk below stops at the first boundary (activity spinner / box rule / prompt echo), which is exactly where
// the lead-in text usually sits. Walk on upward: skip boundary chrome, take the nearest content block, keep
// its LAST lines (the freshest context, "问题的最后一行"). `fromIdx` = the first line NOT consumed by the
// title walk, so adjacent lead-in the title already absorbed is never duplicated here.
const LEADIN_MAX = 2;
const MSG_MARK_RE = /^\s*⏺/; // ⏺ opens an assistant message in the scrollback — include it, stop there
function extractLeadIn(lines: string[], fromIdx: number): string | null {
  const block: string[] = [];
  let i = fromIdx;
  // Skip the chrome between the menu and the preceding text (spinner / rules / tab bar / stale footer /
  // blanks / a tool preview box) — but never past a ❯ prompt echo (above it is the PREVIOUS exchange, stale
  // context) nor past a ⏺ message head (it IS the text's first line — the collect loop includes it).
  while (i >= 0) {
    const line = lines[i] ?? '';
    if (line.trim() && !isBoxChrome(line)
      && (!isTitleBoundary(line) || PROMPT_ECHO_RE.test(line) || MSG_MARK_RE.test(line))) break;
    i--;
  }
  for (; i >= 0 && block.length < 12; i--) {
    const line = lines[i] ?? '';
    if (!line.trim()) break;                                               // blank = the block's top (last paragraph)
    if (MSG_MARK_RE.test(line)) { block.unshift(line.trim()); break; }     // the ⏺ message head: include & stop
    if (isTitleBoundary(line) || isBoxChrome(line)) break;                  // hard chrome (incl. ❯ echo): stop
    block.unshift(line.trim());
  }
  const tail = block.slice(-LEADIN_MAX).map((line) => line.replace(/^⏺\s*/, '').trim()).filter(Boolean);
  return tail.length ? tail.join(' ') : null;
}

// Parse the multi-question tab strip → [{ label, answered }]. ☒ = answered, ☐ = not. "✔ Submit" is excluded.
interface PromptTab {
  label: string;
  answered: boolean;
}

function parseTabs(line: string): PromptTab[] {
  const tabs: PromptTab[] = [];
  const re = /([☐☒])\s*(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) {
    const mark = match[1];
    const label = match[2];
    if (mark && label) tabs.push({ label, answered: mark === '☒' });
  }
  return tabs;
}

export interface PendingPromptOption {
  n: number;
  label: string;
  description: string;
}

export interface PendingPrompt {
  kind: 'question' | 'permission';
  title: string;
  options: PendingPromptOption[];
  cursor: number | null;
  localOnly?: true;
  permissionContext?: string;
  leadIn?: string;
  multi?: true;
  step?: number;
  total?: number;
  submit?: boolean;
  question?: {
    text: string;
    tabs: string;
    other?: { n: number; column: number; value: string; focused: boolean; empty: boolean };
  };
}

export function pendingPromptIdentity(prompt: PendingPrompt): string {
  return JSON.stringify([
    prompt.kind, prompt.question?.text ?? prompt.title.split(' — ').at(-1),
    prompt.options.map((option) => [option.n, option.label]), prompt.submit === true,
    prompt.question?.tabs, prompt.question?.other?.n,
    ...(prompt.permissionContext === undefined ? [] : [prompt.permissionContext]),
  ]);
}

function unwrapBoxedPermission(lines: string[]): { menu: string[]; context: string } | null {
  let bottom = lines.length - 1;
  while (bottom >= 0 && !lines[bottom]) bottom--;
  if (bottom < 0 || !BOX_BOTTOM_RE.test(lines[bottom]!)) return null;

  // The pane may start inside the box. Read its contiguous suffix ending at the visible bottom border.
  const rows: string[] = [];
  for (let index = bottom - 1; index >= 0; index--) {
    const row = lines[index]!.match(BOX_ROW_RE)?.[1];
    if (row === undefined) break;
    rows.push(row);
  }
  rows.reverse();
  const title = rows.lastIndexOf(BOXED_PERMISSION_TITLE);
  if (title < 0) return null;
  const choices = rows.slice(title + 1).filter(Boolean);
  if (choices.length < 2 || !/^yes\b/i.test(choices[0]?.match(OPTION_RE)?.[2] ?? '')
    || !choices.every((line) => OPTION_RE.test(line)) || !choices.some((line) => CURSOR_RE.test(line))) return null;

  // The title and choices repeat across commands. Include the visible tool preview in the response guard.
  return { menu: [BOXED_PERMISSION_TITLE, ...choices], context: rows.slice(0, title).join('\n') };
}

function parseCheckboxQuestion(lines: string[]): PendingPrompt | null {
  let footer = lines.length - 1;
  while (footer >= 0 && (!lines[footer] || MODE_HINT_RE.test(lines[footer]!))) footer--;
  if (footer < 0 || !ASK_FOOTER_RE.test(lines[footer]!)) return null;
  let tab = footer - 1;
  while (tab >= 0 && !CHECKBOX_TAB_RE.test(lines[tab]!)) tab--;
  if (tab < 0) return null;
  const body = lines.slice(tab + 1, footer);
  const firstOption = body.findIndex((line) => CHECKBOX_OPTION_RE.test(line));
  if (firstOption < 1) return null;
  const options = body.slice(firstOption);
  if (!options.some((line) => ASK_ADVANCE_RE.test(line))
    || options.some((line) => !CHECKBOX_OPTION_RE.test(line) && !isDesc(line) && !ASK_CHROME_RE.test(line))) return null;
  const title = body.slice(0, firstOption).map((line) => line.trim()).filter(Boolean).join(' ');
  return title ? { kind: 'question', title, options: [], cursor: null, localOnly: true } : null;
}

// capture-pane text → a normalized pending prompt, or null when no interactive menu is on screen.
//   { kind:'question'|'permission', title, options:[{n,label,description}], cursor,
//     multi, step, total, submit }
// `n` is the digit to send to pick that option. For multi, `step`/`total` drive the "第 i/N 题" progress and
// `submit` marks the final review screen (options are Submit answers / Cancel).
export function parsePendingPrompt(text: unknown, observedOther?: number): PendingPrompt | null {
  const screen = stripAnsi(text).split('\n').map(stripRight);
  const boxedPermission = unwrapBoxedPermission(screen);
  const lines = boxedPermission?.menu ?? screen;
  // A checkbox picker can render with no numbered cursor in plain text. Its footer and controls identify
  // the current question, but the visible capture cannot tell us where remote keystrokes would land.
  const checkboxQuestion = parseCheckboxQuestion(lines);
  if (checkboxQuestion) return checkboxQuestion;

  // Anchor on the cursor-selected option (present in every menu: question, permission, review). Take the
  // LAST one so stale menus higher in the scrollback are ignored — the live menu is at the bottom.
  let anchor = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (CURSOR_RE.test(lines[i] ?? '')) {
      anchor = i;
      break;
    }
  }
  if (anchor < 0) return null;

  // The option block = the contiguous run of option / description / rule lines around the anchor.
  const inBlock = (line: string): boolean => OPTION_RE.test(line) || isDesc(line) || RULE_RE.test(line);
  let top = anchor;
  let bot = anchor;
  while (top - 1 >= 0 && inBlock(lines[top - 1] ?? '')) top--;
  while (bot + 1 < lines.length && inBlock(lines[bot + 1] ?? '')) bot++;

  const tail = lines.slice(bot + 1);
  const footer = tail.findIndex((line) => ASK_FOOTER_RE.test(line));
  const questionFooter = footer >= 0 && tail.slice(0, footer).every((line) => ASK_CHROME_RE.test(line))
    && tail.slice(footer + 1).every((line) => !line || MODE_HINT_RE.test(line));
  const lastAnswer = lines.slice(top, bot + 1).reverse().find((line) => {
    const row = line.match(OPTION_RE);
    return row && (Number(row[1]) === observedOther || !CHAT_LABEL_RE.test(row[2]?.trim() ?? ''));
  });
  const lastAnswerMatch = lastAnswer?.match(OPTION_RE);
  const otherNumber = Number(lastAnswerMatch?.[1]);
  const otherValue = lastAnswerMatch?.[2] ?? '';
  const otherLine = lastAnswer ? lines.lastIndexOf(lastAnswer, bot) : -1;
  const focusedOther = !!lastAnswer && CURSOR_RE.test(lastAnswer);
  const hasContinuation = isDesc(lines[otherLine + 1] ?? '');
  const bareEditor = focusedOther && !otherValue && !hasContinuation;
  // CodeBuddy always draws a separate Next/Submit row after its numbered editor. This still identifies
  // Other when someone at the terminal has replaced the placeholder with a draft before we attached.
  const hasAdvance = footer >= 0 && ASK_ADVANCE_RE.test(lines[bot + 1] ?? '');
  const hasOther = questionFooter && (OTHER_LABEL_RE.test(otherValue) || bareEditor || hasAdvance || observedOther === otherNumber);
  const other = hasOther && lastAnswer ? {
    n: otherNumber,
    column: lastAnswer.indexOf('.') + 2,
    value: otherValue,
    focused: focusedOther,
    empty: !hasContinuation && (bareEditor || (OTHER_LABEL_RE.test(otherValue)
      && hasFaintPlaceholder(String(text).split('\n')[otherLine] ?? ''))),
  } : undefined;

  const options: PendingPromptOption[] = [];
  let cursor: number | null = null;
  for (let i = top; i <= bot; i++) {
    const line = lines[i] ?? '';
    const match = line.match(OPTION_RE);
    const numberText = match?.[1];
    const labelText = match?.[2];
    if (!numberText) continue;
    const n = Number(numberText);
    if (CURSOR_RE.test(line)) cursor = n;
    if (!labelText || other?.n === n) continue;
    const label = labelText.trim();
    let description = '';
    for (let j = i + 1; j <= bot; j++) {
      const candidate = lines[j] ?? '';
      if (OPTION_RE.test(candidate)) break;
      if (!isDesc(candidate)) break;
      description += (description ? ' ' : '') + candidate.trim();
    }
    if (OTHER_LABEL_RE.test(label) || CHAT_LABEL_RE.test(label)) continue;
    options.push({ n, label, description });
  }
  if (!options.length) return null;

  // Title = header/question text above the block, skipping in-card blanks, stopping at the card's top edge.
  const head: string[] = [];
  const questionLines: string[] = [];
  let headStop = top - 1;
  let questionEnded = false;
  for (let i = top - 1; i >= 0 && head.length < 5; i--) {
    const line = lines[i] ?? '';
    if (!line.trim()) { headStop = i - 1; questionEnded ||= questionLines.length > 0; continue; }
    if (isTitleBoundary(line)) { headStop = i; break; }
    if (!questionEnded) questionLines.unshift(line.trim());
    head.unshift(line);
    headStop = i - 1;
  }
  const title = head.map((line) => line.replace(HEADER_DECOR_RE, '').trim()).filter(Boolean).join(' — ') || '需要你选择';

  // Multi-question: the tab strip drives progress. `answered` ☒ tabs → current step is the next unanswered.
  const review = /^submit answers?$/i.test(options[0]?.label ?? '');
  const tabLine = TAB_BAR_RE.test(lines[headStop] ?? '') ? lines[headStop]
    : review ? lines.slice(0, top).reverse().find((line) => TAB_BAR_RE.test(line)) : undefined;
  const tabs = tabLine ? parseTabs(tabLine) : [];
  const multi = tabs.length > 1;
  const answered = tabs.filter((t) => t.answered).length;
  const firstOption = options[0]!;
  const submit = review || (multi && answered >= tabs.length);
  const checkboxRows = lines.slice(headStop + 1, bot + 1).some((line) => CHECKBOX_OPTION_RE.test(line));
  const question = !review && !checkboxRows && questionFooter && (other || tabLine)
    ? { text: questionLines.join(' '), tabs: tabLine?.trim() ?? '', ...(other && { other }) } : undefined;

  const kind: PendingPrompt['kind'] = !question && (/do you want to proceed/i.test(title) || /^yes\b/i.test(firstOption.label))
    ? 'permission' : 'question';

  const out: PendingPrompt = {
    kind, title, options, cursor, ...(question && { question }),
    ...(boxedPermission && { permissionContext: boxedPermission.context }),
  };
  // Lead-in context the title walk didn't absorb (it stopped at a boundary or its 5-line cap) — the
  // assistant's last line(s) before the question, shown above the gate so the phone isn't asked blind.
  const leadIn = extractLeadIn(lines, headStop);
  if (leadIn) out.leadIn = leadIn;
  if (review) out.submit = true;
  if (multi) {
    out.multi = true;
    out.total = tabs.length;
    out.step = Math.min(answered + 1, tabs.length);
    out.submit = submit;
  }
  return out;
}
