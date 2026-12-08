import { lstatSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, isAbsolute } from 'node:path';
import WebSocket from 'ws';

function isOwnedRexSocket(path: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || !isAbsolute(path)) return false;
  try {
    // lstat rejects a symlink at either the endpoint or its direct parent.
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) !== 0) return false;
    const endpoint = lstatSync(path);
    return endpoint.isSocket() && endpoint.uid === uid;
  } catch { return false; }
}

export function openRexSocket(path: string, route: '/api/control' | '/api/data', protocol: string, maxPayload: number): WebSocket {
  return new WebSocket(`ws://localhost${route}`, protocol, {
    createConnection: () => {
      if (!isOwnedRexSocket(path)) throw new Error('Rex socket is unavailable');
      return createConnection({ path });
    },
    handshakeTimeout: 2_000,
    maxPayload,
  });
}
