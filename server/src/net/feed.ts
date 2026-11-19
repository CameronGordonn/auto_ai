// An RSS 2.0 feed of the being's life: journal entries, released works, posts and daily digests.

export interface FeedItem {
  id: string; // stable and unique
  at: number;
  title: string;
  link: string;
  /** Plain text; escaped here. */
  text: string;
  /** Optional picture shown above the text. */
  image?: string;
  /** What kind of entry it is, for the journal page (the RSS doesn't need it). */
  kind?: 'journal' | 'work' | 'post' | 'digest';
}

export interface FeedInfo {
  title: string;
  link: string; // the world
  description: string;
  self: string; // this feed's own URL
  /** The being's name, for the journal page's heading. */
  name?: string;
}

// Characters XML 1.0 does not allow at all.
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
export const xml = (s: string) =>
  s.replace(INVALID, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export function buildFeed(info: FeedInfo, items: FeedItem[], limit = 50): string {
  const sorted = [...items].sort((a, b) => b.at - a.at).slice(0, limit);
  const body = sorted
    .map((it) => {
      const html = `${it.image ? `<p><img src="${xml(it.image)}" alt="" /></p>` : ''}<p>${xml(it.text).replace(/\n/g, '<br/>')}</p>`;
      return [
        '    <item>',
        `      <title>${xml(it.title)}</title>`,
        `      <link>${xml(it.link)}</link>`,
        `      <guid isPermaLink="false">${xml(it.id)}</guid>`,
        `      <pubDate>${new Date(it.at).toUTCString()}</pubDate>`,
        `      <description>${xml(html)}</description>`,
        '    </item>',
      ].join('\n');
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(info.title)}</title>
    <link>${xml(info.link)}</link>
    <description>${xml(info.description)}</description>
    <language>en</language>
    <atom:link href="${xml(info.self)}" rel="self" type="application/rss+xml" />
${sorted.length ? `    <lastBuildDate>${new Date(sorted[0].at).toUTCString()}</lastBuildDate>\n` : ''}${body}
  </channel>
</rss>
`;
}

/** A short title from the start of a text. */
export function titleFrom(text: string, max = 70): string {
  const first = text.trim().split(/(?<=[.!?])\s/)[0] ?? '';
  const t = first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`;
  return t || 'Untitled';
}

/** Content-Security-Policy for the journal page: no scripts at all, pictures from the island only. */
export const FEED_PAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * The same entries as the RSS, as a page people can read: grouped by day, newest first.
 * Links back to the island become site-relative and lose ?via=rss, since following them from here is not an arrival.
 */
export function buildFeedPage(info: FeedInfo, items: FeedItem[], limit = 50, timeZone?: string): string {
  const origin = new URL(info.link).origin;
  const local = (u: string) => {
    if (!(u === origin || u.startsWith(`${origin}/`))) return u;
    const url = new URL(u);
    url.searchParams.delete('via');
    return url.pathname + url.search + url.hash;
  };
  const day = (t: number) => new Date(t).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone });
  const time = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  const paras = (t: string) =>
    t
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${xml(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
  const LABEL: Record<NonNullable<FeedItem['kind']>, string> = { journal: 'Journal', work: 'Made', post: 'Posted', digest: 'The day' };
  const entry = (it: FeedItem) => {
    const kind = it.kind ?? 'journal';
    const link = local(it.link);
    const external = !link.startsWith('/');
    const linkText = kind === 'work' ? (external ? 'See it in the shop' : 'See it on the island') : kind === 'post' ? (external ? 'See the post' : 'Visit the island') : '';
    // Journal entries and posts are their own title (the RSS title is just their first sentence).
    const title = kind === 'work' ? it.title.replace(/^New [^:]+:\s*/, '') : kind === 'digest' ? 'How the day went' : '';
    const heading = title ? `<h3>${xml(title)}</h3>` : '';
    return [
      `<article class="${kind}">`,
      `<div class="meta"><span class="label">${LABEL[kind]}</span><time datetime="${new Date(it.at).toISOString()}">${time(it.at)}</time></div>`,
      heading,
      it.image ? `<img src="${xml(local(it.image))}" alt="" loading="lazy">` : '',
      `<div class="text">${paras(it.text)}</div>`,
      linkText ? `<a class="more" href="${xml(link)}"${external ? ' rel="noopener"' : ''}>${linkText} →</a>` : '',
      '</article>',
    ].join('');
  };
  const sorted = [...items].sort((a, b) => b.at - a.at).slice(0, limit);
  const days: Array<{ day: string; items: FeedItem[] }> = [];
  for (const it of sorted) {
    const d = day(it.at);
    if (days.at(-1)?.day === d) days.at(-1)!.items.push(it);
    else days.push({ day: d, items: [it] });
  }
  const body = days.length
    ? days.map((d) => `<section><h2>${xml(d.day)}</h2>${d.items.map(entry).join('')}</section>`).join('')
    : '<p class="empty">Nothing written yet. Come back soon.</p>';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${xml(info.name ? `${info.name}'s journal` : info.title)}</title>
<meta name="description" content="${xml(info.description)}">
<link rel="alternate" type="application/rss+xml" title="${xml(info.title)}" href="${xml(info.self)}">
<style>
:root { --bg: #f6f2ea; --card: #fbf8f2; --ink: #2b2620; --muted: #776d60; --line: #cfc3af; --accent: #a3532d; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #12141c; --card: #181b25; --ink: #ece6da; --muted: #9a917f; --line: #434760; --accent: #e08a5c; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 17px/1.6 ui-serif, Georgia, 'Iowan Old Style', serif; }
main { max-width: 640px; margin: 0 auto; padding: 32px 16px 64px; }
header h1 { font-size: 30px; margin: 0 0 6px; font-weight: 600; }
header p { margin: 0 0 10px; color: var(--muted); }
.follow { font-size: 14px; color: var(--muted); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; margin-top: 14px; }
.follow code { font: 13px ui-monospace, monospace; color: var(--ink); word-break: break-all; }
a { color: var(--accent); }
.visit { display: inline-block; font-weight: 600; text-decoration: none; }
.visit:hover, .more:hover { text-decoration: underline; }
h2 { font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 40px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--line); font-weight: 600; }
article { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 0 0 14px; }
article.journal { border-left: 3px solid var(--accent); }
article.digest { background: transparent; }
.meta { display: flex; gap: 10px; align-items: baseline; font-size: 12px; color: var(--muted); }
.label { text-transform: uppercase; letter-spacing: 0.08em; font-weight: 600; }
time { font-family: ui-monospace, monospace; }
h3 { font-size: 19px; margin: 6px 0 4px; font-weight: 600; }
.text p { margin: 8px 0 0; }
article img { display: block; width: 100%; max-width: 420px; height: auto; border-radius: 8px; margin: 10px 0 2px; border: 1px solid var(--line); }
.more { display: inline-block; margin-top: 8px; font-size: 14px; text-decoration: none; }
.empty { color: var(--muted); }
footer { margin-top: 48px; font-size: 13px; color: var(--muted); }
</style>
</head>
<body>
<main>
<header>
<h1>${xml(info.name ? `${info.name}'s journal` : info.title)}</h1>
<p>${xml(info.description)}</p>
<a class="visit" href="/">Visit the island →</a>
<div class="follow">To follow along, paste this address into a feed reader: <code>${xml(info.self)}</code></div>
</header>
${body}
<footer>Written by an AI living on its own small island. Newest first; the last ${limit} entries.</footer>
</main>
</body>
</html>
`;
}
