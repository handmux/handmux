<p align="center"><img src="assets/readme-banner.png" alt="handmux" width="420"></p>

<p align="center">🌐 <b>English</b> &nbsp;·&nbsp; 🇨🇳 <a href="README.zh-CN.md"><b>中文</b></a></p>

<p align="center"><a href="https://handmux.com"><b>handmux.com</b></a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/handmux"><img src="https://img.shields.io/npm/v/handmux?color=cb3837&logo=npm" alt="npm"></a>
  <a href="https://github.com/handmux/handmux/actions/workflows/test.yml"><img src="https://github.com/handmux/handmux/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="license: AGPL-3.0"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A522.16-339933?logo=node.js&logoColor=white" alt="node"></a>
</p>

> **Your terminal and agents, wherever you go.**

handmux is a free, open-source tool you host on your computer. Open the same live tmux terminal in your phone’s browser. Find an agent by project, answer its questions, review the Git diff and try the site running on your computer. No phone app or handmux account required.

<p align="center">
  <img src="assets/handmux-run.gif" alt="handmux: say what you need, Claude Code writes it, then tap the filename to preview the result" width="280">
  &nbsp;&nbsp;
  <img src="assets/handmux-doc.gif" alt="handmux: a push pings you when a pane needs you, and you review the git repo and each agent's usage" width="280">
  <br>
  <em>Left: ask Claude Code to write a document and preview it. Right: receive a notification and check Git and usage.</em>
</p>

**[📖 Docs](https://handmux.com/docs)** · **[🧭 Roadmap](ROADMAP.md)** · **[📝 Changelog](CHANGELOG.md)** · **[📦 npm](https://www.npmjs.com/package/handmux)**

## Quick start

Install on your computer. On macOS, Homebrew also installs Node and tmux.

```bash
brew install handmux/tap/handmux
```

If you already have Node ≥ 22.16 and tmux ≥ 3.0, you can use npm instead.

```bash
npm i -g handmux
```

Start the server on your computer.

```bash
handmux start
```

On the same trusted network, scan the QR code with your phone and enter the token shown on your computer. If asked to authorize the browser, run `handmux auth device add` on your computer and check the request against your phone before approving.

The QR code contains only the address. Treat the token like a password and authorize only your own browsers. [Connection and authorization guide](https://handmux.com/docs#quickstart)

## Where do you want to pick up?

- **Open a project.** Group agents and terminals by directory, assign names and roles, and check the branch and recent commits.
- **Go straight to the terminal.** Use the same tmux windows and panes on your phone and computer with your usual shell, editor or CLI.
- **Return to a conversation.** From either view, search the current directory’s Codex, Claude Code, CodeBuddy or Pi history and continue a previous conversation.

## What can you do from your phone?

- **Follow tasks** — find agents waiting in the inbox, get notifications, answer questions and review permission requests.
- **Read and share** — view code, tables, math and Mermaid diagrams in chat and share an answer as a long screenshot.
- **Plan follow-ups** — queue messages or schedule instructions for later.
- **Check the result** — review Git diffs and branch history, then preview a running site or static folder.
- **Work with files** — search within source files, edit Markdown and HTML, and transfer files in either direction.
- **Capture ideas** — keep notes per window or set up voice input.
- **Track usage** — check supported agent subscription limits and configured API balances.
- **Recover a workspace** — rebuild tmux windows and pane layouts from a saved snapshot after a reboot.

Run `handmux agent list` to see local integrations. Available chat actions vary by agent. [Integration guide](https://handmux.com/docs#cmd-agent) · [Projects](https://handmux.com/docs#projects) · [History](https://handmux.com/docs#history)

## Connectivity

Keep your computer awake and online. Connect directly on a trusted LAN or use your own HTTPS endpoint or tunnel for remote access. handmux operates no terminal relay. Third-party tunnels route traffic through the provider you choose. [Connectivity guide](https://handmux.com/docs#tunnels)

## Requirements

Run handmux on macOS, Linux or [WSL2 on Windows](https://handmux.com/docs#windows). On your phone, use a browser or add the site to your home screen.

## Feedback & community

Hit a bug, or wish handmux did something? [**Open an issue**](https://github.com/handmux/handmux/issues) — that's the channel that actually gets tracked (Chinese or English both welcome). Users in China can also join the [**WeChat user group**](https://handmux.com/#community).

## Contributors

Thank you for the ideas, bug reports, measurements, tests and code. [See everyone’s contributions](CONTRIBUTORS.md).

| [<img src="https://github.com/Aisht669.png?size=80" width="40" alt=""><br>Aisht669](https://github.com/Aisht669)<br>[💡](https://github.com/handmux/handmux/issues/3) | [<img src="https://github.com/alexzeitgeist.png?size=80" width="40" alt=""><br>alexzeitgeist](https://github.com/alexzeitgeist)<br>[⚡ 🧪 💡](https://github.com/handmux/handmux/pull/16) | [<img src="https://github.com/duny31030.png?size=80" width="40" alt=""><br>duny31030](https://github.com/duny31030)<br>[🐛 🧪 💡](https://github.com/handmux/handmux/issues/10) |
|:---:|:---:|:---:|
| [<img src="https://github.com/envestcc.png?size=80" width="40" alt=""><br>envestcc](https://github.com/envestcc)<br>[🐛](https://github.com/handmux/handmux/issues/15) | [<img src="https://github.com/feiiiiii5.png?size=80" width="40" alt=""><br>feiiiiii5](https://github.com/feiiiiii5)<br>[💻 🧪](https://github.com/handmux/handmux/pull/18) | [<img src="https://github.com/JamKing7.png?size=80" width="40" alt=""><br>JamKing7](https://github.com/JamKing7)<br>[🐛 🧪](https://github.com/handmux/handmux/issues/6) |
| [<img src="https://github.com/rhuang-astro.png?size=80" width="40" alt=""><br>rhuang-astro](https://github.com/rhuang-astro)<br>[🐛 ⚡ 🧪](https://github.com/handmux/handmux/issues/5) | [<img src="https://github.com/SkuynW.png?size=80" width="40" alt=""><br>SkuynW](https://github.com/SkuynW)<br>[🐛 💡](https://github.com/handmux/handmux/issues/4) | [<img src="https://github.com/ywkim.png?size=80" width="40" alt=""><br>ywkim](https://github.com/ywkim)<br>[🐛 💡 🧪](https://github.com/handmux/handmux/pull/13) |

## More

**[📖 Docs](https://handmux.com/docs)** · **[🧭 Roadmap](ROADMAP.md)** · **[📝 Changelog](CHANGELOG.md)** · **[🔒 Security](SECURITY.md)** · License **AGPL-3.0**

Found a security issue? Please report it privately (see [SECURITY.md](SECURITY.md)), not via a public issue.
