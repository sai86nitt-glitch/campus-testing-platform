import express, { type Express } from 'express';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { AppContext } from './context';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/**
 * Serves the built SPA (dist/web) when it exists: hashed assets are immutable and served from
 * pre-compressed .br/.gz siblings when the client accepts them (scripts/build-server.mjs creates those);
 * every other GET falls back to index.html so client-side routes work.
 */
export function mountStatic(app: Express, ctx: AppContext): void {
  const root = ctx.config.webDistDir;
  if (!existsSync(join(root, 'index.html'))) return;

  const files = new Set(walk(root).map((f) => '/' + relative(root, f).split(sep).join('/')));

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let path: string;
    try {
      path = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (!path.startsWith('/assets/') || !files.has(path)) return next();
    const ext = path.slice(path.lastIndexOf('.'));
    const accept = String(req.headers['accept-encoding'] ?? '');
    const encoding =
      /\bbr\b/.test(accept) && files.has(path + '.br')
        ? 'br'
        : /\bgzip\b/.test(accept) && files.has(path + '.gz')
          ? 'gzip'
          : null;
    res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Vary', 'Accept-Encoding');
    if (encoding) res.setHeader('Content-Encoding', encoding);
    res.sendFile(
      join(root, path + (encoding === 'br' ? '.br' : encoding === 'gzip' ? '.gz' : '')),
      {
        headers: {},
        cacheControl: false,
        lastModified: false,
        acceptRanges: false,
      },
      (err) => {
        if (err) next(err);
      },
    );
  });

  app.use(express.static(root, { index: false, maxAge: '1h', fallthrough: true }));

  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(join(root, 'index.html'));
  });
}
