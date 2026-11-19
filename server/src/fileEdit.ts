import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify, TextDecoder } from 'node:util';
import { PublicApiError } from './apiErrors.js';
import { docTypeFor, hasHiddenSegment, isUnder } from './docPath.js';
import { assertRequestAuthority } from './requestAuthority.js';
import type { BigIntStats } from 'node:fs';
import type { DocRead } from './docs.js';

export const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const saveQueues = new Map<string, Promise<void>>();
const run = promisify(execFile);

interface EditPath {
  root: string;
  segments: string[];
  path: string;
  type: 'markdown' | 'html';
}

const identity = (stat: BigIntStats) => `${stat.dev}:${stat.ino}`;
const version = (stat: BigIntStats) => `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const millis = (nanos: bigint) => Number(nanos / 1_000_000_000n) * 1000 + Number(nanos % 1_000_000_000n) / 1_000_000;
const conflict = () => new PublicApiError(409, 'file_changed', 'file changed; reload before saving');
const tooLarge = () => new PublicApiError(413, 'file_too_large', 'file exceeds the 2 MiB edit limit');
const notEditable = () => new PublicApiError(403, 'file_not_editable', 'file is outside the writable editing scope');
const notText = () => new PublicApiError(415, 'file_not_editable', 'editing requires UTF-8 text with uniform line endings');

function checkWriteAuthority() {
  try { assertRequestAuthority(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'auth_required') {
      throw new PublicApiError(401, 'auth_required', 'device authorization is no longer active');
    }
    throw error;
  }
}

async function mapFileErrors<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      switch (error.code) {
        case 'ENOENT': case 'ENOTDIR': throw new PublicApiError(404, 'not_found', 'file not found');
        case 'EACCES': case 'EPERM': case 'EROFS': case 'ELOOP': throw notEditable();
        case 'ENAMETOOLONG': throw new PublicApiError(400, 'invalid_path', 'invalid file path');
      }
    }
    throw error;
  }
}

async function inspect(edit: EditPath) {
  const directories: string[] = [];
  let current = edit.root;
  for (const segment of edit.segments) {
    const directory = await fs.lstat(current, { bigint: true });
    if (!directory.isDirectory()) throw notEditable();
    directories.push(identity(directory));
    current = join(current, segment);
  }
  const stat = await fs.lstat(edit.path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !(stat.mode & 0o222n)) throw notEditable();
  if (stat.size > MAX_EDIT_BYTES) throw tooLarge();
  const real = await fs.realpath(edit.path);
  if (!isUnder(real, edit.root) || hasHiddenSegment(real, edit.root)) throw notEditable();
  await fs.access(edit.path, constants.R_OK | constants.W_OK);
  await fs.access(dirname(edit.path), constants.W_OK | constants.X_OK);
  return { stat, directories: directories.join('/'), parent: directories.at(-1)!, name: basename(real) };
}

async function checkPlainMetadata(path: string) {
  const options = { env: { LC_ALL: 'C' }, timeout: 2_000, maxBuffer: 64 * 1024 };
  try {
    if (process.platform === 'linux') {
      await run('/usr/bin/python3', ['-I', '-S', '-c',
        'import os,sys; sys.exit(bool(os.listxattr(sys.argv[1], follow_symlinks=False)))', path], options);
      return;
    }
    if (process.platform === 'darwin') {
      const { stdout } = await run('/bin/ls', ['-dlnO@', path], options);
      const firstLine = stdout.split('\n', 1)[0] ?? '';
      if (/^-\S{9}\s/.test(firstLine) && firstLine.trim().split(/\s+/, 5)[4] === '-') return;
    }
  } catch { throw notEditable(); }
  throw notEditable();
}

function document(type: EditPath['type'], name: string, content: string, bytes: Buffer, stat: BigIntStats): DocRead & { revision: string } {
  return {
    type, name, content, size: bytes.length,
    mtimeMs: millis(stat.mtimeNs),
    birthtimeMs: stat.birthtimeNs > 0n ? millis(stat.birthtimeNs) : null,
    revision: createHash('sha256').update(version(stat)).update(':').update(bytes).digest('base64url'),
  };
}

async function snapshot(edit: EditPath) {
  const target = await inspect(edit);
  await checkPlainMetadata(edit.path);
  const handle = await fs.open(edit.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const before = await handle.stat({ bigint: true });
    if (version(before) !== version(target.stat)) throw conflict();
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (offset !== Number(before.size) || version(before) !== version(after)) throw conflict();
    bytes = buffer.subarray(0, offset);
  } finally { await handle.close(); }
  const checked = await inspect(edit);
  if (checked.directories !== target.directories || version(checked.stat) !== version(target.stat)) throw conflict();
  const bom = bytes.subarray(0, BOM.length).equals(BOM);
  if (bytes.includes(0)) throw notText();
  let content: string;
  try { content = decoder.decode(bom ? bytes.subarray(BOM.length) : bytes); }
  catch { throw notText(); }
  let ending: string | undefined;
  for (const match of content.matchAll(/\r\n|\r|\n/g)) {
    if (ending !== undefined && ending !== match[0]) throw notText();
    ending = match[0];
  }
  return {
    ...target, bom, ending: ending ?? '\n',
    doc: document(edit.type, target.name, content.replace(/\r\n?/g, '\n'), bytes, target.stat),
  };
}

async function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = saveQueues.get(key);
  let release!: () => void;
  const turn = new Promise<void>((done) => { release = done; });
  saveQueues.set(key, turn);
  try {
    await previous;
    return await operation();
  } finally {
    release();
    if (saveQueues.get(key) === turn) saveQueues.delete(key);
  }
}

export function createFileEditor(home: string, realHome: Promise<string>) {
  const configuredHome = resolve(home);

  async function editPath(raw: string): Promise<EditPath> {
    const root = await realHome;
    const base = [configuredHome, root].find((candidate) => raw !== candidate && isUnder(raw, candidate));
    const relative = raw.startsWith('~/') ? raw.slice(2) : base && raw.slice(base.length).replace(/^\//, '');
    const segments = relative ? relative.split('/') : [];
    if (!segments.length || segments.some((segment) => !segment || segment.startsWith('.') || segment.includes('\0'))) {
      throw notEditable();
    }
    const path = join(root, ...segments);
    const type = docTypeFor(path);
    if (type !== 'markdown' && type !== 'html') throw notEditable();
    return { root, segments, path, type };
  }

  return {
    readEditableDoc: (path: string) => mapFileErrors(async () => (await snapshot(await editPath(path))).doc),
    saveEditableDoc: (path: string, revision: string, content: string) => mapFileErrors(async () => {
      if (/[\r\0\uD800-\uDFFF]/u.test(content)) {
        throw new PublicApiError(400, 'invalid_content', 'content must be valid UTF-8 text with LF line endings');
      }
      if (Buffer.byteLength(content) > MAX_EDIT_BYTES) throw tooLarge();
      const edit = await editPath(path);
      const initial = await inspect(edit);
      return serialize(initial.parent, async () => {
        const current = await snapshot(edit);
        if (current.doc.revision !== revision || current.directories !== initial.directories) throw conflict();
        if (!current.bom && content.startsWith('\uFEFF')) {
          throw new PublicApiError(400, 'invalid_content', 'content must not add a UTF-8 BOM');
        }
        const bytes = Buffer.from((current.bom ? '\uFEFF' : '') + content.replaceAll('\n', current.ending));
        if (bytes.length > MAX_EDIT_BYTES) throw tooLarge();

        const parent = dirname(edit.path);
        const temp = join(parent, `.handmux-edit-${randomUUID()}`);
        checkWriteAuthority();
        const handle = await fs.open(temp, 'wx', 0o600);
        let replaced = false;
        try {
          await handle.writeFile(bytes);
          const mode = Number(current.stat.mode & 0o7777n);
          const owner = await handle.stat({ bigint: true });
          if (owner.uid !== current.stat.uid || owner.gid !== current.stat.gid) {
            await handle.chown(Number(current.stat.uid), Number(current.stat.gid));
          }
          await handle.chmod(mode);
          await handle.sync();
          const prepared = await handle.stat({ bigint: true });
          if (prepared.uid !== current.stat.uid || prepared.gid !== current.stat.gid || Number(prepared.mode & 0o7777n) !== mode) {
            throw notEditable();
          }
          await checkPlainMetadata(temp);
          const latest = await snapshot(edit);
          if (latest.doc.revision !== revision || latest.directories !== current.directories) throw conflict();
          if (version(await fs.lstat(temp, { bigint: true })) !== version(prepared)) throw conflict();
          checkWriteAuthority();
          await fs.rename(temp, edit.path);
          replaced = true;
          return document(edit.type, latest.name, content, bytes, await handle.stat({ bigint: true }));
        } finally {
          try {
            if (!replaced && identity(await fs.lstat(temp, { bigint: true })) === identity(await handle.stat({ bigint: true }))) {
              await fs.unlink(temp);
            }
          } catch (error) {
            if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
          } finally { await handle.close(); }
        }
      });
    }),
  };
}
