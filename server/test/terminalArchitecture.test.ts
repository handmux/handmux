import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Check ownership, not the names or locations of the implementation files.
// The mixed-consumer, Hook and Rex tests verify actual reads and lifetimes.
it('has one construction site per discovery source and no consumer-owned interval', () => {
  const sources = ['createTmuxPaneSnapshot', 'TmuxAgentPaneSource', 'createRexAgentPaneSource'];
  const sites = new Map<string, string[]>();
  for (const root of ['src', 'connectors']) {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const file = relative(process.cwd(), join(entry.parentPath, entry.name)).split(sep).join('/');
      const text = readFileSync(file, 'utf8');
      if (!text.includes('setInterval') && !sources.some(name => text.includes(name))) continue;
      const consumer = /^(connectors|src\/(agents|projectTask))\//.test(file);
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
      function visit(node: ts.Node) {
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const expr = node.expression;
          const name = ts.isIdentifier(expr) ? expr.text : ts.isPropertyAccessExpression(expr) ? expr.name.text : '';
          if (sources.includes(name) || (consumer && name === 'setInterval')) {
            const owners = sites.get(name) ?? [];
            owners.push(file);
            sites.set(name, owners);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  for (const name of sources) {
    expect(sites.get(name) ?? [], name).toHaveLength(1);
  }
  expect(sites.get('setInterval') ?? []).toEqual([]);
});
