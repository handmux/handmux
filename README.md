<p align="center"><img src="assets/readme-banner.png" alt="handmux" width="420"></p>

<p align="center"><strong>Your terminal and agents, wherever you go.</strong></p>

<p align="center">🌐 <b>English</b> &nbsp;·&nbsp; 🇨🇳 <a href="README.zh-CN.md"><b>中文</b></a> &nbsp;·&nbsp; <a href="https://handmux.com/">handmux.com</a> &nbsp;·&nbsp; <a href="https://handmux.com/docs">Docs</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/handmux"><img src="https://img.shields.io/npm/v/handmux?color=cb3837&logo=npm" alt="npm"></a>
  <a href="https://github.com/handmux/handmux/actions/workflows/test.yml"><img src="https://github.com/handmux/handmux/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="license: AGPL-3.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A522.16-339933?logo=node.js&logoColor=white" alt="node"></a>
</p>

handmux is free, open source and self-hosted. Use your phone to control tmux and Rex terminals on your computer, chat with agents, run tests, review Git diffs and preview sites. No phone app or handmux account required.

## Quick start

Choose one way to install and start handmux on your computer.

**npm** · Requires Node ≥ 22.16 and tmux ≥ 3.0.

```bash
npm i -g handmux
handmux start
```

**Homebrew** · On macOS, Homebrew also installs Node and tmux.

```bash
brew install handmux/tap/handmux
handmux start
```

Connect both devices to the same trusted network. Scan the QR code with your phone and enter the token displayed separately on your computer. If prompted, run `handmux auth device add` on the computer and check the request against your phone before approving.

Keep the token private and approve only your own devices. [Connection and authorization guide](https://handmux.com/docs#quickstart)

<p align="center">
  <a href="https://handmux.com/#see"><img src="assets/workflow-zh.gif" alt="Continue a Codex chat, run tests, inspect the Git diff and try a signup form on your phone" width="320"></a><br>
  <em>Mobile development · Sample project in Chinese</em><br>
  <a href="https://handmux.com/#overview">Inbox, web preview and usage demo (Chinese) →</a>
</p>

## Where do you want to pick up?

- **Open a project.** Group agents and terminals by directory, assign names and roles, and check the branch and recent commits.
- **Go straight to the terminal.** Use the same windows and panes on both devices with tmux or [experimental Rex support](https://handmux.com/docs#projects).
- **Return to a conversation.** From either view, search the current directory’s Codex, Claude Code, CodeBuddy or Pi history and continue a previous conversation.

## What can you do from your phone?

- **Follow tasks** — find agents waiting in the inbox, get notifications, answer questions and review permission requests.
- **Read and share** — view code, tables, math and Mermaid diagrams in chat and share an answer as a long screenshot.
- **Plan follow-ups** — queue messages or schedule instructions for later.
- **Check the result** — review Git diffs and branch history, then preview a running site or static folder.
- **Work with files** — search within source files, edit Markdown and HTML, and transfer files in either direction.
- **Capture ideas** — keep notes per window or set up voice input.
- **[Track usage](https://handmux.com/docs#usage)** — check supported agent subscription limits and configured API balances.
- **Recover a workspace** — rebuild tmux windows and pane layouts from a saved snapshot after a reboot.

Run `handmux agent list` to see local integrations. Available chat actions vary by agent. [Integration guide](https://handmux.com/docs#cmd-agent) · [Projects](https://handmux.com/docs#projects) · [History](https://handmux.com/docs#history)

## Connectivity

Keep your computer awake and online. Connect directly on a trusted LAN or use your own HTTPS endpoint or tunnel for remote access. handmux operates no terminal relay. Third-party tunnels route traffic through the provider you choose. [Connectivity guide](https://handmux.com/docs#tunnels)

## Requirements

Run handmux on macOS, Linux or [WSL2 on Windows](https://handmux.com/docs#windows). On your phone, use a browser or add the site to your home screen.

## Feedback & community

Report bugs or suggest features in English or Chinese on [**GitHub Issues**](https://github.com/handmux/handmux/issues). You can also join the [**WeChat user group**](https://handmux.com/#community).

## Contributors

Thank you for the ideas, bug reports, measurements, tests and code. [See everyone’s contributions](CONTRIBUTORS.md).

| [<img src="https://github.com/Aisht669.png?size=80" width="40" alt=""><br>Aisht669](https://github.com/Aisht669)<br>[💡](https://github.com/handmux/handmux/issues/3) | [<img src="https://github.com/alexzeitgeist.png?size=80" width="40" alt=""><br>alexzeitgeist](https://github.com/alexzeitgeist)<br>[⚡ 🧪 💡](https://github.com/handmux/handmux/pull/16) | [<img src="https://github.com/duny31030.png?size=80" width="40" alt=""><br>duny31030](https://github.com/duny31030)<br>[🐛 🧪 💡](https://github.com/handmux/handmux/issues/10) |
|:---:|:---:|:---:|
| [<img src="https://github.com/envestcc.png?size=80" width="40" alt=""><br>envestcc](https://github.com/envestcc)<br>[🐛](https://github.com/handmux/handmux/issues/15) | [<img src="https://github.com/feiiiiii5.png?size=80" width="40" alt=""><br>feiiiiii5](https://github.com/feiiiiii5)<br>[💻 🧪](https://github.com/handmux/handmux/pull/18) | [<img src="https://github.com/JamKing7.png?size=80" width="40" alt=""><br>JamKing7](https://github.com/JamKing7)<br>[🐛 🧪](https://github.com/handmux/handmux/issues/6) |
| [<img src="https://github.com/rhuang-astro.png?size=80" width="40" alt=""><br>rhuang-astro](https://github.com/rhuang-astro)<br>[🐛 ⚡ 🧪](https://github.com/handmux/handmux/issues/5) | [<img src="https://github.com/SkuynW.png?size=80" width="40" alt=""><br>SkuynW](https://github.com/SkuynW)<br>[🐛 💡](https://github.com/handmux/handmux/issues/4) | [<img src="https://github.com/ywkim.png?size=80" width="40" alt=""><br>ywkim](https://github.com/ywkim)<br>[🐛 💡 🧪](https://github.com/handmux/handmux/pull/13) |

## More

**[📖 Docs](https://handmux.com/docs)** · **[🧭 Roadmap](ROADMAP.md)** · **[📝 Changelog](CHANGELOG.md)** · **[🔒 Security](SECURITY.md)** · License **AGPL-3.0**

Found a security issue? Please report it privately (see [SECURITY.md](SECURITY.md)), not via a public issue.
