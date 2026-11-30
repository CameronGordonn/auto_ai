// Serves the built client (dist/) in production. In development Vite serves it instead.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

/** Pages reachable without their .html extension. */
const PAGES: Record<string, string> = { '/': 'index.html', '/admin': 'admin.html', '/forms': 'forms.html' };

/**
 * Pages carry %PUBLIC_BASE_URL% where link previews need an absolute address (og:url, og:image).
 * Filled from PUBLIC_BASE_URL; empty when it isn't set, which leaves site-relative paths.
 */
export function fillPlaceholders(html: string, env: Record<string, string | undefined> = process.env, meLinks: string[] = []): string {
  const base = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  // Only an http(s) origin is ever written into the page.
  const safe = /^https?:\/\/[^\s"'<>]+$/.test(base) ? base : '';
  // <!--REL_ME-->: <link rel="me"> to the being's own profiles (lets Mastodon show the website as verified).
  const me = meLinks
    .filter((u) => /^https:\/\/[^\s"'<>&]+$/.test(u))
    .map((u) => `<link rel="me" href="${u}" />`)
    .join('');
  return html.replaceAll('%PUBLIC_BASE_URL%', safe).replaceAll('<!--REL_ME-->', me);
}

/** A work's own link preview, for its share page /work/<id>. Paths are site-relative. */
export interface WorkMeta {
  title: string;
  description: string;
  path: string;
  image: string | null;
}

const attr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The island page with a work's title, description, address and image in its link preview. */
export function withWorkMeta(html: string, meta: WorkMeta, env: Record<string, string | undefined> = process.env): string {
  const base = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const origin = /^https?:\/\/[^\s"'<>]+$/.test(base) ? base : '';
  const set = (key: string, value: string) => {
    html = html.replace(
      new RegExp(`(<meta (?:property|name)="${key}" content=")[^"]*(")`),
      (_m, a: string, b: string) => a + attr(value) + b,
    );
  };
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${attr(meta.title)}</title>`);
  set('description', meta.description);
  set('og:title', meta.title);
  set('og:description', meta.description);
  set('og:url', origin + meta.path);
  if (meta.image) {
    set('og:image', origin + meta.image);
    // The site's own preview size no longer applies; crawlers read the image's real size.
    html = html.replace(/\s*<meta property="og:image:(?:width|height)" content="[^"]*" \/>/g, '');
  }
  return html;
}

export interface StaticServer {
  /** Returns true if it handled the request. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean;
  enabled: boolean;
}

export function staticFiles(
  dir = process.env.STATIC_DIR ?? 'dist',
  meLinks?: () => string[],
  workMeta?: (id: number) => WorkMeta | null,
): StaticServer {
  const root = resolve(dir);
  const enabled = existsSync(join(root, 'index.html'));

  const handle = (req: IncomingMessage, res: ServerResponse, pathname: string): boolean => {
    if (!enabled || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    if (pathname.startsWith('/api/') || pathname === '/ws') return false;
    const work = pathname.match(/^\/work\/(\d{1,6})$/);
    if (work) {
      // A work's share page: the island itself, with that work's own link preview.
      const meta = workMeta?.(Number(work[1])) ?? null;
      let html = fillPlaceholders(readFileSync(join(root, 'index.html'), 'utf8'), process.env, meLinks?.() ?? []);
      if (meta) html = withWorkMeta(html, meta);
      const body = Buffer.from(html);
      res.writeHead(meta ? 200 : 404, {
        'content-type': TYPES['.html'],
        'content-length': body.length,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    let rel: string;
    try {
      rel = PAGES[pathname] ?? decodeURIComponent(pathname).replace(/^\/+/, '');
    } catch {
      return false; // malformed escape
    }
    if (rel.includes('\0')) return false;
    const file = normalize(join(root, rel));
    // No escaping the dist directory, and no dotfiles.
    if (!file.startsWith(root + sep) || rel.split('/').some((part) => part.startsWith('.'))) return false;
    let size: number;
    try {
      const st = statSync(file);
      if (!st.isFile()) return false;
      size = st.size;
    } catch {
      return false;
    }
    const ext = extname(file).toLowerCase();
    const hashed = rel.startsWith('assets/'); // Vite fingerprints everything under assets/
    if (ext === '.html') {
      const body = Buffer.from(fillPlaceholders(readFileSync(file, 'utf8'), process.env, meLinks?.() ?? []));
      res.writeHead(200, {
        'content-type': TYPES[ext],
        'content-length': body.length,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    res.writeHead(200, {
      'content-type': TYPES[ext] ?? 'application/octet-stream',
      'content-length': size,
      'x-content-type-options': 'nosniff',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
    return true;
  };

  return { handle, enabled };
}
