import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { defaultRun, isSessionUuid } from './scanUtils.js';
import { rolloutSessionId } from './codex.js';
import type { RunCommand } from './scanUtils.js';

interface JsonRecord { [key: string]: unknown }

export interface CodexOpenSession {
  sessionId: string;
  file: string;
  cwd: string;
  fd: string;
  device: string;
  inode: string;
  ownership?: { file: string; fd: string; device: string; inode: string };
}

interface OpenFile {
  fd: string;
  file: string;
  device?: string;
  inode?: string;
}

export interface CodexOpenSessionOptions {
  platform?: NodeJS.Platform;
  run?: RunCommand;
  fs?: Pick<typeof fsp, 'readdir' | 'readlink' | 'realpath' | 'stat' | 'open'>;
}

const MAX_SESSION_META_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lsofOpenFiles(value: unknown): OpenFile[] {
  const files: OpenFile[] = [];
  let fd = '';
  let device: string | undefined;
  let inode: string | undefined;
  for (const line of String(value || '').split('\n')) {
    if (line[0] === 'f') {
      fd = line.slice(1).trim();
      device = undefined;
      inode = undefined;
      continue;
    }
    if (line[0] === 'D') {
      try { device = BigInt(line.slice(1)).toString(); } catch { device = undefined; }
    }
    if (line[0] === 'i') inode = line.slice(1);
    if (line[0] === 'n' && fd) files.push({ fd, file: line.slice(1),
      ...(device ? { device } : {}), ...(inode ? { inode } : {}) });
  }
  return files;
}

async function procOpenFiles(
  pid: number,
  fs: Pick<typeof fsp, 'readdir' | 'readlink'>,
): Promise<OpenFile[]> {
  const directory = `/proc/${pid}/fd`;
  let names: string[];
  try { names = await fs.readdir(directory); } catch { return []; }
  const files: OpenFile[] = [];
  for (const fd of names) {
    if (!/^\d+$/.test(fd)) continue;
    try {
      const file = await fs.readlink(path.join(directory, fd));
      // Retain deleted evidence: alongside another root it makes current ownership ambiguous.
      if (file) files.push({ fd, file });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return [];
    }
  }
  return files;
}

async function readFirstLine(
  file: string,
  fs: Pick<typeof fsp, 'open'>,
): Promise<string | null> {
  let handle;
  try { handle = await fs.open(file, 'r'); } catch { return null; }
  try {
    const buffer = Buffer.alloc(MAX_SESSION_META_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return null;
    const newline = buffer.subarray(0, bytesRead).indexOf(0x0a);
    if (newline < 0 && bytesRead > MAX_SESSION_META_BYTES) return null;
    return buffer.subarray(0, newline < 0 ? bytesRead : newline).toString('utf8').replace(/\r$/, '');
  } finally {
    await handle.close();
  }
}

export function rootSessionMeta(line: string | null, sessionId: string): { cwd: string } | 'non-root' | null {
  if (!line) return null;
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (!isRecord(value) || value.type !== 'session_meta' || !isRecord(value.payload)) return null;
  const meta = value.payload;
  if (meta.id === sessionId && meta.thread_source === 'subagent'
    && isSessionUuid(meta.parent_thread_id)) return 'non-root';
  if (meta.id !== sessionId || meta.session_id !== sessionId
    || (meta.parent_thread_id !== undefined && meta.parent_thread_id !== null)
    || meta.thread_source !== 'user'
    || typeof meta.cwd !== 'string' || !meta.cwd) return null;
  return { cwd: meta.cwd };
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

// Resolve the exact root conversation owned by one already-verified foreground Codex process. The process
// may also hold many subagent rollouts; metadata, not cwd or mtime, distinguishes the single TUI root.
// Every uncertainty fails closed before activation can interrupt the process.
export async function inspectCodexOpenRootSession(
  pid: number, sessionsRoot: string, options: CodexOpenSessionOptions = {},
): Promise<CodexOpenSession | null> {
  const root = await inspectCodexRootEvidence(pid, sessionsRoot, options);
  return root === 'unassociated' ? null : root;
}

export async function inspectCodexRootEvidence(
  pid: number,
  sessionsRoot: string,
  {
    platform = process.platform,
    run = defaultRun,
    fs = fsp,
  }: CodexOpenSessionOptions = {},
): Promise<CodexOpenSession | 'unassociated' | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !path.isAbsolute(sessionsRoot)) return null;
  let canonicalRoot: string;
  try { canonicalRoot = await fs.realpath(sessionsRoot); } catch { return null; }

  let openFiles: OpenFile[];
  if (platform === 'linux') {
    openFiles = await procOpenFiles(pid, fs);
  } else {
    let output = '';
    try { output = await run('lsof', ['-a', '-p', String(pid), '-FfinD']); } catch { return null; }
    openFiles = lsofOpenFiles(output);
  }
  if (!openFiles.length) return null;

  const candidates = new Map<string, CodexOpenSession>();
  const locksRoot = path.join(path.dirname(canonicalRoot), 'thread-writer-locks');
  const matchesDescriptor = async (open: OpenFile, file: string): Promise<boolean> => {
    try {
      const stat = await fs.stat(file);
      const descriptor = platform === 'linux' ? await fs.stat(`/proc/${pid}/fd/${open.fd}`) : null;
      return stat.isFile() && (descriptor ? String(descriptor.dev) : open.device) === String(stat.dev)
        && (descriptor ? String(descriptor.ino) : open.inode) === String(stat.ino);
    } catch { return false; }
  };
  const readCandidate = async (file: string, fd: string): Promise<CodexOpenSession | 'non-root' | null> => {
    let canonicalFile: string;
    try { canonicalFile = await fs.realpath(file); } catch { return null; }
    if (!inside(canonicalRoot, canonicalFile)) return null;
    const sessionId = rolloutSessionId(path.basename(canonicalFile));
    if (!sessionId || !isSessionUuid(sessionId)) return null;
    let stat;
    try { stat = await fs.stat(canonicalFile); } catch { return null; }
    if (!stat.isFile()) return null;
    const meta = rootSessionMeta(await readFirstLine(canonicalFile, fs), sessionId);
    if (meta === 'non-root') return meta;
    return meta ? { sessionId: sessionId.toLowerCase(), file: canonicalFile, cwd: meta.cwd,
      fd, device: String(stat.dev), inode: String(stat.ino) } : null;
  };
  for (const open of openFiles) {
    const observedFile = open.file.replace(/ \(deleted\)$/, '');
    const observedName = path.basename(observedFile);
    // Another CODEX_HOME is positive evidence too. Never downgrade its writer to an unassociated TUI.
    const expectedRollout = (observedName.startsWith('rollout-') || inside(canonicalRoot, observedFile)
      || inside(sessionsRoot, observedFile)) && isSessionUuid(rolloutSessionId(observedName));
    const expectedLock = path.basename(path.dirname(observedFile)) === 'thread-writer-locks'
      && observedName.endsWith('.lock') && isSessionUuid(observedName.slice(0, -5));
    if (observedFile !== open.file) {
      if (expectedRollout || expectedLock) return null;
      continue;
    }
    let canonicalFile: string;
    try { canonicalFile = await fs.realpath(open.file); } catch {
      if (expectedRollout || expectedLock) return null;
      continue;
    }
    if ((expectedRollout && !inside(canonicalRoot, canonicalFile))
      || (expectedLock && path.dirname(canonicalFile) !== locksRoot)) return null;
    const canonicalName = path.basename(canonicalFile);
    const lockId = canonicalName.endsWith('.lock') ? canonicalName.slice(0, -5) : '';
    if (path.basename(path.dirname(canonicalFile)) === 'thread-writer-locks' && isSessionUuid(lockId)) {
      if (path.dirname(canonicalFile) !== locksRoot) return null;
      // Codex's WriterLockGuard owns the exact thread UUID until its recorder has finished all work.
      // Ownership alone is not durable history: require one matching root rollout independently.
      let lockStat;
      try { lockStat = await fs.stat(canonicalFile); } catch { return null; }
      if (!lockStat.isFile()) return null;
      if (!await matchesDescriptor(open, canonicalFile)) return null;
      let names: string[];
      try { names = await fs.readdir(canonicalRoot, { recursive: true }); } catch { return null; }
      const matches = names.filter((name) => rolloutSessionId(path.basename(name))?.toLowerCase() === lockId.toLowerCase());
      if (matches.length !== 1) return null;
      const candidate = await readCandidate(path.join(canonicalRoot, matches[0]!), open.fd);
      if (candidate === 'non-root') continue;
      if (!candidate || candidate.sessionId !== lockId.toLowerCase()) return null;
      candidate.ownership = { file: canonicalFile, fd: open.fd, device: String(lockStat.dev), inode: String(lockStat.ino) };
      const previous = candidates.get(candidate.sessionId);
      if (previous && (previous.file !== candidate.file || previous.inode !== candidate.inode)) return null;
      candidates.set(candidate.sessionId, candidate);
    } else {
      // Unrelated descriptors are harmless; an unreadable or replaced rollout cannot prove a unique root.
      if (!isSessionUuid(rolloutSessionId(canonicalName))) continue;
      if (!inside(canonicalRoot, canonicalFile)) {
        if (canonicalName.startsWith('rollout-')) return null;
        continue;
      }
      if (!await matchesDescriptor(open, canonicalFile)) return null;
      const candidate = await readCandidate(canonicalFile, open.fd);
      if (candidate === 'non-root') continue;
      if (!candidate) return null;
      const previous = candidates.get(candidate.sessionId);
      if (previous && (previous.file !== candidate.file || previous.inode !== candidate.inode)) return null;
      if (!previous?.ownership) candidates.set(candidate.sessionId, candidate);
    }
  }
  // A missing association is distinct from unreadable descriptors or conflicting roots.
  if (!candidates.size) return 'unassociated';
  return candidates.size === 1 ? [...candidates.values()][0] ?? null : null;
}

export function sameCodexOpenSession(
  first: CodexOpenSession,
  second: CodexOpenSession,
): boolean {
  return first.sessionId === second.sessionId && first.file === second.file
    && first.fd === second.fd && first.device === second.device && first.inode === second.inode
    && first.ownership?.file === second.ownership?.file
    && first.ownership?.fd === second.ownership?.fd
    && first.ownership?.device === second.ownership?.device
    && first.ownership?.inode === second.ownership?.inode;
}
