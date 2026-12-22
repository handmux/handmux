import { constants, open } from 'node:fs/promises';

// Never block on a substituted FIFO or follow a symlink in a native registry.
export async function readRegistration(file: string) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || !info.size || info.size > 65536) return;
    const bytes = Buffer.alloc(info.size);
    if ((await fd.read(bytes)).bytesRead !== info.size) return;
    try {
      const row: unknown = JSON.parse(bytes.toString());
      return row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : undefined;
    } catch { return; }
  } finally { await fd.close(); }
}
