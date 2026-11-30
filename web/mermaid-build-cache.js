import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { build, normalizePath } from 'vite';

async function readIfPresent(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function installedInputFiles(root, watchedFiles) {
  const inputs = new Set();
  for (const file of watchedFiles) {
    if (!path.isAbsolute(file)) continue;
    inputs.add(path.relative(root, file));
    // Package exports and browser mappings participate in resolution but aren't Rollup modules.
    const packageDir = normalizePath(file).match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if (packageDir) inputs.add(path.relative(root, path.join(packageDir, 'package.json')));
  }
  return [...inputs].sort();
}

async function hashInstalledInputs(root, inputs) {
  const hash = createHash('sha256');
  // Limit simultaneous reads when the installed dependency graph contains thousands of modules.
  for (let start = 0; start < inputs.length; start += 32) {
    const batch = inputs.slice(start, start + 32);
    const contents = await Promise.all(batch.map((file) => readIfPresent(path.resolve(root, file))));
    if (contents.includes(null)) return null;
    contents.forEach((bytes, index) => hash.update(`${batch[index]}\0${bytes.length}\0`).update(bytes));
  }
  return hash.digest('hex');
}

async function loadMermaid(config, cacheDir, watchFile) {
  const { root, mode, logger } = config;
  const { target, minify, sourcemap, terserOptions } = config.build;
  const options = {
    assetsDir: path.posix.join(config.build.assetsDir, 'mermaid'),
    target,
    minify,
    sourcemap,
    ...(minify === 'terser' ? { terserOptions } : {}),
    modulePreload: { polyfill: false },
    rollupOptions: { input: { mermaid: 'mermaid' }, preserveEntrySignatures: 'strict' },
    write: false,
    reportCompressedSize: false,
  };
  const installation = await realpath(path.join(root, 'node_modules')).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const fingerprint = createHash('sha256').update(JSON.stringify([
    options, mode, installation, process.env.NODE_ENV, process.env.ESBUILD_BINARY_PATH,
    process.version, process.platform, process.arch,
  ]));
  // npm's installed lock also catches a changed installed graph with the same checked-in lock.
  for (const file of [
    fileURLToPath(import.meta.url),
    config.configFile,
    ...['package.json', 'package-lock.json', 'node_modules/.package-lock.json', 'tsconfig.json']
      .map((name) => path.join(root, name)),
  ].filter(Boolean)) {
    const contents = await readIfPresent(file);
    if (!contents) continue;
    watchFile(file);
    fingerprint.update(`\0${path.relative(root, file)}\0`).update(contents);
  }
  const cachePath = path.join(cacheDir, `${fingerprint.digest('hex')}.bin`);
  const cached = await readIfPresent(cachePath);
  if (cached) {
    let bundle;
    try {
      bundle = deserialize(cached);
    } catch { /* Rebuild a cache that cannot be read. */ }
    if (Array.isArray(bundle?.inputs) && await hashInstalledInputs(root, bundle.inputs) === bundle.inputHash) {
      logger.info('[mermaid] reusing cached bundle');
      return bundle;
    }
  }

  logger.info('[mermaid] building vendor bundle');
  let inputs;
  const { output } = await build({
    root,
    mode,
    base: './',
    configFile: false,
    publicDir: false,
    envFile: false,
    logLevel: config.logLevel === 'silent' ? 'silent' : 'warn',
    plugins: [{
      name: 'mermaid-build-inputs',
      generateBundle() {
        inputs = installedInputFiles(root, this.getWatchFiles());
      },
    }],
    build: options,
  });
  const entry = output.find((file) => file.type === 'chunk' && file.isEntry);
  if (!entry?.exports.includes('default')) throw new Error('Mermaid bundle has no default export');
  const bundle = {
    entry: entry.fileName,
    inputs,
    inputHash: await hashInstalledInputs(root, inputs),
    files: output.map((file) => ({
      fileName: file.fileName,
      source: file.type === 'chunk' ? file.code : file.source,
    })),
  };
  if (!bundle.inputHash) throw new Error('Mermaid build inputs disappeared during compilation');

  // A single atomic rename publishes all chunks together, including when another build races us.
  await mkdir(cacheDir, { recursive: true });
  const staging = await mkdtemp(path.join(cacheDir, '.staging-'));
  try {
    const temp = path.join(staging, 'bundle');
    await writeFile(temp, serialize(bundle));
    await rename(temp, cachePath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return bundle;
}

export function mermaidBuildCache() {
  let config;
  let cacheDir;
  let mermaidId;
  let bundle;
  return {
    name: 'mermaid-build-cache',
    apply(userConfig, { command }) {
      return command === 'build' && !userConfig.build?.ssr && !userConfig.build?.lib;
    },
    enforce: 'pre',
    configResolved(resolved) {
      config = resolved;
      cacheDir = path.join(config.root, '.cache', 'mermaid');
      mermaidId = path.join(cacheDir, 'entry.js');
    },
    async buildStart() {
      bundle = await loadMermaid(config, cacheDir, (file) => this.addWatchFile(file));
      if (config.build.watch) {
        for (const file of bundle.inputs) this.addWatchFile(path.resolve(config.root, file));
      }
    },
    resolveDynamicImport(source) {
      if (source === 'mermaid') return { id: mermaidId, external: 'relative' };
    },
    outputOptions(options) {
      const { paths } = options;
      // Rollup computes the relative import from the final application chunk to this asset.
      return {
        ...options,
        paths(id) {
          if (id === mermaidId) return bundle.entry;
          return typeof paths === 'function' ? paths(id) : paths?.[id];
        },
      };
    },
    generateBundle() {
      for (const file of bundle.files) this.emitFile({ type: 'asset', ...file });
    },
  };
}
