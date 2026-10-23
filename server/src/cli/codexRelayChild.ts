import { startCodexPaneRelay, probeSharedCodexRoot } from './codexPaneRelay.js';

// A separate pane-owned process makes lifecycle verification identical to a private App Server;
// terminating this child never terminates or restarts the shared daemon.
const option = (name: string): string => process.argv[process.argv.indexOf(name) + 1] || '';
const socketPath = option('--socket');
const upstreamPath = option('--upstream');
const threadId = option('--thread');
try {
  if (await probeSharedCodexRoot(upstreamPath, threadId) !== 'loaded') throw new Error('Shared Codex root is no longer loaded');
  const relay = await startCodexPaneRelay({ socketPath, upstreamPath, threadId });
  const stop = (): void => { void relay.close().finally(() => process.exit(0)); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.once('disconnect', stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Shared Codex relay could not start');
  process.exitCode = 1;
}
