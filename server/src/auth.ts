import crypto from 'node:crypto';
import type { RequestHandler } from 'express';

const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function generateToken(): string {
  return Array.from({ length: 16 }, () => TOKEN_ALPHABET[crypto.randomInt(TOKEN_ALPHABET.length)]).join('');
}

export function loadToken(env: NodeJS.ProcessEnv = process.env): string {
  let token = env.HANDMUX_TOKEN;
  if (!token) {
    token = generateToken();
    console.log(`[handmux] no HANDMUX_TOKEN set; generated token: ${token}`);
  }
  return token;
}

const sha = (value: unknown): Buffer => crypto.createHash('sha256').update(String(value)).digest();

export function tokenEquals(a: unknown, b: unknown): boolean {
  return crypto.timingSafeEqual(sha(a), sha(b));
}

export function bearerFrom(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer (.+)$/.exec(header);
  return m?.[1] ?? null;
}

export function expressAuth(token: string): RequestHandler {
  return (req, res, next) => {
    const provided = bearerFrom(req.get('authorization'));
    if (provided && tokenEquals(provided, token)) return next();
    res.status(401).json({ error: 'unauthorized' });
  };
}
