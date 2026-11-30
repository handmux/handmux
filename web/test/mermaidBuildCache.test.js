// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mermaidBuildCache } from '../mermaid-build-cache.js';

let root;
let dependency;
let cacheDir;

beforeEach(async () => {
  root = await mkdtemp(path.join(await realpath(tmpdir()), 'handmux-mermaid-cache-'));
  dependency = path.join(root, 'node_modules', 'mermaid');
  cacheDir = path.join(root, '.cache', 'mermaid');
  await mkdir(dependency, { recursive: true });
  await Promise.all([
    writeFile(path.join(root, 'package.json'), '{"type":"module"}'),
    writeFile(path.join(root, 'package-lock.json'), '{"lockfileVersion":3}'),
    writeFile(path.join(root, 'index.html'), '<script type="module" src="/app.js"></script>'),
    writeFile(path.join(root, 'app.js'), "window.loadDiagram = () => import('mermaid');"),
    writeFile(path.join(dependency, 'package.json'), '{"type":"module","exports":"./index.js"}'),
    writeFile(path.join(dependency, 'index.js'), "export default { load: () => import('./diagram.js') };"),
    writeFile(path.join(dependency, 'diagram.js'), 'export default "diagram one";'),
  ]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function buildApp(outDir = 'dist') {
  return build({
    root,
    base: '/handmux/',
    configFile: false,
    logLevel: 'silent',
    plugins: [mermaidBuildCache()],
    build: { outDir, assetsDir: 'static/assets', reportCompressedSize: false },
  });
}

async function checkOutput({ output }, outDir = 'dist') {
  const app = output.find((file) => file.type === 'chunk' && file.isEntry);
  const [entry] = app.dynamicImports;
  expect(app.imports).toEqual([]);
  expect(entry).toMatch(/^static\/assets\/mermaid\/mermaid-[\w-]+\.js$/);
  const entryPath = path.join(root, outDir, entry);
  expect(app.code).toContain(JSON.stringify(`./mermaid/${path.basename(entry)}`));
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { pathToFileURL } from 'node:url';
    const { default: mermaid } = await import(pathToFileURL(process.argv[1]));
    const diagram = await mermaid.load();
    console.log(diagram.default);
  `, entryPath], { encoding: 'utf8' }).trim();
  return { entry, result };
}

it('reuses the lazy bundle after app edits and invalidates it after installed source or lock changes', async () => {
  const first = await checkOutput(await buildApp());
  expect(first.result).toBe('diagram one');
  const [cacheFile] = await readdir(cacheDir);
  const cachePath = path.join(cacheDir, cacheFile);
  const cacheTime = new Date('2000-01-01T00:00:00Z');
  await utimes(cachePath, cacheTime, cacheTime);

  await writeFile(path.join(root, 'app.js'), "window.appBuild = 2; window.loadDiagram = () => import('mermaid');");
  expect(await checkOutput(await buildApp())).toEqual(first);
  expect((await stat(cachePath)).mtime).toEqual(cacheTime);

  await writeFile(path.join(dependency, 'diagram.js'), 'export default "diagram two";');
  const changed = await checkOutput(await buildApp());
  expect(changed.result).toBe('diagram two');
  expect(changed.entry).not.toEqual(first.entry);

  await writeFile(path.join(root, 'package-lock.json'), '{"lockfileVersion":3,"name":"updated"}');
  expect(await checkOutput(await buildApp())).toEqual(changed);
  expect(await readdir(cacheDir)).toHaveLength(2);
});

it('can recover from a failed vendor build and publish a complete cache during parallel builds', async () => {
  const diagram = path.join(dependency, 'diagram.js');
  await rm(diagram);
  await expect(buildApp()).rejects.toThrow(/Could not resolve.*diagram\.js/);

  await writeFile(diagram, 'export default "recovered";');
  const [first, second] = await Promise.all([buildApp('dist-one'), buildApp('dist-two')]);
  expect(await checkOutput(first, 'dist-one')).toEqual(await checkOutput(second, 'dist-two'));
  const [cacheFile] = await readdir(cacheDir);
  const cachePath = path.join(cacheDir, cacheFile);
  await writeFile(cachePath, 'incomplete cache');
  expect((await checkOutput(await buildApp())).result).toBe('recovered');
  expect(await readFile(cachePath, 'utf8')).not.toBe('incomplete cache');
});

it('validates the new installed graph when the node_modules symlink changes', async () => {
  const installed = path.join(root, 'node_modules');
  const first = path.join(root, 'dependencies-one');
  const second = path.join(root, 'dependencies-two');
  await rename(installed, first);
  await cp(first, second, { recursive: true });
  await writeFile(path.join(second, 'mermaid', 'diagram.js'), 'export default "diagram two";');

  await symlink(first, installed, 'junction');
  expect((await checkOutput(await buildApp())).result).toBe('diagram one');
  await rm(installed);
  await symlink(second, installed, 'junction');
  expect((await checkOutput(await buildApp())).result).toBe('diagram two');
});
