import { execFile, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const server = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

describe('build:server with a small TypeScript project', () => {
  let fixture;
  let root;
  let script;

  function write(file, source) {
    writeFileSync(path.join(root, file), source);
  }

  function read(file) {
    return readFileSync(path.join(root, file), 'utf8');
  }

  function build() {
    return spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  }

  function successfulBuild() {
    const result = build();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  }

  beforeEach(() => {
    fixture = mkdtempSync(path.join(tmpdir(), 'handmux-server-build-'));
    root = path.join(fixture, 'server');
    mkdirSync(root);
    script = path.join(root, 'scripts', 'build-server.mjs');
    for (const directory of ['bin', 'src', 'hooks', 'node_modules', 'scripts']) mkdirSync(path.join(root, directory));
    for (const file of ['scripts/build-server.mjs', 'scripts/compile-server.mjs', 'scripts/write-build-meta.mjs', 'tsconfig.build.json']) {
      copyFileSync(path.join(server, file), path.join(root, file));
    }
    symlinkSync(path.join(server, 'node_modules', 'typescript'), path.join(root, 'node_modules', 'typescript'), 'dir');
    write('package.json', '{"type":"module","version":"1.0.0"}');
    write('tsconfig.json', JSON.stringify({
      compilerOptions: {
        target: 'ES2022', module: 'NodeNext', lib: ['ES5'], types: [], strict: true, listEmittedFiles: true,
      },
    }));
    write('bin/handmux-main.ts', "export { value } from '../src/value.js';\n");
    write('src/value.ts', 'export const value: number = 1;\n');
    write('src/untouched.ts', 'export const untouched = 9;\n');
    write('hooks/fixture', 'hook');
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  it('reuses unchanged emits and publishes a single edited module', () => {
    const cold = successfulBuild();
    expect(cold).toMatch(/TSFILE: .*\/bin\/handmux-main\.js/);
    expect(cold).toMatch(/TSFILE: .*\/src\/value\.js/);
    expect(cold).toMatch(/TSFILE: .*\/src\/untouched\.js/);
    expect(read('dist/src/value.js')).toContain('value = 1');

    const metadataInode = statSync(path.join(root, 'build-meta.json')).ino;
    const warm = successfulBuild();
    expect(warm).not.toMatch(/TSFILE: .*\.js/);
    expect(read('dist/src/value.js')).toContain('value = 1');
    expect(statSync(path.join(root, 'build-meta.json')).ino).toBe(metadataInode);

    write('src/value.ts', 'export const value: number = 2;\n');
    const edited = successfulBuild();
    expect(edited).toMatch(/TSFILE: .*\/src\/value\.js/);
    expect(edited).not.toMatch(/TSFILE: .*\/src\/untouched\.js/);
    expect(read('dist/src/value.js')).toContain('value = 2');
    expect(read('dist/src/untouched.js')).toContain('untouched = 9');
    expect(read('dist/bin/handmux.js')).toContain('../src/value.js');
    expect(read('dist/hooks/fixture')).toBe('hook');
    expect(readdirSync(path.join(root, 'dist'), { recursive: true })).not.toContain('bin/handmux-main.js');
    expect(readdirSync(path.join(root, 'dist'), { recursive: true }).some((file) => file.endsWith('.tsbuildinfo'))).toBe(false);
  }, 20_000);

  it('drops obsolete modules and preserves the last successful dist after a type error', () => {
    write('src/obsolete.ts', 'export const obsolete = true;\n');
    write('bin/dependency.ts', 'export const transitive = true;\n');
    write('src/user.ts', "export { transitive } from '../bin/dependency.js';\n");
    successfulBuild();
    expect(existsSync(path.join(root, 'dist/src/obsolete.js'))).toBe(true);
    expect(existsSync(path.join(root, 'dist/bin/dependency.js'))).toBe(true);
    rmSync(path.join(root, 'src/obsolete.ts'));
    successfulBuild();
    expect(existsSync(path.join(root, 'dist/src/obsolete.js'))).toBe(false);
    expect(existsSync(path.join(root, 'dist/bin/dependency.js'))).toBe(true);

    write('src/user.ts', 'export const transitive = false;\n');
    successfulBuild();
    expect(existsSync(path.join(root, 'dist/bin/dependency.js'))).toBe(false);

    const previousMetadata = read('dist/build-meta.json');
    write('src/value.ts', 'export const value: number = "bad";\n');
    const failed = build();
    expect(failed.status).not.toBe(0);
    expect(failed.stdout + failed.stderr).toContain('TS2322');
    expect(read('dist/src/value.js')).toContain('value = 1');
    expect(read('dist/build-meta.json')).toBe(previousMetadata);
    write('src/value.ts', 'export const value: number = 3;\n');
    expect(successfulBuild()).not.toMatch(/TSFILE: .*\/src\/untouched\.js/);
    expect(read('dist/src/value.js')).toContain('value = 3');
  }, 20_000);

  it('uses the Vite entry referenced by the HTML to validate the client build', () => {
    successfulBuild();
    const { version, buildId } = JSON.parse(read('dist/build-meta.json'));
    const client = `export const clientVersion = '${version}+${buildId}';`;
    mkdirSync(path.join(root, 'public/assets'), { recursive: true });
    write('public/index.html', '<script type="module" crossorigin src="/handmux/assets/index-current.js"></script>');
    write('public/assets/index-current.js', client);
    successfulBuild();
    expect(read('dist/public/assets/index-current.js')).toBe(client);

    write('public/assets/index-current.js', 'export const clientVersion = "stale";');
    write('public/assets/index-orphan.js', client);
    const failed = build();
    expect(failed.status).not.toBe(0);
    expect(failed.stdout + failed.stderr).toContain('no web bundle matches');
    expect(read('dist/public/assets/index-current.js')).toBe(client);
  }, 20_000);

  it('rebuilds a damaged cache during overlapping builds', async () => {
    successfulBuild();
    write('.cache/server-tsc.bin', 'interrupted cache write');
    const [first, second] = await Promise.all([
      exec(process.execPath, [script], { cwd: root }),
      exec(process.execPath, [script], { cwd: root }),
    ]);
    expect(`${first.stdout}${second.stdout}`).toMatch(/TSFILE: .*\/bin\/handmux-main\.js/);
    expect(read('dist/src/value.js')).toContain('value = 1');
    expect(read('dist/bin/handmux.js')).toContain('../src/value.js');
    expect(successfulBuild()).not.toMatch(/TSFILE: .*\.js/);
  }, 20_000);
});
