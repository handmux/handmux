import { promises as fs } from 'node:fs';
import { uptime } from 'node:os';
import type { ProcessRow, ProcessTable } from './localProcess.js';

// Linux encodes tty_nr as a dev_t. A redirected stdin does not change the controlling tty.
function ttyName(device: number): string {
  const major = device >>> 8 & 0xfff;
  const minor = (device & 255) | (device >>> 12 & 0xfff00);
  if (major >= 136 && major <= 143) return 'pts/' + ((major - 136) * 256 + minor);
  if (major === 4) return minor < 64 ? 'tty' + minor : 'ttyS' + (minor - 64);
  return '';
}

export function linuxProcessTable(root = '/proc'): ProcessTable {
  function elapsed(startTicks: number): number {
    try { return Math.floor(uptime() - startTicks / 100); }
    catch { return 0; } // Uptime is display-only and may be blocked in sandboxed environments.
  }

  async function info(pid: number): Promise<ProcessRow | undefined> {
    try {
      const path = root + '/' + pid + '/stat';
      const stat = await fs.readFile(path, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const tty = ttyName(Number(fields[4]));
      if (!tty) return;
      const foreground = Number(fields[2]) > 0 && fields[2] === fields[5];
      return {
        pid, ppid: Number(fields[1]), uid: (await fs.stat(path)).uid, tty,
        stat: fields[0] + (foreground ? '+' : ''),
        elapsed: elapsed(Number(fields[19])),
      };
    } catch { return; }
  }

  // Coalesce simultaneous per-TTY requests only. A later identity check starts a new read.
  let batch: Promise<(ProcessRow | undefined)[]> | undefined;
  return {
    info,
    async rows(ttys) {
      batch ??= Promise.resolve().then(async () => {
        batch = undefined;
        const names = (await fs.readdir(root)).filter(name => /^\d+$/.test(name));
        const rows = [];
        for (let i = 0; i < names.length; i += 64) {
          rows.push(...await Promise.all(names.slice(i, i + 64).map(name => info(Number(name)))));
        }
        return rows;
      });
      return (await batch).filter((row): row is ProcessRow => !!row && (!ttys || ttys.has(row.tty)));
    },
    async file(pid, kind) {
      return fs.readlink(root + '/' + pid + (kind === 'txt' ? '/exe' : '/cwd')).catch(() => '');
    },
    async argv(pid) {
      const args = await fs.readFile(root + '/' + pid + '/cmdline', 'utf8').catch(() => '');
      return args.replace(/\0$/, '').replaceAll('\0', ' ');
    },
  };
}
