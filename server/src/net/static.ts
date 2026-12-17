// Serves the built client (dist/) in production. In development Vite serves it instead.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { MURMEL } from '../../../shared/beings.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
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
  /** The image's width and height when known (the preview card), for og:image:width/height. */
  imageSize?: [number, number];
  /** The work itself, written into the page so search engines can read it (the Studio shows the same). */
  page?: WorkPage;
  /** Which being made it (#266): the page opens on that being's panel. */
  being?: string;
}

export interface WorkPage {
  /** Its own title, without the maker. */
  name: string;
  maker: string;
  /** "artwork", "poem", "piece of music"… */
  what: string;
  madeAt: number;
  statement: string;
  /** A piece of writing's words. */
  text?: string;
  /** Other works by the same maker, newest first, so search engines find the rest. */
  more: Array<{ id: number; title: string }>;
  /** Where to follow the maker: its profiles and its feed. */
  follow?: Array<{ label: string; href: string }>;
}

/** The ways to follow a being: Murmel's https profiles (bsky.app is Bluesky, pinterest.com Pinterest, any other host Mastodon), then its feed. Another being has no profiles. */
export function followLinks(being: string | undefined, profiles: string[]): Array<{ label: string; href: string }> {
  const id = being ?? MURMEL;
  const out: Array<{ label: string; href: string }> = [];
  if (id === MURMEL)
    for (const u of profiles) {
      if (!/^https:\/\/[^\s"'<>&]+$/.test(u)) continue;
      try {
        const host = new URL(u).hostname;
        out.push({ label: host === 'bsky.app' ? 'Bluesky' : /(^|\.)pinterest\.com$/.test(host) ? 'Pinterest' : 'Mastodon', href: u });
      } catch {
        // not a real address: left out
      }
    }
  out.push({ label: 'RSS', href: id === MURMEL ? '/feed.xml' : `/feed.xml?being=${encodeURIComponent(id)}` });
  return out;
}

/** Writing longer than this is cut on the page; the island shows it whole. */
export const MAX_PAGE_TEXT = 20_000;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "15 December 2026". The server's own date: a work's day is a day on the island. */
const longDate = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** The work as plain HTML: what the Studio shows at the top when the island opens on it. */
/** "a poem", "an artwork": the article for a kind of work. */
export const aWork = (what: string, capital = false) => `${/^[aeiou]/i.test(what) ? (capital ? 'An' : 'an') : capital ? 'A' : 'a'} ${what}`;

export function workArticle(meta: WorkMeta, page: WorkPage): string {
  const paras = (t: string) =>
    t
      .slice(0, MAX_PAGE_TEXT)
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
  return (
    `<article class="work-page">` +
    `<h2>${esc(page.name)}</h2>` +
    `<p class="meta">${esc(`${aWork(page.what, true)} by ${page.maker}, made on ${longDate(page.madeAt)}.`)}</p>` +
    (meta.image ? `<img src="${attr(meta.image)}" alt="${attr(page.statement || page.name)}" loading="eager" />` : '') +
    (page.statement ? `<p class="statement">${esc(page.statement)}</p>` : '') +
    (page.text ? `<div class="work-text">${paras(page.text)}</div>` : '') +
    (page.more.length
      ? `<p class="meta">More by ${esc(page.maker)}: ${page.more.map((w) => `<a href="/work/${w.id}">${esc(w.title)}</a>`).join(', ')}.</p>`
      : '') +
    (page.follow?.length
      ? `<p class="meta">Follow ${esc(page.maker)}: ${page.follow.map((f) => `<a href="${attr(f.href)}">${esc(f.label)}</a>`).join(' · ')}</p>`
      : '') +
    `</article>`
  );
}

/** The being whose page the island opens on, as the panel's header first shows it. */
export interface BeingHeader {
  /** Whose it is: the page's own being, or Murmel when that is unknown or hidden. */
  id: string;
  name: string;
  self: string;
}

/**
 * The panel's header as the island will first draw it: the being's name (the page's heading) and its own words, so
 * the panel doesn't jump when they arrive, and the page's heading says whose island it is.
 */
export function withBeingHeader(html: string, b: BeingHeader | null): string {
  if (!b?.name) return html;
  return html
    .replace('<h1 id="name">…</h1>', `<h1 id="name" data-being="${esc(b.id)}">${esc(b.name)}</h1>`)
    .replace('<p id="self"></p>', `<p id="self">${esc(b.self)}</p>`);
}

/** Another being's island page (`/?being=<id>`) under its own title, description and address. */
export function withBeingMeta(html: string, b: BeingHeader, env: Record<string, string | undefined> = process.env): string {
  const own = b.self.trim() ? `${b.self.trim().replace(/[.!?]?$/, (p) => p || '.')} ` : '';
  // Its own feed (journal, works and day summaries), not Murmel's, for a reader that finds it from this page.
  html = html.replace(
    /<link rel="alternate" type="application\/rss\+xml" title="[^"]*" href="[^"]*" \/>/,
    `<link rel="alternate" type="application/rss+xml" title="${attr(`${b.name}'s journal and works`)}" href="/feed.xml?being=${attr(encodeURIComponent(b.id))}" />`,
  );
  return withWorkMeta(
    html,
    {
      title: `${b.name}, a being that lives on its own`,
      description: `${own}${b.name} is an AI that lives on a small island on the internet, and thinks and makes things for itself. Come visit.`,
      path: `/?being=${encodeURIComponent(b.id)}`,
      image: null,
    },
    env,
  );
}

/** One of the works, as the home page lists it. */
export interface WorkLink {
  id: number;
  title: string;
  maker: string;
  /** "artwork", "poem", "piece of music"… */
  what: string;
}
/** How many of the newest works the home page links to. */
export const HOME_WORKS = 24;

/**
 * The newest works as plain links, written into the home page's Studio tab (still closed), so a search engine that
 * doesn't run the island finds every work from the home page. The Studio replaces it with the real thing once it loads.
 */
export function withRecentWorks(html: string, works: WorkLink[]): string {
  if (!works.length) return html;
  const list =
    `<nav class="work-list" aria-label="Recent works"><h2>Recent works</h2><ul>` +
    works
      .slice(0, HOME_WORKS)
      .map((w) => `<li><a href="/work/${w.id}">${esc(w.title)}</a> <span class="meta">${esc(`${aWork(w.what)} by ${w.maker}`)}</span></li>`)
      .join('') +
    `</ul></nav>`;
  return html.replace(
    '<section id="studio" class="tab" role="tabpanel"></section>',
    `<section id="studio" class="tab" role="tabpanel">${list}</section>`,
  );
}

/** The work's structured data for search engines. `<` is escaped so the text can never close the script. */
export function workJsonLd(meta: WorkMeta, page: WorkPage, origin: string): string {
  const data = {
    '@context': 'https://schema.org',
    '@type':
      page.what === 'artwork' || page.what === 'photograph'
        ? 'VisualArtwork'
        : page.what === 'piece of music'
          ? 'MusicComposition'
          : 'CreativeWork',
    name: page.name,
    description: meta.description,
    dateCreated: new Date(page.madeAt).toISOString().slice(0, 10),
    ...(origin ? { url: origin + meta.path } : {}),
    ...(meta.image && origin ? { image: origin + meta.image } : {}),
    ...(page.text ? { text: page.text.slice(0, MAX_PAGE_TEXT) } : {}),
    creditText: `Made by ${page.maker}, an AI. AI-generated.`,
  };
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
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
    if (meta.imageSize) {
      set('og:image:width', String(meta.imageSize[0]));
      set('og:image:height', String(meta.imageSize[1]));
    } else html = html.replace(/\s*<meta property="og:image:(?:width|height)" content="[^"]*" \/>/g, '');
  }
  // Its own address, not the island's home page, or search engines would fold every work into the home page.
  html = html.replace(/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${attr(origin + meta.path)}" />`);
  if (meta.page) {
    html = html.replace('</head>', `    ${workJsonLd(meta, meta.page, origin)}\n  </head>`);
    // The island opens on the Studio with this work at the top (client/src/panel/studio.ts): the page starts there too,
    // with a phone's panel already pulled tall as the island will pull it, so nothing jumps when it does.
    html = html
      .replace('<body>', '<body class="sheet-tall">')
      .replace('aria-label="Make the panel taller" aria-expanded="false"', 'aria-label="Make the panel shorter" aria-expanded="true"')
      .replace('<section id="feed" class="tab active"', '<section id="feed" class="tab"')
      .replace(
        '<section id="studio" class="tab" role="tabpanel"></section>',
        `<section id="studio" class="tab active" role="tabpanel">${workArticle(meta, meta.page)}</section>`,
      )
      .replace(
        'aria-selected="true" aria-controls="feed" data-tab="feed" class="active"',
        'aria-selected="false" aria-controls="feed" data-tab="feed"',
      )
      .replace(
        'aria-selected="false" aria-controls="studio" data-tab="studio"',
        'aria-selected="true" aria-controls="studio" data-tab="studio" class="active"',
      );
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
  /** The newest works, for the home page's links. */
  recentWorks?: () => WorkLink[],
  /** A being's panel header, as the island first draws it: the page's own being (`?being=`, or a work's maker). */
  header?: (being: string | null) => BeingHeader | null,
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
      if (meta)
        html = withWorkMeta(
          html,
          meta.page ? { ...meta, page: { ...meta.page, follow: followLinks(meta.being, meLinks?.() ?? []) } } : meta,
        );
      html = withBeingHeader(html, header?.(meta?.being ?? null) ?? null);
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
      let html = fillPlaceholders(readFileSync(file, 'utf8'), process.env, meLinks?.() ?? []);
      if (pathname === '/') {
        if (recentWorks) html = withRecentWorks(html, recentWorks());
        const being = new URL(req.url ?? '/', 'http://island').searchParams.get('being');
        const h = header?.(being) ?? null;
        html = withBeingHeader(html, h);
        // Another being's page (#266) is its own page, not Murmel's: its own title, words and address for search
        // engines and link previews, or they would fold it into the home page.
        if (h && h.id !== MURMEL) html = withBeingMeta(html, h);
      }
      const body = Buffer.from(html);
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
