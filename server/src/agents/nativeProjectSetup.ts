// A short-lived child of the fixed shell runner. Once setup succeeds, the shell
// execs the native CLI in-place so no Node wrapper can intercept TUI signals.
import { retainOwnedAgentPane } from '../agent-runtime/ownedTmux.js';
import { runTmux } from '../tmux/commands.js';

try {
  if (process.argv.length !== 2) throw new Error('Invalid Agent setup');
  await retainOwnedAgentPane(process.env, runTmux);
} catch {
  console.error('Agent could not start. Check the native installation and sign-in, then retry from the project.');
  process.exitCode = 1;
}
