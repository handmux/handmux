// Installer ownership is separate from runtime activation. Only an explicit registration
// grants install/repair/uninstall. Inspecting a registration never runs the provider.
import * as claude from './claudeHooks.js';
import * as codebuddy from './codebuddyHooks.js';
import { codebuddyStatePath } from './state.js';
import { statusLineStatus, uninstallStatusLine } from './statusLine.js';
import { installPiExtension, PiExtensionInstallError, piExtensionStatus, syncPiExtension, uninstallPiExtension } from './piExtension.js';
import type { AgentIntegrationContext, AgentIntegrationResult, AgentIntegrationStatus } from './agentIntegration.js';

type Health = { status: AgentIntegrationStatus; reason?: 'initialize-first' };
type Change = Omit<AgentIntegrationResult, 'name'>;

export interface AgentInstaller {
  inspect(context: AgentIntegrationContext): Health;
  enable(context: AgentIntegrationContext, before: AgentIntegrationStatus): Change;
  disable(context: AgentIntegrationContext): Change;
  sync?(context: AgentIntegrationContext, localHome: string): void;
}

function hookInstaller(
  hooks: typeof claude | typeof codebuddy,
  stateFile: (context: AgentIntegrationContext) => string,
  removeExtra?: (home: string) => boolean,
): AgentInstaller {
  const options = (context: AgentIntegrationContext) => ({ srcDir: context.hooksSrcDir, stateFile: stateFile(context) });
  return {
    sync(context) { hooks.syncHooks(context.home, options(context)); },
    inspect({home}) {
      const health = hooks.hooksHealthStatus(home);
      if (health === 'stale') return {status:'needs-repair'};
      if (health === 'installed') return {status:'ready'};
      if (health === 'absent') return {status:'not-enabled'};
      return {status:'not-enabled', reason:'initialize-first'};
    },
    enable(context, before) {
      const {status} = hooks.installHooks(context.home, options(context));
      return {status:this.inspect(context).status, changed:status === 'installed' && before !== 'ready'};
    },
    disable({home}) {
      const installed = hooks.hooksStatus(home) === 'installed';
      hooks.uninstallHooks(home);
      const extra = removeExtra?.(home);
      return {status:'not-enabled',changed:installed || !!extra};
    },
  };
}

export const claudeInstaller = hookInstaller(claude, context => context.claudeStateFile, home => {
  const owned = statusLineStatus(home) === 'ours';
  uninstallStatusLine(home);
  return owned;
});

export const codebuddyInstaller = hookInstaller(codebuddy, context =>
  context.codebuddyStateFile ?? codebuddyStatePath(context.home));

function changePi(action: () => {changed:boolean}, status: AgentIntegrationStatus): Change {
  try { return {status, changed:action().changed}; }
  catch (error) {
    if (error instanceof PiExtensionInstallError && error.code === 'conflict') {
      return {status:'conflict', changed:false};
    }
    throw error;
  }
}

export const piInstaller: AgentInstaller = {
  // In dev mode only Hook state uses the shared Agent home during startup sync.
  sync({piEntryFile}, localHome) { syncPiExtension(localHome, {entryFile:piEntryFile}); },
  inspect({home, piEntryFile}) {
    try {
      const status = piExtensionStatus(home, {entryFile:piEntryFile});
      if (status === 'installed') return {status:'ready'};
      if (status === 'stale') return {status:'needs-repair'};
      return {status:status === 'conflict' ? 'conflict' : 'not-enabled'};
    } catch { return {status:'needs-repair'}; }
  },
  enable: ({home,piEntryFile}) => changePi(() => installPiExtension(home, {entryFile:piEntryFile}), 'ready'),
  disable: ({home}) => changePi(() => uninstallPiExtension(home), 'not-enabled'),
};
