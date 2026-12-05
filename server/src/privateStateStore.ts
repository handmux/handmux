import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const WINDOWS_DIRECTORY_FSYNC_UNSUPPORTED = new Set(['EBADF', 'EISDIR', 'EINVAL', 'ENOTSUP', 'EPERM']);

function errorCode(error: unknown): string | null {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

export function fsyncDirectorySync(
  directory: string,
  platform: NodeJS.Platform = process.platform,
): void {
  let descriptor: number | null = null;
  try {
    descriptor = fs.openSync(directory, 'r');
    fs.fsyncSync(descriptor);
  } catch (error) {
    // Windows does not provide a portable directory-fsync primitive through Node. Only its known
    // unsupported-operation errors are tolerated; POSIX and every other error remain strict.
    if (platform !== 'win32' || !WINDOWS_DIRECTORY_FSYNC_UNSUPPORTED.has(errorCode(error) ?? '')) throw error;
  } finally {
    if (descriptor !== null) fs.closeSync(descriptor);
  }
}

function privateDirectoryChain(directory: string): string[] {
  const resolved = path.resolve(directory);
  const { root } = path.parse(resolved);
  const parts = resolved.slice(root.length).split(path.sep).filter(Boolean);
  const privateRoot = parts.indexOf('.handmux');
  if (privateRoot === -1) return [];
  const first = privateRoot;
  return parts.slice(first).map((_part, offset) => (
    path.join(root, ...parts.slice(0, first + offset + 1))
  ));
}

export function ensurePrivateDirectorySync(directory: string): void {
  const privateDirectories = privateDirectoryChain(directory);
  if (privateDirectories.length === 0) {
    // Explicit custom paths (for example `--config /srv/handmux.json`) may live in a shared parent that
    // Handmux does not own. Create a missing leaf privately, but never chmod an existing /tmp, HOME, or
    // administrator-managed directory. The JSON file itself is still always repaired to 0600.
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return;
  }
  for (const current of privateDirectories) {
    fs.mkdirSync(current, { recursive: true, mode: 0o700 });
    fs.chmodSync(current, 0o700);
  }
}

// A killed process leaves its half-written sibling behind: write() cleans up on every ERROR path, but a
// SIGKILL between openSync and rename has nobody to run that cleanup. They are harmless (unique names, never
// read back) yet they accumulate — one store here had 154 of them over a few months. Sweep once per store
// instance, and only files old enough that no live writer can still own them.
const STALE_TEMPORARY_MS = 60 * 60 * 1000;

export function sweepStaleTemporaries(file: string, now = Date.now()): number {
  const directory = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let removed = 0;
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
    const candidate = path.join(directory, name);
    try {
      if (now - fs.statSync(candidate).mtimeMs < STALE_TEMPORARY_MS) continue;
      fs.unlinkSync(candidate);
      removed += 1;
    } catch { /* a concurrent writer took it, or it is not ours to remove */ }
  }
  return removed;
}

export class PrivateStateStore<T> {
  readonly file: string;
  #swept = false;

  constructor(file: string) {
    this.file = path.resolve(file);
  }

  readStrict(): T | null {
    const directory = path.dirname(this.file);
    if (!fs.existsSync(this.file)) {
      if (fs.existsSync(directory)) ensurePrivateDirectorySync(directory);
      return null;
    }
    ensurePrivateDirectorySync(directory);
    fs.chmodSync(this.file, 0o600);
    return JSON.parse(fs.readFileSync(this.file, 'utf8')) as T;
  }

  read(): T | null {
    try {
      return this.readStrict();
    } catch {
      return null;
    }
  }

  write(value: T): void {
    const directory = path.dirname(this.file);
    ensurePrivateDirectorySync(directory);
    if (!this.#swept) {
      this.#swept = true;
      sweepStaleTemporaries(this.file);
    }
    const temporary = `${this.file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = null;
      fs.renameSync(temporary, this.file);
      fs.chmodSync(this.file, 0o600);
    } catch (error) {
      if (descriptor != null) {
        try { fs.closeSync(descriptor); } catch { /* already closed */ }
      }
      try { fs.unlinkSync(temporary); } catch { /* never created or already removed */ }
      throw error;
    }
  }

  quarantine(): string | null {
    const directory = path.dirname(this.file);
    if (!fs.existsSync(this.file)) {
      if (fs.existsSync(directory)) ensurePrivateDirectorySync(directory);
      return null;
    }
    ensurePrivateDirectorySync(directory);
    fs.chmodSync(this.file, 0o600);
    const quarantined = `${this.file}.corrupt.${Date.now()}.${crypto.randomUUID()}`;
    fs.renameSync(this.file, quarantined);
    fs.chmodSync(quarantined, 0o600);
    return quarantined;
  }

  remove(): void {
    try { fs.unlinkSync(this.file); } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
  }
}
