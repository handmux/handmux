export interface ChangelogEntry {
  version?: string;
  date: string;
  label?: Record<string, string>;
  highlight: Record<string, string>;
  items: Record<string, string[]>;
}

// User-facing changelog — newest first, keyed by RELEASE VERSION (not date). Hand-curated (concise
// "what changed" lines, user-felt highlights, not git noise); add an entry when shipping a release.
// Shape per entry:
//   version:   the public semver ('0.9.1'); OMITTED for the pre-1.0 internal builds, which are merged
//              into a single dateless "early builds" entry at the bottom.
//   date:      shown after the version ("v0.9.1 · 2026-07-06"); informative, not the sort key.
//   highlight: { zh, en } — ONE very short line. This is what the phone shows as "what's new" when an
//              update is available (surfaced pre-upgrade via server/package.json `whatsNew`, so keep it
//              terse). release.sh mirrors the top few versions' highlights into package.json.
//   items:     { zh, en } — parallel arrays (same order/count per locale), the full per-release list.
// `entryId`/`LATEST_RELEASE` use `version` when present, else `date`, as the stable unread-dot id.
export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.43.0',
    date: '2026-12-31',
    highlight: {
      zh: '桌面多窗格、跨会话移动窗口和五款主题',
      en: 'Desktop panes, movable windows and five themes',
    },
    items: {
      zh: [
        '电脑上可以并排看终端和对话。拖动分隔线调整主机分屏，双击均分。每个终端窗格有独立草稿，按 Shift+Enter 打开，按 Esc 收起。',
        '项目和终端会话放在同一个侧栏，分组可分别收起。宽屏上可固定左栏，在右边打开 Git、文件或网页，拖动调整两侧宽度。',
        '手机和平板一次看一个窗格。iPad 宽屏可并排打开工具，外接键盘按 ⌘Enter 发送草稿或对话。「设置 → 通用 → 设备模式」可手动切换布局。',
        '在窗口菜单点「移动到」，可在同一 tmux 或同一 Rex 实例的会话之间移动整个窗口。分屏和进程都保留，电脑上也能拖动窗口。',
        '「设置 → 通用 → 外观主题」新增石墨深色和纯净浅色。五款主题都能应用到侧栏、对话、终端和工具。终端可单独保留经典深色。',
        '从输入区的快捷栏打开「想法」。项目内共享一份，终端会话按窗口保存。整行快捷操作可以左右滑动。',
        '支持的安装版可显示待处理和未读结果角标。分享的文字和链接可填入草稿或存为想法。文件会先上传到主机，再插入路径，也可逐个上传到指定目录。',
        '点历史命令正文只填入草稿，点「执行」才运行。持续授权或授权范围不明时会再次确认。',
        '修复部分移动浏览器轻点发送、历史或键盘按钮无响应，以及手指稍移误触相邻按键的问题。',
        '修复存储空间不足时编辑终端草稿会报错，或命令已经发出却提示发送结果不明的问题。',
        '修复终端收到异常数据时，实时输出可能无法及时恢复的问题。',
        '修复代理预览部分网页时，展开内容后页面变空白的问题。',
        '修复放大图片后慢慢拖动会误触长按菜单的问题。',
        '修复回答内容被全部隐藏时，长截图只剩下提问的问题。',
        '修复 Codex 压缩上下文时按钮提前恢复的问题。',
        '升级后请刷新已打开的页面，再调整 tmux 窗口顺序。',
      ],
      en: [
        'View terminals and chats side by side on desktop. Drag a divider to resize panes on the host or double-click to split evenly. Each terminal pane has its own draft. Press Shift+Enter to open it and Esc to tuck it away.',
        'Projects and terminal sessions share a sidebar with collapsible groups. On wide screens, pin it on the left and open Git, files or a web page on the right. Drag either edge to resize.',
        'Phones and tablets show one pane at a time. On iPad, open tools alongside your work and press ⌘Enter on a keyboard to send a draft or chat message. Override detection in Settings → General → Device mode.',
        'Choose Move to in the window menu to move a window between sessions on the same tmux or Rex server. Panes and processes keep running. On desktop you can also drag the window.',
        'Graphite Dark and Pure Light join the three warm themes in Settings → General → Appearance. All five cover navigation, chats, terminals and tools. Terminals can keep Classic Dark.',
        'Open Ideas from the shortcut bar. Each project has one list, and each terminal session window has its own. Swipe across the whole bar to reach more actions.',
        'Supported installed apps can show a badge for pending work and unread results. Share text or links to a draft or idea. Files are uploaded to your host before their paths are inserted. You can also upload them to a folder one at a time.',
        'Selecting a command from history fills the draft. Choose Run to execute it. Approvals that last beyond one action or have an unknown scope require confirmation.',
        'Fixed missed taps on Send, History and the keyboard toggle, and accidental presses on adjacent keys in some mobile browsers.',
        'Fixed draft editing errors and misleading delivery warnings after a successful terminal send when browser storage was full.',
        'Fixed delayed reconnection after a terminal received malformed data.',
        'Fixed some pages going blank when expanding content in proxy previews.',
        'Fixed slow drags triggering the long-press menu on zoomed images.',
        'Fixed screenshots showing only the question when the entire answer was hidden.',
        'Fixed the Codex context compaction button becoming available too soon.',
        'After upgrading, refresh open pages before reordering tmux windows.',
      ],
    },
  },
  {
    version: '0.42.0',
    date: '2026-12-23',
    highlight: {
      zh: '继续 Agent 历史对话，分享回答长截图',
      en: 'Resume Agent chats and share long screenshots',
    },
    items: {
      zh: [
        '继续历史对话。 在项目或终端里新建 Agent，点「选历史」，可按标题搜索当前目录最近的 100 条对话。支持 Codex、Claude Code、CodeBuddy 和 Pi。',
        '分享会话。 在回答下方点「分享会话」，可选是否带上提问，预览后保存或分享。超长回答会自动分成多张图片。',
        '更快找到当前会话。 打开抽屉时自动定位到当前项。「新建终端」和「新建 Agent」也有了各自的入口。',
        '在终端中继续。 能确认外部 Agent 进程但找不到对应对话时，可以从历史里选。确认新会话已载入所选对话后，才会尝试结束原进程。',
        'Mermaid 图表。 修复标签带换行时图表可能只显示源码的问题。',
        '窗口操作。 修复 tmux 重启后旧页面可能在其他终端新建窗口的问题。升级前已打开的页面，请先刷新再新建或删除窗口。',
        '文件和网页链接卡片直接显示中文，复制时保留原地址。Rex 窗口优先显示自定义名称。',
        '修复特殊目录名导致终端进入错误目录的问题。启动命令发送结果不明时，保留已创建的终端并提示检查。',
      ],
      en: [
        'Resume a chat. In projects and terminals, search the 100 most recent chats in the current directory by title. Supports Codex, Claude Code, CodeBuddy and Pi.',
        'Share a reply. Include the question if you like, then preview, save or share the screenshot. Very long replies split into multiple images.',
        'Find your work faster. The drawer scrolls to the current item. Terminals and Agents have separate creation options.',
        'Move an Agent into a terminal. If Handmux can verify the process but cannot identify its chat, you can select one from history. Handmux checks that the chosen chat loaded before trying to stop the original process.',
        'Mermaid diagrams. Fixed a rendering failure for labels with line breaks.',
        'Window targeting. Fixed cases where a stale page could open a window in the wrong terminal after tmux restarted. Refresh pages left open during the upgrade before creating or deleting windows.',
        'Link cards show readable Chinese text and preserve the original address when copied. Rex windows show custom names first.',
        'Fixed terminals opening in the wrong folder for some directory names. If startup is unconfirmed, the new terminal stays available for inspection.',
      ],
    },
  },
  {
    version: '0.41.0',
    date: '2026-12-19',
    highlight: {
      zh: '对话和 Markdown 支持数学公式，长回答阅读更稳定',
      en: 'Math in chats and Markdown, smoother reading in long replies',
    },
    items: {
      zh: [
        '对话和 Markdown 预览支持数学公式。长公式可左右滑动，对话里长按可选取整条公式，复制引用块或整条回答时保留公式源码。',
        '长回答还在输出或已滑到底部时，可点「跳转到开头」从头读，点「回到底部」继续跟随。',
        '改善断线重连、切换对话和持续输出时回答短暂消失、阅读位置跳动的问题。重连时仍可上翻历史。',
        '自定义回答支持换行，填写和回看时最多显示四行，超出可滚动查看。回看时高亮已填答案。',
        '新建 Agent 或终端后直接打开。点小房子图标返回项目首页。',
        '确认删除项目将关闭其中的 Agent 和终端，包括接管的会话。仅从本机移除不会关闭会话。',
        '改善手机键盘遮挡输入框的问题。下载提示不再挤动菜单，轻点 HTML 预览正文可收起菜单。',
        '安装本版后，后续命令行升级会显示当前版本和安装结果。',
      ],
      en: [
        'Read math in chats and Markdown previews. Scroll wide equations sideways and long-press a formula in chat to select it. Copying a quote or a whole reply preserves the formula source.',
        'Jump to the start of a long reply while it streams or when you reach the bottom. Jump back to the bottom to follow new text.',
        'Reduced disappearing replies and scroll jumps during reconnects, chat switches and streaming. You can still load older messages during reconnection.',
        'Write multiline custom answers. Scroll through longer answers in a four-line field and see your answer highlighted during review.',
        'New Agents and terminals open immediately. Tap the home icon to return to the project overview.',
        'Confirming project deletion closes its Agents and terminals, including adopted sessions. Removing a project from one device keeps sessions running.',
        'Improved form positioning above the keyboard. Download notices no longer shift the menu, and tapping the HTML preview dismisses it.',
        'After you install this version, future CLI updates show the current version and the installation result.',
      ],
    },
  },
  {
    version: '0.40.1',
    date: '2026-12-18',
    highlight: {
      zh: '修复 Mac 更新 Codex 后旧对话连接卡住的问题',
      en: 'Reconnect to existing chats after updating Codex on macOS',
    },
    items: {
      zh: [
        '点上下文圆环，可在「会话状态」中查看当前会话运行的 Codex 版本。',
        '修复 Mac 更新 Codex 后，终端仍可用但项目对话一直显示「正在连接对话」的问题。',
        '减少 iPhone 主屏幕应用中键盘弹出后输入框移出屏幕或键盘上方出现大块空白的情况。',
      ],
      en: [
        'Tap the context ring to see the Codex version running in the current session.',
        'Fixed project chats getting stuck on “Connecting conversation” after updating Codex on macOS while the terminal still worked.',
        'Reduced gaps above the keyboard and cases where the input moved off screen in the iPhone Home Screen app.',
      ],
    },
  },
  {
    version: '0.40.0',
    date: '2026-12-17',
    highlight: {
      zh: '对话里看图、一键复制回答，手机上读源码',
      en: 'View diagrams, copy Markdown replies and read source files',
    },
    items: {
      zh: [
        '对话中的 Mermaid 图表可全屏缩放、拖动，也可切换到源码查看和复制。',
        '一键复制完整回答的 Markdown 原文。长回答读到中间可跳回开头。Codex 提供相应信息时可查看本轮开始时间、回答完成时间、耗时和状态。',
        '从文件列表打开源码和配置文件，支持行号、语法高亮、搜索和自动换行。预览时可下载原文件。',
        'Git 差异支持 Java、SQL、YAML 等更多语言的语法高亮。大文件仍可按纯文本阅读。',
        '通过电脑代理打开 HTTPS 网页时，等待 30 秒仍未就绪才开始诊断，减少慢网页加载时过早出现的错误提示。',
        '项目中的 Agent 和终端标签一起显示。手动调整本地终端行数后自动适配高度。',
        '修复刷新后阅读位置跳动、回答生成时横滑中断和首条提问顺序异常的问题。',
        '修复文件打开卡住、预览失败后多按一次返回和 macOS 临时目录路径解析错误的问题。',
      ],
      en: [
        'Zoom and pan Mermaid diagrams in replies, or switch to the source to view and copy it.',
        'Copy a full Markdown reply or jump to the start of a long answer. Codex shows the turn start, answer completion time, duration and status when available.',
        'Open source and configuration files with line numbers, highlighting, search and wrapping. Download originals from the preview.',
        'Git diffs highlight more languages including Java, SQL and YAML. Large files remain readable as plain text.',
        'Web previews now wait 30 seconds before checking an unresponsive HTTPS preview through the computer proxy, reducing premature warnings on slow pages.',
        'Project tabs show agents and terminals together. Local terminals fit their height after manual row changes.',
        'Fixed reading position jumps, interrupted horizontal scrolling during streaming and the order of the first question and reply.',
        'Fixed stalled file links, extra Back steps after failed previews and incorrect macOS temporary paths.',
      ],
    },
  },
  {
    version: '0.39.0',
    date: '2026-12-16',
    highlight: {
      zh: '手机上比较 Git 分支，按需恢复工作区会话',
      en: 'Compare Git branches on mobile and restore selected sessions',
    },
    items: {
      zh: [
        'Git 面板同屏查看改动与提交，浏览工作树、远端分支和分支独有的改动。确认刷新后才从远端拉取记录。',
        '差异页可逐个翻阅文件、区分已暂存和未暂存改动、复制代码或行号位置。文件和差异页共用自动换行设置。',
        '在设置 → 通用 → 工作区恢复中选择快照和会话，重名时可改名，也可选择是否绑定到本机。首页只显示提示。',
        '对话表格在宽屏充分利用空间，窄屏可横滑。点右上角可复制 Markdown 表格或引用正文。',
        'Codex 会话可同步其他设备修改的模型、思考强度和 Fast 状态。模型列表按会话复用一天，支持手动刷新。',
        '减少多设备查看终端和项目时的重复查询，弱网刷新失败时保留上次画面。',
        '修复刚入队的消息有时无法立刻引导，以及部分 Codex 提问需先上翻才能回退编辑的问题。',
        '修复部分 Codex 连接暂时不可用时影响其他会话保存的问题。',
      ],
      en: [
        'See changes and history together, browse worktrees and remote branches, and compare branch contributions. Fetch from a remote only after confirmation.',
        'Step through files, review staged and unstaged changes separately, and copy code or line references. File and diff views share a wrap setting.',
        'Choose a snapshot and sessions in Settings → General → Workspace recovery. Rename conflicts and choose whether to bind restored sessions to this device. The home screen shows a hint.',
        'Tables use available width and scroll sideways on narrow screens. Copy a Markdown table or quoted text from the top right.',
        'Codex reflects model, reasoning effort and Fast changes from other devices. Each running session reuses its model list for a day and supports manual refresh.',
        'Fewer repeated terminal and project queries across devices. A failed refresh on a weak connection keeps the last view.',
        'Fixed steering newly queued messages and missing revert-and-edit actions on older Codex prompts.',
        'Fixed a temporary Codex connection failure disrupting workspace saves for other sessions.',
      ],
    },
  },
  {
    version: '0.38.3',
    date: '2026-12-14',
    highlight: {
      zh: '修复 Codex 会话恢复问题，新增浏览器诊断信息',
      en: 'Codex session recovery fixes and browser diagnostics',
    },
    items: {
      zh: [
        '在「设置 → 关于 → 诊断信息」查看并复制版本、浏览器功能和近期异常摘要。诊断信息不会自动上传。',
        '修复项目 Codex 会话恢复后提示「暂时无法确认运行状态」的问题，能核实原进程和会话时自动修复旧关联。',
        '修复重新打开 Codex 长对话时，已回答的问题重复出现在底部的问题。',
        '修复通过局域网 HTTP 访问时点击「新建终端」无反应的问题。',
        '浏览器限制剪贴板访问时，自动尝试备用复制方式。',
        '修复浏览器限制 UUID 接口时，发送消息、托管项目资源、启动 Agent 或执行任务可能失败的问题。',
      ],
      en: [
        'View and copy versions, browser capabilities and recent error summaries in Settings → About → Diagnostics. Nothing is uploaded automatically.',
        'Fixed unknown status after resuming Codex project sessions. Older links are repaired when the original processes and conversation can be verified.',
        'Answered questions no longer appear twice when you reopen a long Codex conversation.',
        'Fixed New Terminal when accessing a project over HTTP on your local network.',
        'Handmux tries another copy method when the browser blocks clipboard access.',
        'Fixed failures when sending messages, adding existing resources to projects, starting Agents or running tasks in browsers that restrict UUID access.',
      ],
    },
  },
  {
    version: '0.38.2',
    date: '2026-12-14',
    highlight: {
      zh: '修复项目 Agent 恢复和终端关闭问题',
      en: 'Fixes for resuming project Agents and closing stopped terminals',
    },
    items: {
      zh: [
        '修复 tmux 3.8 下已停止的项目 Agent 无法恢复、已停止的项目终端无法关闭的问题。',
        '修复旧版接管的 Codex 会话因工作目录记录错误而无法恢复的问题，无需重新绑定。',
      ],
      en: [
        'Fixed an issue on tmux 3.8 that prevented resuming stopped project Agents or closing stopped project terminals.',
        'Fixed resume failures caused by incorrect working directories in previously adopted Codex sessions. No need to reconnect the Agent.',
      ],
    },
  },
  {
    version: '0.38.1',
    date: '2026-12-14',
    highlight: {
      zh: '降低多窗格待机开销，修复 tmux 中文显示',
      en: 'Lower idle overhead and corrected Chinese text in tmux',
    },
    items: {
      zh: [
        '多窗格待机时减少后台进程创建和重复扫描。',
        '修复部分环境下 tmux 会话名、窗口名和路径中的中文显示为下划线的问题。',
        '项目里的 Codex 启动或恢复检查失败时，终端会标明失败环节。',
      ],
      en: [
        'Idle panes share checks to reduce background processes and repeated scans.',
        'Fixed Chinese characters appearing as underscores in tmux session names, window names and paths on some systems.',
        'The terminal now identifies which check failed when starting or resuming Codex in a project.',
      ],
    },
  },
  {
    version: '0.38.0',
    date: '2026-12-14',
    highlight: {
      zh: '本机 Rex 终端接入与 Codex 对话回退',
      en: 'Local Rex terminals and Codex conversation rollback',
    },
    items: {
      zh: [
        '在 handmux setup 的「终端后端」开启 Rex 并重启后，可管理本机 Rex 会话、窗口和分屏。实验性功能，默认关闭。',
        'Rex 普通窗格可启动或恢复托管 Codex，并使用 Handmux 对话、审批、收件箱和恢复能力。',
        'Codex 对话支持回退到之前的提问并编辑；确认后恢复原提问，由用户修改并手动发送。',
        '点击「已回答」或回答消息前的回复图标，回看 Codex 异步提问和当时的回答。',
        '项目中的 Codex Agent 可从对话页重启，保留原会话和历史。',
        '可在手机上触摸操作支持鼠标协议的全屏终端应用，并调整和恢复 Rex 分屏尺寸。',
        '修复重启后部分项目 Agent 无法恢复的问题。无法确认运行状态时，可单独删除配置并保留进程。',
        '修复 Codex 回退、长对话和断线恢复时可能出现的历史或输入状态问题。',
        '修复移除排队消息后，重启可能导致对话不可用、其他设备重试可能重新入队的问题。',
      ],
      en: [
        'Enable Rex under Terminal backends in handmux setup and restart to manage local Rex sessions, windows, and panes. This experimental feature is off by default.',
        'Start or resume managed Codex in a regular Rex pane, with Handmux conversations, approvals, Inbox, and recovery.',
        'Roll back to an earlier prompt in a Codex conversation and edit it. After confirmation, revise the restored prompt and send it manually.',
        'Tap Answered or the reply icon on your message to review a Codex question and your original answer.',
        'Restart a project Codex Agent from chat and keep the same session and history.',
        'Use touch with full-screen terminal apps that support mouse input, and adjust or restore Rex split-pane sizes.',
        'Fixed project Agent recovery after a restart. If the running state cannot be verified, you can remove just the configuration and leave the process running.',
        'Fixed conversation history and composer state issues during Codex rollback, long conversations, and reconnects.',
        'Fixed conversation recovery after removing queued messages and prevented retries from restoring them.',
      ],
    },
  },
  {
    version: '0.37.2',
    date: '2026-12-11',
    highlight: {
      zh: 'Codex 对话交互与历史回退修复',
      en: 'Codex conversation controls and history fixes',
    },
    items: {
      zh: [
        'Codex 运行中发出的消息和提问直接显示在对话中。可随时回答，终端和对话页同步答复状态。',
        'Codex 文件引用显示为文件名，可点开预览文本和代码。',
        '修复在 Codex 终端回退并重新发送提问后，对话页停在旧回复的问题。',
        '修复长对话向上翻页时可能漏消息、以及回退后可能混入旧回复的问题。',
        '修复 CodeBuddy 授权弹窗可能缺少操作说明和代码的问题，支持直接在对话中处理。',
        '对话断线时保留输入、模型、权限和上下文用量，后台请求失败也不会弹窗打断输入。',
        '修复终端滚到最早的历史后无法往下翻的问题。',
        '修复 macOS 目录监听异常时 Handmux 反复崩溃的问题。',
      ],
      en: [
        'Codex messages and questions appear in the conversation while it runs. Answer immediately, with answers synced between terminal and conversation views.',
        'Codex file references show filenames. Tap to preview text and code files.',
        'Fixed conversation view getting stuck on old replies after editing and resending a previous prompt in the Codex terminal.',
        'Fixed missing messages when paging through long conversations and stale replies appearing after a rollback.',
        'Fixed missing descriptions and code in CodeBuddy approval prompts. Approvals can be handled in the conversation.',
        'Connection interruptions preserve your draft, model, permissions, and context usage. Background failures no longer interrupt typing with pop-ups.',
        'Fixed being unable to scroll down after reaching the oldest terminal history.',
        'Fixed repeated Handmux crashes when macOS directory watching fails.',
      ],
    },
  },
  {
    version: '0.37.1',
    date: '2026-12-07',
    highlight: {
      zh: '项目目录、Agent 澄清与工作区快照',
      en: 'Project directories, Agent questions, and workspace snapshots',
    },
    items: {
      zh: [
        '项目首页、Agent 和终端统一从项目目录打开文件和 Git。文件浏览器与 Git 选目录时可一键回到项目目录。',
        'CodeBuddy 和 Claude Code 的单选提问支持确认、取消，以及在原生问题允许时自行输入答案。',
        '链接弹窗右上角可一键复制完整网址。',
        '在对话或终端草稿输入框粘贴图片，会自动上传并填入图片路径。',
        '统一下拉菜单和展开、收起图标。',
        '修复 tmux 分屏退出后导致整份工作区快照无法保存的问题。',
        '输入时暂缓显示带重试按钮的连接提示，避免遮挡输入区。',
      ],
      en: [
        'Project home, Agents, and terminals open Files and Git at the project directory. Jump back to it from the file browser or Git repository picker.',
        'For single-choice CodeBuddy and Claude Code questions, confirm or cancel in the conversation, or enter a custom answer when the question allows it.',
        'Copy the full URL from the top right of the link popover.',
        'Paste an image into a conversation or terminal draft to upload it and insert its file path.',
        'Unified dropdown and disclosure icons.',
        'Fixed an exited tmux pane blocking the entire workspace snapshot from being saved.',
        'Connection notices with a Retry button wait until you finish editing so they never cover the input.',
      ],
    },
  },
  {
    version: '0.37.0',
    date: '2026-12-05',
    highlight: {
      zh: '项目视角 · 文件就地编辑',
      en: 'Project view · edit files in place',
    },
    items: {
      zh: [
        '项目视角可管理具名 Agent 和普通终端，查看最近活跃状态和 Git 概况，并在项目设置里查看项目规范。',
        '可按分屏接管已有 Agent 或终端，从项目抽屉或收件箱继续。Codex Agent 有可恢复对话时可以停止运行并续接原会话。',
        '文件阅览器可直接编辑并保存 Markdown 和 HTML，支持撤销、重做及 Markdown 实时预览。',
        '项目和终端视角分别记住上次打开的位置，启动时显示统一的加载提示。',
        '长 Codex 对话先显示最近的消息，向上滚动时再加载早期记录。',
        '修复 CodeBuddy 对话第一条消息卡在队列，以及 Agent 正常工作时误报需要到终端处理的问题。',
        '修复输入法按回车选字时误提交的问题。打开排队消息编辑框时，光标停在文末。',
      ],
      en: [
        'Project view organizes named Agents and terminals, shows recent activity and Git status, and opens project instructions from project settings.',
        'Take over an existing Agent or terminal by tmux pane and continue from the project drawer or Inbox. Stop and resume a Codex Agent when its previous conversation is available.',
        'Edit and save Markdown and HTML in the file viewer, with undo, redo, and live Markdown preview.',
        'Project and terminal views remember their last location independently, with a shared loading screen at startup.',
        'Long Codex conversations show the latest messages first and load earlier history as you scroll up.',
        'Fixed the first CodeBuddy message getting stuck in the queue and spurious requests to intervene in the terminal while an Agent is working.',
        'Fixed Enter submitting forms while selecting IME candidates. Editing a queued message now places the caret at the end.',
      ],
    },
  },
  {
    version: '0.36.0',
    date: '2026-10-22',
    highlight: {
      zh: '对话定时消息 · 限额后定时继续',
      en: 'Scheduled messages · plan a retry after usage limits',
    },
    items: {
      zh: [
        '对话新增定时消息，支持一次性、每小时、每天、每周和循环截止时间；同一分屏多端共享，关闭客户端后服务器仍会发送。',
        '定时任务支持手动触发、暂停、终止、编辑时自动暂停和复制已结束消息，发送异常可独立处理。',
        '限额提示可打开定时继续草稿，可靠恢复时间后预留一分钟；保存才创建任务，不自动重试。',
        '手动与定时消息共用 20 条待发上限，循环会跳过待发的相同正文；确认分屏删除后清理其定时记录，不影响已入队消息或对话历史。',
        '全屏终端工具弱化外框和高光，按钮反馈更柔和。',
        '用量重置倒计时旁显示本地日期和时间，并以“约”标注预计时刻。',
        '修复网页预览窄屏宽度不足、电脑初次打开布局过窄的问题，保留强制宽屏。',
        '修复到期设备仍占用名称的问题，终端遇到重名时提示换名。',
        '修复终端模式下检测到新构建却不显示刷新提示的问题。',
      ],
      en: [
        'Added one-time, hourly, daily, and weekly conversation messages with a recurrence cutoff; clients share schedules for the same pane, and the server sends them while clients are closed.',
        'Schedules support manual triggers, pause, termination, automatic pausing during edits, copying ended messages, and independent handling of delivery exceptions.',
        'Usage-limit notices can open a retry draft one minute after a reliable recovery time; a schedule is created only when saved, with no automatic retry.',
        'Manual and scheduled messages share a 20-message pending limit; recurring messages skip identical pending content, and confirmed pane removal clears schedules without affecting queued messages or conversation history.',
        'Fullscreen terminal tools use a subtler outline without the bright rim, with smoother button feedback.',
        'Usage reset countdowns now show an estimated local date and time, marked as approximate.',
        'Fixed narrow web previews leaving unused width and desktop previews initially opening too narrow, while preserving forced wide mode.',
        'Fixed expired devices blocking name reuse, with actionable name-conflict guidance in the terminal.',
        'Fixed the refresh notice for a new build not appearing in terminal mode.',
      ],
    },
  },
  {
    version: '0.35.0',
    date: '2026-10-20',
    highlight: {
      zh: '会话快捷操作 · 终端工具收放与位置记忆',
      en: 'Session actions · collapsible terminal tools with saved positions',
    },
    items: {
      zh: [
        '对话页上下文弹窗新增“压缩会话”和“新会话”，按 Agent 能力显示；新会话需确认，旧历史保留。',
        '全屏终端工具可在原位展开、收起，沿右侧上下拖动，并记住本浏览器的状态和位置；更小的半透明按钮减少遮挡，收起不关闭已开启的行高亮。',
        '网页浏览器采用紧凑工具栏，统一网址和目录入口；彩色图标切换直连、代理、静态，长地址支持左右滑动查看。',
        '修复调整窗口或分屏高度后，“适配高度”仍使用旧尺寸的问题。',
        '修复实时终端全屏程序的光标行高亮不显示的问题。',
        '修复 Codex 历史查询失败后持续显示旧内容，以及重连时已完成回复暂时消失的问题。',
        'AI 提问工具在标题下直接展示问题正文和选项；普通工具的单行摘要和详情展开方式不变。',
        '修复 tmux 3.8 下工作区快照和布局恢复的问题，保留旧版 tmux 支持。',
      ],
      en: [
        'Added Compact session and New session to the conversation context panel when supported by the Agent; starting a new session requires confirmation and preserves previous history.',
        'Fullscreen terminal tools collapse and expand in place, drag vertically along the right edge, and remember their state and position in this browser; smaller translucent controls reduce obstruction, and collapsing keeps an enabled cursor-line highlight on.',
        'A compact browser toolbar unifies URL and directory entry, with a color-coded icon for direct, proxy, and static modes and horizontal scrolling for long addresses.',
        'Fixed Fit height using old dimensions after resizing a window or pane.',
        'Fixed the cursor-line highlight not appearing in fullscreen programs in live terminal mode.',
        'Fixed stale Codex history after query failures and completed replies temporarily disappearing across reconnects.',
        'AI question tools show question text and choices below the title; ordinary tools retain their single-line summaries and detail views.',
        'Fixed workspace snapshots and layout recovery on tmux 3.8 while retaining support for older tmux versions.',
      ],
    },
  },
  {
    version: '0.34.0',
    date: '2026-10-12',
    highlight: {
      zh: 'Codex 会话重启 · 分屏尺寸与代码复制',
      en: 'Codex session restart, pane sizing, and code copying',
    },
    items: {
      zh: [
        '对话页上下文弹窗新增 Codex“重启会话”：保留原会话历史，显示启动进度，失败时可前往终端恢复；当前任务会中断，不会自动重发。',
        '对话回复中的代码块支持一键复制，横向滚动时按钮保持固定；修复文档代码块复制按钮跟着滚动的问题。',
        '窗口宽高在多分屏时也可调整；分屏支持可调整方向的宽高和布局恢复，地图及尺寸提示同步更新。',
        '会话、窗口和分屏管理弹窗显示 tmux ID；分屏不能单独调整时提示到窗口管理操作。',
        '修复右拉抽屉后回滑越过起点时，终端跟着横向滚动的问题。',
        '修复 Codex 收件箱状态停止更新的问题，避免一个分屏的异常影响其他分屏。',
        '修复 DeepSeek 欠费时 API 用量提示数据不支持的问题。',
        '修复打包安装后的 SSH 隧道反复退出、无法获得公网地址的问题。',
      ],
      en: [
        'Added Restart session for Codex in the conversation context panel, preserving history with startup progress and terminal recovery; the active task is interrupted and is not automatically resent.',
        'Added one-click copying to reply code blocks with a fixed button during horizontal scrolling, and fixed document code-copy buttons moving with the code.',
        'Window width and height can be adjusted with multiple panes; panes support resizing on available axes and layout restore, with synchronized maps and size hints.',
        'Session, window, and pane management sheets show tmux IDs; unavailable pane resizing points to window management.',
        'Fixed the terminal panning horizontally when a drawer drag reverses past its starting point.',
        'Fixed Codex Inbox state updates stopping, and isolated failures to the affected pane.',
        'Fixed unsupported-data errors in API usage when a DeepSeek account is overdrawn.',
        'Fixed packaged SSH tunnels repeatedly exiting without a public address.',
      ],
    },
  },
  {
    version: '0.33.4',
    date: '2026-10-10',
    highlight: {
      zh: '修复终端实时连接、电脑键盘与 Codex 排队',
      en: 'Fixes live terminal, desktop keys, and Codex queues',
    },
    items: {
      zh: [
        '修复终端实时模式无法连接、持续退化为快照模式的问题。',
        '修复电脑物理键盘的方向键、Home/End 和删除键输入问题；大文本输入保持正常。',
        '修复 Codex 回合失败后消息一直排队、无法立刻引导或删除的问题。',
      ],
      en: [
        'Fixed live terminal mode failing to connect and staying in snapshot mode.',
        'Fixed desktop arrow, Home/End, and delete key input while preserving large text input.',
        'Fixed messages staying queued after a failed Codex turn, with steer and remove controls missing.',
      ],
    },
  },
  {
    version: '0.33.3',
    date: '2026-10-06',
    highlight: {
      zh: 'Claude 余额不足提示更明确',
      en: 'Clearer Claude insufficient-balance errors',
    },
    items: {
      zh: [
        '修复 Claude API 余额不足时错误显示为未知错误的问题。',
      ],
      en: [
        'Fixed Claude API insufficient-balance failures being shown as unknown errors.',
      ],
    },
  },
  {
    version: '0.33.2',
    date: '2026-10-03',
    highlight: {
      zh: '修复 v0.33.1 发布包的构建兼容问题',
      en: 'Fixes build compatibility in the v0.33.1 package',
    },
    items: {
      zh: [
        '修复 v0.33.1 发布包与 workspace Docker 构建上下文的兼容问题。',
      ],
      en: [
        'Fixed v0.33.1 package compatibility with the workspace Docker build context.',
      ],
    },
  },
  {
    version: '0.33.1',
    date: '2026-10-02',
    highlight: {
      zh: '对话复制和工作区操作更顺手',
      en: 'Smoother conversation copying and workspace actions',
    },
    items: {
      zh: [
        '对话消息长按菜单改为“全选、复制、添加到对话”；全选整条消息后浮窗继续保留。',
        '收紧会话加号触控范围，统一会话与分屏控件的间距、图标和位置；新建窗口不再自动弹出键盘。',
        '修复复制超长终端输入后按回车无法发送的问题。',
        '修复跨 Session 切换 Window 无反应，以及分屏后 pane 地图没有及时刷新的问题。',
      ],
      en: [
        'Long-pressing a conversation message now offers Select all, Copy, and Add to chat; the menu stays open after selecting the whole message.',
        'Tightened the Session plus-button hit area, aligned the spacing, icons, and positions of Session and pane controls, and stopped new-window creation from opening the keyboard automatically.',
        'Fixed long terminal input failing to send after pressing Enter.',
        'Fixed Window switching across Sessions doing nothing, and pane maps staying stale after a split.',
      ],
    },
  },
  {
    version: '0.33.0',
    date: '2026-09-30',
    highlight: {
      zh: '终端路径高亮不再闪烁 · 服务更新提示更可靠',
      en: 'Steady terminal paths · reliable service update prompts',
    },
    items: {
      zh: [
        '修复终端更新时文件路径高亮反复消失又出现的问题，持续输出时画面更稳定。',
        '单选授权和问题卡片选中后立即提交；多选卡片仍保留确认步骤。',
        'handmux 服务更新时，对话页会提示立即刷新并说明数据保护；关闭提示后，左侧抽屉顶部的刷新按钮会一直保留红点。',
        '版本号现在带有简短的部署构建 ID；启动时会和访问地址、二维码信息一起显示，同一份安装包在重启后保持相同 ID。',
        '修复 Session、Window 和 pane 切换期间临时显示错误 pane、输入框状态被重置或其他窗口列表短暂消失的问题。',
        '绑定已有 Session 后会明确显示结果，抽屉和当前工作区保持在正确位置。',
        '修复 Claude 后台 Shell 回合结束后普通消息仍然排队的问题。',
      ],
      en: [
        'Fixed file path highlights disappearing and returning during terminal updates, so sustained output stays steady.',
        'Single-choice approval and question cards now submit as soon as an option is selected; multi-select cards keep their confirmation step.',
        'When the handmux service is updated, the conversation page explains why to refresh immediately; after dismissal, the refresh button beside the drawer Settings keeps its red dot.',
        'Versions now include a short deployment build ID, shown with the startup address and QR information; the same installed package keeps its ID across restarts.',
        'Fixed temporary panes, reset composer state, and briefly missing window lists while switching Sessions, Windows, and panes.',
        'Binding an existing Session now shows a clear result and keeps the drawer and current workspace in the right place.',
        'Fixed ordinary messages staying queued after a Claude background Shell turn ended.',
      ],
    },
  },
  {
    version: '0.32.1',
    date: '2026-09-28',
    highlight: {
      zh: '抽屉与工作区切换更顺滑',
      en: 'Smoother drawer and workspace switching',
    },
    items: {
      zh: [
        '抽屉 Window 现在显示 Agent 标识和收件箱状态；多 pane Window 可用浮动列表直接切换，单 pane 不再显示“1”。',
        '窗口与分屏选择会立即生效；各 Session 独立加载窗口，展开一个 Session 不会影响其他 Session。',
        '修复窗口拓扑刷新时对话输入框、键盘或模型状态被重置的问题。',
        '修复收件箱状态点跳到其他分屏，以及展开 Session 时其他窗口列表暂时消失的问题。',
        '修复强制夜间模式重复反转终端文字与图标，以及 Claude 后台 Shell 回合结束后消息仍排队的问题。',
      ],
      en: [
        'Drawer windows now show Agent marks and Inbox status; a floating list switches multi-pane windows, while single-pane windows no longer show “1”.',
        'Window and pane selection applies immediately; each Session loads its windows independently without disturbing other Sessions.',
        'Fixed conversation composer, keyboard, or model state being reset during window topology refreshes.',
        'Fixed Inbox status leading to the wrong pane and other window lists disappearing briefly when a Session expands.',
        'Fixed forced dark mode inverting terminal text and icons twice, and messages remaining queued after a Claude background Shell turn ended.',
      ],
    },
  },
  {
    version: '0.32.0',
    date: '2026-09-24',
    highlight: {
      zh: '项目与会话导航全面升级 · 抽屉切换更顺滑',
      en: 'Project and session navigation, rebuilt',
    },
    items: {
      zh: [
        '新增项目与会话双模式入口：可以在抽屉里切换项目视角和会话视角；项目与任务页先提供即将上线的入口。',
        '会话抽屉按会话分组展示窗口，记住每个会话的展开状态，并显示窗口数量和当前窗口。',
        '会话和窗口支持新建、重命名、前移、后移、分屏管理、解绑和删除等操作；绑定页可以直接选择可用会话。',
        '切换窗口时先同步选中状态，再后台补齐 pane 信息；主屏窗口栏、抽屉和收件箱会保持同步。',
        '抽屉边缘滑入滑出增加跟手和回弹反馈；聊天复制和终端复制时拖动选区不会误触发抽屉。',
        '修复对话页首次加载或 Agent 重识别时输入框被卸载导致键盘收起的问题。',
        '修复 Markdown 文件预览的文档总标题被收起的问题；标题保持展开并照常参与朗读。',
      ],
      en: [
        'Added Project and Session entry points: switch between project and session views from the drawer; the project and task pages currently show a coming-soon entry.',
        'The session drawer groups windows by session, remembers each session’s expanded state, and shows pane counts and the current window.',
        'Sessions and windows now offer new, rename, move forward/back, split management, unbind, and delete actions; the binding sheet can select an available session directly.',
        'Window switching updates the selected state first and fills in pane details in the background; the window bar, drawer, and Inbox stay in sync.',
        'Drawer edge swipes now follow the finger with a rubber-band effect; dragging a chat or terminal copy selection no longer opens the drawer.',
        'Fixed the composer being unmounted, and the keyboard dismissed, while the conversation page was loading or an Agent was re-identified.',
        'Fixed document titles collapsing in Markdown previews; the title stays visible and remains available to read aloud.',
      ],
    },
  },
  {
    version: '0.31.1',
    date: '2026-09-22',
    highlight: {
      zh: '忙时默认排队 · 被拒可重发',
      en: 'Queue by default · refusals can be sent again',
    },
    items: {
      zh: [
        'Agent 正在跑回合时发送的消息改为排队，回合结束后自动发出；想插进当前回合，用「立刻引导」。',
        '被拒绝的排队消息可以点「重新发送」重新投递。',
        '屏幕上开着授权或确认卡片时不再提供「立刻引导」。',
        '授权、提问和复核卡片加了描边，浅色与暗色下都能看清边界。',
      ],
      en: [
        'A message sent while the Agent is running now queues and goes out when the turn ends; use "Guide now" to join the running turn.',
        'A refused queued message can be sent again with one tap.',
        '"Guide now" is no longer offered while an approval or confirmation card is on screen.',
        'Approval, question, and review cards now have a border, so they are easy to tell apart from the chat behind them.',
      ],
    },
  },
  {
    version: '0.31.0',
    date: '2026-09-22',
    highlight: {
      zh: 'CodeBuddy 对话接入 · Agent 状态更可靠',
      en: 'CodeBuddy chat support · more reliable Agent state',
    },
    items: {
      zh: [
        '新增 CodeBuddy 对话页：支持历史消息、发送、中断，以及授权和问题卡片。',
        '收件箱接入 CodeBuddy 的运行中、等待授权、已完成和出错状态，并支持绑定到对应窗口。',
        'Agent 管理跟随服务端声明，设置页可查看已接入的 Codex、Claude、Pi 和 CodeBuddy。',
        '修复对话切换、停止运行、原生命令和交互卡片变化时的状态错乱、消息排队与误跳终端问题。',
        '修复终端键盘与聊天键盘被自动切换的问题；每个 pane 会记住用户选择。',
        '修复发送失败提示常驻的问题；提示会自动消失，草稿仍会保留。',
        '文件浏览器支持按名称、时间、大小等方式排序，并显示文件修改时间。',
      ],
      en: [
        'Added CodeBuddy chat with history, sending, interruption, approval gates, and question cards.',
        'CodeBuddy now appears in Inbox with working, approval, completed, and error states, and can bind to its window.',
        'Agent management follows the server declaration; Settings can show connected Codex, Claude, Pi, and CodeBuddy integrations.',
        'Fixed stale state, queued messages, and unwanted terminal fallbacks during conversation switches, stops, native commands, and interaction cards.',
        'Fixed terminal and chat keyboards switching automatically; each pane remembers the user choice.',
        'Fixed send errors staying below the composer forever; the notice now dismisses itself while the draft remains.',
        'File browsing now supports sorting by name, time, and size, and shows modification times.',
      ],
    },
  },
  {
    version: '0.30.0',
    date: '2026-09-19',
    highlight: {
      zh: '文档预览全面升级：朗读、目录、查找、图表',
      en: 'A full document reader: read-aloud, outline, search, diagrams',
    },
    items: {
      zh: [
        '新增朗读：点正文任意一句即从该句接着读，支持倍速，朗读时自动跟随当前句；代码块按行读。',
        '新增目录：左侧滑出的大纲可按节收起；正文里的标题左侧也能折叠该节内容（标题行始终可见）。',
        '新增文档内查找：命中高亮并显示「第几/共几」，可上一个/下一个循环跳转。',
        '新增「更多」浮窗：文件路径、大小、修改与创建时间（路径可复制），并支持复制 Markdown 原文、字数与字符数、重新加载。',
        '支持 Mermaid 图表与脚注；每个代码块右上角可一键复制。',
        '文档内锚点、以及 Agent 打印的 file.md#小节 链接都能直接跳到对应标题；网址改为在应用内置浏览器打开。',
        '每份文档记住阅读位置；长文滚动后可一键「回到顶部」。',
        '打开文件与重新加载都会先显示「加载中」，大文件不再点了没反应；出错不再整屏变黑。',
        '修复终端在应用隐藏光标时可能与 tmux 光标错位、导致同一段内容重复显示的问题。',
      ],
      en: [
        'Read aloud: tap any sentence to continue reading from there, with speed control and auto-follow; code blocks are read line by line.',
        'Outline: the left drawer lists every heading and folds by section; headings in the document fold their own content too.',
        'Search inside the document: matches are highlighted with a count and next/previous.',
        'File info panel: path, size, modified and created times (path copies in one tap), plus copy the Markdown source, word counts and reload.',
        'Mermaid diagrams and GFM footnotes; one-tap copy on every code block.',
        'In-document anchors and the file.md#section links an agent prints now jump to the right heading; links open in the built-in browser.',
        'Each document remembers your reading position, and long documents get a back-to-top button.',
        'Opening and reloading show a loading page first, so large files no longer freeze; a failure no longer blanks the app.',
        'Fixed the terminal repeating the same content when the app hides the cursor and the parser drifts from tmux.',
      ],
    },
  },
  {
    version: '0.29.2',
    date: '2026-09-18',
    highlight: {
      zh: '修复 Linux 下 Claude 事件上报的兼容问题',
      en: 'Compatibility fix for Claude event reporting on Linux',
    },
    items: {
      zh: [
        '修复个别 Linux 环境下 Hook 读取进程信息失败的问题：进程表不可读时回退到兼容取值，Claude 的收件箱与完成事件不受影响。',
      ],
      en: [
        'Fixed Hook process lookup failing in some Linux environments: it now falls back to the compatible value when procfs is unreadable, so Claude Inbox and completion events are unaffected.',
      ],
    },
  },
  {
    version: '0.29.1',
    date: '2026-09-18',
    highlight: {
      zh: '修复 Claude 对话入口丢失 · 长时间运行不再变卡',
      en: 'Fix lost Claude chat entries · no slowdown after long runs',
    },
    items: {
      zh: [
        '修复 WSL2 上 Claude 对话入口反复消失、收件箱状态中断的问题；进程识别不再受系统时间调整影响。',
        '修复 Linux 上 Claude 的活动状态（进行中/空闲/等待）一直显示不出来的问题。',
        '修复 Linux 上 Claude 自动更新删掉旧版本文件后被识别不到的问题。',
        '修复长时间运行或反复重连后变卡、占磁盘的问题：不再可达的内部状态会被回收。',
        '修复切换会话时短暂显示"无法连接 Codex 会话"的问题；过渡期间改为显示加载中。',
      ],
      en: [
        'Fixed Claude chat entries and Inbox state repeatedly dropping on WSL2; process identity no longer follows system clock adjustments.',
        'Fixed Claude activity (working / idle / waiting) never showing on Linux.',
        'Fixed Claude not being recognized on Linux after its own auto-update removed the older binary file.',
        'Fixed the service slowing down and growing on disk after long runs or repeated reconnects; unreachable internal state is now reclaimed.',
        'Fixed a misleading "Could not connect to the Codex session" flash while a conversation switches; it shows the shared loading state instead.',
      ],
    },
  },
  {
    version: '0.29.0',
    date: '2026-09-16',
    highlight: {
      zh: '可信设备与可信地址保护',
      en: 'Trusted device and address protection',
    },
    items: {
      zh: [
        '新增 Token + 可信设备双层认证，以及可信地址保护；支持网页和 CLI 管理设备、授权、有效期与撤销。',
        '新增清晰的认证控制：可查看并开启两层保护，明确授权范围和关闭风险。',
        '修复 DeepSeek 欠费金额显示错误。',
      ],
      en: [
        'Added layered Token + trusted-device authentication and trusted address protection, with Web and CLI management for devices, authorization, expiry, and revocation.',
        'Added clear authentication controls for viewing and enabling both protection layers, with explicit authorization scope and disable-risk guidance.',
        'Fixed incorrect DeepSeek overdue balances.',
      ],
    },
  },
  {
    version: '0.28.0',
    date: '2026-09-11',
    highlight: {
      zh: 'Claude 对话更可靠 · 工具图片预览',
      en: 'More reliable Claude chat · tool image previews',
    },
    items: {
      zh: [
        '对话页新增工具图片预览：图片按实际比例居中显示，支持缩放、保存、分享和失败重试。',
        '修复 Claude 停止、compact、原生命令、选项选择和收件箱状态异常导致消息排队的问题。',
        '修复模型和 Goal 弹窗切换会话后重复打开；队列编辑、Codex /review 和工作区状态更可靠。',
      ],
      en: [
        'Added tool image previews in chat: images stay centered at their natural size, with zoom, save, share, and retry support.',
        'Fixed Claude stop, compaction, native commands, option selection, and Inbox states leaving messages queued.',
        'Fixed Model and Goal sheets reopening after session switches; queue editing, Codex /review, and workspace state are more reliable.',
      ],
    },
  },
  {
    version: '0.27.2',
    date: '2026-09-08',
    highlight: {
      zh: '修复多标签页偶发鉴权弹窗',
      en: 'Fix intermittent authentication prompts across tabs',
    },
    items: {
      zh: ['修复切换浏览器标签页或实时终端连接延迟时，偶发误弹鉴权页面的问题。'],
      en: ['Fixed an intermittent authentication prompt when switching browser tabs or when a live terminal connection was delayed.'],
    },
  },
  {
    version: '0.27.1',
    date: '2026-09-08',
    highlight: {
      zh: '腾讯语音 · 终端光标修复 · Codex 对话恢复',
      en: 'Tencent voice · terminal cursor fixes · Codex chat recovery',
    },
    items: {
      zh: [
        '面向 0.26 升级用户的完整汇总：0.27.0 已公开 GitHub 源码和 Release，但未完成 npm / Homebrew 分发；本版承接这些更新并加入后续修复，保留 0.27.0 历史记录。',
        '语音新增腾讯实时与一句话识别，保留讯飞实时识别；三种方案共享音量波形与录音动效，识别文字插入起录时的光标位置，不清空已有草稿。',
        'handmux setup 会验证语音配置；设置页可调整腾讯语气词过滤级别，关闭语音保留方案和凭据。',
        '修复语音录制、网络或识别失败没有提示，以及终端录音时点击输入框丢失最终文字的问题；终端聊天与对话输入卡片均可点击停止录音并完成识别。',
        '修复实时终端输入后的双光标、光标停在上一字符及文件路径高亮闪烁问题。',
        '工具输入、输出和 Diff 裁剪时在实际位置说明原因；修复 Codex 上下文压缩时内部摘要短暂闪入正文的问题。',
        '终端与对话字体可分别调整，对话字号支持 10–20px；终端字号在两种视图下均可设置，消息正文字号不影响工具详情。',
        '修复原生 Codex 无法进入对话接管页的问题；核实准确会话后接管，中断时提供安全恢复或可复制命令指引；handmux codex resume 默认与原生命令一样只列当前目录会话。',
        '修复服务重启时对话消失并跳回终端，以及 compact 后重发成功仍残留“已发送”的问题；临时反馈离窗即丢弃，成功占位最多保留 10 秒，不影响真实队列和历史。',
        '修复 iOS 对话发送箭头不可见的问题。',
      ],
      en: [
        'A complete roundup for users upgrading from 0.26: 0.27.0 source and its GitHub Release were public, but npm / Homebrew distribution was not completed. This version carries those updates plus subsequent fixes; the 0.27.0 history is retained.',
        'Voice input adds Tencent real-time and sentence recognition alongside iFlytek real-time recognition. All three share level waveforms and recording animation, inserting text at the recording-start caret without clearing the draft.',
        'handmux setup verifies voice configuration. Settings can adjust Tencent filler-word filtering; turning voice off retains the profile and credentials.',
        'Fixed silent voice capture, network, or recognition failures and lost final text when tapping the terminal input during recording. Both terminal chat and the chat input card can be tapped to stop recording and finish recognition.',
        'Fixed duplicate live-terminal cursors, cursors left on the preceding character after typing, and flickering file-path highlights.',
        'Truncated tool input, output, and diffs explain the limit at the actual cut point. Fixed an internal summary briefly flashing into chat during Codex compaction.',
        'Terminal and chat font sizes can be set independently, with chat supporting 10–20px. Terminal font size remains adjustable in either view; message font size does not affect tool details.',
        'Fixed native Codex sessions missing the chat takeover page. Takeover verifies the exact session and offers safe recovery or a copyable command after interruption. handmux codex resume now defaults to the current directory, matching the native command.',
        'Fixed chat disappearing into terminal during Server restarts and sent placeholders lingering after a compact-time retry. Temporary feedback is discarded on leaving; accepted placeholders last at most 10 seconds without affecting real queues or history.',
        'Fixed the invisible iOS chat send arrow.',
      ],
    },
  },
  {
    version: '0.27.0',
    date: '2026-09-05',
    highlight: {
      zh: '腾讯语音输入 · 终端输入更准确',
      en: 'Tencent voice input · more accurate terminal typing',
    },
    items: {
      zh: [
        '语音输入新增腾讯实时与一句话识别，同时保留讯飞实时识别；三种方案共享实时音量波形与录音动效，识别文字会插入起录时的光标位置，不会清空已有草稿。',
        '语音配置会在首次设置、切换方案或修改字段后直接验证；设置页可调整腾讯语气词过滤级别，关闭语音会保留方案和凭据以便重新开启。',
        '修复语音录制、网络或服务商识别失败时没有提示的问题；未识别出文字时也会明确提示重试。',
        '修复实时终端连续输入英文、中文或使用方向键后偶发双光标或光标停在上一字符的问题；现在文字顺序正确，光标只在正确位置显示一次。',
        '修复 Codex 上下文压缩期间内部摘要短暂闪入正文的问题；工具输入、输出和 Diff 被裁剪时也会在实际位置说明原因。',
      ],
      en: [
        'Voice input adds Tencent real-time and sentence recognition alongside iFlytek real-time recognition. All three share the live level waveform and recording animation, and insert recognized text at the caret captured when recording started without clearing the draft.',
        'Voice configuration is verified after initial setup, a profile switch, or a field edit. Settings can adjust Tencent filler-word filtering, while turning voice off keeps the selected profile and credentials ready for re-enabling.',
        'Fixed voice capture, network, or provider recognition failures producing no visible feedback; an empty recognition result now clearly asks you to retry.',
        'Fixed live terminal typing occasionally showing two cursors or leaving the cursor on the preceding character. English and Chinese typing now stays in order with arrow-key navigation, and the cursor appears only once at the correct position.',
        'Fixed an internal summary briefly flashing into chat during Codex compaction. Truncated tool input, output, and diffs now also explain the limit at the actual cut point.',
      ],
    },
  },
  {
    version: '0.26.0',
    date: '2026-09-04',
    highlight: {
      zh: '对话精细复制 · Pi 上下文状态',
      en: 'Precise chat copy · Pi context status',
    },
    items: {
      zh: [
        '手机端 Agent 对话支持精细复制：长按消息、工具、Diff 或错误文字选词，拖动首尾手柄调整，并可扩展到屏幕整行或语义整段；流式更新和滚动期间也会保留选区。',
        'Pi 对话的上下文圆环现在显示原生实时用量、运行状态和工作目录；升级会可靠刷新 Connector，已在运行的 Pi 会话执行 /reload 后即可获得新能力。',
        '修复 Codex 历史中的 Diff 使用工作区外绝对临时路径时，更早的消息无法加载的问题。',
        '修复 Codex 只读沙箱配合自动审批时，权限模式被误显示为“自定义”的问题。',
        '修复空收件箱被单个异常 Agent pane 的降级状态长期覆盖为“正在重新连接”的问题。',
      ],
      en: [
        'Agent chat now supports precise copying on touch devices: long-press message, tool, diff, or error text to select a word, drag either handle to refine it, or expand to the rendered line or semantic paragraph; selections also survive streaming updates and scrolling.',
        'Pi chat’s context ring now shows native live usage, activity, and working directory. Upgrades reliably refresh the Connector; run /reload in an already-open Pi session to expose the new capability.',
        'Fixed older Codex history failing to load when a diff used an absolute temporary path outside the workspace.',
        'Fixed Codex read-only sandbox with automatic approval being mislabeled as a custom permission mode.',
        'Fixed an empty Inbox being indefinitely replaced by “Reconnecting” when a single Agent pane was degraded.',
      ],
    },
  },
  {
    version: '0.25.2',
    date: '2026-09-02',
    highlight: {
      zh: '修复 Agent 对话断流、排队与工具路径',
      en: 'Fixed Agent chat streams, queues, and tool paths',
    },
    items: {
      zh: [
        '修复 Codex 上下文压缩后回复不再实时显示，以及 Pi 历史推进、授权内容更新或 Bridge 启动失败后，对话可能断开、空白或无法重试的问题。',
        '发送状态未知的排队消息会先沿用原消息 ID 安全重试；若仍无法确认，消息会回到对话中，由你决定是否作为新消息再次发送。',
        '工具输入和输出中的本地路径恢复可读；用户主目录缩写为 ~/，密码、Token、Cookie 和私有地址仍会脱敏。',
        '修复订阅用量卡片操作菜单未靠右，以及再次点击三点按钮不能收起菜单的问题。',
      ],
      en: [
        'Fixed replies no longer streaming after Codex compaction, plus chats disconnecting, going blank, or becoming non-retryable after Pi history advances, authorization updates, or Bridge startup failures.',
        'Queued messages with unknown delivery now retry under their original message ID first; if delivery still cannot be confirmed, the message returns to the conversation so you can choose whether to send it again as new.',
        'Local paths in tool input and output are readable again. User home directories are shortened to ~/, while passwords, tokens, cookies, and private endpoints remain redacted.',
        'Fixed subscription-usage action menus not aligning to the right and not closing when their three-dot button was tapped again.',
      ],
    },
  },
  {
    version: '0.25.1',
    date: '2026-09-02',
    highlight: {
      zh: '修复 Codex 幽灵任务与对话空白',
      en: 'Fixed Codex ghost tasks and blank chats',
    },
    items: {
      zh: [
        '修复 Codex 自动生成标题或回顾摘要的临时线程被误认成当前会话，导致收件箱批量出现无法完成的幽灵“进行中”、对话页报错后空白的问题；服务重启后会重新绑定真实会话并自动撤销旧假状态。',
      ],
      en: [
        'Fixed Codex title and catch-up helper threads being mistaken for the current conversation, which created ghost “Working” inbox entries and left chat blank after an error. A Server restart now rebinds the real conversation and automatically withdraws stale false states.',
      ],
    },
  },
  {
    version: '0.25.0',
    date: '2026-09-01',
    highlight: {
      zh: 'Pi 原生接入 · 多 Agent 对话更可靠',
      en: 'Native Pi support · more reliable agent chat',
    },
    items: {
      zh: [
        '新增 Pi 原生接入：运行 handmux agent enable pi 显式启用接入，以后用 handmux pi 日常启动原生 TUI；Handmux 离线时 Pi 仍可正常使用，结果会在本机等待重放。Pi 对话需在设置中独立开启，当前仍为实验性功能。',
        'Claude Code、Codex 与 Pi 统一接入新的 Agent Runtime：多 pane 状态、完成与出错通知、跨设备已读和实时对话现在由同一套持久数据链提供。',
        '用量页支持单独刷新订阅；Codex 可查看账号、套餐与细分额度，API 分栏可在本机加密保存多个 DeepSeek 和 Moonshot (Kimi) 账户并读取官方余额。',
        'Codex 对话在长会话、切换 pane、Server 重启和弱网重连时更稳定；新会话首条消息、排队与立即引导、发送失败重试、上下文压缩详情都会原位恢复并持续对账。',
        '重写对话滚动与历史分页：上拉阅读不再被新输出抢回底部或推到页首；桌面复制、键盘焦点、前后台重连和统一错误提示也更符合系统习惯。',
        '文件上传支持 ZIP；中文 Markdown 路径、绝对目录和普通句点不再误判或乱码。会话状态还能直接查看当前 Git worktree 根路径与分支。',
        '最低运行环境提高到 Node.js 22.16；低版本会在启动前得到明确升级提示，Homebrew 安装仍会自动提供所需 Node。开机恢复恰遇 npm 替换 Agent 时会短暂等待安装完成，不再误报未安装或丢失恢复的 pane。',
      ],
      en: [
        'Added native Pi integration. Run handmux agent enable pi once, then use handmux pi for everyday native-TUI launches; Pi remains usable while Handmux is offline, with results queued locally for replay. Pi chat is independently enabled in Settings and remains experimental.',
        'Claude Code, Codex, and Pi now share the new Agent Runtime, with one durable data path for multi-pane state, completion and error notifications, cross-device read state, and live conversations.',
        'Usage subscriptions can now be refreshed individually. Codex shows account, plan, and detailed limits, while the API tab saves multiple DeepSeek and Moonshot (Kimi) accounts encrypted on this computer and reads their official balances.',
        'Codex chat is more reliable across long sessions, pane switches, Server restarts, and weak-network reconnects. First sends, queued and guided messages, safe retries, and context-compaction details now recover and reconcile in place.',
        'Reworked chat scrolling and history pagination so new output no longer steals the reading position or jumps to the top. Desktop copy, keyboard focus, foreground reconnects, and unified error feedback now follow platform conventions more closely.',
        'ZIP uploads are supported. Chinese Markdown paths, absolute directories, and ordinary punctuation no longer become broken links, while session status now shows the current Git worktree root and branch.',
        'The minimum runtime is now Node.js 22.16. Older runtimes receive a clear pre-launch upgrade message, while Homebrew continues to install the required Node automatically. If startup recovery overlaps an npm Agent replacement, Handmux briefly waits for installation instead of falsely reporting the Agent missing or losing restored panes.',
      ],
    },
  },
  {
    version: '0.24.0',
    date: '2026-08-11',
    highlight: {
      zh: 'Codex 任务进度与 Goal 原生上线',
      en: 'Native Codex task progress and Goals',
    },
    items: {
      zh: [
        'Codex 对话新增只读回合任务列表：当前运行步骤带动态状态，点按可用 Bottom Sheet 查看完整计划；回合结束后保留可恢复的任务摘要。',
        'Goal 现在完整融入对话：设置或重新开始会立即创建并启动新目标，进行中或暂停的目标常驻在任务列表下方，历史状态留在对应回合；统一详情支持编辑后重新开始、暂停、继续与清除。',
        '终端与对话可预览任意扩展名的文本文件；打开前会按内容区分文本与二进制，普通斜杠文字和未知 Markdown 目标不再误变成可点击路径。',
        '修复了发送消息后回复偶尔排到用户消息上方，以及主屏 App 从其他应用返回后终端或 Codex 对话可能停在旧画面的问题。',
        'Server、Web 与 CLI 底层完成严格 TypeScript 迁移，发布包改为只运行编译产物，并补强了私密状态、会话队列、服务恢复与错误边界。',
      ],
      en: [
        'Added a read-only turn task list to Codex chat: the active step carries a live indicator, the full plan opens in a Bottom Sheet, and a restorable task summary remains after the turn.',
        'Goals now live naturally in chat: setting or restarting creates and starts a fresh Goal immediately, active or paused Goals stay below the task list, and history stays with its original turn; one shared detail sheet supports edit-and-restart, pause, resume, and clear.',
        'Preview text files with any extension from terminal or chat. A content check separates text from binary files, while slash-separated prose and unknown Markdown targets no longer become misleading file links.',
        'Fixed replies occasionally appearing above the user message that started them, and terminal or Codex chat getting stuck on an old screen after returning to the installed app.',
        'Migrated the Server, Web app, and CLI internals to strict TypeScript, made release packages run compiled output only, and strengthened private state, session queues, service recovery, and API error boundaries.',
      ],
    },
  },
  {
    version: '0.23.0',
    date: '2026-08-09',
    highlight: {
      zh: 'Codex 托管对话正式上线',
      en: 'Managed Codex chat is here',
    },
    items: {
      zh: [
        '新增 Codex 托管对话视图：手机与终端保持同一会话，可实时查看 Markdown 回复、完整工具调用、提问与审批，并直接停止任务；断线或重新打开后仍能恢复完整对话。',
        '可用 handmux codex 直接启动托管会话，也可从普通 Codex 分屏原位接管并恢复准确会话；需要终端确认时会明确提示。',
        'Codex 回复期间可继续发送消息：默认按条排队到后续回合，也可编辑、删除或立即引导当前回复。',
        '输入区可直接调整模型、思考强度、Fast 和权限，查看上下文与会话状态，并使用 /goal、/compact、/clear；回复中的文件与网址也可直接在应用内打开。',
        'Codex 与 Claude Code 对话开关现已分开；Codex 正式支持托管对话，Claude Code 对话仍为独立的实验性功能。',
        '修复了应用长时间切到后台后不刷新、多分屏面板受网络阻塞，以及 iPhone 软键盘可能导致终端尺寸异常的问题。',
      ],
      en: [
        'Added managed Codex chat: the phone and terminal stay on the same session, with live Markdown replies, complete tool calls, questions, approvals and stopping; the full conversation recovers after a disconnect or reopen.',
        'Start a managed session with handmux codex, or take over a plain Codex pane in place and resume its exact session; Handmux clearly asks you to switch to the terminal when confirmation is needed.',
        'Keep sending while Codex is working: messages queue one by one for later turns, or can be edited, deleted, or guided into the current turn immediately.',
        'Change the model, reasoning effort, Fast and permissions from the composer, inspect context and session status, use /goal, /compact and /clear, and open files or URLs from replies directly in the app.',
        'Codex and Claude Code chat now have separate switches: managed Codex chat is fully supported, while Claude Code chat remains an independent experimental feature.',
        'Fixed stale state after a long app switch, network-blocked multi-pane panels, and iPhone soft-keyboard transitions that could leave the terminal at the wrong size.',
      ],
    },
  },
  {
    version: '0.22.1',
    date: '2026-08-04',
    highlight: {
      zh: '网页宽度与网站版本分开控制',
      en: 'Separate page width and site-version controls',
    },
    items: {
      zh: [
        '网页预览器将窄屏 / 宽屏与手机版 / 电脑版分开：宽度切换不重载页面，电脑代理可另外向网站请求所需版本并保留登录状态。',
        '修复了电脑代理临时重启、会话过期或丢失后可能停在错误页的问题，当前标签现在会自动恢复。',
      ],
      en: [
        'Web Preview now separates narrow/wide page width from mobile/desktop site requests: width changes do not reload, while computer proxy tabs can request a site version and keep their sign-in state.',
        'Fixed proxy tabs getting stuck on an error page after the computer proxy restarted or a browser session expired or disappeared; the current tab now recovers automatically.',
      ],
    },
  },
  {
    version: '0.22.0',
    date: '2026-08-03',
    highlight: {
      zh: '全屏设置 · 窗口与分屏管理更清晰',
      en: 'Full-screen Settings · clearer window and pane management',
    },
    items: {
      zh: [
        '设置改为全屏分组页面：常用选项使用统一的二级页，版本、更新日志、反馈和重新加载应用集中在首层。',
        '列宽调整移到对应的窗口管理或分屏管理中；单分屏调整窗口宽度，多分屏只调整所选分屏，并可恢复自动宽度或原分屏比例。',
        '推送通知、脚本推送和脚本推送记录的入口重新整理；关闭通知前会先确认，同一 App 安装重新开启后仍保留原设备 key。',
        '修复了冷启动时实时终端先显示快照，以及重启后从最近访问打开静态目录产生重复标签的问题。',
      ],
      en: [
        'Settings is now a full-screen grouped page with consistent detail views, while version, changelog, feedback, and Reload app stay on the first level.',
        'Column sizing now lives in Window or Pane Management: resize a single-pane window or the selected pane in a split, then restore automatic width or the original split ratio.',
        'Push notifications, Script push, and Script Push History are arranged more clearly; turning notifications off requires confirmation, and re-enabling keeps the same device key for that app installation.',
        'Fixed live terminals briefly starting in snapshot mode and static directories opening as duplicate tabs from Recently Visited after a restart.',
      ],
    },
  },
  {
    version: '0.21.0',
    date: '2026-08-03',
    highlight: {
      zh: '网页预览：手机直连、电脑代理与静态目录',
      en: 'Web preview: direct, computer proxy, and static folders',
    },
    items: {
      zh: [
        '新增常驻网页预览器：可由手机直连开发服务、localhost、内网和允许嵌入的网站，也可在配置 previewDomain 后经电脑代理访问；静态目录预览也已融合到同一界面。',
        '网址和静态目录现在使用统一的持久标签与最近访问；切换标签会保留页面、滚动和表单状态，支持手机/电脑视图、网页缩放、刷新、停止及用系统浏览器打开。',
        '电脑代理支持按设备隔离的 Cookie Profile，可在相关企业系统间复用 SSO Cookie，并可选择加密持久化、按网站清理或全部清理。',
        '运行 handmux 的最低 Node.js 版本由 18 提升至 20；网页电脑代理使用的底层依赖要求 Node.js 20。',
      ],
      en: [
        'Added a persistent Web Preview for direct phone access to development services, localhost, intranet pages, and sites that allow embedding, plus computer proxy access after previewDomain is configured; static folders now share the same interface.',
        'URL and static-folder previews now use unified persistent tabs and recent history; switching tabs preserves page, scroll, and form state, with mobile/desktop views, page zoom, refresh, stop, and Open in system browser.',
        'Computer proxy mode supports a device-isolated Cookie Profile that can reuse SSO cookies across related enterprise systems, with optional encrypted persistence and per-site or full cleanup.',
        'The minimum Node.js version for running handmux increased from 18 to 20 because the computer proxy\'s underlying dependency requires Node.js 20.',
      ],
    },
  },
  {
    version: '0.20.3',
    date: '2026-08-01',
    highlight: {
      zh: '实时终端显示更稳定流畅',
      en: 'More stable, smoother live terminals',
    },
    items: {
      zh: [
        '修复了实时终端持续输出时偶发缺行,以及内容较短、首次打开或展开键盘时画面位置不稳定的问题;长时间使用和多窗口同时打开也更流畅。',
      ],
      en: [
        'Fixed occasional missing lines during continuous live output and unstable positioning with short content, first open, or keyboard expansion; long sessions and multiple visible windows also stay smoother.',
      ],
    },
  },
  {
    version: '0.20.2',
    date: '2026-07-27',
    highlight: {
      zh: '实时终端长时间运行更流畅',
      en: 'Smoother long-running live terminals',
    },
    items: {
      zh: [
        '实时终端长时间打开、连续输出大量内容或电脑同时显示多个 PWA 时保持流畅;输出积压时会跳过过期画面并同步最新终端状态,tmux 历史仍可继续查看。',
      ],
      en: [
        'Live terminals stay responsive during long sessions, heavy output, and multiple visible PWAs; stale intermediate frames are skipped when output falls behind, while the latest tmux state and scrollback remain available.',
      ],
    },
  },
  {
    version: '0.20.1',
    date: '2026-07-26',
    highlight: {
      zh: '聊天发送修复 · 电脑键盘不中断',
      en: 'Reliable chat sending · uninterrupted desktop input',
    },
    items: {
      zh: [
        '电脑端焦点落在 Window 工具栏后,物理键盘输入和 Shift+Enter 仍会作用于当前终端;F5、F12 保留给浏览器。',
        '修复了聊天模式选择文件后没有开始上传、快速连按重复发送同一条内容的问题;空内容发送 Enter 的能力保持不变。',
      ],
      en: [
        'Physical keyboard input and Shift+Enter keep working after focus lands on the Window toolbar; F5 and F12 remain available to the browser.',
        'Fixed chat uploads not starting after file selection and rapid taps sending the same content more than once; sending Enter with an empty composer remains available.',
      ],
    },
  },
  {
    version: '0.20.0',
    date: '2026-07-26',
    highlight: {
      zh: '终端实时推送 · 弱网自动回退',
      en: 'Live terminal pushing · automatic network fallback',
    },
    items: {
      zh: [
        '手机和电脑的终端输出现在通过 WebSocket 实时推送;首次打开即可上滑浏览最近的 tmux 历史,继续上滑会加载更早内容,回到底部后重新同步最新画面。',
        '实时连接不可用或持续较差时会自动回退到快照拉取,稳定 30 秒后尝试恢复;右上角显示当前模式与延迟,设置中也可固定使用快照拉取并选择刷新频率。',
        '设置中新增「重新加载应用」,服务端更新后无需退出主屏应用即可载入新版客户端;设置二级页面和弹窗现在会按层返回。',
      ],
      en: [
        'Terminal output now uses WebSocket live pushing on phone and desktop; scroll up immediately for recent tmux history, keep scrolling for older content, and return to the bottom to resynchronize the latest screen.',
        'An unavailable or persistently poor live connection automatically falls back to snapshot pulling and retries after 30 stable seconds; the top-right status shows the current mode and latency, while Settings can pin snapshot pulling and choose its refresh rate.',
        'Settings now includes Reload app, so an updated server can load the new client without quitting the home-screen app; nested Settings pages and dialogs also return one layer at a time.',
      ],
    },
  },
  {
    version: '0.19.0',
    date: '2026-07-25',
    highlight: {
      zh: '电脑物理键盘直输 · Window 切换更流畅',
      en: 'Desktop keyboard input · faster window switching',
    },
    items: {
      zh: [
        '电脑浏览器现在可以用物理键盘直接操作终端,并支持常用终端快捷键、输入法和复制粘贴;Shift+Enter 可进入保留快捷用语、上传、历史和语音的草稿模式,设置中也可手动指定手机或电脑键盘模式。',
        '全站滚动条现在更统一;终端内容超宽时会显示独立横向滚动条,网络较慢时切换 Window 也会立即进入目标终端的加载页面。',
        'Agent 用量现在稳定展示所有设备共享的本机最新状态,Codex 主额度与 CLI /status 保持一致。',
      ],
      en: [
        'Desktop browsers can now drive the terminal directly from a physical keyboard, with common terminal shortcuts, IME, and copy/paste; Shift+Enter opens draft mode with shortcuts, uploads, history, and voice intact, and Settings can force Mobile or Desktop keyboard mode.',
        'Scrollbars are now consistent across the app; wide terminal content gets its own horizontal scrollbar, and switching Windows on a slow network enters the target terminal loading view immediately.',
        'Agent usage now keeps the latest machine state stable and shared across devices, while the main Codex quota matches CLI /status.',
      ],
    },
  },
  {
    version: '0.18.0',
    date: '2026-07-22',
    highlight: {
      zh: 'Tmux 工作区恢复 · 快捷栏自由定制',
      en: 'Tmux workspace recovery · customizable shortcuts',
    },
    items: {
      zh: [
        '新增 Tmux 工作区恢复:电脑或 Tmux 重启后,可从手机或 handmux restore 恢复上次的会话、窗口、分屏、目录和布局;Claude Code / Codex 会话还能继续原对话。',
        '新增 handmux shortcuts:可分别配置命令与聊天模式的共享快捷项;每台手机也能自由混排共享与本机项,或只在本机移除共享项。',
        'handmux setup 现在可以配置动态预览域名;预览不再自动续期,需要延长时由你手动续期或重新打开。',
      ],
      en: [
        'Added Tmux workspace recovery: after the computer or Tmux restarts, restore the previous sessions, windows, panes, working directories, and layouts from the phone or handmux restore; Claude Code and Codex sessions can also continue their original conversations.',
        'Added handmux shortcuts to configure shared command-mode and chat-mode items; each phone can also freely mix shared and local items or remove a shared item only on that device.',
        'handmux setup can now configure the dynamic-preview domain; previews no longer renew automatically and can be extended manually or reopened when needed.',
      ],
    },
  },
  {
    version: '0.17.8',
    date: '2026-07-20',
    highlight: {
      zh: '分屏地图显示尺寸 · iPhone 交互修复',
      en: 'Pane dimensions in the map · iPhone interaction fixes',
    },
    items: {
      zh: [
        '分屏地图现在会在空间足够的分屏里低调显示真实终端尺寸（列×行）,较小分屏仍保持简洁。',
        '修复了分屏地图在 iPhone 上无法显示、长按分屏时触发系统文字选择的问题。',
        '设置分屏列宽时现在会读取当前分屏的实际宽度,不同分屏不再互相沿用调整值。',
      ],
      en: [
        'The pane map now quietly shows each terminal\'s real columns × rows when space allows, while smaller tiles stay uncluttered.',
        'Fixed the pane map failing to appear on iPhone and long-pressing a pane triggering the system text-selection UI.',
        'Pane-width settings now read the active pane\'s actual width, so adjustments no longer carry over between panes.',
      ],
    },
  },
  {
    version: '0.17.7',
    date: '2026-07-20',
    highlight: {
      zh: '单实例启动兜底 · WSL 状态命令修复',
      en: 'Single-instance startup guard · WSL status fix',
    },
    items: {
      zh: [
        '修复安装开机自启后升级、重启可能产生两个后台实例,导致端口占用、URL 不出现或 stop 后仍可访问的问题;启停命令现在统一管理同一个服务,发现重复副本会列出 PID 并全部回收。',
        'handmux status 现在显示实际运行版本,升级后可区分已安装版本;修复了 WSL 中内容显示完毕却不返回命令行的问题。',
      ],
      en: [
        'Fixed upgrades or restarts creating two background instances after autostart was installed, which could occupy the port, hide the URL, or remain reachable after stop; lifecycle commands now manage one service and list/reap every duplicate PID.',
        'handmux status now shows the actual running version and distinguishes a newly installed version; fixed WSL terminals not returning to the prompt after status output completed.',
      ],
    },
  },
  {
    version: '0.17.6',
    date: '2026-07-20',
    highlight: {
      zh: '推送结果可追踪 · 对话与权限操作更可靠',
      en: 'Traceable push results · safer chats and permissions',
    },
    items: {
      zh: [
        '脚本通知现在会按设备显示成功或失败,失败详情会区分订阅失效、限流、推送服务不可用、拒绝和网络错误;handmux push 也不会再把零送达或部分失败报告为成功。',
        '修复了关闭通知、打开或删除通知记录、查询设备 key 等操作在浏览器或网络无响应时可能一直等待的问题;关闭本地通知开关现在会立即生效。',
        '长对话轮询不再遍历整段会话;历史记录统一每次加载 20 条,首次打开不足一屏时也会自动继续补取更早内容。',
        '权限确认卡调整为左侧取消、右侧确认;取消需要在 2 秒内再次点击,避免误触中断正在等待的请求。',
      ],
      en: [
        'Script notifications now show success or failure per device, with details for expired subscriptions, rate limits, unavailable push services, rejection, and network errors; handmux push no longer reports zero delivery or partial failure as success.',
        'Fixed notification disabling, inbox loading or deletion, and device-key lookup waiting forever when the browser or network stops responding; the local notification switch now turns off immediately.',
        'Long-chat polling no longer walks the entire session; history loads 20 messages at a time and automatically keeps fetching older messages when the first page does not fill the screen.',
        'Permission cards now place Cancel on the left and Confirm on the right; cancellation requires a second tap within two seconds to prevent accidentally interrupting a pending request.',
      ],
    },
  },
  {
    version: '0.17.5',
    date: '2026-07-20',
    highlight: {
      zh: '通知开启修复 · 长会话与设置可靠性提升',
      en: 'Notification setup fixed · stronger chat and settings reliability',
    },
    items: {
      zh: [
        '修复了安卓 Chrome 开启通知永久转圈、失效订阅假报成功以及更换域名后收不到通知的问题;注册、激活、FCM 与服务器上报现在会分别检查,失效订阅可自动重置。',
        '修复了超长对话反复全量解析、可能拖慢服务并持续占用手机内存的问题;对话记录改为增量读取并限制缓存规模。',
        '恢复设置里的完整版本更新历史;有新版本时的升级提示仍只展示最新一条,更早版本可按需展开。',
        '修复通知记录加载或删除失败时误显示为空、消息短暂消失的问题,现在会保留已有内容并提示重试。',
        '修复 Agent 退出后偶尔残留旧状态、普通 Node 程序被误认成 Codex 的问题;动态预览认证也限制在当前子域,启动失败会显示真实原因。',
      ],
      en: [
        'Fixed Android Chrome notification setup spinning forever, stale subscriptions being reported as enabled, and notifications not arriving after a domain change; registration, activation, FCM, and server reporting are now checked separately, with expired subscriptions reset automatically.',
        'Fixed very long chats being repeatedly parsed in full, which could slow the service and keep growing phone memory use; transcripts now load incrementally with bounded caches.',
        'Restored the complete version history in Settings; the upgrade prompt still shows only the newest release by default, with older versions expandable on demand.',
        'Fixed notification history appearing empty or briefly losing a message when loading or deletion failed; existing content is now preserved with a retry action.',
        'Fixed stale Agent state after exit and ordinary Node programs occasionally being mistaken for Codex; dynamic-preview authentication is now scoped to the current subdomain and startup failures show their real cause.',
      ],
    },
  },
  {
    version: '0.17.4',
    date: '2026-07-19',
    highlight: {
      zh: 'HTTPS 本机预览修复 · 通知链接安全加固',
      en: 'HTTPS localhost previews fixed · safer notification links',
    },
    items: {
      zh: [
        '修复了 HTTPS/WSS 本机服务无法一键预览、带 # 的深链打开失败,以及 Codex pane 偶尔误出现 Claude 对话视图的问题;通知跳转链接也增加了安全校验。',
      ],
      en: [
        'Fixed one-tap previews for local HTTPS/WSS services, deep links with # fragments, and Claude chat view occasionally appearing on a Codex pane; notification links now receive stricter safety checks too.',
      ],
    },
  },
  {
    version: '0.17.3',
    date: '2026-07-19',
    highlight: {
      zh: '三修官方一键安装的 Claude 识别,真机已验证',
      en: 'Third fix for native-install Claude detection, device-verified',
    },
    items: {
      zh: [
        '修复了官方一键安装器版 Claude Code 仍识别不出的问题(0.17.2 的对账依据在真实环境不成立);本次按真机数据修正,已验证所有官方安装方式都能正确识别(agent 图标、对话视图切换钮正常出现)。',
      ],
      en: [
        'Fixed native-installer Claude detection still not working (0.17.2 relied on a signal that doesn\'t hold in the real environment); corrected against real-device data — verified across all official install methods (agent icon and chat-view switch appear).',
      ],
    },
  },
  {
    version: '0.17.0',
    date: '2026-07-18',
    highlight: {
      zh: '对话视图(实验性)· 通知记录 · 本机地址一键预览',
      en: 'Chat view (experimental) · notification inbox · one-tap localhost preview',
    },
    items: {
      zh: [
        '新增「对话视图」(实验性功能,默认关):到设置里打开「启用对话视图(实验性功能)」后,窗口栏就能把 Claude 会话在终端/对话两个视图间一键切换(需已装 Claude hooks,没装可一键安装)。对话视图把会话读成聊天记录——气泡 + Markdown、工具卡(编辑文件带 +A/−B 和彩色 diff)、Claude 提问时点按即答的问题卡、上下文压缩动画、三套暖色配色;终端视图照旧,完全不受影响。',
        '新增「通知记录」:脚本推送(handmux push)的通知按设备留存(各 100 条),全屏翻看、点开看详情、逐条删除;点手机上的通知直接跳到那条消息的详情。',
        '终端里打印的本机地址(localhost:3000 等)自动变成可点的:点一下就能起代理在手机上预览(带路径),多个端口还能并行切换、自动续期。',
      ],
      en: [
        'New chat view (experimental, off by default): enable it in Settings → Enable chat view, then flip a Claude pane between terminal and chat from the window bar (requires Claude hooks — one-tap install offered). The chat view reads the session as a conversation — bubbles with Markdown, tool cards (+A/−B and colored diffs for file edits), question cards you answer with a tap, a visible compaction animation, and three warm colour tones. The terminal view is untouched.',
        'New notification inbox: pushes from handmux push are kept per device (latest 100) — browse full-screen, open details, delete one by one; tapping a push lands on that message’s detail.',
        'Localhost URLs printed in the terminal (localhost:3000, …) are now tappable: one tap proxies and previews them on your phone (path preserved), with several ports open in parallel and auto-renewed.',
      ],
    },
  },
  {
    version: '0.16.0',
    date: '2026-07-15',
    highlight: {
      zh: '分屏布局地图 · 手机也能建/删分屏',
      en: 'Split-layout map · create & close panes from the phone',
    },
    items: {
      zh: [
        '有多个分屏的窗口,选择器不再是一条干巴巴的下拉列表,而是照着你屏幕上真实的分屏样子画出来:每个分屏标着序号、正在跑的命令和 Agent 图标,一眼就看出谁在左谁在右、谁在上谁在下,点一下就切过去。',
        '现在手机上就能直接分屏和关闭分屏了:长按地图里的某个分屏,就能把它「左右分屏」或「上下分屏」,也能「关闭此分屏」;还没分屏的窗口在它的菜单里也能分,已经分屏的窗口菜单里点「管理分屏」直接进地图。分好之后自动就落在新的分屏里,地图也一直开着,随时能接着分或关。',
        '绑定会话的弹窗更清楚了:「新建会话」和「选已有会话」分成两个明确的选项,不会再让人以为点一下「新建」就直接把会话建出来。',
      ],
      en: [
        'For a window with several panes, the picker is no longer a plain dropdown — it’s drawn to match the way your screen is actually split: each tile is one pane, labelled with its number, the command it’s running, and its agent, so you can tell at a glance which pane is where. Tap a tile to jump to that pane.',
        'You can now split and close panes right from the phone: long-press a tile in the map to Split it left/right or top/bottom, or Close it; a window that isn’t split yet can be split from its menu, and a split window has a “Manage split” entry that opens the map. After a split you’re dropped into the new pane, and the map stays open so you can keep splitting or closing.',
        'The bind-session dialog is clearer: “New session” and “Pick an existing session” are now two distinct choices, so tapping “New” no longer looks like it creates a session on the spot.',
      ],
    },
  },
  {
    version: '0.15.0',
    date: '2026-07-14',
    highlight: {
      zh: '键盘弹起终端自适应 · 全屏程序可上下滚动',
      en: 'Keyboard-aware terminal · scroll inside full-screen apps',
    },
    items: {
      zh: [
        '键盘弹起时终端不再被顶飞:内容自动重排到键盘上方,主屏短内容贴着键盘上沿显示;全屏程序(vim/less/htop 等)可以在里面上下滚动、到顶/底才翻页,默认显示程序的第一行,移动光标时自动跟随。',
        '全屏程序翻页键上方新增「适配高度」和「定位」两个按钮:「适配高度」一键缩字号,收起键盘就能把整屏程序完整塞进手机屏;「定位」点亮后高亮光标所在行并跟随,方便在长内容里盯住光标。键盘弹起的瞬间光标也一直可见,不用再补按一下。',
        '收件箱在一种特定场景下抓不到状态变更:你回应了权限弹窗、但那次回应没产生任何收尾信号时(普通授权、拒绝并反馈、或按 ESC 中断),它会停留在「需要你」。这一版补上识别——授权或拒绝反馈后回到「进行中」,ESC 中断则消掉状态。',
        '光标不用点屏幕也能看到了:一进会话就能看到光标位置,发键/发指令后即使 Claude 正在忙也会亮着。',
        '从设置里启动动态端口预览,现在会像静态预览一样自动弹出预览面板。',
        '会话重命名撞到已有名字时,会明确提示「名称已存在」;修复了终端上滑一点后画面自己往上爬的问题。',
      ],
      en: [
        'The terminal no longer gets shoved off-screen when the keyboard opens: content reflows to sit just above the keyboard, with short main-screen output resting on its top edge. Full-screen programs (vim/less/htop, etc.) now scroll up/down inside themselves and only page at the edges, default to showing the program’s first line, and follow the cursor as you move it.',
        'Two new buttons above the full-screen pager: “Fit height” shrinks the font in one tap so the whole program fits on the phone with the keyboard down, and “Locate” highlights and follows the cursor’s row so you can keep track of it in long content. The cursor also stays visible the moment the keyboard opens — no extra tap needed.',
        'In one specific case the inbox couldn’t pick up a state change: when you responded to a permission prompt but that response produced no closing signal (a normal approval, a deny-with-feedback, or an ESC interrupt), it would linger on “needs you”. This release adds that detection — approving or denying returns it to “working”, and an ESC interrupt clears it.',
        'The cursor now shows without tapping the screen: you can see where it is the moment you open a session, and it stays lit after you send a key/command even while Claude is busy.',
        'Starting a dynamic-port preview from Settings now auto-opens the preview sheet, just like a static one.',
        'Renaming a session to a name that already exists now says so clearly; and fixed the terminal creeping upward a line at a time after a small scroll up.',
      ],
    },
  },
  {
    version: '0.14.0',
    date: '2026-07-13',
    highlight: {
      zh: '终端文字选中拷贝 · 脚本复用推送通道',
      en: 'Terminal select & copy · scripts reuse the push channel',
    },
    items: {
      zh: [
        '终端可以长按选中文字了:iOS 式首尾手柄精调、跨屏选择,浮条一键拷贝/整行/整段,复制自动去掉行尾空格;选中期间顶部显示「复制模式 · N 行 · M 字」。',
        '你自己的脚本也能复用 handmux 的推送通道:命令行用 handmux push <标题> <正文> 直接给手机发通知(可选 --session/--device 限定范围),脚本跑完主动提醒你。',
        '滚动终端不再收起键盘:滑动时键盘保持、单击才收起;还能用 ⌨ 按钮或底部手柄拖拽显隐键盘,命令/聊天切换也保持键盘不掉。',
        '往上滑看历史更顺了:一次滑到顶只加载一页、不再叠加拉取来回跳,位置稳停在你看的那行,顶部显示「距底 N/M 行」。',
        '全屏程序(vim/less/htop 等)上方不再串出无关的终端历史。',
        '修复了主页误触返回直接退出、以及从通知进入要多按一次返回才能退出的问题。',
      ],
      en: [
        'You can now long-press to select text in the terminal: iOS-style start/end handles, selection across screens, a callout to copy / whole line / whole paragraph, with trailing spaces trimmed on copy. A “copy mode · N lines · M chars” bar shows while selecting.',
        'Your own scripts can reuse handmux’s push channel: run handmux push <title> <body> to send a notification straight to your phone (optionally scoped with --session/--device) — handy for a script pinging you when it finishes.',
        'Scrolling the terminal no longer dismisses the keyboard: a swipe keeps it up, a single tap puts it away; you can also show/hide it with the ⌨ button or the dock’s grip handle, and it stays up when you switch between command and chat.',
        'Scrolling up through history is smoother: reaching the top loads exactly one page instead of stacking pulls and jumping around, and your place holds steady on the line you were reading, with a “N/M lines from bottom” readout.',
        'A full-screen program (vim/less/htop, etc.) no longer leaks unrelated terminal history above it.',
        'Fixed a stray Back on the home page dropping you straight out, and needing an extra Back to leave after opening the app from a notification.',
      ],
    },
  },
  {
    version: '0.13.0',
    date: '2026-07-12',
    highlight: {
      zh: '终端文件路径高亮可点',
      en: 'Tappable, highlighted file paths',
    },
    items: {
      zh: [
        '终端里的文件路径现在会高亮显示、可以直接点开;这个高亮可以在设置里开关(默认关闭)。',
        '桌面浏览器用鼠标滚轮往上翻,现在能拉出更深的历史了(不再卡在第一屏);桌面和手机都加了一条纤细的滚动条。',
        '设置面板太高时可以整体滚动了,标题和关闭按钮始终可见、够得到。',
        '修复了 agent 图标和底部输入模式偶尔乱跳的问题——现在按 agent 是否真的在运行来判断,每个分屏也各显各的图标。',
        'handmux setup 新增「令牌」一项:可以手动固定访问令牌,这样每次重启后手机网址不再变化(留空则仍每次自动生成一个)。',
      ],
      en: [
        'File paths in the terminal are now highlighted and tappable — tap one to open it. You can toggle the highlight in Settings (off by default).',
        'On a desktop browser the mouse wheel now pulls deeper history instead of stalling at the first screen, and a thin scrollbar was added on both desktop and mobile.',
        'The Settings sheet scrolls as a whole when it is taller than the screen, with the title and close button always reachable.',
        'Fixed the agent icon and the bottom input mode occasionally jumping around — both now track whether the agent is actually running, and each pane in a split shows its own icon.',
        'handmux setup has a new “Token” item: you can pin the access token by hand so the phone URL stops changing on every restart (leave it blank to keep auto-generating one each start).',
      ],
    },
  },
  {
    version: '0.12.3',
    date: '2026-07-11',
    highlight: {
      zh: '接管会话可自定义名称 + Homebrew 一键安装',
      en: 'Name a takeover session · Homebrew install',
    },
    items: {
      zh: [
        '接管电脑上的会话时,可以自己给新会话起名(默认也帮你填好);接管后想回电脑继续的命令,现在直接显示成 handmux open <名称>,照着敲即可。',
        '新增 Homebrew 一键安装:没装 Node 的 Mac 也能用 brew install handmux/tap/handmux 一条命令装好(handmux + Node + tmux)。已有 Node 的话,npm i -g handmux 仍是更轻的选择。',
      ],
      en: [
        'When taking over a session running on your computer, you can now name the new session yourself (a default is filled in), and the “continue on the computer” hint shows the exact command to run — handmux open <name>.',
        'New Homebrew install: on a Mac without Node, brew install handmux/tap/handmux sets up handmux, Node, and tmux in one command. If you already have Node, npm i -g handmux stays the lighter option.',
      ],
    },
  },
  {
    version: '0.12.2',
    date: '2026-07-11',
    highlight: {
      zh: '修复主屏图标偏大 / 换图标后不刷新',
      en: 'Home-screen icon: right size & always fresh',
    },
    items: {
      zh: [
        '修复了「添加到主屏」的图标在安卓上偏大、以及更换图标后旧图标不刷新的问题——图标更新现在会自动生效(已加到 iPhone 主屏的需删掉重加一次)。',
      ],
      en: [
        'Fixed the Add-to-Home-Screen icon looking oversized on Android and a changed icon not refreshing for returning users — icon updates now apply automatically (one already on an iOS home screen needs a one-time remove + re-add).',
      ],
    },
  },
  {
    version: '0.12.1',
    date: '2026-07-11',
    highlight: {
      zh: '全新品牌图标与双色字标',
      en: 'New brand icon & two-tone wordmark',
    },
    items: {
      zh: [
        '焕新品牌:全新的发光终端图标(主屏图标、启动页都换了)+ 圆润的双色「handmux」字标(hand 白、mux 青→绿),官网、分享卡和 README 也一并更新。',
      ],
      en: [
        'Brand refresh: a new glowing terminal app icon (home-screen icon + boot splash) and a rounded two-tone "handmux" wordmark (hand in white, mux teal→green), with the site, share cards, and README updated to match.',
      ],
    },
  },
  {
    version: '0.12.0',
    date: '2026-07-11',
    highlight: {
      zh: '全屏程序也能滑动滚动 · 反馈入口 · 聊天草稿不丢',
      en: 'Swipe-scroll full-screen apps · feedback channels · chat drafts kept',
    },
    items: {
      zh: [
        '全屏程序(vim / htop / less 等)现在能直接滑动滚动了:开了鼠标的程序像电脑滚轮一样滑着滚,没开鼠标的分页器(less / man / git log)靠滑动逐行滚;每个全屏画面右侧还多了一枚翻页按钮做整页跳。',
        '设置里新增「反馈与交流」:直达 GitHub Issues,中文用户还能扫码进微信交流群;README、官网、文档里也都能找到入口。',
        '聊天框里没发出去的内容现在会自动保存,下次打开自动填回——误划走、切后台被杀、崩溃都不会再丢半截提示词。',
        '修复:从终端链接或「最近」直接打开的文档,点返回会一次收起面板,不再被硬塞进「目录」层、再返一次直接退出 App。',
      ],
      en: [
        'Full-screen apps (vim / htop / less …) now scroll by swipe: mouse-mode apps scroll like a desktop wheel, and pagers (less / man / git log) scroll line-by-line on a swipe; every full-screen view also gets a page up/down button on the right for whole-page jumps.',
        'New "Feedback" section in Settings: a direct link to GitHub Issues, plus a WeChat user group for Chinese users — also surfaced in the README, the site, and the docs.',
        'Whatever you\'ve typed in the chat box is now saved automatically and restored next time you open it — an accidental swipe-away, a background kill, or a crash no longer eats a half-written prompt.',
        'Fixed: a doc opened straight from a terminal link or 最近 now closes the sheet in one Back press, instead of being forced into its folder view and then dropping you out of the app on the next Back.',
      ],
    },
  },
  {
    version: '0.11.1',
    date: '2026-07-09',
    highlight: { zh: '修复 Node 18 下无法启动的问题', en: 'Fixes startup crash on Node 18' },
    items: {
      zh: [
        '修复了电脑用 Node 18 时 handmux 任何命令都启动不了的问题(0.11.0 配置向导引入的依赖要求过新的 Node)。',
      ],
      en: [
        'Fixed handmux failing to start any command on Node 18 (a dependency introduced by the 0.11.0 setup wizard required a newer Node).',
      ],
    },
  },
  {
    version: '0.11.0',
    date: '2026-07-08',
    highlight: { zh: '国内可用隧道 natapp/cpolar · 配置向导重做', en: 'China-usable tunnels · setup redesigned' },
    items: {
      zh: [
        '新增两条国内可用的隧道 natapp 和 cpolar:当 Cloudflare 在国内不稳定时,用你自己的免费账号就能把手机连到电脑。只要一个 authtoken;想要固定地址就填公网地址,留空则用免费临时域名;cpolar 的客户端还会自动下载。',
        '`handmux setup` 重做成菜单式向导:每项设置一行、直接显示当前值,想改哪项就点哪项,不用再一路问到底。连接分两级——先选隧道类型,再进去配它的参数;推送、语音也各成小面板。第一次用会一步步带你走,默认落在「直连」并停在「保存并启动」,小白也能顺下来。',
      ],
      en: [
        'Two China-usable tunnels, natapp and cpolar: when Cloudflare is unreliable inside mainland China, reach your computer from your phone using your own free account. Just an authtoken; add a public URL for a fixed address or leave it blank for a free temporary one — and cpolar\'s client auto-downloads.',
        '`handmux setup` is now a menu-style wizard: every setting is a row showing its current value, so you jump straight to what you want to change instead of answering every prompt in order. Connection is two levels — pick the tunnel type, then configure it inside; push and voice are their own mini-panels. A first run walks you through it, defaulting to "Direct" with the cursor on "Save & start".',
      ],
    },
  },
  {
    version: '0.10.0',
    date: '2026-07-06',
    highlight: { zh: '升级前预览新功能 · 电脑 handmux open 接管', en: 'Preview an update before installing · handmux open' },
    items: {
      zh: [
        '更新提示现在会提前告诉你新版有什么:检测到有新版本时,设置里会逐版列出这次升级带来的新功能(一句话说明),让你在电脑上跑 `handmux update` 之前就知道值不值得。',
        '电脑上新增 `handmux open <会话名>`:把你在手机上建的会话直接在电脑终端接回来(没有就新建),不用再记 `tmux new -A -s`。绑定/新建会话的弹窗里也加了这句提示。',
      ],
      en: [
        'The update notice now tells you what a new version brings before you install it: when an update is detected, Settings lists each newer version\'s highlight in one line, so you know whether it\'s worth running `handmux update` on your computer.',
        'New `handmux open <session>` on the computer: reclaim a session you created from your phone straight into your computer\'s terminal (created if missing) — no need to remember `tmux new -A -s`. The bind/create dialog now hints at it too.',
      ],
    },
  },
  {
    version: '0.9.1',
    date: '2026-07-06',
    highlight: { zh: '「添加到主屏」引导', en: '"Add to Home Screen" coach' },
    items: {
      zh: [
        '新增「添加到主屏」引导:第一次在浏览器里打开时,提示你把 handmux 装到主屏,像 App 一样全屏打开。安卓可一键安装;iPhone 给出 Safari 的「分享 → 更多 → 添加到主屏幕」三步——iOS 上收推送也需要它。装好后不再打扰。',
      ],
      en: [
        'New "Add to Home Screen" coach: the first time you open handmux in a browser, it shows how to install it to your home screen and run it full-screen like an app. Android installs in one tap; iPhone gets the Safari steps (Share → More → Add to Home Screen) — which is also what iOS push needs. It won\'t nag once you\'ve added it.',
      ],
    },
  },
  {
    version: '0.9.0',
    date: '2026-07-05',
    highlight: { zh: '聊天输入框多行重做', en: 'Multi-line chat composer redone' },
    items: {
      zh: [
        '聊天输入框多行重做:文字占满整行,麦克风/发送悬到右下角,末行快挤到按钮才让出一行——长消息不再被右侧按钮列挤窄,多行时拖光标也不会误收键盘。',
      ],
      en: [
        'Chat composer redone for multi-line: text takes the full width, mic/send float in the bottom-right corner, and a row is yielded only when the last line actually reaches them — long messages are no longer squeezed by a right-hand button column, and dragging the caret no longer collapses the keyboard.',
      ],
    },
  },
  {
    version: '0.8.0',
    date: '2026-07-05',
    highlight: { zh: '快捷栏可自定义 · 上传体验重做', en: 'Customizable quick-bars · upload redone' },
    items: {
      zh: [
        '命令模式的常用命令分成「全局」和「当前窗口」两组:快捷栏里全局的(灰)排前、当前窗口的(绿)排后。尾部改成 ⚙ 齿轮,点开更高的编辑器分两区、各自 ▲▼ 排序。新增区一行搞定:顶部「命令/按键」大 Tab 选类型,左侧开关选加到全局还是本窗口。命令可勾「带回车」(点一下直接执行,末尾带 ⏎);按键用 ⌃⇧⌥ + 一个基键拼出组合键(如 Ctrl+C),点一下直接发到终端。',
        '聊天模式的快捷条也能自定义了:末尾同样是 ⚙,点开编辑器,「消息/按键」两个 Tab —— 消息就是一句发给 agent 的话(以 / 开头当斜杠命令),按键用同一套 ⌃⇧⌥ + 基键拼组合键(ESC/Tab/退格默认就在里面)。点任意一条可回到弹窗改,▲▼ 排序。',
        '上传体验重做:进度条不再一冲到 100% 就假装完事——先显示真实发送进度,字节发完后转成「服务器接收中…」,大文件不再像卡死。上传中可随时「取消」,已传完的文件会保留。',
        '重名不再报错:上传一个已存在的文件名会自动改名(如 `报告 (1).pdf`),绝不覆盖原文件。上传失败时也会告诉你具体原因(过大 / 不支持的类型)。',
        '现在可以上传视频了(mp4、mov、webm 等)。',
        'Git 面板现在能打开 `/tmp` 等家目录以外的仓库(比如 agent 在 /tmp 里干活的项目),不再报红。',
        '用量进度条新增「时间竖线」:标出当前重置窗口已过去的时间比例。已用量在竖线左边=烧得比时间慢(稳),越过竖线=烧得偏快,一眼看出自己的节奏。',
        '新增版本更新提示:每次打开检测一次,服务端落后于 npm 最新版时设置齿轮亮红点,进设置能看到当前/最新版本号,按提示在电脑上跑 `handmux update` 升级即可。',
      ],
      en: [
        'Command mode\'s saved commands now split into "Global" and "This window": the quick-bar shows global ones (grey) first, then this window\'s (green). The trailing ＋ is now a ⚙ opening a taller two-section editor, each reorderable with ▲▼. One add row does it all: a big Command/Key tab picks the type, a left switch picks which list it lands in. Commands can tick "Send Enter" (a tap runs it, marked ⏎); keys are built from ⌃⇧⌥ + a base key into a combo like Ctrl+C that fires straight into the terminal.',
        'Chat mode\'s quick-bar is now customizable too: the same ⚙ at the end opens an editor with a Message/Key tab — a message is a line sent to the agent (starts with / for a slash-command), a key is built from the same ⌃⇧⌥ + base-key picker (ESC/Tab/Backspace ship as defaults). Tap any row to re-open the card and edit it, ▲▼ to reorder.',
        'Upload redone: the bar no longer jumps to 100% and then hangs — it shows real send progress, then flips to “receiving on the server…” once bytes are flushed, so a big file no longer looks stuck. You can Cancel mid-upload; already-uploaded files are kept.',
        'Name clashes no longer fail: uploading an existing name auto-renames (e.g. `report (1).pdf`) and never overwrites. Failures now tell you why (too large / unsupported type).',
        'Video files can now be uploaded (mp4, mov, webm, …).',
        'The git panel can now open repos outside your home directory (e.g. a project an agent is working in under `/tmp`) instead of erroring.',
        'Usage bars now show a "time marker": a thin vertical line at how far the current reset window has elapsed. Usage left of the line = you\'re burning slower than the clock; past it = faster — pacing at a glance.',
        'New update notice: checked once each time you open the app — when the server is behind the latest npm release, the settings gear lights a dot and Settings shows the current/latest version so you can run `handmux update` on your computer.',
      ],
    },
  },
  {
    version: '0.7.0',
    date: '2026-07-03',
    highlight: { zh: '新增「用量」页', en: 'New "Usage" page' },
    items: {
      zh: [
        '新增「用量」页(顶栏仪表盘图标):一眼看 Claude 的 5 小时 / 本周额度进度条 + 重置倒计时,以及 Codex 的额度环。全部读主机本地文件,不登录账号、不调用 API。Codex 零配置即用;Claude 的实时额度需要在电脑上运行一次 handmux hooks install(会装一个 statusLine 捕获器,已有自定义 statusLine 的绝不覆盖)。',
      ],
      en: [
        'New "Usage" page (gauge icon in the top bar): see Claude\'s 5-hour / weekly limit bars with reset countdowns, plus Codex\'s quota ring — at a glance. All read from local files on the host: no account login, no API calls. Codex works with zero setup; Claude\'s live limits need a one-time `handmux hooks install` on the computer (it adds a statusLine capturer and never clobbers an existing custom statusLine).',
      ],
    },
  },
  {
    version: '0.6.0',
    date: '2026-07-02',
    highlight: { zh: '新增 Codex 支持', en: 'Codex support added' },
    items: {
      zh: [
        '新增 Codex 支持:收件箱与推送现在同时认得 Claude 和 Codex——Codex 会话的「进行中 / 需要你 / 已完成」都会像 Claude 一样推到手机;tmux 外跑着的 Codex 会话也能一键「接管」进来(codex resume);新建会话的启动命令预设新增 codex。收件箱每一条、以及顶栏当前会话,都带上 Claude / Codex 标记,一眼区分是哪种 agent。',
        '会话抽屉底部新增「未接管会话」:一眼看到在 tmux 外跑着、手机还控制不了的 Claude / Codex（带状态、时间、最后一条消息），点「接管」即可在 tmux 里续接同一会话——自动加进会话列表并跳进去,以后手机随时回来。',
      ],
      en: [
        'Added Codex support: the inbox and push now recognize both Claude and Codex — a Codex session\'s working / waiting-on-you / done states reach your phone just like Claude. You can take over Codex sessions running outside tmux (codex resume), and there\'s a new codex startup-command preset. Every inbox row and the current-session topbar now carry a Claude / Codex mark so you can tell the two apart at a glance.',
        'The session drawer now has a "not taken over" section at the bottom: Claude / Codex sessions running outside tmux that your phone can\'t steer yet (with their state, time, and last message). Tap Take over to resume the same conversation inside tmux — it\'s added to your session list and opened, so you can return to it from your phone anytime.',
      ],
    },
  },
  {
    version: '0.5.0',
    date: '2026-06-28',
    highlight: { zh: '首个公开版 · 多语言界面', en: 'First public release · multi-language UI' },
    items: {
      zh: [
        '首个公开发布版本(npm 上的 handmux)。',
        '新增繁体中文、日语、韩语界面（设置 → Language 切换）。',
        '想法角标：有未完成想法时，灯泡图标右上角显示数量。',
        '设置面板列数调节：实时显示当前列数，新增 ±1 精细调节按钮。',
      ],
      en: [
        'First public release (handmux on npm).',
        'Added Traditional Chinese, Japanese, and Korean UI (Settings → Language to switch).',
        'Idea badge: when there are pending ideas, the lightbulb icon shows a count in the corner.',
        'Settings column control: shows the current column count live, with new ±1 fine-adjust buttons.',
      ],
    },
  },
  {
    // Pre-1.0 internal builds (2026-06), merged — the major user-felt features that landed before the
    // first public npm release. No version number: these were never published as their own releases.
    date: '2026-06',
    label: { zh: '早期内测', en: 'Early builds' },
    highlight: { zh: '早期内测', en: 'Early builds' },
    items: {
      zh: [
        '新增「Git」面板(顶栏图标):仿 VS Code,一页同屏看变更 + 提交历史,点文件/提交看全屏彩色 diff;只读,不动你的工作树。可绑多个目录用 tab 切换。',
        '新增「想法」管理器(顶栏灯泡):按窗口记待办,可编辑、拖拽排序、一键填入、语音输入。',
        '网站预览:选目录预览静态站点,或填端口预览本机正在跑的服务(走专属子域名);图片预览:文件/终端里点图片(含 GIF)直接内嵌打开,可捏合缩放、长按保存。',
        '文件:上传/下载(进度条、系统分享上传),浏览器打开即落到当前会话目录,支持 /tmp、$TMPDIR;文档在应用内预览 Markdown/txt/log/sh,可语音朗读(逐句高亮)。',
        '收件箱 + Web Push:汇总各会话「进行中/已完成/需要你」,窗口标签带状态色点,需要你时推送到手机。',
        '命令面板:常用 + 每会话最近命令,斜杠命令快捷键(/clear、/compact、/model…)。',
        '可靠性:断线重连(退避 + 每请求超时 + 断线横幅,后台自动暂停轮询),离线兜底页。',
        '首版:手机浏览器驱动真实 tmux 面板(xterm 终端 + 会话/窗口/pane 导航 + 深链),移动按键区、键盘自动抬升、列宽/字号调节,可添加到主屏(PWA)。',
      ],
      en: [
        'New "Git" panel (top-bar icon): VS Code style — changes + commit history on one screen, tap a file/commit for a full-screen colored diff; read-only, never touches your working tree. Bind multiple dirs and switch via tabs.',
        'New "Ideas" manager (top-bar lightbulb): per-window to-dos — edit, drag to reorder, one-tap insert, voice input.',
        'Website preview: pick a directory for a static site, or a port for a service running locally (dedicated subdomain); image preview: tap an image (including GIFs) in Files or the terminal to open inline, pinch to zoom, long-press to save.',
        'Files: upload/download (progress bar, share-to-upload), the browser opens straight to the current session dir, /tmp and $TMPDIR supported; documents preview in-app (Markdown/txt/log/sh) and can be read aloud (sentence-by-sentence highlight).',
        'Inbox + Web Push: summarizes each session\'s In-progress / Done / Needs-you, window tabs get a status color dot, and Needs-you pushes to your phone.',
        'Command panel: frequent + per-session recent commands, slash-command shortcuts (/clear, /compact, /model, …).',
        'Reliability: reconnect on disconnect (backoff + per-request timeout + connection-lost banner, polling auto-paused in the background) and an offline fallback page.',
        'First release: a phone browser drives real tmux panes (xterm terminal + session/window/pane navigation + deep links), a mobile key bar, keyboard auto-lift, column-width/font-size adjustment, and add-to-home-screen (PWA).',
      ],
    },
  },
];

// Stable id for the unread-dot: the version when public, else the date. LATEST_RELEASE is the top entry's id.
export const entryId = (entry: ChangelogEntry): string => entry.version || entry.date;
export const LATEST_RELEASE = CHANGELOG[0] ? entryId(CHANGELOG[0]) : null;
