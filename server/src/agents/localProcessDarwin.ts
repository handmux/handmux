import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { basename } from 'node:path';
import type { ProcessTable, ProcessRow } from './localProcess.js';

// Darwin's public sys/sysctl.h and sys/proc_info.h layout is identical on x86_64 and arm64.
// Reject short reads instead of attributing a partial record to the requested pid.
const PROC_PIDVNODEPATHINFO = 9;
const PROC_ALL_PIDS = 1, PROC_TTY_ONLY = 3;
const CTL_KERN = 1, KERN_PROCARGS2 = 49, KERN_PROC = 14, KERN_PROC_PID = 1;
const S_IFCHR = 0o020000;

export function darwinProcessTable(): ProcessTable {
  const koffi = createRequire(import.meta.url)('koffi') as {
    errno(): number;
    load(path: string): { func<T = number>(signature: string): (...args: (number | ArrayBufferView | null)[]) => T };
  };
  const lib = koffi.load('/usr/lib/libSystem.B.dylib');
  const read = lib.func('int proc_pidinfo(int, int, uint64_t, void *, int)');
  const path = lib.func('int proc_pidpath(int, void *, uint32_t)');
  const name = lib.func('int proc_name(int, void *, uint32_t)');
  const list = lib.func('int proc_listpids(uint32_t, uint32_t, void *, int)');
  const devname = lib.func<string | null>('const char *devname(int, uint16_t)');
  const sysctl = lib.func('int sysctl(const int *, uint32_t, void *, size_t *, void *, size_t)');
  const args = Buffer.alloc(1024 * 1024);
  const size = new BigUint64Array(1);
  const bsd = Buffer.alloc(648);
  const file = Buffer.alloc(4096);
  function processArgs(pid: number, field: 'argv' | 'executable'): string {
    // KERN_PROCARGS2 contains argc, executable name, padding, argv, then environment.
    // Decode exactly argc elements, never serialize the tail or keep it between probes.
    size[0] = BigInt(args.length);
    try {
      if (sysctl(new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]), 3, args, size, null, 0)) return '';
      const data = args.subarray(0, Number(size[0]));
      if (data.length < 5) return '';
      const count = data.readInt32LE(0);
      const pathEnd = data.indexOf(0, 4);
      if (pathEnd < 0 || count < 1) return '';
      if (field === 'executable') {
        // An upgrade can unlink a running image. Use only the saved exec path before
        // argv[0], and reject aliases whose basename disagrees with the kernel name.
        const saved = data.toString('utf8', 4, pathEnd);
        const length = name(pid, file, file.length);
        return saved.startsWith('/') && length > 0 && basename(saved) === file.toString('utf8', 0, length)
          ? saved : '';
      }
      // argc is a 4-byte prefix. The saved executable path (including NUL) occupies
      // whole pointer-sized slots. Skipping all zeros would skip an empty argv[0]
      // too, and the argc loop would then read into the environment.
      const first = 4 + Math.ceil((pathEnd + 1 - 4) / 8) * 8;
      if (!data[first] || data.subarray(pathEnd, first).some(byte => byte !== 0)) return '';
      let pos = first;
      for (let i = 0; i < count; i++) {
        const end = data.indexOf(0, pos);
        if (end < 0) return '';
        pos = end + 1;
      }
      return data.toString('utf8', first, pos - 1).replaceAll('\0', ' ');
    } finally { args.fill(0, 0, Math.min(args.length, Number(size[0]))); }
  }

  // Darwin's devname scans /dev. Verify the conventional PTY path by device ID
  // in O(1) and reserve that scan for non-PTY terminals.
  function ttyName(device: number): string {
    if (device === -1) return '';
    const path = 'ttys' + String(device & 0xffffff).padStart(3, '0');
    const dev = statSync('/dev/' + path, { throwIfNoEntry: false });
    if (dev?.isCharacterDevice() && (dev.rdev >>> 0) === (device >>> 0)) return path;
    return devname(device, S_IFCHR) || '';
  }

  function info(pid: number): ProcessRow | undefined {
    // KERN_PROC_PID (sys/sysctl.h kinfo_proc) also covers macOS's root-owned login
    // parent. proc_pidinfo(PROC_PIDTBSDINFO) returns no record for that process.
    size[0] = BigInt(bsd.length);
    if (sysctl(new Int32Array([CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]), 4, bsd, size, null, 0)
      || size[0] !== BigInt(bsd.length) || bsd.readUInt32LE(40) !== pid) return;
    const device = bsd.readInt32LE(572);
    const tty = ttyName(device);
    const pgid = bsd.readInt32LE(564);
    const status = ['?', 'I', 'R', 'S', 'T', 'Z'][bsd[36]!] ?? '?';
    const start = Number(bsd.readBigUInt64LE(0));
    return {
      pid, ppid: bsd.readUInt32LE(560), uid: bsd.readUInt32LE(420), tty,
      stat: status + (tty && pgid > 0 && pgid === bsd.readInt32LE(576) ? '+' : ''),
      elapsed: Math.floor(Date.now() / 1000) - start, start,
    };
  }

  return {
    info, argv: pid => processArgs(pid, 'argv'),
    file(pid, kind) {
      if (kind === 'txt') {
        const length = path(pid, file, file.length);
        if (length > 0) return file.toString('utf8', 0, length);
        return koffi.errno() === constants.errno.ENOENT ? processArgs(pid, 'executable') : '';
      }
      // proc_vnodepathinfo.pvi_cdir.vip_path is the first 1024-byte path after vnode_info.
      if (read(pid, PROC_PIDVNODEPATHINFO, 0, file, file.length) !== 2352) return '';
      const end = file.indexOf(0, 152);
      return end > 152 && end < 1176 ? file.toString('utf8', 152, end) : '';
    },
    rows(ttys) {
      const rows: ProcessRow[] = [];
      for (const tty of ttys ?? ['']) {
        const dev = tty ? statSync('/dev/' + tty, { throwIfNoEntry: false }) : undefined;
        if (tty && !dev?.isCharacterDevice()) continue;
        const type = dev ? PROC_TTY_ONLY : PROC_ALL_PIDS;
        const id = dev ? dev.rdev >>> 0 : 0;
        let pids = new Int32Array(tty ? 64 : 2048);
        for (;;) {
          const bytes = list(type, id, pids, pids.byteLength);
          if (bytes < 0) return [];
          if (bytes < pids.byteLength) {
            for (const pid of pids.subarray(0, bytes / 4)) {
              const row = info(pid);
              if (row?.tty && (!tty || row.tty === tty)) rows.push(row);
            }
            break;
          }
          if (pids.length >= 131072) return [];
          pids = new Int32Array(pids.length * 2);
        }
      }
      return rows;
    },
  };
}
