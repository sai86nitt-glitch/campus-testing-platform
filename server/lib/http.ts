import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppContext } from '../context';
import { HttpError } from './errors';

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function cookieOptions(ctx: AppContext, req: Request, maxAgeMs?: number): CookieOptions {
  const secure = ctx.config.cookieSecure === 'auto' ? req.secure : ctx.config.cookieSecure;
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    ...(maxAgeMs != null ? { maxAge: maxAgeMs } : {}),
  };
}

export function clientIp(req: Request): string | null {
  return req.ip ?? null;
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1]! : null;
}

/**
 * CSRF defence for cookie-authenticated routes: a state-changing request that carries an Origin header
 * must come from our own origin. (Browsers always send Origin on cross-site POST/PUT/PATCH/DELETE.)
 */
export function requireSameOrigin(ctx: AppContext): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (!origin) return next();
    const allowed = new Set<string>([`${req.protocol}://${req.get('host')}`]);
    if (ctx.config.baseUrl) allowed.add(ctx.config.baseUrl);
    if (ctx.config.env !== 'production') {
      // Vite dev server proxies /api and forwards the browser's Origin.
      allowed.add('http://localhost:5173');
      allowed.add('http://127.0.0.1:5173');
    }
    if (allowed.has(origin)) return next();
    // Almost always our own console behind a proxy or a domain the server was not told about, so the
    // message is for the person setting the server up. (A real cross-site caller never gets to read it.)
    next(
      new HttpError(
        'forbidden',
        'This request was blocked because it came from a different address than this server expects. If you open the console through a proxy or your own domain, set BASE_URL to the address in the address bar and TRUST_PROXY=1, then restart the server (see docs/deployment.md).',
      ),
    );
  };
}

/** Sends a binary download with a safe filename. */
export function sendDownload(
  res: Response,
  fileName: string,
  contentType: string,
  data: Buffer | Uint8Array,
): void {
  const ascii = fileName.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.end(data);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Turns a title into a filename-friendly slug. */
export function fileSlug(text: string, fallback = 'test'): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[^\w\s-]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return slug || fallback;
}
