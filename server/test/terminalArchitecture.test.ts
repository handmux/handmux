import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// See docs/runtime/terminal-observation.md. A new owner needs a reason and a
// behavioral test. Do not expand the boundary for a new display consumer.
const inventoryOwners = new Set([
  'src/tmux/paneSnapshot.ts',           // shared display
  'src/tmux/commands.ts',               // direct reads and operations
  'src/agent-runtime/ownedProjectTmux.ts', // live project ownership
  'src/agent-runtime/adoptPane.ts',      // adoption transaction
  'src/orphans.ts',                     // external sockets and takeover
  'src/workspace/tmuxAdapter.ts',        // consistent recovery capture
]);
const periodicOwners = new Set([
  'src/agent-runtime/tmuxRuntime.ts', 'src/agent-runtime/rexPaneSource.ts',
  'src/agent-runtime/bridge.ts', // transport reclamation, not discovery
]);

function violations(file: string, text: string): string[] {
  const errors: string[] = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    const report = (rule: string) => errors.push(file + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1) + ' ' + rule);
    if (ts.isStringLiteralLike(node) && /^list-(panes|sessions|windows)$/.test(node.text) && !inventoryOwners.has(file)) {
      report('use the shared terminal inventory or an existing operation');
    }
    if (ts.isIdentifier(node) && node.text === 'invalidatePaneSnapshot'
      && file !== 'src/tmux/commands.ts' && file !== 'src/server.ts') report('only topology mutations and notifications invalidate');
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expr = node.expression;
      const name = ts.isIdentifier(expr) ? expr.text : ts.isPropertyAccessExpression(expr) ? expr.name.text : '';
      if (name === 'createTmuxPaneSnapshot' && file !== 'src/tmux/commands.ts') report('reuse the server snapshot');
      if (['TmuxAgentPaneSource', 'createRexAgentPaneSource'].includes(name) && file !== 'src/server.ts') report('reuse the Runtime source');
      if (name === 'listLivePanes' && file !== 'src/agent-runtime/tmuxRuntime.ts') {
        const mode = node.arguments?.[0];
        // Legacy sources can be composed without a Runtime. Never add another fallback.
        const fallback = !mode && (file === 'src/claudeEvents.ts' || file === 'src/routes/system.ts');
        if (!fallback && !(mode && ts.isStringLiteralLike(mode) && mode.text === 'roster')) {
          report('use shared roster or Runtime verification');
        }
      }
      if (name === 'setInterval' && /^(?:connectors|src\/(?:agents|agent-runtime|tmux|projectTask))\//.test(file)
        && !periodicOwners.has(file)) report('use shared discovery or an event subscription');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}

it('detects independent discovery without rejecting comments or the shared reader', () => {
  expect(violations('src/agents/example.ts', `
    // list-panes
    snapshot.rows(['pane_id']);
    globalThis.setInterval(() => run(['list-panes']), 1000);
    createTmuxPaneSnapshot(run);
    new TmuxAgentPaneSource({ commands });
    commands.listLivePanes('refresh');
    commands.listLivePanes();
    commands.invalidatePaneSnapshot();
    commands.listLivePanes('roster');
  `)).toHaveLength(7);
});

it('keeps terminal inventory and periodic discovery at their owners', () => {
  const errors: string[] = [];
  for (const root of ['src', 'connectors']) {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const file = relative(process.cwd(), join(entry.parentPath, entry.name)).split(sep).join('/');
      const text = readFileSync(file, 'utf8');
      if (/list-|listLivePanes|invalidatePaneSnapshot|setInterval|createTmuxPaneSnapshot|TmuxAgentPaneSource|createRexAgentPaneSource/.test(text)) {
        errors.push(...violations(file, text));
      }
    }
  }
  expect(errors).toEqual([]);
});
