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
}

export interface FeedInfo {
  title: string;
  link: string; // the world
  description: string;
  self: string; // this feed's own URL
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
