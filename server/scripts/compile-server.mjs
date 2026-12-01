import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deserialize, serialize } from 'node:v8';

function digest(bytes) {
  return createHash('sha256').update(bytes).digest();
}

function cacheKey(server) {
  const hash = createHash('sha256').update(`${server}\0${process.version}\0${process.platform}\0${process.arch}`);
  for (const file of [
    'scripts/compile-server.mjs', 'tsconfig.json', 'tsconfig.build.json', 'package.json', 'package-lock.json',
    'node_modules/.package-lock.json', 'node_modules/typescript/package.json',
  ]) {
    try {
      const contents = readFileSync(path.join(server, file));
      hash.update(`\0${file}\0${contents.length}\0`).update(contents);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return hash.digest('hex');
}

function readSnapshot(file, key) {
  try {
    const data = readFileSync(file);
    const payload = data.subarray(32);
    if (!data.subarray(0, 32).equals(digest(payload))) return null;
    const snapshot = deserialize(payload);
    return snapshot.key === key ? snapshot : null;
  } catch {
    return null;
  }
}

function sourceNames(buildInfo) {
  // tsc stores paths relative to the build info. Every staging directory has the same depth.
  const { fileNames } = JSON.parse(buildInfo);
  if (Array.isArray(fileNames)) return new Set(fileNames);
  return null;
}

export function compileServer(server, staging) {
  const output = path.join(staging, 'emit');
  const info = path.join(staging, 'server.tsbuildinfo');
  const cache = path.join(path.dirname(staging), 'server-tsc.bin');
  const key = cacheKey(server);
  const snapshot = readSnapshot(cache, key);
  if (snapshot) {
    for (const [name, bytes] of snapshot.files) {
      const file = path.join(output, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    writeFileSync(info, snapshot.buildInfo);
  }

  const compile = () => {
    execFileSync(process.execPath, [
      path.join(server, 'node_modules', 'typescript', 'bin', 'tsc'),
      '--project', path.join(server, 'tsconfig.build.json'),
      '--incremental',
      '--outDir', output,
      '--tsBuildInfoFile', info,
    ], { cwd: server, stdio: 'inherit' });
    return readFileSync(info);
  };

  let buildInfo = compile();
  if (snapshot && buildInfo.equals(snapshot.buildInfo)) return output;

  if (snapshot) {
    const currentSources = sourceNames(buildInfo);
    const previousSources = sourceNames(snapshot.buildInfo);
    // tsc doesn't delete old emits. Dropping even a transitive input requires a fresh emit tree.
    if (!currentSources || !previousSources || [...previousSources].some((file) => !currentSources.has(file))) {
      rmSync(output, { recursive: true, force: true });
      rmSync(info);
      buildInfo = compile();
    }
  }

  if (sourceNames(buildInfo)) {
    const files = readdirSync(output, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(output, file), readFileSync(file)];
      });
    // One atomic write publishes both the original emit tree and its matching build info.
    const payload = serialize({ key, buildInfo, files });
    const temporary = path.join(staging, 'snapshot');
    writeFileSync(temporary, Buffer.concat([digest(payload), payload]));
    renameSync(temporary, cache);
  }
  return output;
}
