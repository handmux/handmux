import { darwinProcessTable } from './localProcessDarwin.js';
import { linuxProcessTable } from './localProcessLinux.js';

export interface ProcessRow {
  pid: number;
  ppid: number;
  uid: number;
  tty: string;
  stat: string;
  elapsed: number;
  start?: number;
}
type Result<T> = T | Promise<T>;
export interface ProcessTable {
  info(pid: number): Result<ProcessRow | undefined>;
  rows(ttys?: Set<string>): Result<ProcessRow[]>;
  file(pid: number, kind: 'txt' | 'cwd'): Result<string>;
  argv(pid: number): Result<string>;
}

const format = 'pid=,ppid=,stat=,etime=,tty=,command=';
const ttyStatus = 'tty=,pid=,stat=';
const formats = new Set([format, 'uid=,' + format, ttyStatus]);
let backend: ProcessTable | null | undefined;
function table() {
  if (backend === undefined) {
    try {
      backend = process.platform === 'darwin' ? darwinProcessTable()
        : process.platform === 'linux' ? linuxProcessTable() : null;
    } catch {
      backend = null;
      console.warn('[handmux] Native process queries unavailable. Falling back to ps and lsof.');
    }
  }
  return backend;
}

function elapsed(seconds: number): string {
  const n = Math.max(0, seconds);
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(v => String(v).padStart(2, '0')).join(':');
}

// This is only the read contract of the existing process probes. Unsupported operations
// return undefined for the caller's command fallback. A disappeared process returns ''.
export async function nativeProcessQuery(command: string, args: readonly string[]): Promise<string | undefined> {
  if (command !== 'ps' && command !== 'lsof') return;
  const source = table();
  if (!source) return;
  try {
    if (command === 'lsof') {
      const kind = args[4];
      if (args.length !== 6 || args[0] !== '-a' || args[1] !== '-p' || args[3] !== '-d'
        || (kind !== 'txt' && kind !== 'cwd') || args[5] !== '-Fn') return;
      const pid = Number(args[2]);
      if (!validPid(pid)) return '';
      const name = await source.file(pid, kind);
      return name && !/[\r\n\0]/.test(name) ? 'n' + name : '';
    }

    const [option, value, output, columns] = args[0] === '-ww' ? args.slice(1) : args;
    const all = option === '-Ao';
    const fields = all ? value : columns;
    if (!fields || (!all && output !== '-o')) return;
    let rows: ProcessRow[];
    if (option === '-p') {
      const pid = Number(value);
      if (!validPid(pid)) return '';
      if (fields === 'comm=') return source.file(pid, 'txt');
      const row = await source.info(pid);
      if (!row) return '';
      if (fields === 'lstart=') return row.start === undefined ? undefined : new Date(row.start * 1000).toISOString();
      if (fields === 'tty=') return row.tty;
      if (!formats.has(fields)) return;
      rows = [row];
    } else if (formats.has(fields) && (all || option === '-t')) {
      const ttys = all ? undefined : new Set(value?.split(','));
      if (ttys && [...ttys].some(tty => !/^(?:tty[\w-]+|pts\/\d+|console)$/.test(tty))) return '';
      rows = await source.rows(ttys);
    } else return;

    const lineFor = async (row: ProcessRow): Promise<string> => {
      const { pid, ppid, stat, uid, tty } = row;
      if (fields === ttyStatus) return `${tty} ${pid} ${stat}`;
      const commandLine = (await source.argv(pid)).replace(/[\r\n]/g, ' ');
      const owner = fields.startsWith('uid=') ? uid + ' ' : '';
      return `${owner}${pid} ${ppid} ${stat} ${elapsed(row.elapsed)} ${tty || '?'} ${commandLine}`;
    };
    // Match defaultRun's output limit and avoid opening the entire process table at once.
    const lines: string[] = [];
    let bytes = 0;
    for (let i = 0; i < rows.length; i += 32) {
      const batch = await Promise.all(rows.slice(i, i + 32).map(lineFor));
      for (const line of batch) {
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > 8 * 1024 * 1024) return '';
        lines.push(line);
      }
    }
    return lines.join('\n');
  } catch { return ''; }
}
function validPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
}
