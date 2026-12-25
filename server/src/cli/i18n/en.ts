// English catalog (the fallback locale). Keys are grouped by command/area. `{var}` placeholders are filled
// by translate(). Keep this in lockstep with zh.js — a missing zh key silently falls back to the line here.
export default {
  'auth.section': 'Authentication & security',
  'auth.trusted': 'Device protection',
  'auth.token': 'Token login',
  'auth.manageHint': 'Use the CLI for protection switches; view and manage devices and access addresses in Web settings.',
  'auth.noDevices': 'No devices are authorized yet. Open Handmux in the target browser, then run handmux auth device add on this computer.',
  'auth.access': 'Device authorization: open Handmux in the target browser, then run handmux auth device add here and follow the prompts.',
  'auth.warning': '⚠ Trusted device protection is off: a Token alone is enough to access Handmux. We recommend running handmux auth device on to enable it.',
  'auth.addressWarning': '⚠ Trusted address protection is off: any address can attempt to connect. We recommend running handmux auth address on to enable it.',
  'auth.deviceDisableConfirm': '⚠ Turning off trusted device protection increases security risk: a Token alone will grant access. Confirm you want to turn it off?',
  'auth.addressDisableConfirm': '⚠ Turning off trusted address protection increases security risk: any address can attempt to connect. Confirm you want to turn it off?',
  'auth.code': 'Enter the 6-digit code shown in the target browser',
  'auth.codeInvalid': 'Enter exactly 6 digits.',
  'auth.claimed': 'The authorization request was found. Set a device name and duration within 5 minutes; the browser can sign in after you confirm.',
  'auth.origin': 'Origin',
  'auth.name': 'Device name',
  'auth.expire': 'Authorization duration',
  'auth.custom': 'Custom',
  'auth.never': 'No expiry',
  'auth.duration': 'Enter a duration such as 1h, 7d, 30d, or never',
  'auth.confirm': 'Authorize this browser?',
  'auth.canceled': 'This authorization was canceled.',
  'auth.safety': 'Only confirm the browser you are adding. Never enter a code sent by someone else.',
  'auth.invalidName': 'The device name must be 1–80 characters and contain no control characters.',
  'auth.invalidDuration': 'Enter a duration such as 1h, 7d, 30d, or never.',
  'auth.error.unavailable': 'Cannot reach the Handmux authorization service. Make sure Handmux is running, then try again.',
  'auth.error.invalidCommand': 'That authorization operation is invalid. Try again.',
  'auth.error.codeInvalid': 'The code is invalid, expired, or already used. Request a new code in the browser.',
  'auth.error.rateLimit': 'Too many code attempts. Try again later.',
  'auth.error.pairingGone': 'This authorization request no longer exists or has expired. Request a new code in the browser.',
  'auth.error.deviceNotFound': 'Device not found. Run handmux auth device list to check the device ID.',
  'auth.error.deviceInactive': 'This device has expired or been unbound. Authorize it again.',
  'auth.error.nameTaken': 'An active device already uses this name. Choose another name.',
  'auth.error.conflict': 'The device was changed by another operation. List devices again, then retry.',
  'auth.error.invalidEdit': 'Provide at least --name or --expire.',
  'auth.error.invalidVersion': 'The device was updated. List devices again, then retry.',
  'auth.error.pairingCapacity': 'There are too many pending authorization requests. Try again later.',
  'auth.error.tokenRequired': 'Provide the Token before starting authorization.',
  'auth.error.deviceRequired': 'Authorize this browser before enabling device protection.',
  'auth.error.expiryCliOnly': 'Change device expiry with the handmux CLI on the server.',
  'auth.error.invalidOrigin': 'Invalid access address. Provide a complete http(s) URL.',
  'auth.error.originLimit': 'The trusted access-address limit has been reached. Remove one before adding another.',
  'auth.error.sessionInvalid': 'This device authorization is no longer valid. Pair it again.',
  'auth.error.controlFailed': 'The authorization operation did not complete. Check Handmux status, then try again.',
  // generic
  'err.generic': '✗ {msg}',
  'err.configNotFound': '✗ --config {path}: not found',
  'err.badConfig': '✗ bad config {path}: {msg}',
  'err.namedNotProvisioned': '✗ named tunnel not provisioned — run `handmux setup` first',
  'lifecycle.busy': '✗ another handmux lifecycle operation is running (pid {pid}); try again shortly.',
  'lifecycle.scanFailed': '✗ could not inspect handmux supervisor processes; refusing to continue because that could create a duplicate.',

  // config line printed at the top of start / service install
  'config.loaded': 'config: {path}',
  'config.none': '(none — flags + defaults)',

  // shortcut editor
  'shortcuts.title': 'Shared quick shortcuts',
  'shortcuts.command': 'Command mode',
  'shortcuts.chat': 'Chat mode',
  'shortcuts.count': '{n} items',
  'shortcuts.save': 'Save and exit',
  'shortcuts.exit': 'Exit without saving',
  'shortcuts.addKey': 'Add key',
  'shortcuts.addText': 'Add text',
  'shortcuts.back': 'Back',
  'shortcuts.edit': 'Edit',
  'shortcuts.move': 'Change position',
  'shortcuts.addPositionPrompt': 'Place at',
  'shortcuts.movePrompt': 'Move to (current: position {n})',
  'shortcuts.positionFirst': 'First (position 1)',
  'shortcuts.positionAfter': 'After {item} (position {n})',
  'shortcuts.positionLast': 'Last (position {n})',
  'shortcuts.delete': 'Delete',
  'shortcuts.type': 'Shortcut type',
  'shortcuts.key': 'Key',
  'shortcuts.text': 'Text',
  'shortcuts.textEnter': 'Text · sends with Enter',
  'shortcuts.textOnly': 'Text · type only',
  'shortcuts.textPrompt': 'Text to type',
  'shortcuts.badText': 'Enter one non-empty line',
  'shortcuts.enter': 'Press Enter after the text?',
  'shortcuts.modifier': 'Modifier',
  'shortcuts.noModifier': 'None',
  'shortcuts.base': 'Base key',
  'shortcuts.needTty': 'handmux shortcuts needs an interactive terminal.',
  'shortcuts.wrote': 'Saved {path}',
  'shortcuts.exited': 'No changes saved',
  'shortcuts.applied': 'Applied immediately to the running handmux server.',
  'shortcuts.applyFailed': 'Config was saved but could not be applied immediately: {msg}. Run `handmux restart`.',

  // ssh preflight
  'ssh.confirmSetup': 'passwordless SSH to {host} is not set up. Configure it now?',
  'ssh.notSetup': 'passwordless SSH not set up — run: {bin} setup-key {host}',

  // tmux presence / version
  'tmux.notFound': '✗ tmux not found.',
  'tmux.explain1': '  handmux runs on top of tmux (a terminal multiplexer) — it drives your real tmux',
  'tmux.explain2': '  panes from your phone, so you need tmux on this machine first.',
  'tmux.install': '  Install it:  {hint}',
  'tmux.thenStart': '  Then run `handmux start` again.',
  'open.usage': 'usage: handmux open <session>   attach the tmux session (creates it if missing)',
  'open.insideTmux': "you're already inside tmux — switch sessions with tmux itself (e.g. `tmux switch-client -t <session>`), don't nest.",
  'tmux.tooOld': '⚠ tmux {raw} is below the tested minimum {min}; terminal rendering may be off',

  // start — already running
  'start.running.same': 'handmux is already running — open the address below.',
  'start.running.changedHead': 'handmux is already running (tunnel: {tunnel}). A running instance does NOT pick up config changes on its own:',
  'start.running.changedRow': '  • {key}: {from} → {to} (what you asked for now)',
  'start.running.switchQ': 'Switch to the new settings now? (restarts handmux)',
  'start.running.hint': "Leaving it as-is. Run 'handmux restart' whenever you want to apply the new settings.",
  'start.instancesFound': '✗ found an untracked or duplicate handmux supervisor (pid: {pids}).',
  'start.instancesHint': '  refusing to launch another copy. Run `handmux stop` first to reap every instance.',

  // start — launching
  'start.overrides': '  ↳ --tunnel {flag} overrides config ({file}) for this run only',
  'start.foreground': 'starting handmux (tunnel: {tunnel}, port: {port}) — Ctrl-C to stop',
  'start.starting': 'starting handmux (tunnel: {tunnel}, port: {port}) …',
  'start.noState': '✗ Startup timed out waiting for handmux supervisor state. Check `handmux logs`.',
  'start.serverTimeout': '✗ Server did not become ready in time. Check `handmux logs`.',
  'start.lostSupervisor': '✗ The handmux supervisor stopped or was replaced during startup. Check `handmux status` or `handmux logs`.',
  'start.lostReadiness': '✗ Server lost readiness during startup. Check `handmux logs`.',
  'start.tunnelPending': '⚠ Server is ready and still waiting for the tunnel address. Check `handmux status` or `handmux logs`.',

  // stop / status
  'stop.notRunning': 'handmux not running',
  'stop.stopped': 'stopped handmux (pid {pid})',
  'stop.stoppedMany': 'stopped duplicate handmux instances (pids: {pids})',
  'stop.stoppedManaged': 'stopped the managed handmux service',
  'stop.timeout': '✗ handmux (pids: {pids}) did not fully stop; refusing to start a second instance. Check `handmux status` / `handmux logs`.',
  'status.stopped': '● handmux {version} stopped',
  'status.running': '● handmux {version} running',
  'status.serverStarting': '● handmux {version} · Server starting',
  'status.serverRestarting': '● handmux {version} · Server restarting',
  'status.logsHint': '  Check `handmux logs` for startup details.',
  'status.installed': '  installed version {version} (takes effect after restart)',
  'status.untracked': '⚠ handmux state is stale, but supervisor processes still exist (pids: {pids}); running version unknown, installed version {version}.',
  'status.duplicates': '⚠ multiple handmux supervisors detected (pids: {pids}); the access details below only belong to the last state writer.',
  'status.cleanupHint': '  run `handmux stop` to reap every copy.',
  'status.scanFailed': '⚠ could not inspect supervisor processes; the status below comes from state.json only.',

  // logs
  'logs.none': '(no log yet — start handmux first)',

  // update
  'update.available': '  ⬆  handmux {latest} is available (you have {current})',
  'update.how': '     upgrade:  handmux update   (or npm i -g handmux@latest)',
  'update.howBrew': '     upgrade:  brew upgrade handmux',
  'update.brew': 'This handmux was installed with Homebrew — upgrade it with:  brew upgrade handmux',
  'update.running': 'Upgrading handmux (npm i -g handmux@latest)…',
  'update.current': 'Current handmux version: v{current}',
  'update.done': '✓ handmux updated: v{current} → v{installed}',
  'update.unchanged': 'handmux is still at v{current}.',
  'update.unverified': 'npm finished installing, but the installed version could not be verified. Run `handmux --version` to check.',
  'update.restartHint': '  run `handmux restart` to run the new version.',
  'update.failed': '✗ Upgrade failed. Try manually: npm i -g {pkg}@latest (may need sudo).',

  // cloudflared auto-download
  'cf.downloading': '  ↓ downloading cloudflared ({file}) …',

  // natapp / cpolar client binaries
  'client.downloading': '  ↓ downloading {name} ({file}) …',
  'client.cpolarManual': '✗ cpolar not available — install it from https://www.cpolar.com/download (unzip the binary into ~/.handmux/bin/), then re-run.',
  'client.cpolarAuthFail': '✗ cpolar rejected the authtoken — double-check it at https://dashboard.cpolar.com',
  'client.natappManual': '✗ natapp not found — download it from https://natapp.cn (login first, it is not a public download), then put the `natapp` binary in {dir} (or anywhere on your PATH) and re-run.',

  // access block (printAccess)
  'access.error': '  ✗ {msg}',
  'access.tunnel': '  tunnel   {tunnel}   ·   pid {pid}',
  'access.version': '  version  {version}',
  'access.open': '  🌐 open   {url}',
  'access.pending': '(pending…)',
  'access.lan': '  📶 lan    {url}',
  'access.local': '  💻 local  {url}',
  'access.token': '  🔑 Token login  {token}',
  'access.reachable': '  ✓ reachable',
  'access.unreachable': '  ⚠ tunnel up but {url} did not answer — check the server-side reverse proxy / DNS',
  'access.hint': '  handmux status | stop',

  // hooks
  'hooks.confirmEnable': 'Enable Claude Code states and notifications (inbox)?',
  'hooks.noClaude': 'Claude Code not detected (~/.claude missing) — nothing to install.',
  'hooks.installedClaude': '✓ Claude integration enabled.',
  'hooks.installedHint': '  Restart or open a new Claude Code session to load it.',
  'hooks.removed': '✓ Claude integration disabled.',
  'hooks.usage': 'usage: handmux hooks install|uninstall',

  // Agent launchers and Handmux integration management
  'agent.state.ready': 'ready',
  'agent.state.not-installed': 'not installed',
  'agent.state.not-enabled': 'not enabled',
  'agent.state.needs-repair': 'needs repair',
  'agent.state.conflict': 'conflict',
  'agent.builtIn': ' (built-in)',
  'agent.status': '{name}: {status}{detail}',
  'agent.hint.install': '  Install {name} first, then run `handmux agent enable {name}`.',
  'agent.hint.initialize': '  Run {label} once to initialize ~/.{name}, then run `handmux agent enable {name}`.',
  'agent.hint.enable': '  Run `handmux agent enable {name}`.',
  'agent.hint.conflict': '  The integration target is owned by another extension; move it aside, then run `handmux agent enable {name}`.',
  'agent.enabled': '✓ {name} integration enabled.',
  'agent.alreadyReady': '= {name} integration is already ready.',
  'agent.disabled': '✓ {name} integration disabled.',
  'agent.alreadyDisabled': '= {name} integration is already disabled.',
  'agent.builtinReady': '= {name} integration is built in and already ready.',
  'agent.builtinDisable': '{name} integration is built in and cannot be disabled. Run native `{name}` directly to bypass Handmux.',
  'agent.unknown': 'unknown Agent: {name}',
  'agent.usage': 'usage: handmux agent [list] | handmux agent status|enable|disable <{names}>',

  // Pi Extension
  'piExtension.confirmEnable': 'Enable the Pi integration with Handmux?',
  'piExtension.installed': '✓ Pi integration enabled.',
  'piExtension.reload': '  Open a new Pi session, or run /reload in Pi, to apply the change.',

  // Claude statusLine usage capturer (powers the phone Usage page's 5h/weekly bars)
  'statusline.confirmEnable': "Show Claude's 5h/weekly usage on the phone? (installs a Claude statusLine)",
  'statusline.installed': '✓ Claude statusLine installed → ~/.claude/settings.json',
  'statusline.reload': '  Open a new Claude session to load it; the Usage page fills in as it reports.',
  'statusline.foreignHint': 'You already have a Claude statusLine — leaving it untouched. To also feed the phone Usage page, pipe it through our capturer:',

  // service
  'service.usage': 'usage: handmux service install [start-flags] | handmux service uninstall',
  'service.installed': "handmux will now start at login. 'handmux service uninstall' to remove.",

  // config command
  'configcmd.file': 'config file: {path}',
  'configcmd.fileNone': '(none — using defaults; run `handmux setup` to create one)',
  'configcmd.legend': '  origin: flag (this run only) · file · env · default',

  // setup wizard
  'setup.confirmStart': 'Start handmux now?',
  'setup.later': "run 'handmux start' when you're ready.",
  'setup.laterRestart': "already running — run 'handmux restart' to apply the changes.",
  'setup.needTty': 'handmux setup needs an interactive terminal',
  'setup.langQ': 'Command-line language (handmux terminal output) / 命令行语言',
  'setup.lang1': '  1) English',
  'setup.lang2': '  2) 中文',
  'setup.askName': 'app name (shown in the browser tab / home-screen icon; blank = default)',
  'setup.tunnelQ': 'How should your phone reach this machine?',
  'setup.tunnel1': '  1) none              — same Wi-Fi / LAN only',
  'setup.tunnel2': '  2) cloudflare        — instant, random temporary https URL',
  'setup.tunnel3': '  3) cloudflare-named  — your domain, stable HTTPS (most hands-off)',
  'setup.tunnel4': '  4) ssh (tunlite)     — your own server / edge',
  'setup.tunnel5': '  5) natapp            — China-usable tunnel (needs a natapp authtoken)',
  'setup.tunnel6': '  6) cpolar            — China-usable tunnel (auto-installs; needs a cpolar authtoken)',
  'setup.choose': 'choose 1-6',
  'setup.invalid': 'invalid choice',
  'setup.askPort': 'server port',
  'setup.askHostname': 'public hostname (e.g. handmux.example.com)',
  'setup.askTunnelName': 'tunnel name',
  'setup.askSshHost': 'ssh host (user@host[:port])',
  'setup.askRemotePort': 'remote port on the ssh host',
  'setup.askPublicUrl': 'public url — http(s):// as appropriate (blank = http://host:remotePort)',
  'setup.askDirectPublicUrl': 'custom access URL (your own reverse tunnel or proxy; blank = local/LAN direct only)',
  'setup.natappGuide': 'Where to get the authtoken: register free at https://natapp.cn → create a tunnel → copy its authtoken (the free tier is enough to start).',
  'setup.cpolarGuide': 'Where to get the authtoken: register free at https://cpolar.com → open the dashboard → Verify → copy your authtoken.',
  'setup.askAuthtoken': 'authtoken',
  'setup.askFixed': 'use a fixed domain? (No = a free temporary domain, changes each restart)',
  'setup.askNatappDomain': 'your reserved domain bound to this authtoken (e.g. myapp.natapp1.cc)',
  'setup.askCpolarDomain': 'your reserved second-level subdomain or bound domain (e.g. myapp.cpolar.top)',
  'setup.askCpolarRegion': 'cpolar region (cn = mainland China, faster domestically; blank = cpolar default)',
  'setup.natappReady': '✓ natapp client ready',
  'setup.cpolarReady': '✓ cpolar client ready',
  // setup hub (menu model)
  'setup.welcome': "handmux is open-source and runs no relay of its own — your phone always connects to your own computer, which keeps it private and secure; on the same Wi-Fi it's a pure direct link and works out of the box (pick 'Direct'). To reach it from outside too, the options below are built-in ways to do that with your own free account. Not sure? Press Enter on the highlighted option — you can change it anytime.",
  'setup.hubTitle': 'Anything to change? (or just Save & start)',
  'setup.secConnection': 'Connection',
  'setup.secName': 'Name',
  'setup.secPort': 'Port',
  'setup.secTerminalBackends': 'Terminal backends',
  'setup.backendsAbout': 'tmux is required. Rex is off by default. Enable it to discover sessions on the local Rex Server.',
  'setup.rexDiscovery': 'automatic discovery',
  'setup.rexExperimental': 'Rex terminal (experimental)',
  'setup.secToken': 'Token login',
  'setup.secBrowser': 'Web preview',
  'setup.browserOff': 'not configured · Direct mode only',
  'setup.askBrowserDomain': 'Web preview proxy domain (blank = Direct mode only)',
  'setup.browserAbout': 'Enter a proxy domain (for example, preview.example.com) and route its wildcard subdomains to Handmux over HTTPS; leave it blank for Direct mode only.',
  'setup.tokenAuto': 'saved (the Token does not rotate automatically)',
  'setup.tokenCustom': 'Change the Token…',
  'setup.tokenRandom': 'Generate and save a new random Token',
  'setup.tokenReset': 'The Token does not rotate automatically',
  'setup.askToken': 'Token — required together with a trusted device',
  'setup.tokenGenerated': 'New Token: {token}',
  'setup.valToken': 'enter the Token',
  'setup.valTokenSpace': 'no spaces — enter the Token separately on the login page',
  'setup.secLanguage': 'CLI language / 命令行语言',
  'setup.secPush': 'Push',
  'setup.secVoice': 'Voice',
  'setup.default': '(default)',
  'setup.on': 'on',
  'setup.off': 'off',
  'setup.yes': 'Yes',
  'setup.no': 'No',
  'setup.escBack': '(Esc to go back)',
  'setup.actStart': 'Save & start',
  'setup.actRestart': 'Save & restart (apply now)',
  'setup.actSave': 'Save',
  'setup.actExit': 'Exit — discard changes',
  'setup.exited': 'setup cancelled — no changes saved',
  'setup.tunnelNone': 'Direct',
  'setup.hintNone': 'no tunnel — reach this machine directly (same Wi-Fi, or its own public IP); simplest',
  'setup.hintCf': 'reach it from anywhere, no signup (temporary URL; can be flaky in China)',
  'setup.hintCfNamed': 'your domain, stable HTTPS (most hands-off)',
  'setup.hintSsh': 'you already have a server to route through',
  'setup.hintNatapp': 'reach it from anywhere, works in China (needs a free natapp account)',
  'setup.hintCpolar': 'reach it from anywhere, works in China, auto-installs (needs a free cpolar account)',
  'setup.domainQ': 'temporary or fixed domain?',
  'setup.domainTemp': 'Free temporary domain',
  'setup.domainTempHint': 'changes each restart',
  'setup.domainFixed': 'Fixed / reserved domain',
  'setup.valPort': 'port must be an integer 1–65535',
  'setup.valRequired': '{label} is required',
  'setup.valHost': 'enter a valid domain (e.g. myapp.example.com)',
  'setup.valPreviewDomain': 'enter only a domain, e.g. preview.example.com; do not include http://, https://, a port, or *.',
  'setup.valPublicUrl': 'enter a complete http(s) origin such as https://handmux.example.com (no path or credentials)',
  'setup.valContact': 'use mailto:you@example.com or https://your.site (a real domain — Apple rejects fake ones)',
  'setup.sumTemp': 'temporary',
  'setup.sumFixed': 'fixed',
  'setup.sumNoRelay': 'no relay',
  // connection mini-hub (per-tunnel field rows)
  'setup.connTunnel': 'Tunnel',
  'setup.connMode': 'Mode',
  'setup.connHostname': 'Hostname',
  'setup.connTunnelName': 'Tunnel name',
  'setup.connSshHost': 'SSH host',
  'setup.connRemotePort': 'Remote port',
  'setup.connPublicUrl': 'Public URL',
  'setup.connDirectAuto': '(blank = local / LAN direct)',
  'setup.connJump': 'Jump host',
  'setup.connDomain': 'Domain',
  'setup.connRegion': 'Region',
  'setup.connNone': '(not set)',
  'setup.connAuto': '(auto)',
  'setup.askSshJump': 'ssh jump host (user@host, blank = none)',
  'setup.cfModeQ': 'cloudflare address',
  'setup.cfTemp': 'Temporary (no login)',
  'setup.cfTempHint': 'instant random https URL, changes each restart',
  'setup.cfNamed': 'Named (your domain)',
  'setup.cfNamedHint': 'stable HTTPS, needs a Cloudflare login',
  'setup.wrote': '✓ wrote {path}',
  'setup.pushKeep': 'keep push notifications configured?',
  'setup.pushSetup': 'Turn on phone notifications? (get pinged when a coding agent finishes)',
  'setup.pushAbout': 'handmux generates a private signing key for you and stores it in ~/.handmux/config.json — it never leaves this machine. The contact below is only an address the push service can reach you at; nobody else sees it.',
  'setup.pushContact': 'contact for the push service — mailto: or https:// (the default is fine; keep the mailto: prefix)',
  'setup.pushGenerated': '✓ generated a signing keypair (kept in your local config)',
  'setup.pushContactLabel': 'Contact',
  'setup.pushRegen': 'Regenerate keys',
  'setup.pushRegenHint': 'resets every phone subscription',
  'setup.pushRegenConfirm': 'Regenerate the keypair? Every phone that already subscribed stops getting notifications until it re-opens the web app and subscribes again. Only needed if the key leaked.',
  'setup.pushRegenerated': '✓ regenerated keys — existing phones must re-subscribe',
  'setup.pushOff': 'Turn off push',
  'setup.voiceOff': 'Turn off voice',
  'setup.voiceKeep': 'keep voice input configured?',
  'setup.voiceSetup': 'Turn on voice input? (live dictation or whole-sentence recognition)',
  'setup.voiceProvider': 'Voice provider',
  'setup.voiceTencent': 'Tencent Cloud real-time ASR',
  'setup.voiceTencentHint': 'WebSocket 2.0 · live partials',
  'setup.voiceTencentSentence': 'Tencent Cloud sentence ASR',
  'setup.voiceTencentSentenceHint': 'Tap to record · returns after stopping',
  'setup.voiceXfyun': 'iFlytek voice dictation',
  'setup.voiceXfyunHint': 'live partials',
  'setup.voiceAppId': 'xfyun appId',
  'setup.voiceApiKey': 'xfyun apiKey',
  'setup.voiceApiSecret': 'xfyun apiSecret',
  'setup.voiceTencentAppId': 'Tencent Cloud appId',
  'setup.voiceTencentSecretId': 'Tencent Cloud secretId',
  'setup.voiceTencentSecretKey': 'Tencent Cloud secretKey',
  'setup.voiceTencentEngine': 'engineModelType (16k PCM; default: 16k_zh)',
  'setup.voiceSkipped': '  (skipped — missing fields)',
  'setup.voiceVerifying': '→ Verifying {profile} with the provider…',
  'setup.voiceVerified': '✓ Voice configuration verified',
  'setup.voiceVerifyFailed': '✗ Voice verification failed: {msg}. Check the values or network, then edit a field to retry.',
  'setup.voiceVerifyUnavailable': '⚠ This voice provider does not support automatic verification yet.',
  'setup.cfLogin': '→ logging in to Cloudflare (a browser will open) …',
  'setup.cfReuse': '✓ reusing existing tunnel {name} ({id})',
  'setup.cfCredMissing1': '⚠ credentials file {file} not found on this machine — the tunnel was likely',
  'setup.cfCredMissing2': '  created elsewhere. Run `{bin} tunnel delete {name}` and re-run setup to recreate it here.',
  'setup.cfCreate': '→ creating tunnel {name} …',
  'setup.cfRoute': '→ routing {host} → tunnel …',
  'setup.cfRouteFail': "⚠ route dns failed — is {domain}'s DNS hosted on Cloudflare?",
  'setup.cfRouteFail2': '  Add the domain on Cloudflare (free) and point its nameservers there, then re-run setup.',
  'setup.sshReady': '✓ passwordless SSH already set up',
  'setup.sshSetup': "→ setting up passwordless SSH to {host} (you'll enter the password once) …",
  'setup.sshHelp1': 'Server side (one-time): point a reverse proxy at the forwarded loopback port.',
  'setup.sshHelpNginx': '  nginx:  proxy_pass http://127.0.0.1:{port};  also set proxy_http_version 1.1, the Upgrade/Connection WebSocket headers, client_max_body_size 60m, and proxy_read_timeout 90s;',
  'setup.sshHelpCaddy': '  caddy:  {url} {  reverse_proxy 127.0.0.1:{port}  }',

  // workspace restore
  'restore.usage': 'Usage: handmux restore [--dry-run] [--checkpoint <id>] [--session <name>] | handmux restore --list',
  'restore.badFlag': 'Unknown restore option {flag}.',
  'restore.unexpectedArgument': 'Unexpected restore argument: {value}.',
  'restore.unknownShortFlag': 'Unknown restore option {flag}.',
  'restore.flagBoolean': '{flag} does not take a value.',
  'restore.checkpointValue': '--checkpoint needs an id value (or latest).',
  'restore.checkpointId': '--checkpoint must be a valid id containing only letters, numbers, dots, underscores, or hyphens.',
  'restore.sessionValue': '--session needs a non-empty session name.',
  'restore.listExclusive': '--list must be used alone; it cannot be combined with --dry-run, --checkpoint, or --session.',
  'restore.listRow': '{id}  {time}  {sessions} session(s) · {windows} window(s) · {panes} pane(s) · {agents} agent(s)',
  'restore.listUnavailable': '{id}  unavailable: {error}',
  'restore.listEmpty': 'No workspace checkpoints have been archived yet.',
  'restore.selectCheckpoint': 'Choose a workspace checkpoint to restore',
  'restore.selectHint': '{time} · {sessions} session(s) · {windows} window(s) · {panes} pane(s)',
  'restore.noCheckpoint': 'No usable checkpoint exists yet. handmux is silently protecting the current workspace; retry after the next computer or tmux restart.',
  'restore.selectionCancelled': 'No checkpoint was selected. Run `{command}` again when you are ready.',
  'restore.planCheckpoint': 'Checkpoint: {time} ({id}; {sessions} sessions, {windows} windows, {panes} panes)',
  'restore.planCurrent': 'Current: {sessions} live sessions',
  'restore.planCreate': '+ {session}',
  'restore.planRenamed': '+ {session} -> {target} (name already in use)',
  'restore.planAlready': '= {session} (already restored)',
  'restore.planUnavailable': '! {session} (unavailable: {reason})',
  'restore.reason.linkedWindows': 'this checkpoint contains linked windows that cannot be restored safely by this version',
  'restore.reason.invalidTopology': 'this checkpoint contains incomplete or invalid tmux topology',
  'restore.reason.unknown': 'unsupported checkpoint topology ({reason})',
  'restore.manualRecovery': 'Restore this session manually instead: {command}',
  'restore.warning': 'Warning: {warning}',
  'restore.sessionWarning': '  Warning for {session}: {warning}',
  'restore.nonDestructive': 'No existing session or process will be stopped or modified.',
  'restore.nonDestructivePast': 'Existing sessions were not modified.',
  'restore.dryRunHint': 'Run `{command}` to continue.',
  'restore.resultRestored': '✓ {session}',
  'restore.resultRenamed': '✓ {session} restored as {target}',
  'restore.resultAlready': '= {session} (already restored)',
  'restore.sessionFailed': 'Checkpoint {checkpoint}; session {session}; stage {stage}: {error}',
  'restore.operationFailed': 'Checkpoint {checkpoint}; stage {stage}: {error}',
  'restore.retrySession': 'Retry only this session: {command}',
  'restore.resultSummary': 'Restored {restored} session(s); {already} already present; {failed} failed.',
  'restore.error': 'Checkpoint {checkpoint} failed during the restore command: {error}',
  'restore.retry': 'Retry with `{command}` after fixing the reported cause.',

  // help
  'help.body': `handmux — control tmux and Rex (experimental) from your phone

  handmux start            run it (defaults to LAN-only; no config needed)
  handmux open <session>   attach a tmux session, creating it if missing — incl. ones made on the phone
  handmux setup            configure tunnel / name / notifications (writes config; re-run to change)
  handmux shortcuts        configure shared command/chat quick shortcuts
  handmux stop | restart | status
  handmux logs [--follow] [--lines N]
  handmux push <title> <body>   notify your phone from a script (--session X · --device K · --tag T · --url U)
  handmux auth device status   show device protection status and devices
  handmux auth device on|off   turn device protection on or off
  handmux auth device add      interactively authorize a browser (automation uses --code, --name and --expire)
  handmux auth device list     list full device IDs, names, expiry and access times
  handmux auth device edit <id>   update the device name or expiry
  handmux auth device revoke <id>  revoke a device immediately
  handmux auth address status  show trusted address protection status and addresses
  handmux auth address on|off  turn trusted address protection on or off
  handmux auth address add <origin>     add an access address
  handmux auth address remove <origin>  remove an access address
  handmux codex [args...]       launch a Codex TUI synchronized with chat view
  handmux pi [args...]          launch Pi with its arguments unchanged
  handmux agent [list]          show supported Agent integrations
  handmux agent status|enable|disable <name>
  handmux restore [--dry-run] [--checkpoint <id>] [--session <name>]
  handmux restore --list
  handmux update           upgrade to the latest published version (npm i -g handmux@latest)

New here? run 'handmux setup' — it walks you through remote access + phone notifications.
The model: 'start' runs · 'setup' configures (writes ~/.handmux/config.json) · re-run setup to change.

more:
  handmux config                          show the effective config + where each value came from
  handmux service install|uninstall       start at login (launchd/systemd)
  handmux help flags                      one-run flags + env vars (scripting / headless / Docker)
  --config PATH · --lang en|zh · --version, -v
`,
  'help.flags': `handmux flags — one-run overrides & headless config

Precedence: flag > file (~/.handmux/config.json) > env (HANDMUX_*) > default.
A flag overrides one value for THIS run only and never persists — for persistence use 'handmux setup'.
env vars are the headless interface (Docker / systemd / CI) and DO carry across runs.

start flags (matching env var in parens):
  --tunnel none|cloudflare|cloudflare-named|ssh|natapp|cpolar   expose method (default: none)
  --port N                      server port (HANDMUX_PORT, default: 19999)
  --host H                      bind host (HANDMUX_HOST, default: 0.0.0.0)
  --token S                     auth token (HANDMUX_TOKEN, default: reuse existing or generate)
  --name "My Box"               app name in the browser tab + home-screen icon (HANDMUX_APP_NAME)
  --public-url URL              public url to advertise (HANDMUX_PUBLIC_URL; any tunnel, incl. none if
                                you run your own; ssh defaults to http://host:remotePort; for
                                natapp/cpolar this is your fixed/reserved domain — omit for a temporary one)
  --ssh-host user@host[:port]   ssh tunnel target (HANDMUX_SSH_HOST)
  --remote-port N               port bound on the ssh host (HANDMUX_REMOTE_PORT, default: --port)
  --ssh-jump u@h[,…]            optional bastion for ssh (HANDMUX_SSH_JUMP)
  --cf-hostname H               public hostname for cloudflare-named (HANDMUX_CF_HOSTNAME)
  --cf-tunnel-name N            tunnel name for cloudflare-named (HANDMUX_CF_TUNNEL_NAME, default: handmux)
  --authtoken T                 authtoken for natapp / cpolar (HANDMUX_AUTHTOKEN)
  --cpolar-region R             cpolar edge region, e.g. cn (HANDMUX_CPOLAR_REGION)
  --foreground, -f              run in the foreground (don't daemonize)
  --no-qr                       don't render the QR code

rarely needed (env or flag): --static-dir / --upload-exts
  (HANDMUX_STATIC_DIR / HANDMUX_UPLOAD_EXTS)

'handmux service install' accepts these same start flags — they're baked into the autostart entry.
`,
} satisfies Record<string, string>;
