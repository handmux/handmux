// Monochrome line icons (Lucide, MIT) drawn with stroke=currentColor so they inherit the topbar's
// grey and sit flush with the ☰ glyph — no colour emoji clashing with the flat dark UI. Size comes
// from CSS (.topbar-icon svg); 1.75 stroke matches the hairline feel of the rest of the chrome.
import claudeLogo from '../assets/agent-claude.svg?raw';
import codebuddyLogo from '../assets/agent-codebuddy.svg?raw';
import codexLogo from '../assets/agent-codex.svg?raw';
import piLogo from '../assets/agent-pi.svg?raw';
import terminalLogo from '../assets/terminal-heroicons.svg?raw';
import type { CSSProperties, SVGProps } from 'react';
import { useAgentCatalogDescriptor } from '../agentCatalog.js';

const base = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
} satisfies SVGProps<SVGSVGElement>;

export function WrapTextIcon() {
  return (
    <svg {...base}>
      <path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4m3-3-3 3 3 3M3 18h6" />
    </svg>
  );
}

export function FolderIcon() {
  return (
    <svg {...base}>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </svg>
  );
}

// A folder with a small + — create a new directory in the file browser.
export function FolderPlusIcon() {
  return (
    <svg {...base}>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
      <path d="M12 10v6M9 13h6" />
    </svg>
  );
}

export function GearIcon() {
  return (
    <svg {...base}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

// A document/page — for file entries in the browser (replaces the 📄 emoji).
export function FileIcon() {
  return (
    <svg {...base}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

// The same page with text lines — a file the app can open as a document, as opposed to a plain
// FileIcon for the ones it can only download. Without the distinction every non-image file looked
// identical in the browser, so you could not tell a .md from a .bin at a glance.
export function FileTextIcon() {
  return (
    <svg {...base}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6M9 17h6" />
    </svg>
  );
}

// Image file — a framed picture with a sun + mountain (Lucide "image").
export function ImageIcon() {
  return (
    <svg {...base}>
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  );
}

export function ArrowUpToLineIcon() {
  return <svg {...base}><path d="M5 3h14M12 21V7m-6 6 6-6 6 6" /></svg>;
}

// ↑ go to the parent directory.
export function ArrowUpIcon() {
  return (
    <svg {...base}>
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  );
}

// ↑↓ sort — the file browser's name / modified-time toggle (Lucide arrow-up-down).
export function ArrowUpDownIcon() {
  return (
    <svg {...base}>
      <path d="m21 16-4 4-4-4" />
      <path d="M17 20V4" />
      <path d="m3 8 4-4 4 4" />
      <path d="M7 4v16" />
    </svg>
  );
}

// ⊙ locate — jump the file browser to the active pane's current directory (session dir).
export function LocateIcon() {
  return (
    <svg {...base}>
      <line x1="2" x2="5" y1="12" y2="12" />
      <line x1="19" x2="22" y1="12" y2="12" />
      <line x1="12" x2="12" y1="2" y2="5" />
      <line x1="12" x2="12" y1="19" y2="22" />
      <circle cx="12" cy="12" r="7" />
    </svg>
  );
}

// A target — the persistent Codex goal shown beneath the active turn plan.
export function TargetIcon() {
  return (
    <svg {...base}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </svg>
  );
}

const chevronDownPath = 'm6 9 6 6 6-6';

export function ChevronDownIcon() {
  return (
    <svg {...base}>
      <path d={chevronDownPath} />
    </svg>
  );
}

// Markdown headings are rendered as HTML outside React's ownership.
export function createChevronDownSvg(doc: Document): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(namespace, 'svg');
  const attributes = {
    viewBox: base.viewBox,
    fill: base.fill,
    stroke: base.stroke,
    'stroke-width': base.strokeWidth,
    'stroke-linecap': base.strokeLinecap,
    'stroke-linejoin': base.strokeLinejoin,
    'aria-hidden': base['aria-hidden'],
  };
  for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, String(value));
  const path = doc.createElementNS(namespace, 'path');
  path.setAttribute('d', chevronDownPath);
  svg.append(path);
  return svg;
}

// › navigation affordance for compact iOS-style list rows.
export function ChevronRightIcon() {
  return (
    <svg {...base}>
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

// A lightning bolt — indicates that Codex Fast service is active.
export function BoltIcon() {
  return (
    <svg {...base}>
      <path d="m13 2-9 12h8l-1 8 9-12h-8z" />
    </svg>
  );
}

// ＋ add / open a new file → reveal the path browser.
export function PlusIcon() {
  return (
    <svg {...base}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

// A check — confirm/save (the idea compose button in edit mode).
export function CheckIcon() {
  return (
    <svg {...base}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

// 🏠 home — back to the recents view from the browser.
export function HomeIcon() {
  return (
    <svg {...base}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
    </svg>
  );
}

// An alarm clock — scheduled messages.
export function AlarmClockIcon() {
  return (
    <svg {...base}>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2 2M5 3 2 6m17-3 3 3M6.4 18.7 4 21m13.6-2.3L20 21" />
    </svg>
  );
}

// A clock — stands for "最近" (recently opened).
export function ClockIcon() {
  return (
    <svg {...base}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function ScheduledSendIcon() {
  return (
    <svg {...base}>
      <path d="M18.7 8.3A8.5 8.5 0 1 0 10 19M10.5 6v4.5l2.3 1.3" />
      <path d="m22 11-3.6 11-2.1-5.3-5.3-2.1L22 11Zm0 0-5.7 5.7" />
    </svg>
  );
}

export function SparkPenIcon() {
  return (
    <svg {...base}>
      <path d="m3 21 1.2-4.8L15.7 4.7a2.55 2.55 0 0 1 3.6 3.6L7.8 19.8 3 21Zm10.8-14.4 3.6 3.6M4.2 16.2l3.6 3.6" />
      <path fill="currentColor" stroke="none" d="M6 1Q6.7 5.3 11 6 6.7 6.7 6 11 5.3 6.7 1 6 5.3 5.3 6 1Zm12 11q.7 4.3 5 5-4.3.7-5 5-.7-4.3-5-5 4.3-.7 5-5Z" />
    </svg>
  );
}

// A lightbulb — the per-window idea list, sits left of the inbox in the topbar. Same hairline line
// style as the rest of the topbar chrome (stroke=currentColor), so it reads as "ideas" without clashing.
export function BulbIcon() {
  return (
    <svg {...base}>
      <path d="M9 18h6" />
      <path d="M10 22h4" />
      <path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14" />
    </svg>
  );
}

// An inbox tray — the Claude-pane status roster (matches the topbar line-icon set, no emoji).
export function InboxIcon() {
  return (
    <svg {...base}>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />
    </svg>
  );
}

export function ShareIcon() {
  return <svg {...base}><path d="M12 15V2m-4 4 4-4 4 4M5 10H4v11h16V10h-1" /></svg>;
}

// ⬇ download a file (tray + down arrow).
export function DownloadIcon() {
  return (
    <svg {...base}>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

// ⬆ upload a file — a document with an up arrow inside (Lucide file-up), clearer than a bare arrow
// that it means "send a file up".
export function UploadIcon() {
  return (
    <svg {...base}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M12 18v-6" />
      <path d="m9 15 3-3 3 3" />
    </svg>
  );
}

export function AlertCircleIcon() {
  return <svg {...base}><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>;
}

export function InfoIcon() {
  return <svg {...base}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>;
}

// ⧉ 复制（两片叠放的纸）
export function CopyIcon() {
  return (
    <svg {...base}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

// ▶ 朗读/播放(描边三角,和线条图标一套,避免彩色 emoji)。
export function PlayIcon() {
  return (
    <svg {...base}>
      <path d="M7 5l12 7-12 7z" />
    </svg>
  );
}

// ⏸ 暂停(两条竖杠)。
export function PauseIcon() {
  return (
    <svg {...base}>
      <line x1="9" y1="5" x2="9" y2="19" />
      <line x1="15" y1="5" x2="15" y2="19" />
    </svg>
  );
}

// Right arrow for navigating to an entered address.
export function ArrowRightIcon() {
  return (
    <svg {...base}>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}

// ⏹ 停止(圆角方块)。
export function StopIcon() {
  return (
    <svg {...base}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

// ☰ 目录(项目符号列表)。This is the glyph editors use for an outline/TOC (VS Code's Outline, Typora and
// Obsidian's outline buttons): a bullet with a text line per row. A plain list reads unambiguously as
// "contents" in a read-only viewer's toolbar, where the alternative — progressively indented lines —
// looked like align/sort, and a bullet-plus-connector tree turned to noise below 20px.
export function TocIcon() {
  return (
    <svg {...base}>
      <circle cx="4" cy="6" r="1.3" />
      <circle cx="4" cy="12" r="1.3" />
      <circle cx="4" cy="18" r="1.3" />
      <line x1="9" y1="6" x2="21" y2="6" />
      <line x1="9" y1="12" x2="21" y2="12" />
      <line x1="9" y1="18" x2="21" y2="18" />
    </svg>
  );
}

// 🎙 麦克风(微信风:圆头话筒 + 弧形托 + 立杆)。描边图标,尺寸由 CSS 控制。
export function MicIcon() {
  return (
    <svg {...base}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="21" />
    </svg>
  );
}

// 显示器 — 静态预览(和其余 topbar 图标同款描边)。
export function MonitorIcon() {
  return (
    <svg {...base}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

// 📊 用量/额度(Lucide gauge)——打开用量页(Claude/Codex 额度)。
export function GaugeIcon() {
  return (
    <svg {...base}>
      <path d="M12 14l4-4" />
      <path d="M3.34 19a10 10 0 1 1 17.32 0" />
    </svg>
  );
}

// 📱 手机视图(Lucide smartphone)——预览切到移动端视口。
export function SmartphoneIcon() {
  return (
    <svg {...base}>
      <rect x="5" y="2" width="14" height="20" rx="2" />
      <path d="M12 18h.01" />
    </svg>
  );
}

// ⟳ 刷新(两段环形箭头,Lucide refresh-cw)——重新加载预览页面。
export function RefreshIcon() {
  return (
    <svg {...base}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M3 21v-5h5" />
    </svg>
  );
}

// ⎇ git 分支(Lucide git-branch)——git 仓库查看器入口图标,同款描边。
export function GitIcon() {
  return (
    <svg {...base}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

// ✕ 关闭/删除(两条交叉线,Lucide x)。
export function XIcon() {
  return (
    <svg {...base}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

// Pencil — edit an existing value without implying a file-specific operation.
export function PencilIcon() {
  return (
    <svg {...base}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function ReplyIcon() {
  return <svg {...base}><path d="m9 17-5-5 5-5" /><path d="M4 12h11a6 6 0 0 1 6 6v2"/></svg>;
}

export function UndoIcon() {
  return <svg {...base}><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>;
}

export function RedoIcon() {
  return <svg {...base}><path d="m15 14 5-5-5-5m5 5H10a6 6 0 0 0 0 12h3" /></svg>;
}

// ☆/★ 收藏星(Lucide star);填充由 CSS 控制(.cmd-star.on svg { fill: currentColor })。
export function StarIcon() {
  return (
    <svg {...base}>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

// ⊡ 常用命令入口(Lucide square-terminal:圆角框 + > 提示符 + 横线)。
export function CommandIcon() {
  return (
    <svg {...base}>
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect x="3" y="3" width="18" height="18" rx="2" />
    </svg>
  );
}

// A session groups terminal windows. Draw the visible outline of the rear window first.
export function SessionIcon() {
  return (
    <svg {...base}>
      <path d="M6 8V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
      <rect x="2" y="8" width="16" height="12" rx="2" />
    </svg>
  );
}

// ⧖ 续期(秒表 + 回拨箭头,Lucide timer-reset)——把有效期重置回 1 小时。
export function RenewIcon() {
  return (
    <svg {...base}>
      <path d="M10 2h4" />
      <path d="M12 14v-4" />
      <path d="M4 13a8 8 0 0 1 8-7 8 8 0 1 1-5.3 14L4 17.6" />
      <path d="M9 17H4v5" />
    </svg>
  );
}

// ⌨ Keyboard toggle with a direction chevron: an up chevron when the keyboard is down (tap to raise it)
// and a down chevron when it's up (tap to dismiss it).
export function KeyboardIcon({ down = false }: { down?: boolean }) {
  return (
    <svg {...base}>
      <rect x="3" y="9" width="18" height="11" rx="2" />
      <path d="M7 13h.01M11 13h.01M15 13h.01M8 16.5h8" />
      {down ? <path d="M9 4.5l3 3 3-3" /> : <path d="M9 6.5l3-3 3 3" />}
    </svg>
  );
}

// 左右分屏(Lucide columns-2:圆角框 + 一条竖分隔)——把内容分成左右两块。
export function SplitHIcon() {
  return (
    <svg {...base}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
    </svg>
  );
}

// 上下分屏(Lucide rows-2:圆角框 + 一条横分隔)——把内容分成上下两块。
export function SplitVIcon() {
  return (
    <svg {...base}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 12h18" />
    </svg>
  );
}

// 管理分屏(四宫格 layout)——跳到分屏地图,总览/管理当前窗口的所有分屏。
export function PaneMapIcon() {
  return (
    <svg {...base}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M12 3v18M3 12h18" />
    </svg>
  );
}

// --- 对话-lens tool-chip icons (Lucide, same base stroke) — one per tool family so a tool call reads
// with the app's own icon language instead of colour emoji. ---
// file-pen-line — Edit/Write/MultiEdit/NotebookEdit.
export function FilePenIcon() {
  return (
    <svg {...base}>
      <path d="m18 5-2.4-2.4A2 2 0 0 0 14.2 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h2" />
      <path d="M21.4 12.6a1 1 0 0 0-3-3l-4 4a2 2 0 0 0-.5.9l-.8 2.9a.5.5 0 0 0 .6.6l2.9-.8a2 2 0 0 0 .8-.5z" />
    </svg>
  );
}
// magnifier — Grep/Glob.
export function SearchIcon() {
  return (
    <svg {...base}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}
// globe — WebSearch/WebFetch.
// Lucide "list-filter" and "square-kanban" (MIT), using the shared line-icon metrics.
export function ListFilterIcon() {
  return (
    <svg {...base}>
      <path d="M2 5h20" />
      <path d="M6 12h12" />
      <path d="M9 19h6" />
    </svg>
  );
}

export function SquareKanbanIcon() {
  return (
    <svg {...base}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M8 7v7" />
      <path d="M12 7v4" />
      <path d="M16 7v9" />
    </svg>
  );
}

export function GlobeIcon() {
  return (
    <svg {...base}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </svg>
  );
}
// horizontal ellipsis — overflow / more actions.
export function MoreHorizontalIcon() {
  return (
    <svg {...base}>
      <circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
// list-checks — TodoWrite.
export function ListChecksIcon() {
  return (
    <svg {...base}>
      <path d="m3 17 2 2 4-4" />
      <path d="m3 7 2 2 4-4" />
      <path d="M13 6h8M13 12h8M13 18h8" />
    </svg>
  );
}
// puzzle — Skill (a plugged-in capability).
export function PuzzleIcon() {
  return (
    <svg {...base}>
      <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z" />
    </svg>
  );
}
// bot — Task/Agent (a dispatched sub-agent).
export function BotIcon() {
  return (
    <svg {...base}>
      <path d="M12 8V4H8" />
      <rect x="4" y="8" width="16" height="12" rx="2" />
      <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
    </svg>
  );
}
// wrench — generic fallback for any other tool.
export function WrenchIcon() {
  return (
    <svg {...base}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  );
}

// Navigation terminal identity shares the mark layout without joining the Agent catalog.
export function TerminalMark() {
  const aspect = { '--agent-aspect': String(logoAspect(terminalLogo)) } as CSSProperties;
  return <span className="terminal-mark" role="img" aria-label="terminal"
    style={aspect} dangerouslySetInnerHTML={{ __html: terminalLogo }} />;
}

// Unknown identity has no mark or reserved space; only explicit null identifies a terminal.
export function NavigationMark({ agent }: { agent?: string | null | undefined }) {
  if (agent === null) return <TerminalMark />;
  return agent ? <AgentMark agent={agent} /> : null;
}

// Known Agent logos are trusted, bundled assets (src/assets/agent-<id>.svg; replace the file to change the
// logo). Imported as raw SVG source (?raw) and inlined as a REAL DOM <svg>, not an
// <img src="data:…svg…">: iOS standalone-PWA WKWebView doesn't reliably render percent-encoded svg+xml
// data-URIs in <img> (the bundled logos vanished while every other icon — all inline <svg> — showed).
// Inlining still rides the content-hashed JS, so a changed logo busts the cache. Sized via CSS (.agent-mark).
const AGENT_LOGO: Readonly<Record<string, string>> = {
  claude: claudeLogo,
  codebuddy: codebuddyLogo,
  codex: codexLogo,
  pi: piLogo,
};

// A mark's width comes from its OWN box, published to CSS as a custom property. Letting the browser derive
// it from the inline SVG instead ("width: auto" on the span) works in Chrome but not reliably in iOS
// WebKit, where an SVG with no intrinsic width can collapse its parent — and the layout then measures the
// badge wrong, which pushed the tab's label out of its own background.
function logoAspect(logo: string): number {
  const box = /viewBox="[\d.+-]*\s+[\d.+-]*\s+([\d.]+)\s+([\d.]+)"/.exec(logo);
  const w = Number(box?.[1]);
  const h = Number(box?.[2]);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : 1;
}

// Unknown and not-yet-branded adapters must stay visually neutral; never mislabel them as another Agent.
export function AgentMark({ agent }: { agent?: string | null }) {
  const id = agent || 'agent';
  const catalog = useAgentCatalogDescriptor(id);
  const iconId = catalog.loaded ? catalog.descriptor?.iconId : id;
  const label = catalog.descriptor?.label ?? id;
  const logo = iconId ? AGENT_LOGO[iconId] : undefined;
  if (logo) {
    const aspect = { '--agent-aspect': String(logoAspect(logo)) } as CSSProperties;
    return <span className="agent-mark" role="img" aria-label={label} data-agent-icon={iconId}
      style={aspect} dangerouslySetInnerHTML={{ __html: logo }} />;
  }
  return (
    <span className="agent-mark" role="img" aria-label={label} data-agent-icon="generic">
      <svg {...base}>
        <rect x="4" y="5" width="16" height="15" rx="4" />
        <path d="M9 12h.01M15 12h.01M9 16h6M12 5V2" />
      </svg>
    </span>
  );
}
