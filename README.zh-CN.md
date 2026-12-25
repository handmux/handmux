<p align="center"><img src="assets/readme-banner.png" alt="handmux" width="420"></p>

<p align="center"><strong>随时随地，掌控你的终端和Agent</strong></p>

<p align="center">🌐 <a href="README.md">English</a> &nbsp;·&nbsp; 🇨🇳 <b>中文</b> &nbsp;·&nbsp; <a href="https://handmux.com/zh">handmux.com</a> &nbsp;·&nbsp; <a href="https://handmux.com/docs">使用指南</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/handmux"><img src="https://img.shields.io/npm/v/handmux?color=cb3837&logo=npm" alt="npm"></a>
  <a href="https://github.com/handmux/handmux/actions/workflows/test.yml"><img src="https://github.com/handmux/handmux/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="license: AGPL-3.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A522.16-339933?logo=node.js&logoColor=white" alt="node"></a>
</p>

handmux 是运行在你电脑上的开源免费工具。用手机操作电脑上的 tmux 和 Rex 终端，接着和 Agent 对话、跑测试、看 Git 改动，再亲手试用刚改好的网页。免装 App，无需注册 handmux 账号。

## 快速上手

在电脑上选择一种方式安装并启动。

**npm** · 已安装 Node ≥ 22.16 和 tmux ≥ 3.0。

```bash
npm i -g handmux
handmux start
```

**Homebrew** · macOS 上可同时安装 Node 和 tmux。

```bash
brew install handmux/tap/handmux
handmux start
```

手机和电脑连到同一可信网络。扫码打开地址，输入电脑单独显示的 Token。若提示授权，在电脑上运行 `handmux auth device add`，核对手机上的信息后确认。

请妥善保管 Token，只授权自己的设备。[连接与授权指南](https://handmux.com/docs#quickstart)

<p align="center">
  <a href="https://handmux.com/zh#see"><img src="assets/workflow-zh.gif" alt="在手机上继续 Codex 对话，运行测试，检查 Git 改动并预览报名页" width="320"></a><br>
  <em>手机开发 · 示例项目</em><br>
  <a href="https://handmux.com/zh#overview">看网页预览与 HTML 编辑 →</a>
</p>

## 从哪里接着做？

- **按项目找。** 把同一目录下的 Agent 和终端放在一起，给 Agent 起名、分配职责，随时查看分支和最近提交。
- **直接进终端。** 手机和电脑共用同一组窗口和分屏，支持 tmux 和 [Rex（实验性）](https://handmux.com/docs#projects)。
- **找回以前的对话。** 在项目或终端中搜索当前目录下 Codex、Claude Code、CodeBuddy 或 Pi 的历史对话，选中后接着聊。

## 手机上能做什么？

- **跟进任务** — 从收件箱找到等待处理的 Agent，接收通知，回复问题或确认权限。
- **阅读和分享** — 在对话中查看代码、表格、公式和 Mermaid 图表，把回答生成长截图。
- **安排后续工作** — 排队发送消息，或定时把指令交给 Agent。
- **检查结果** — 对照 Git 差异和分支历史，预览电脑上运行的网站或静态目录。
- **处理文件** — 搜索源码、编辑 Markdown 和 HTML，在手机和电脑间传文件。
- **随手记录** — 在窗口里记下想法，也可配置语音输入。
- **[跟踪用量](https://handmux.com/docs#usage)** — 查看支持的 Agent 订阅额度和已配置的 API 余额。
- **恢复工作区** — 电脑重启后，可从保存的记录重建 tmux 窗口和分屏布局。

运行 `handmux agent list` 查看本机接入情况。不同 Agent 支持的对话操作有所不同。[接入指南](https://handmux.com/docs#cmd-agent) · [项目](https://handmux.com/docs#projects) · [历史对话](https://handmux.com/docs#history)

## 连接方式

保持电脑开机、联网且不休眠。可信局域网可直连，外网访问可使用自己的 HTTPS 入口或选择隧道。handmux 不运营终端中转服务，使用第三方隧道时流量会经过该服务商。[连接指南](https://handmux.com/docs#tunnels)

## 环境要求

电脑支持 macOS、Linux 和 [Windows 上的 WSL2](https://handmux.com/docs#windows)。手机只需浏览器，也可添加到主屏幕。

## 反馈与交流

欢迎用中文或英文在 [**GitHub Issues**](https://github.com/handmux/handmux/issues) 反馈问题和建议，也可以扫码加入**用户微信群**交流用法。

<img src="https://handmux.com/wechat-qr.png" alt="微信用户群:扫码加作者微信,备注 handmux" width="180">

## 社区贡献者

感谢大家贡献代码、提出建议、排查问题、测量性能和验证修复。[查看每位贡献者的具体贡献](CONTRIBUTORS.md)。

| [<img src="https://github.com/Aisht669.png?size=80" width="40" alt=""><br>Aisht669](https://github.com/Aisht669)<br>[💡](https://github.com/handmux/handmux/issues/3) | [<img src="https://github.com/alexzeitgeist.png?size=80" width="40" alt=""><br>alexzeitgeist](https://github.com/alexzeitgeist)<br>[⚡ 🧪 💡](https://github.com/handmux/handmux/pull/16) | [<img src="https://github.com/duny31030.png?size=80" width="40" alt=""><br>duny31030](https://github.com/duny31030)<br>[🐛 🧪 💡](https://github.com/handmux/handmux/issues/10) |
|:---:|:---:|:---:|
| [<img src="https://github.com/envestcc.png?size=80" width="40" alt=""><br>envestcc](https://github.com/envestcc)<br>[🐛](https://github.com/handmux/handmux/issues/15) | [<img src="https://github.com/feiiiiii5.png?size=80" width="40" alt=""><br>feiiiiii5](https://github.com/feiiiiii5)<br>[💻 🧪](https://github.com/handmux/handmux/pull/18) | [<img src="https://github.com/JamKing7.png?size=80" width="40" alt=""><br>JamKing7](https://github.com/JamKing7)<br>[🐛 🧪](https://github.com/handmux/handmux/issues/6) |
| [<img src="https://github.com/rhuang-astro.png?size=80" width="40" alt=""><br>rhuang-astro](https://github.com/rhuang-astro)<br>[🐛 ⚡ 🧪](https://github.com/handmux/handmux/issues/5) | [<img src="https://github.com/SkuynW.png?size=80" width="40" alt=""><br>SkuynW](https://github.com/SkuynW)<br>[🐛 💡](https://github.com/handmux/handmux/issues/4) | [<img src="https://github.com/ywkim.png?size=80" width="40" alt=""><br>ywkim](https://github.com/ywkim)<br>[🐛 💡 🧪](https://github.com/handmux/handmux/pull/13) |

## 更多

**[📖 文档](https://handmux.com/docs)** · **[🧭 路线图](ROADMAP.md#中文)** · **[📝 更新日志](CHANGELOG.md)** · **[🔒 安全](SECURITY.md)** · 许可证 **AGPL-3.0**

发现安全问题请私下报告(见 [SECURITY.md](SECURITY.md)),别开公开 issue。
