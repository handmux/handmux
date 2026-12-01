#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileServer } from './compile-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.resolve(here, '..');
const root = path.resolve(server, '..');
const out = path.join(server, 'dist');

function containsClientBuild(publicDir, expectedVersion) {
  try {
    const html = readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    for (const [script] of html.matchAll(/<script\b[^>]*>/gi)) {
      if (!/\stype\s*=\s*(["'])module\1/i.test(script)) continue;
      const src = /\ssrc\s*=\s*(["'])([^"']+)\1/i.exec(script)?.[2];
      if (!src) continue;
      const { pathname } = new URL(src, 'https://handmux.invalid/');
      // Vite's base can prefix the URL, while the packaged files stay under public/assets.
      const assets = pathname.lastIndexOf('/assets/');
      if (assets === -1 || !pathname.endsWith('.js')) continue;
      const entry = path.join(publicDir, pathname.slice(assets + 1));
      if (readFileSync(entry, 'utf8').includes(expectedVersion)) return true;
    }
  } catch { /* a missing index or entry cannot match */ }
  return false;
}

function publishDist(staged, previous) {
  try {
    renameSync(out, previous);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    renameSync(staged, out);
  } catch (error) {
    // Another successful build can publish in the small gap between the two renames.
    if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') {
      if (existsSync(previous)) renameSync(previous, out);
      throw error;
    }
  }
  rmSync(previous, { recursive: true, force: true });
}

execFileSync(process.execPath, [path.join(server, 'scripts', 'write-build-meta.mjs')], {
  cwd: root,
  stdio: 'inherit',
});

let buildMeta = JSON.parse(readFileSync(path.join(server, 'build-meta.json'), 'utf8'));
const packageInfo = JSON.parse(readFileSync(path.join(server, 'package.json'), 'utf8'));
let expectedClientBuild = `${packageInfo.version}+${buildMeta.buildId}`;
const publicCandidates = [path.join(server, 'public'), path.join(root, 'web', 'dist')];
if (!publicCandidates.some((candidate) => containsClientBuild(candidate, expectedClientBuild))) {
  // A server-only build after source changes would otherwise generate a new build ID while
  // copying the previous web bundle. Rebuild the web bundle once so both halves consume the
  // same deployment identity. A normal bundle -> build:server flow takes this fast path. A
  // server-only build context (such as the workspace Docker image) may intentionally omit the
  // web sources and bundle script; it can still compile the server without shipping public assets.
  console.log(`[build-server] web bundle does not contain ${expectedClientBuild}; rebuilding it`);
  const bundleScript = path.join(server, 'scripts', 'bundle-web.mjs');
  if (existsSync(bundleScript)) {
    execFileSync(process.execPath, [bundleScript], { cwd: root, stdio: 'inherit' });
    buildMeta = JSON.parse(readFileSync(path.join(server, 'build-meta.json'), 'utf8'));
    expectedClientBuild = `${packageInfo.version}+${buildMeta.buildId}`;
  } else if (existsSync(path.join(root, 'web')) || existsSync(path.join(server, 'public'))) {
    throw new Error(`[build-server] no web bundle matches ${expectedClientBuild}`);
  }
}

const cacheDir = path.join(server, '.cache');
mkdirSync(cacheDir, { recursive: true });
const staging = mkdtempSync(path.join(cacheDir, 'server-build-'));
const previous = path.join(staging, 'previous-dist');
try {
  const staged = compileServer(server, staging);
  // Keep the public launcher path stable. The snapshot retains tsc's original filename.
  renameSync(path.join(staged, 'bin', 'handmux-main.js'), path.join(staged, 'bin', 'handmux.js'));

  cpSync(path.join(server, 'hooks'), path.join(staged, 'hooks'), { recursive: true });

  const publicSource = publicCandidates.find((candidate) => containsClientBuild(candidate, expectedClientBuild));
  const stagedPublic = path.join(staged, 'public');
  if (publicSource) cpSync(publicSource, stagedPublic, { recursive: true });
  if ((publicSource || existsSync(path.join(root, 'web')) || existsSync(path.join(server, 'public'))) &&
      !containsClientBuild(stagedPublic, expectedClientBuild)) {
    throw new Error(`[build-server] no web bundle matches ${expectedClientBuild}`);
  }

  // Keep package metadata adjacent to the CLI for --version and update checks.
  writeFileSync(path.join(staged, 'package.json'), `${JSON.stringify(packageInfo, null, 2)}\n`);
  writeFileSync(path.join(staged, 'build-meta.json'), `${JSON.stringify(buildMeta, null, 2)}\n`);
  publishDist(staged, previous);
} finally {
  // If publishing and restoring both fail, leave the previous dist available for recovery.
  if (!existsSync(previous)) rmSync(staging, { recursive: true, force: true });
}
