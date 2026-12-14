#!/usr/bin/env node
// handmux CLI implementation — compiled before development, tests, packing and publishing.
//
// The whole config story is two doors:
//   handmux start   — just run it. New users default to `none` (LAN-only) with Token + trusted-device
//                     authentication. Prints the URL and QR. Flags let you try variations for one run.
//   handmux setup   — the one place to configure persistently. Interactive; writes ~/.handmux/config.json
//                     (name, tunnel, push, voice). Re-run it to change anything.
// `start` reads that file; with no file it uses defaults. Precedence: flag > file > env (HANDMUX_*) >
// default — a flag overrides one value for one run and never persists. Advanced: `--config PATH` (a different file, for
// dev / multiple configs), `handmux config` (show what's in effect and where each value came from).
//
// Tunnels: `none` (LAN only, nothing exposed) · `cloudflare` (instant random https URL) ·
// `cloudflare-named` (stable URL on your own Cloudflare domain) · `ssh` (reverse-forward to your own
// server via `tunlite run`). `handmux setup` wires any of these up interactively.
import fs from 'node:fs';
import { connectAuthControl } from '../src/deviceAuth/control.js';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { parseArgs, resolveConfig, explainConfig } from '../src/cli/options.js';
import { configuredTerminalBackends } from '../src/terminalBackendConfig.js';
import { installationAuthDefaults, tokenWarning } from '../src/cli/authDefaults.js';
import type { OptionRecord, ResolvedConfig } from '../src/cli/options.js';
import { renderCompactQr } from '../src/cli/qr.js';
import { supervise, bareUrl } from '../src/cli/supervisor.js';
import type { TunnelConfig } from '../src/cli/drivers.js';
import { resolveCloudflared } from '../src/cli/cloudflared.js';
import { resolveTunlite, checkSshAuth } from '../src/cli/tunlite.js';
import { resolveNatapp, resolveCpolar } from '../src/cli/tunnelClients.js';
import { installService, uninstallService, isServiceInstalled, stopService } from '../src/cli/service.js';
import { checkTmux, MIN_TMUX, tmuxInstallHint } from '../src/cli/tmuxVersion.js';
import {
  readState, clearState, writeSupervisorConfig, isAlive, acquireLifecycleLock, logPath, configPath,
  claudeStatePath,
} from '../src/cli/state.js';
import type { StoredState } from '../src/cli/state.js';
import {
  parseSupervisorConfig, readSupervisorLaunchConfig, supervisorLaunchArgs,
} from '../src/cli/supervisorLaunch.js';
import { scanSupervisorPids, terminateSupervisorPids } from '../src/cli/supervisorProcesses.js';
import { runSetup } from '../src/cli/setupWizard.js';
import { commitShortcuts, reportShortcutCommit, runShortcutEditor } from '../src/cli/shortcutEditor.js';
import type { ShortcutCommitResult } from '../src/cli/shortcutEditor.js';
import { hooksStatus } from '../src/cli/claudeHooks.js';
import { removeLegacyCodexHooks } from '../src/cli/legacyCodexHooks.js';
import { statusLineStatus, installStatusLine, composeHint, refreshStatusLineScript } from '../src/cli/statusLine.js';
import { claudeUsagePath } from '../src/usagePaths.js';
import { probe } from '../src/cli/probe.js';
import { notifyUpdate, runUpdateCheck, isBrewInstall, PKG_NAME } from '../src/cli/updateCheck.js';
import { t, initLocale, setLocale } from '../src/cli/i18n/index.js';
import { SERVER_VERSION } from '../src/version.js';
import { runPush } from '../src/cli/pushCmd.js';
import { runAuthCommand } from '../src/cli/authCmd.js';
import { runWorkspaceCommand } from '../src/cli/workspaceCmd.js';
import { runManagedCodexProcess } from '../src/cli/codexManaged.js';
import {
  launchErrorCode,
  launchRawAgent,
  rawAgentInvocation,
} from '../src/cli/agentLauncher.js';
import {
  AGENT_NAMES,
  agentIntegrationInfo,
  managedIntegration,
  listAgentIntegrations,
  agentIntegrationStatus,
  agentName,
  defaultAgentIntegrationContext,
  disableAgentIntegration,
  enableAgentIntegration,
  shouldOfferClaudeIntegration,
} from '../src/cli/agentIntegration.js';
import type {
  AgentIntegrationContext,
  AgentIntegrationResult,
  AgentIntegrationStatus,
  AgentName,
} from '../src/cli/agentIntegration.js';
import { PrivateStateStore } from '../src/privateStateStore.js';

const HOME = homedir();
const SELF = fileURLToPath(import.meta.url);
// Symlink-resolved entry path — a brew (tap) install is symlinked from the prefix's bin into the Cellar,
// so isBrewInstall() needs the real target, not the symlink, to spot the `/Cellar/` segment.
const SELF_REAL = (() => { try { return fs.realpathSync(SELF); } catch { return SELF; } })();
const HOOKS_SRC = path.resolve(path.dirname(SELF), '../hooks'); // server/hooks (bundled scripts)
const PI_EXTENSION_ENTRY = path.resolve(path.dirname(SELF), '../connectors/pi/index.js');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type RuntimeConfig = ResolvedConfig & TunnelConfig;
type UnknownRecord = Record<string, unknown>;

const recordOf = (value: unknown): UnknownRecord | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as UnknownRecord : null;
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const ownerPidOf = (error: unknown): number | null => {
  const ownerPid = recordOf(error)?.ownerPid;
  return typeof ownerPid === 'number' && Number.isSafeInteger(ownerPid) && ownerPid > 0 ? ownerPid : null;
};
const stringFlag = (value: unknown): string | null => typeof value === 'string' && value ? value : null;

// A restricted development shell may not permit `ps`. The dev profile has its own HOME, port and tmux
// socket, so its state file is a sufficient lifecycle anchor when the process-table backstop is unavailable.
// Production keeps the strict scan failure because it must never risk starting a duplicate supervisor.
function scanCurrentSupervisors(): ReturnType<typeof scanSupervisorPids> {
  const result = scanSupervisorPids({ home: HOME });
  return result.ok || process.env.HANDMUX_DEV_MODE !== '1' ? result : { ok: true, pids: [] };
}

// Agent launchers own every token after their built-in slug. Run this before Handmux parseArgs, locale and
// config peeking so Agent flags such as --config/--lang (including duplicates and `--`) stay byte-for-byte
// positional input and a broken Handmux config cannot block the Agent from starting.
const rawAgent = rawAgentInvocation(process.argv.slice(2));
if (rawAgent) {
  try {
    const result = rawAgent.slug === 'codex'
      ? await (async () => {
          removeLegacyCodexHooks(HOME);
          return runManagedCodexProcess(rawAgent.args, { home: HOME });
        })()
      : await launchRawAgent(rawAgent.slug, rawAgent.args);
    if (result.signal) {
      process.kill(process.pid, result.signal);
      process.exit(1); // kill should terminate; deterministic fallback for unusual embedders.
    }
    process.exit(typeof result.code === 'number' ? result.code : 1);
  } catch (error) {
    if (launchErrorCode(error) === 'ENOENT') {
      console.error(`[handmux] ${rawAgent.slug} executable not found; install ${rawAgent.slug} and try again.`);
      process.exit(127);
    }
    console.error(`[handmux] ${errorMessage(error)}`);
    process.exit(1);
  }
}

const { command, flags, positionals = [], unknownShortFlags = [] } = parseArgs(process.argv.slice(2));
const configFlag = stringFlag(flags.config);

// Resolve the CLI language ONCE, up front, so every command (help, errors, access block) prints in it.
// Priority: --lang > config `lang` > shell locale (LANG/LC_*) > English. The config peek is lenient — a
// missing/broken file just means "no language hint here"; the real validation happens per-command later.
function peekConfigLang(): OptionRecord {
  try {
    const p = configFlag ? path.resolve(configFlag) : configPath(HOME);
    return recordOf(new PrivateStateStore<unknown>(p).read()) ?? {};
  } catch { return {}; }
}
initLocale(flags, peekConfigLang(), process.env);

// There is ONE config file location: ~/.handmux/config.json (written by `handmux setup`). `--config PATH`
// points elsewhere — that's the only escape, and it covers dev/multi-config without any cwd magic (a
// stray ./config.json never gets picked up silently). No file merging or inheritance: at most one file is
// read. Flags (applied later in resolveConfig) override individual settings from it for that one run and
// never persist. Returns { path, cfg } — path is the file used (or null), for the startup print so it's
// never ambiguous what a run loaded.
function resolveFileConfig(): { path: string | null; cfg: OptionRecord } {
  let p: string | null = null;
  if (configFlag) {                                              // explicit: must exist
    p = path.resolve(configFlag);
    if (!fs.existsSync(p)) { console.error(t('err.configNotFound', { path: p })); process.exit(2); }
  } else {
    const homeP = configPath(HOME);
    if (fs.existsSync(homeP)) p = homeP;
  }
  if (!p) return { path: null, cfg: {} };
  try {
    const cfg = recordOf(new PrivateStateStore<unknown>(p).readStrict());
    if (!cfg) throw new Error('expected a JSON object');
    return { path: p, cfg };
  } catch (error) {
    console.error(t('err.badConfig', { path: p, msg: errorMessage(error) }));
    process.exit(2);
  }
}

// Human-readable summary of which config file a run loaded.
function describeConfig(p: string | null): string {
  return p || t('config.none');
}

// Which user-visible connection settings THIS run would use differ from what's already running (from state.json)?
function configChanges(
  cfg: ResolvedConfig,
  st: StoredState,
) {
  const out: Array<{ key: string; from: unknown; to: string | number }> = [];
  for (const key of ['tunnel', 'port'] as const) {
    const running = st[key];
    if (running != null && String(cfg[key]) !== String(running)) out.push({ key, from: running, to: cfg[key] });
  }
  const currentRex = st.terminalBackends?.rex === true;
  const requestedRex = cfg.terminalBackends.rex === true;
  if (currentRex !== requestedRex) {
    out.push({ key: t('setup.rexExperimental'),
      from: t(currentRex ? 'setup.rexDiscovery' : 'setup.off'),
      to: t(requestedRex ? 'setup.rexDiscovery' : 'setup.off') });
  }
  return out;
}

// 一次性 [Y/n] 提问(默认 Yes)。非 TTY 直接返回 false,绝不卡住。
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await new Promise<string>((resolve) => rl.question(`${question} [Y/n] `, resolve))).trim().toLowerCase();
    return a === '' || a === 'y' || a === 'yes';
  } finally { rl.close(); }
}

// ssh 隧道预检:解析 tunlite → 免密就绪?有 TTY 就内嵌 setup-key(输一次密码)再复检,无 TTY 快速失败。
async function preflightSsh(cfg: RuntimeConfig): Promise<void> {
  if (!cfg.sshHost) throw new Error('ssh host is missing');
  cfg.tunliteBin = resolveTunlite();                 // 抛出 → 调用方打印并退出
  if (checkSshAuth(cfg.sshHost, { bin: cfg.tunliteBin }) === 0) return;
  if (process.stdin.isTTY && await confirm(t('ssh.confirmSetup', { host: cfg.sshHost }))) {
    spawnSync(cfg.tunliteBin, ['setup-key', cfg.sshHost], { stdio: 'inherit' });
    if (checkSshAuth(cfg.sshHost, { bin: cfg.tunliteBin }) === 0) return;
  }
  throw new Error(t('ssh.notSetup', { bin: cfg.tunliteBin, host: cfg.sshHost }));
}

// natapp/cpolar preflight: resolve the client binary (cpolar auto-downloads; natapp must be pre-installed),
// and for cpolar seed the authtoken into its own config so the detached `cpolar http` authenticates. Throws
// a friendly message the caller prints.
async function preflightNgrok(cfg: RuntimeConfig): Promise<void> {
  if (cfg.tunnel === 'natapp') {
    cfg.natappBin = resolveNatapp(HOME);
  } else {
    if (!cfg.authtoken) throw new Error('cpolar authtoken is missing');
    cfg.cpolarBin = await resolveCpolar(HOME);
    if (spawnSync(cfg.cpolarBin, ['authtoken', cfg.authtoken], { stdio: 'ignore' }).status !== 0) {
      throw new Error(t('client.cpolarAuthFail'));
    }
  }
}

async function main(): Promise<unknown> {
  switch (command) {
    case 'start': return withLifecycleLock(() => start());
    case 'open': return openCmd();
    case 'stop': return withLifecycleLock(stopAndWait);
    case 'restart': return withLifecycleLock(async () => {
      const { path: cfgPath, cfg: fileCfg } = resolveFileConfig();
      try { configuredTerminalBackends(fileCfg); }
      catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(2); }
      const authDefaults = installationAuthDefaults(HOME, cfgPath ?? configPath(HOME), flags);
      if (!await stopAndWait()) return;
      return start(authDefaults);
    });
    case 'status': await status(); process.exit(process.exitCode || 0);
    case 'logs': return logs();
    case 'push': process.exitCode = await pushCmd(); return;
    case 'auth': process.exitCode = await runAuthCommand({ argv: process.argv.slice(3), home: HOME }); return;
    case 'restore': process.exitCode = await runWorkspaceCommand({ flags, positionals, unknownShortFlags, home: HOME }); return;
    case 'config': return configCmd();
    case 'setup': return setupCmd();
    case 'shortcuts': return shortcutsCmd();
    case 'hooks': return hooksCmd();
    case 'agent': return agentCmd();
    case 'service': return withLifecycleLock(async () => {
      return serviceCmd();
    });
    case 'update': case 'upgrade': return updateCmd();
    case '__supervise': return runSupervise();
    case '__update-check': return runUpdateCheck(HOME);
    case 'version': case '--version': case '-v': return version();
    default: return help();
  }
}

async function withLifecycleLock(fn: () => unknown | Promise<unknown>): Promise<unknown> {
  let release: (() => void) | undefined;
  try { release = acquireLifecycleLock(HOME); }
  catch (error) {
    const ownerPid = ownerPidOf(error);
    console.error(ownerPid
      ? t('lifecycle.busy', { pid: ownerPid })
      : t('err.generic', { msg: errorMessage(error) }));
    process.exitCode = 1;
    return;
  }
  try { return await fn(); }
  finally { release(); }
}

// `handmux --version` / `-v` — print the package version (read from this package's package.json, so it
// stays in lockstep with what npm installed; no hardcoded string to forget to bump).
function version(): void {
  console.log(currentVersion());
}

function currentVersion(): string {
  const version = recordOf(requireOpt('../package.json'))?.version;
  if (typeof version !== 'string') throw new Error('package version is missing');
  return version;
}

// `handmux update` (alias `upgrade`) — run the plain global install for the user. We don't self-patch or
// restart a running instance; on success we refresh the update cache so the "upgrade available" notice
// clears, and remind them to `handmux restart` to actually run the new code.
function updateCmd(): void {
  if (process.env.HANDMUX_DEV_MODE === '1') {
    const source = process.env.HANDMUX_DEV_SOURCE;
    if (!source) {
      console.error('development update source is not configured; run ./dev.sh deploy');
      process.exitCode = 1;
      return;
    }
    console.log('Updating the development package from the source checkout…');
    const serverDir = path.join(source, 'server');
    const bundle = spawnSync('npm', ['run', 'bundle'], { cwd: serverDir, stdio: 'inherit' });
    const build = bundle.status === 0
      ? spawnSync('npm', ['run', 'build:server'], { cwd: serverDir, stdio: 'inherit' })
      : bundle;
    if (build.status !== 0) {
      console.error('✗ Development update failed.');
      process.exitCode = 1;
      return;
    }
    console.log('✓ Development package updated.');
    console.log('  run `hm restart` to run the new version.');
    return;
  }
  if (isBrewInstall(SELF_REAL)) { console.log(t('update.brew')); return; }
  console.log(t('update.running'));
  const r = spawnSync('npm', ['install', '-g', `${PKG_NAME}@latest`], { stdio: 'inherit' });
  if (r.status === 0) {
    runUpdateCheck(HOME);
    console.log(t('update.done'));
    console.log(t('update.restartHint'));
  } else {
    console.log(t('update.failed', { pkg: PKG_NAME }));
    process.exitCode = 1;
  }
}

// launchd/systemd do not inherit the shell variables used by an isolated `hm` profile. Persist only
// path-like runtime settings (never tokens or credentials) so a development service starts in the same
// HOME/tmux/workspace as the command that installed it.
function serviceEnvironment(): Record<string, string> {
  const values: Record<string, string> = { HOME };
  for (const key of ['TMUX_TMPDIR', 'CODEX_HOME', 'HANDMUX_EXTRA_ROOTS', 'HANDMUX_DEV_MODE', 'HANDMUX_DEV_SOURCE', 'HANDMUX_SHARED_HOME']) {
    const value = process.env[key];
    if (value) values[key] = value;
  }
  return values;
}

// Best-effort upgrade notice from the cached "latest version" (never blocks; refreshes in the background).
function maybeNotifyUpdate(): void {
  notifyUpdate(HOME, { version: currentVersion(), selfPath: SELF_REAL });
}

async function start(authDefaults?: { token?: string }): Promise<void> {
  const { path: cfgPath, cfg: fileCfg } = resolveFileConfig();
  console.log(t('config.loaded', { path: describeConfig(cfgPath) }));
  let cfg: RuntimeConfig;
  try { cfg = resolveConfig(flags, fileCfg, process.env, undefined, authDefaults ?? installationAuthDefaults(HOME, cfgPath ?? configPath(HOME), flags)); }
  catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(2); }

  // tmux is the whole point — absent is fatal; an untested-old version only warns (rendering may drift).
  const tmux = checkTmux();
  if (!tmux.present) {
    console.error(t('tmux.notFound'));
    console.error(t('tmux.explain1'));
    console.error(t('tmux.explain2'));
    console.error('');
    console.error(t('tmux.install', { hint: tmuxInstallHint() }));
    console.error(t('tmux.thenStart'));
    process.exit(1);
  }
  if (!tmux.ok) console.warn(t('tmux.tooOld', { raw: tmux.raw, min: MIN_TMUX }));

  // state.json cannot represent two supervisors. Refuse to add another when the real process table says
  // the state is missing/stale or a historical duplicate already exists; `handmux stop` is the repair path.
  const supervisors = scanCurrentSupervisors();
  if (!supervisors.ok) {
    console.error(t('lifecycle.scanFailed'));
    process.exitCode = 1;
    return;
  }

  // Already running? `start` never disrupts a live instance on its own. If this run's config matches
  // what's running, just reassure + reprint the address. If it DIFFERS (e.g. you changed the tunnel and
  // re-ran `start` expecting it to apply), spell out the difference and — interactively — offer to restart
  // into it; otherwise point at `handmux restart`. The principle stays intact: we only restart on an
  // explicit yes.
  const existing = readState(HOME);
  const statePid = existing && isAlive(existing.supervisorPid) ? existing.supervisorPid : null;
  if (supervisors.pids.length > 1 || (supervisors.pids.length === 1 && supervisors.pids[0] !== statePid)) {
    console.error(t('start.instancesFound', { pids: supervisors.pids.join(', ') }));
    console.error(t('start.instancesHint'));
    process.exitCode = 1;
    return;
  }
  if (existing && statePid) {
    const changed = configChanges(cfg, existing);
    if (changed.length) {
      console.log(t('start.running.changedHead', { tunnel: existing.tunnel }));
      for (const c of changed) console.log(t('start.running.changedRow', c));
      if (process.stdin.isTTY && await confirm(t('start.running.switchQ'))) {
        if (!await stopAndWait()) return;
        return start({ token: cfg.token });
      }
      console.log(t('start.running.hint'));
    }
    const pendingServerStatus = serverPendingStatus(existing);
    if (pendingServerStatus) {
      console.log(t(pendingServerStatus, { version: existing.version || currentVersion() }));
      console.log(t('status.logsHint'));
      if (existing.error) await printAccess(existing);
      process.exitCode = 1;
      return;
    }
    if (!changed.length && !existing.error) console.log(t('start.running.same'));
    await printAccess(existing);
    checkStartupAfterAccess(existing);
    return;
  }

  // Make a one-run tunnel override visible (printed only now that we're actually starting, so it can't be
  // mistaken for a switch when the instance was already running): a --tunnel flag shadowing the file.
  if (flags.tunnel && fileCfg.tunnel && flags.tunnel !== fileCfg.tunnel) {
    console.log(t('start.overrides', { flag: flags.tunnel, file: fileCfg.tunnel }));
  }

  // cloudflare needs a cloudflared binary; resolve (and auto-download) it up front so the failure is a
  // clear message here rather than a silent child that never prints a URL.
  if (cfg.tunnel === 'cloudflare') {
    try { cfg.cloudflaredBin = await resolveCloudflared(HOME); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
  }
  if (cfg.tunnel === 'cloudflare-named') {
    try { cfg.cloudflaredBin = await resolveCloudflared(HOME); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
    if (!fs.existsSync(path.join(HOME, '.cloudflared', 'config.yml'))) {
      console.error(t('err.namedNotProvisioned')); process.exit(1);
    }
  }
  if (cfg.tunnel === 'ssh') {
    try { await preflightSsh(cfg); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
  }
  if (cfg.tunnel === 'natapp' || cfg.tunnel === 'cpolar') {
    try { await preflightNgrok(cfg); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
  }

  if (cfg.foreground) {
    // Match background launches: preserve the mode and token even when stop removes state.json.
    writeSupervisorConfig(cfg, HOME);
    supervise(cfg, { home: HOME });
    console.log(t('start.foreground', { tunnel: cfg.tunnel, port: cfg.port }));
    await waitAndPrint(false);
    return;
  }
  // Once autostart is registered, the service manager must remain the sole owner of the supervisor.
  // Rewriting + restarting the entry also refreshes baked config and upgrade-sensitive executable paths.
  if (isServiceInstalled(HOME)) {
    try {
      installService(supervisorLaunchArgs(cfg, { home: HOME, entry: SELF }), {
        home: HOME, log: { log() {} }, environment: serviceEnvironment(),
      });
    }
    catch (error) {
      console.error(t('err.generic', { msg: errorMessage(error) }));
      process.exitCode = 1;
      return;
    }
    console.log(t('start.starting', { tunnel: cfg.tunnel, port: cfg.port }));
    await waitAndPrint(true);
    return;
  }

  const [supervisorBin, ...supervisorArgv] = supervisorLaunchArgs(cfg, { home: HOME, entry: SELF });
  if (!supervisorBin) throw new Error('supervisor command is unavailable');
  const logFile = logPath(HOME);
  const out = fs.openSync(logFile, 'a', 0o600);
  fs.chmodSync(logFile, 0o600);
  const child = spawn(supervisorBin, supervisorArgv,
    { detached: true, stdio: ['ignore', out, out] });
  child.unref();
  console.log(t('start.starting', { tunnel: cfg.tunnel, port: cfg.port }));
  await waitAndPrint(true);
}

// Best-effort SIGTERM to the supervisor's recorded children. The supervisor reaps its own children on a
// graceful SIGTERM (supervisor.js shutdown), but if it was SIGKILL'd or crashed, its server/tunnel children
// are orphaned with no reaper — the classic "stray cloudflared after stop". Only called on the dead-
// supervisor branch, so these pids have no live parent to clean them up.
function reapOrphans(st: StoredState): void {
  for (const pid of [st.serverPid, st.tunnelPid]) {
    if (isAlive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* raced away */ } }
  }
}

// A lifecycle command must not start the replacement while the previous supervisor can still own the
// port/tunnel. Stop every real supervisor, not only the one last writer recorded in state.json, then rescan
// until none remain. This both repairs historical duplicates and prevents restart from racing a straggler.
async function stopAndWait(): Promise<boolean> {
  const st = readState(HOME);
  const initial = scanCurrentSupervisors();
  if (!initial.ok) {
    console.error(t('lifecycle.scanFailed'));
    process.exitCode = 1;
    return false;
  }
  const managed = isServiceInstalled(HOME);
  if (managed) {
    try { stopService({ home: HOME }); }
    catch (error) {
      console.error(t('err.generic', { msg: errorMessage(error) }));
      process.exitCode = 1;
      return false;
    }
  }
  const seen = new Set(initial.pids);
  if (st && isAlive(st.supervisorPid)) seen.add(st.supervisorPid);
  if (!seen.size) {
    if (st) reapOrphans(st);
    clearState(HOME);
    console.log(managed ? t('stop.stoppedManaged') : t('stop.notRunning'));
    return true;
  }
  const result = await terminateSupervisorPids([...seen], {
    scan: scanCurrentSupervisors,
  });
  if (!result.ok) {
    console.error(t(result.reason === 'scan' ? 'lifecycle.scanFailed' : 'stop.timeout', {
      pids: result.remaining.join(', '),
    }));
    process.exitCode = 1;
    return false;
  }
  // A supervisor can disappear before it reaps its server/tunnel children (for example after a shell or
  // service-manager interruption). Always retry the state-recorded child pids after the supervisor is gone;
  // this is idempotent for a clean shutdown and prevents the next start from inheriting a project lock.
  if (st) reapOrphans(st);
  clearState(HOME);
  console.log(t(result.pids.length > 1 ? 'stop.stoppedMany' : 'stop.stopped', {
    pid: result.pids[0], pids: result.pids.join(', '),
  }));
  return true;
}

async function status(): Promise<void> {
  const st = readState(HOME);
  const installed = currentVersion();
  const supervisors = scanCurrentSupervisors();
  if (!supervisors.ok) console.warn(t('status.scanFailed'));
  const supervisorPid = st?.supervisorPid;
  const stateAlive = isAlive(supervisorPid);
  if (supervisors.ok && supervisors.pids.length && !stateAlive) {
    console.log(t('status.untracked', { version: installed, pids: supervisors.pids.join(', ') }));
    console.log(t('status.cleanupHint'));
    process.exitCode = 1;
    return;
  }
  if (!st || !stateAlive) {
    console.log(t('status.stopped', { version: installed }));
    return;
  }
  const running = st.version || installed;
  const pendingServerStatus = serverPendingStatus(st);
  console.log(t(pendingServerStatus ?? 'status.running', { version: running }));
  if (running !== installed) console.log(t('status.installed', { version: installed }));
  if (supervisors.ok && (supervisors.pids.length > 1
      || (supervisors.pids.length > 0 && !supervisors.pids.includes(supervisorPid)))) {
    const all = [...new Set([supervisorPid, ...supervisors.pids])].sort((a, b) => a - b);
    console.warn(t('status.duplicates', { pids: all.join(', ') }));
    console.warn(t('status.cleanupHint'));
    process.exitCode = 1;
  }
  if (pendingServerStatus && !st.error) console.log(t('status.logsHint'));
  else await printAccess(st);
}

function serverPendingStatus(st: StoredState): string | null {
  const server = recordOf(recordOf(st.components)?.server);
  if (server?.phase === 'backoff' || (server?.phase === 'starting'
      && typeof server.restartAttempt === 'number' && server.restartAttempt > 0)) {
    return 'status.serverRestarting';
  }
  if (server?.phase === 'starting' || server?.phase === 'stopped' || st.ready === false) {
    return 'status.serverStarting';
  }
  return null;
}

function runSupervise(): void {
  const cfg = parseSupervisorConfig(readSupervisorLaunchConfig({
    payloadFile: flags.payloadFile, legacyPayload: flags.payload,
  }, HOME));
  supervise(cfg, { home: HOME });
}

// `handmux push <title> <body> [--session X]... [--device K]... [--tag T] [--url U]` — see src/cli/pushCmd.js.
function pushCmd(): Promise<number> | number {
  return runPush({ argv: process.argv.slice(2), home: HOME });
}

function logs(): void {
  const p = logPath(HOME);
  if (!fs.existsSync(p)) { console.log(t('logs.none')); return; }
  const lines = String(flags.lines || 200);
  const args = flags.follow ? ['-n', lines, '-f', p] : ['-n', lines, p];
  spawn('tail', args, { stdio: 'inherit' });
}

// `handmux service install|uninstall` — the autostart subsystem, mirroring `handmux hooks …`: subsystem
// name first, then the action. `install` bakes the resolved config into an OS autostart entry (launchd /
// systemd --user) that runs the supervisor at login; `uninstall` removes it. The action is argv[3].
async function serviceCmd(): Promise<void> {
  const sub = process.argv[3];
  if (sub === 'install') return serviceInstall();
  if (sub === 'uninstall') {
    try { uninstallService({ home: HOME }); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
    return;
  }
  console.error(t('service.usage'));
  process.exit(2);
}

async function serviceInstall(): Promise<void> {
  const { path: cfgPath, cfg: fileCfg } = resolveFileConfig();
  console.log(t('config.loaded', { path: describeConfig(cfgPath) }));
  let cfg: RuntimeConfig;
  try { cfg = resolveConfig(flags, fileCfg, process.env, undefined, installationAuthDefaults(HOME, cfgPath ?? configPath(HOME), flags)); }
  catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(2); }
  if (cfg.tunnel === 'cloudflare' || cfg.tunnel === 'cloudflare-named') {
    try { cfg.cloudflaredBin = await resolveCloudflared(HOME); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
  }
  if (cfg.tunnel === 'ssh') {
    // 开机自启无 TTY:要求事先已配好免密,否则快速失败。
    if (!cfg.sshHost) throw new Error('ssh host is missing');
    cfg.tunliteBin = resolveTunlite();
    if (checkSshAuth(cfg.sshHost, { bin: cfg.tunliteBin }) !== 0) {
      console.error(t('err.generic', { msg: t('ssh.notSetup', { bin: cfg.tunliteBin, host: cfg.sshHost }) })); process.exit(1);
    }
  }
  if (cfg.tunnel === 'natapp' || cfg.tunnel === 'cpolar') {
    try { await preflightNgrok(cfg); }
    catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(1); }
  }
  // Converge a pre-existing manual run (and any old broken managed/manual pair) before loading the service.
  // Otherwise the very first `service install` can itself create two supervisors fighting over one port.
  const existing = readState(HOME);
  const supervisors = scanCurrentSupervisors();
  if (!supervisors.ok) {
    console.error(t('lifecycle.scanFailed'));
    process.exitCode = 1;
    return;
  }
  if (isServiceInstalled(HOME) || supervisors.pids.length || (existing && isAlive(existing.supervisorPid))) {
    if (!await stopAndWait()) return;
  }
  const args = supervisorLaunchArgs(cfg, { home: HOME, entry: SELF });
  try { installService(args, { home: HOME, environment: serviceEnvironment() }); }
  catch (error) {
    console.error(t('err.generic', { msg: errorMessage(error) }));
    process.exitCode = 1;
    return;
  }
  console.log(t('service.installed'));
}

async function setupCmd(): Promise<unknown> {
  removeLegacyCodexHooks(HOME);
  const target = configFlag ? path.resolve(configFlag) : configPath(HOME);
  // Is an instance already up? Then the run-action reads "Save & restart" and applying means a real restart
  // (a running supervisor won't pick up the new config on its own). Captured before the interactive setup so
  // the label and the action agree; stop() below is a safe no-op if it died meanwhile.
  const st = readState(HOME);
  const running = !!(st && isAlive(st.supervisorPid));
  const res = await runSetup({ home: HOME, target, running });
  if (!res) { process.exit(2); }
  const { cfg, start: doStart } = res;   // hub's "save & start/restart" carries the intent — no separate confirm
  // Codex uses App Server and needs no hooks. Offer this only when Claude Code is present but not wired.
  const offerHooks = shouldOfferClaudeIntegration(agentContext());
  if (offerHooks && await confirm(t('hooks.confirmEnable'))) {
    const result = enableAgentIntegration('claude', agentContext());
    if (result.status === 'ready') console.log(t('hooks.installedClaude'));
  }
  await maybeOfferPiExtension();
  await maybeOfferStatusLine();
  if (doStart) {
    return withLifecycleLock(async () => {
      Object.assign(flags, cfg);
      if (running && !await stopAndWait()) return; // restart into the new config
      return start();
    });
  }
  console.log(t(running ? 'setup.laterRestart' : 'setup.later'));
  return undefined;
}

async function shortcutsCmd(): Promise<void> {
  const target = configFlag ? path.resolve(configFlag) : configPath(HOME);
  let res: ShortcutCommitResult | { error: 'non-tty' } | null;
  try {
    res = await runShortcutEditor({
      target,
      commit: (file, shortcuts) => commitShortcuts({ home: HOME, target: file, shortcuts }),
    });
  } catch (error) {
    const ownerPid = ownerPidOf(error);
    console.error(ownerPid
      ? t('lifecycle.busy', { pid: ownerPid })
      : t('err.badConfig', { path: target, msg: errorMessage(error) }));
    process.exitCode = 2;
    return;
  }
  if (!res) return;
  if (!('running' in res)) { process.exitCode = 2; return; }
  process.exitCode = reportShortcutCommit(res) || process.exitCode;
}

// Offer to enable the Claude statusLine usage capturer — it feeds the phone Usage page's 5h/weekly bars
// (Claude Code's statusLine stdin is the only documented local source of those %). Opt-in and NON-
// DESTRUCTIVE: auto-installs only when there's no statusLine yet; if the user already has one we print a
// one-line compose snippet and change nothing. Codex needs no capturer — its rollout already carries the
// quota. No-op when Claude Code isn't installed or ours is already in place.
async function maybeOfferStatusLine(): Promise<void> {
  const st = statusLineStatus(HOME);
  if (st === 'no-claude') return;
  // A bare Handmux statusLine is ours, so refresh only its script. A composed TEE pipeline is classified
  // foreign/user-owned below: its complete command and downstream renderer are never rewritten or removed.
  if (st === 'ours') { refreshStatusLineScript(HOME, { srcDir: HOOKS_SRC }); return; }
  if (st === 'foreign') {
    // Deploy the capturer script (doesn't touch their statusLine) so the compose one-liner is runnable.
    installStatusLine(HOME, { srcDir: HOOKS_SRC, usageFile: claudeUsagePath(HOME) });
    console.log(t('statusline.foreignHint'));
    console.log('  ' + composeHint(HOME, { usageFile: claudeUsagePath(HOME) }));
    return;
  }
  if (await confirm(t('statusline.confirmEnable'))) {
    installStatusLine(HOME, { srcDir: HOOKS_SRC, usageFile: claudeUsagePath(HOME) });
    console.log(t('statusline.installed'));
    console.log(t('statusline.reload'));
  }
}

function agentContext(): AgentIntegrationContext {
  return defaultAgentIntegrationContext({
    home: HOME,
    piEntryFile: PI_EXTENSION_ENTRY,
    hooksSrcDir: HOOKS_SRC,
    claudeStateFile: claudeStatePath(HOME),
  });
}

function stateText(status: AgentIntegrationStatus): string {
  return t(`agent.state.${status}`);
}

function printAgentStatus(
  {name, status, label, managed, reason}: ReturnType<typeof agentIntegrationInfo>,
  hint = true,
): void {
  const detail = !managed && status === 'ready' ? t('agent.builtIn') : '';
  console.log(t('agent.status', { name, status: stateText(status), detail }));
  if (!hint || status === 'ready') return;
  if (status === 'not-installed') console.log(t('agent.hint.install', { name }));
  else if (reason === 'initialize-first') console.log(t('agent.hint.initialize', { name, label }));
  else if (status === 'conflict') console.log(t('agent.hint.conflict', { name }));
  else console.log(t('agent.hint.enable', { name }));
}

function reportAgentResult(result: AgentIntegrationResult, action: 'enable' | 'disable'): number {
  const { name, status } = result;
  if (action === 'enable') {
    if (status !== 'ready') { printAgentStatus({ ...agentIntegrationInfo(name, agentContext()), status }); return 1; }
    if (!managedIntegration(name)) console.log(t('agent.builtinReady', { name }));
    else console.log(t(result.changed ? 'agent.enabled' : 'agent.alreadyReady', { name }));
    return 0;
  }
  if (!managedIntegration(name)) {
    console.error(t('agent.builtinDisable', { name }));
    return 1;
  }
  if (status === 'conflict') { printAgentStatus({ ...agentIntegrationInfo(name, agentContext()), status }); return 1; }
  console.log(t(result.changed ? 'agent.disabled' : 'agent.alreadyDisabled', { name }));
  return 0;
}

async function runAgentAction(
  action: 'enable' | 'disable',
  name: AgentName,
  context: AgentIntegrationContext = agentContext(),
): Promise<number> {
  try {
    if (action === 'enable') {
      const code = reportAgentResult(enableAgentIntegration(name, context), action);
      // The statusLine is an optional Claude enhancement, not part of integration health. Only an
      // interactive enable may offer it; automation never prompts or writes this optional component.
      if (code === 0 && name === 'claude' && process.stdin.isTTY) await maybeOfferStatusLine();
      return code;
    }
    return reportAgentResult(disableAgentIntegration(name, context), action);
  } catch (error) {
    console.error(t('err.generic', { msg: errorMessage(error) }));
    return 1;
  }
}

async function agentCmd(): Promise<void> {
  const args = process.argv.slice(3);
  const action = args[0] ?? 'list';
  if (action === 'list' && args.length <= 1) {
    const context = agentContext();
    for (const info of listAgentIntegrations(context)) printAgentStatus(info, false);
    return; // Optional/unconfigured Agents never make the directory listing fail.
  }
  if (action === 'status' && args.length === 2) {
    const name = agentName(args[1]);
    if (!name) { console.error(t('agent.unknown', { name: args[1] })); process.exitCode = 2; return; }
    const info = agentIntegrationInfo(name, agentContext());
    printAgentStatus(info);
    process.exitCode = info.status === 'ready' ? 0 : 1;
    return;
  }
  if ((action === 'enable' || action === 'disable') && args.length === 2) {
    const name = agentName(args[1]);
    if (!name) { console.error(t('agent.unknown', { name: args[1] })); process.exitCode = 2; return; }
    process.exitCode = await runAgentAction(action, name);
    return;
  }
  console.error(t('agent.usage', { names: AGENT_NAMES.join('|') }));
  process.exitCode = 2;
}

// Public compatibility alias. It invokes the exact same Claude integration action as the new namespace,
// including exit codes and ownership boundaries; there is no second hook-management implementation.
async function hooksCmd(): Promise<void> {
  const sub = process.argv[3];
  if (sub === 'install') {
    removeLegacyCodexHooks(HOME);
    if (hooksStatus(HOME) === 'no-claude') {
      console.log(t('hooks.noClaude'));
      process.exitCode = 0;
      return;
    }
    // Compatibility: the public alias historically used ~/.claude as its installation boundary and did
    // not require `claude` to resolve from PATH. Keep that shell while reusing the unified service.
    const context = { ...agentContext(), executableAvailable: () => true };
    try {
      const result = enableAgentIntegration('claude', context);
      if (result.status !== 'ready') { printAgentStatus({ ...agentIntegrationInfo('claude', context), status: result.status }); process.exitCode = 1; return; }
      console.log(t('hooks.installedClaude'));
      console.log(t('hooks.installedHint'));
      if (process.stdin.isTTY) await maybeOfferStatusLine();
      process.exitCode = 0;
    } catch (error) {
      console.error(t('err.generic', { msg: errorMessage(error) }));
      process.exitCode = 1;
    }
    return;
  }
  if (sub === 'uninstall') {
    removeLegacyCodexHooks(HOME);
    try {
      disableAgentIntegration('claude', agentContext());
      console.log(t('hooks.removed'));
      process.exitCode = 0;
    } catch (error) {
      console.error(t('err.generic', { msg: errorMessage(error) }));
      process.exitCode = 1;
    }
    return;
  }
  console.error(t('hooks.usage'));
  process.exitCode = 2;
}

async function maybeOfferPiExtension(): Promise<void> {
  const status = agentIntegrationStatus('pi', agentContext());
  if (status === 'ready' || status === 'conflict' || status === 'not-installed') return;
  if (status === 'needs-repair') {
    try { enableAgentIntegration('pi', agentContext()); } catch { /* explicit command can repair */ }
    return;
  }
  if (await confirm(t('piExtension.confirmEnable'))) {
    try {
      const result = enableAgentIntegration('pi', agentContext());
      if (result.status === 'ready') {
        console.log(t('piExtension.installed', { file: path.join(HOME, '.pi', 'agent', 'extensions', 'handmux', 'index.ts') }));
        console.log(t('piExtension.reload'));
      }
    } catch (error) {
      console.error(t('err.generic', { msg: errorMessage(error) }));
      process.exitCode = 1;
    }
  }
}

// `handmux config` — read-only: print the config that WOULD be used, with each value's origin (flag /
// the config file path / env / default). This is the answer to "what's actually in effect and where did
// it come from", so flag-vs-file is never a mystery. Secrets are masked.
function configCmd(): void {
  const { path: cfgPath, cfg: fileCfg } = resolveFileConfig();
  let rows;
  try { rows = explainConfig(flags, fileCfg, cfgPath, process.env, installationAuthDefaults(HOME, cfgPath ?? configPath(HOME), flags)); }
  catch (error) { console.error(t('err.generic', { msg: errorMessage(error) })); process.exit(2); }
  console.log(t('configcmd.file', { path: cfgPath || t('configcmd.fileNone') }));
  console.log('');
  const w = Math.max(...rows.map((r) => r.key.length));
  for (const r of rows) {
    console.log(`  ${r.key.padEnd(w)}  ${r.display}  ${r.origin === 'default' ? '' : `· ${r.origin}`}`.trimEnd());
  }
  console.log('');
  console.log(t('configcmd.legend'));
}

// Wait for the local Server and its public URL. A tunnel can take longer to publish an address.
async function waitAndPrint(background: boolean): Promise<void> {
  const deadline = Date.now() + 25000;
  let st: StoredState | null;
  for (;;) {
    st = readState(HOME);
    if (st && !isAlive(st.supervisorPid)) st = null;
    if (st && ((st.publicUrl && st.ready) || st.error)) break;
    if (Date.now() > deadline) break;
    await sleep(300);
  }
  if (st && (st.ready || st.error)) {
    if (!st.publicUrl && !st.error) console.warn(t('start.tunnelPending'));
    await printAccess(st);
    if (background) checkStartupAfterAccess(st);
    else if (st.error) process.exitCode = 1;
    return;
  }
  console.error(t(st ? 'start.serverTimeout' : 'start.noState'));
  if (background) process.exitCode = 1;
}

function checkStartupAfterAccess(st: StoredState): void {
  if (st.error) {
    process.exitCode = 1;
    return;
  }
  if (st.ready !== true) return; // Legacy state may not record readiness.

  // Printing can wait for the public URL probe while the supervisor starts a new Server.
  const current = readState(HOME);
  if (!current || current.supervisorPid !== st.supervisorPid || !isAlive(current.supervisorPid)) {
    console.error(t('start.lostSupervisor'));
  } else if (current.error) {
    console.error(t('access.error', { msg: current.error }));
  } else if (!current.ready) {
    console.error(t('start.lostReadiness'));
  } else {
    return;
  }
  process.exitCode = 1;
}

async function printAccess(st: StoredState): Promise<void> {
  if (st.error) { console.error(t('access.error', { msg: st.error })); return; }
  const publicUrl = st.publicUrl ?? null;
  const localUrl = st.localUrl ?? null;
  let devices: Array<{ status: string }> = [];
  let deviceProtection: boolean | null = null;
  try {
    const control = await connectAuthControl(HOME);
    try {
      const status = await control.request({ op: 'device-status' }) as { enabled: boolean; devices: Array<{ status: string }> };
      devices = status.devices; deviceProtection = status.enabled === true;
    }
    finally { control.close(); }
  } catch { /* The server may still be starting; the token is printed from the resolved state below. */ }
  const token = st.token ?? '';
  const scan = bareUrl(publicUrl);
  console.log('');
  console.log(t('access.tunnel', { tunnel: st.tunnel, pid: st.supervisorPid }));
  console.log(t('access.version', { version: SERVER_VERSION ?? currentVersion() }));
  console.log(t('access.open', { url: scan || t('access.pending') }));
  if (st.tunnel === 'none' && st.lanUrl) console.log(t('access.lan', { url: bareUrl(st.lanUrl) }));
  console.log(t('access.local', { url: bareUrl(localUrl) }));
  if (deviceProtection === true) {
    console.log(t('auth.access'));
    if (!devices.some(d => d.status === 'active')) console.log(t('auth.noDevices'));
  }
  console.log(t('access.token', { token }));
  if (deviceProtection === false) console.log(tokenWarning(t('auth.warning')));
  await maybeQr(scan || bareUrl(st.lanUrl ?? localUrl), st);
  if (publicUrl && st.tunnel !== 'none') {
    const ok = await probe(publicUrl);
    if (ok) console.log(t('access.reachable'));
    else console.log(t('access.unreachable', { url: publicUrl }));
  }
  console.log('');
  console.log(t('access.hint'));
  console.log('');
  maybeNotifyUpdate();
}

// Best-effort QR (optional dependency). We borrow qrcode-terminal's QR *model* (vendored, dependency-free)
// to get the module matrix, then render it ourselves with vertical half-blocks (see qr.js) so it comes out
// square on a 2:1 terminal cell. If qrcode-terminal isn't installed we just skip it — the URL above is
// always printed.
const requireOpt = createRequire(import.meta.url);
interface QrCodeModel {
  addData(value: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, column: number): boolean;
}
interface QrCodeConstructor { new(typeNumber: number, level: unknown): QrCodeModel }

async function maybeQr(url: string | null, _st: StoredState): Promise<void> {
  if (!url) return;
  try {
    const QRCode = requireOpt('qrcode-terminal/vendor/QRCode') as QrCodeConstructor;
    const ECL = requireOpt('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel') as { L: unknown };
    const qr = new QRCode(-1, ECL.L);
    qr.addData(url);
    qr.make();
    const n = qr.getModuleCount();
    const matrix = Array.from({ length: n }, (_, r) =>
      Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
    process.stdout.write(renderCompactQr(matrix) + '\n');
  } catch { /* no qrcode-terminal — URL alone is fine */ }
}

// `open` is deliberately DECOUPLED from the server lifecycle: it never starts/stops anything. It's the
// desk-side quick attach — `handmux open foo` attaches session foo (creating it if missing), including
// sessions that were created from the phone. Inside tmux it refuses (don't nest tmux in tmux).
function openCmd(): never | void {
  const name = process.argv[3];
  if (!name || name.startsWith('-')) { console.error(t('open.usage')); process.exit(2); }
  if (process.env.TMUX) { console.error(t('open.insideTmux')); process.exit(1); }
  const tmux = checkTmux();
  if (!tmux.present) {
    console.error(t('tmux.notFound'));
    console.error(t('tmux.install', { hint: tmuxInstallHint() }));
    process.exit(1);
  }
  const r = spawnSync('tmux', ['new-session', '-A', '-s', name], { stdio: 'inherit' });
  process.exit(r.status ?? 0);
}

function help(): void {
  if (process.argv[3] === 'flags') { console.log(t('help.flags')); return; }
  console.log(t('help.body'));
}

main();
