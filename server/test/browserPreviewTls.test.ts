import { EventEmitter } from 'node:events';
import { connect } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probePreviewTls } from '../src/browser/previewTls.js';

vi.mock('node:tls', () => ({ connect: vi.fn() }));

const origin = new URL('https://b-example.preview.example:8443');
const newSocket = () => {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  vi.mocked(connect).mockReturnValue(socket as unknown as ReturnType<typeof connect>);
  return socket;
};

afterEach(() => vi.useRealTimers());

describe('preview TLS probe', () => {
  it('validates TLS using the preview hostname as SNI', async () => {
    const socket = newSocket();
    const pending = probePreviewTls(origin);
    expect(connect).toHaveBeenCalledWith({ host: origin.hostname, servername: origin.hostname, port: 8443, rejectUnauthorized: true });
    socket.emit('secureConnect');
    await expect(pending).resolves.toBe('reachable');
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'certificate-mismatch'],
    ['ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE', 'tls-failed'],
    ['CERT_HAS_EXPIRED', 'tls-failed'],
    ['ENOTFOUND', 'unavailable'],
  ])('classifies %s as %s', async (code, status) => {
    const socket = newSocket();
    const pending = probePreviewTls(origin);
    socket.emit('error', Object.assign(new Error('TLS failure'), { code }));
    await expect(pending).resolves.toBe(status);
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('ends the probe on a short deadline even if the socket has not connected', async () => {
    vi.useFakeTimers();
    const socket = newSocket();
    const pending = probePreviewTls(origin);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(pending).resolves.toBe('unavailable');
    expect(socket.destroy).toHaveBeenCalledOnce();
  });
});
