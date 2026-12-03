import { connect } from 'node:tls';

export type PreviewTlsStatus = 'reachable' | 'certificate-mismatch' | 'tls-failed' | 'unavailable';
type PreviewTlsProbe = (origin: URL) => Promise<PreviewTlsStatus>;

export const probePreviewTls: PreviewTlsProbe = (origin) => new Promise((resolve) => {
  const socket = connect({
    host: origin.hostname,
    port: Number(origin.port || 443),
    servername: origin.hostname,
    rejectUnauthorized: true,
  });
  let finished = false;
  const finish = (status: PreviewTlsStatus): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    socket.destroy();
    resolve(status);
  };
  const timer = setTimeout(() => finish('unavailable'), 2500);
  socket.once('secureConnect', () => finish('reachable'));
  socket.once('error', (error: NodeJS.ErrnoException) => {
    const code = error.code ?? '';
    if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') finish('certificate-mismatch');
    else if (/^(ERR_(TLS|SSL)_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_)/.test(code)) {
      finish('tls-failed');
    } else finish('unavailable');
  });
  socket.once('close', () => finish('unavailable'));
});

export function createPreviewTlsDiagnostics(probe: PreviewTlsProbe): PreviewTlsProbe {
  const recent = new Map<string, { result: Promise<PreviewTlsStatus>; expires: number }>();
  return (origin) => {
    const now = Date.now();
    for (const [key, entry] of recent) if (entry.expires <= now) recent.delete(key);
    const existing = recent.get(origin.origin);
    if (existing) return existing.result;
    if (recent.size >= 16) return Promise.resolve('unavailable');
    const entry = {
      result: Promise.resolve().then(() => probe(origin)).catch((): PreviewTlsStatus => 'unavailable').finally(() => {
        entry.expires = Date.now() + 3000;
      }),
      expires: Infinity,
    };
    recent.set(origin.origin, entry);
    return entry.result;
  };
}
