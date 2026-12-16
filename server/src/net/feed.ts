// An RSS 2.0 feed of the being's life: journal entries, released works, posts and daily digests.
import { horizonSvg, skyAtHour } from '../studio/sky.js';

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
  /** Shorter text for the journal page, when the RSS text repeats something the page already shows. */
  pageText?: string;
}

export interface FeedInfo {
  title: string;
  link: string; // the world
  description: string;
  self: string; // this feed's own URL
  /** The being's name, for the journal page's heading. */
  name?: string;
  /** The island page that opens on this being's page (#266): `/` for Murmel, `/?being=<id>` for another. */
  home?: string;
  /** The journal page's own address, its canonical one (the same page also answers a browser opening /feed.xml). */
  page?: string;
}

// Characters XML 1.0 does not allow at all.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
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

/** Content-Security-Policy for the journal page: no scripts at all; pictures and its typeface from the island only. */
export const FEED_PAGE_CSP =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The hour on the island (0–23). */
const islandHour = (at: number, timeZone?: string) =>
  Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(at));

/** The island's own words for the time of day (the same ones Murmel hears in its prompt). */
export function islandTimeOfDay(at: number, timeZone?: string): string {
  const h = islandHour(at, timeZone);
  if (h < 5) return 'deep in the night';
  if (h < 7) return 'at dawn';
  if (h < 11) return 'in the morning';
  if (h < 14) return 'at midday';
  if (h < 17) return 'in the afternoon';
  if (h < 20) return 'at dusk';
  return 'at night';
}

/** Which platform a post link points to, in words. */
function platformOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host === 'bsky.app' || host.endsWith('.bsky.app')) return 'Bluesky';
    if (host.includes('mastodon')) return 'Mastodon';
    return host;
  } catch {
    return 'social media';
  }
}

/**
 * The same entries as the RSS, as a page to read: Murmel's notebook. It opens on the view out to sea from the island
 * as it is right now, and follows the island's day and night. The newest journal entry comes first in large type;
 * the rest follow day by day, newest first, their dates in the margin like a diary's. Links back to the island
 * become site-relative and lose ?via=rss, since following them from here is not an arrival.
 */
export function buildFeedPage(info: FeedInfo, items: FeedItem[], limit = 50, timeZone?: string, now = Date.now()): string {
  const origin = new URL(info.link).origin;
  const local = (u: string) => {
    if (!(u === origin || u.startsWith(`${origin}/`))) return u;
    const url = new URL(u);
    url.searchParams.delete('via');
    return url.pathname + url.search + url.hash;
  };
  const name = info.name ?? 'It';
  // Its own address, so a search engine files /journal and a browser's /feed.xml under the one page.
  const canonical = info.page ? `<link rel="canonical" href="${xml(info.page)}">\n` : '';
  const home = info.home ?? '/';
  const sorted = [...items].sort((a, b) => b.at - a.at).slice(0, limit);
  const year = (t: number) => new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone }).format(t);
  const thisYear = sorted.length ? year(sorted[0].at) : '';
  const day = (t: number) =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      ...(year(t) === thisYear ? {} : { year: 'numeric' }),
      timeZone,
    }).format(t);
  const when = (t: number) => `<time datetime="${new Date(t).toISOString()}">${xml(islandTimeOfDay(t, timeZone))}</time>`;
  const paras = (t: string, cls = '') =>
    t
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p${cls ? ` class="${cls}"` : ''}>${xml(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
  const link = (href: string, text: string) => {
    const h = local(href);
    return `<a href="${xml(h)}"${h.startsWith('/') ? '' : ' rel="noopener"'}>${xml(text)}</a>`;
  };

  const entry = (it: FeedItem, showWhen = true): string => {
    const text = it.pageText ?? it.text;
    switch (it.kind ?? 'journal') {
      case 'work': {
        const title = it.title.replace(/^New [^:]+:\s*/, '');
        const where = local(it.link).startsWith('/') ? 'See it on the island' : 'See it in the shop';
        const caption = `<i>${xml(title)}</i>. ${xml(text.trim())} ${link(it.link, where)}`;
        return it.image
          ? `<figure class="plate"><img src="${xml(local(it.image))}" alt="${xml(`${title}, a drawing by ${name}`)}" loading="lazy"><figcaption>${caption} <span class="when">Made ${when(it.at)}.</span></figcaption></figure>`
          : `<div class="made"><p>${xml(name)} made ${caption}</p><p class="when">Made ${when(it.at)}.</p></div>`;
      }
      case 'post': {
        const platform = platformOf(it.link);
        return `<div class="post"><p class="lead">${xml(name)} posted on ${xml(platform)} ${when(it.at)}:</p><blockquote>${paras(text)}</blockquote><p>${link(it.link, `Read it on ${platform}`)}</p></div>`;
      }
      case 'digest':
        return `<aside class="record"><p>The island's record of the day: ${xml(text.trim())}</p></aside>`;
      default:
        return `<div class="entry">${paras(text)}${showWhen ? `<p class="when">Written ${when(it.at)}.</p>` : ''}</div>`;
    }
  };

  // The opening: the newest thing Murmel wrote in its journal, in its own words, large.
  const latest = sorted.find((it) => (it.kind ?? 'journal') === 'journal');
  const rest = sorted.filter((it) => it !== latest);
  const opening = latest
    ? `<section class="opening" aria-label="The newest entry">${paras(latest.pageText ?? latest.text)}<p class="when">${xml(day(latest.at))}, ${when(latest.at)}.</p></section>`
    : '';

  const days: Array<{ day: string; items: FeedItem[] }> = [];
  for (const it of rest) {
    const d = day(it.at);
    if (days.at(-1)?.day === d) days.at(-1)!.items.push(it);
    else days.push({ day: d, items: [it] });
  }
  // Within a day the record of the day comes last, after what was written and made.
  const order = (a: FeedItem, b: FeedItem) => Number(a.kind === 'digest') - Number(b.kind === 'digest') || b.at - a.at;
  // A run of journal entries from the same part of the day says when only once, under the last of them.
  const said = (list: FeedItem[], i: number) => {
    const next = list[i + 1];
    return !(
      next &&
      (next.kind ?? 'journal') === 'journal' &&
      (list[i].kind ?? 'journal') === 'journal' &&
      islandTimeOfDay(next.at, timeZone) === islandTimeOfDay(list[i].at, timeZone)
    );
  };
  const body = days
    .map((d) => {
      const list = [...d.items].sort(order);
      return `<section class="day"><h2>${xml(d.day)}</h2><div class="entries">${list.map((it, i) => entry(it, said(list, i))).join('')}</div></section>`;
    })
    .join('');
  const sky = skyAtHour(islandHour(now, timeZone));
  const night = sky === 'night';
  const horizon = horizonSvg(
    sky,
    Math.floor(now / 86_400_000),
    xml(`The sea and sky at the island now, ${islandTimeOfDay(now, timeZone)}.`),
  );
  const empty = !sorted.length
    ? `<p class="empty">${xml(name)} hasn't written anything yet. <a href="${xml(home)}">Visit the island</a> to see what it's doing now.</p>`
    : '';

  return `<!doctype html>
<html lang="en" data-island="${night ? 'night' : 'day'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${xml(info.name ? `${info.name}'s journal` : info.title)}</title>
<meta name="description" content="${xml(info.description)}">
<meta name="theme-color" content="${night ? '#050913' : '#3f7fc4'}">
<link rel="alternate" type="application/rss+xml" title="${xml(info.title)}" href="${xml(info.self)}">
${canonical}<link rel="preload" href="/fonts/crimson-italic.ttf" as="font" type="font/ttf" crossorigin>
<style>
@font-face { font-family: 'Crimson Text'; src: url('/fonts/crimson-regular.ttf') format('truetype'); font-style: normal; font-weight: 400; font-display: swap; }
@font-face { font-family: 'Crimson Text'; src: url('/fonts/crimson-italic.ttf') format('truetype'); font-style: italic; font-weight: 400; font-display: swap; }
/* The island at low tide: sea mist, deep water, the tide line, wet stone. After dark on the island, its night. */
:root { --mist: #edf1ef; --deep: #17323a; --tide: #22687a; --stone: #56686b; --foam: #d7e0de; --line: #c5d0ce; color-scheme: light; }
:root[data-island='night'] { --mist: #0f1724; --deep: #e2e8e5; --tide: #86c5d1; --stone: #93a2ac; --foam: #243042; --line: #26324a; color-scheme: dark; }
* { box-sizing: border-box; }
html { background: var(--mist); color: var(--deep); -webkit-text-size-adjust: 100%; }
body { margin: 0; font: 400 1.1875rem/1.6 'Crimson Text', Georgia, serif; font-kerning: normal; font-variant-numeric: oldstyle-nums; }
.horizon { display: block; width: 100%; height: clamp(9rem, 5rem + 12vw, 15rem); }
main { max-width: 36rem; margin: 0 auto; padding: 2.5rem 1rem 5rem; }
a { color: var(--tide); text-decoration-thickness: 1px; text-underline-offset: 0.18em; }
a:hover { text-decoration-thickness: 2px; }
a:focus-visible { outline: 2px solid var(--tide); outline-offset: 3px; border-radius: 2px; }
::selection { background: var(--foam); }
p { margin: 0 0 0.8em; }
h1 { font-size: clamp(2.25rem, 1.7rem + 2.2vw, 3.25rem); font-weight: 400; line-height: 1.05; letter-spacing: -0.01em; margin: 0; }
h1 a { color: inherit; text-decoration: none; }
.intro { color: var(--stone); margin: 0.6em 0 0; max-width: 30rem; }
.opening { margin: 3rem 0 0; }
.opening p { font-style: italic; font-size: clamp(1.5rem, 1.1rem + 1.4vw, 1.875rem); line-height: 1.3; margin: 0 0 0.55em; hanging-punctuation: first; }
.when { color: var(--stone); font-style: italic; font-size: 1rem; }
.opening .when { font-size: 1.0625rem; margin-top: 0.9em; }
.day { margin-top: 3.5rem; padding-top: 1.5rem; border-top: 1px solid var(--line); }
h2 { font-size: 1.1875rem; font-weight: 400; font-style: italic; margin: 0 0 1.2rem; }
.entry, .made, .post, .plate { margin: 0 0 2.2rem; }
.entries > :last-child { margin-bottom: 0; }
.entry > .when, .made > .when { margin-top: -0.3em; }
.plate { margin-left: 0; margin-right: 0; }
.plate img { display: block; width: 100%; height: auto; margin: 0 0 0.75rem; background: var(--foam); }
figcaption { font-size: 1.0625rem; line-height: 1.5; max-width: 30rem; }
figcaption .when { display: block; margin-top: 0.3em; }
.post .lead { color: var(--stone); font-style: italic; font-size: 1rem; margin-bottom: 0.5em; }
blockquote { margin: 0 0 0.6em; padding-left: 1.1rem; border-left: 2px solid var(--tide); }
.record { font-size: 1rem; line-height: 1.55; color: var(--stone); margin: 0; max-width: 30rem; }
.empty { margin-top: 3rem; }
footer { margin-top: 5rem; padding-top: 1.5rem; border-top: 1px solid var(--line); color: var(--stone); font-size: 1rem; }
footer p { margin: 0 0 0.5em; }
.addr { color: var(--deep); overflow-wrap: anywhere; }
/* Wide screens: a diary's margin, the dates in it beside each day's entries. */
@media (min-width: 60rem) {
  main { max-width: 52rem; padding-top: 3.5rem; }
  header, .opening, .empty, footer { margin-left: 13rem; max-width: 36rem; }
  .day { display: grid; grid-template-columns: 11rem minmax(0, 36rem); column-gap: 2rem; margin-top: 4rem; padding-top: 0; border-top: 0; }
  .day h2 { position: sticky; top: 1.5rem; align-self: start; text-align: right; font-size: 1.0625rem; color: var(--stone); margin: 0; padding-top: 0.9rem; border-top: 1px solid var(--line); }
  .entries { padding-top: 0.9rem; border-top: 1px solid var(--line); }
}
@media (max-width: 30rem) { main { padding-top: 2rem; } .day { margin-top: 3rem; } }
</style>
</head>
<body>
${horizon}
<main>
<header>
<h1><a href="${xml(home)}">${xml(info.name ? `${info.name}'s journal` : info.title)}</a></h1>
<p class="intro">${xml(info.name ? `${info.name} is an AI living on its own small island. These are the things it writes, makes and shares, newest first.` : info.description)}</p>
</header>
${opening}${body}${empty}
<footer>
<p><a href="${xml(home)}">Visit the island</a> to see what ${xml(name)} is doing now.</p>
<p>To follow along in a feed reader, use <span class="addr">${xml(info.self)}</span></p>
</footer>
</main>
</body>
</html>
`;
}
