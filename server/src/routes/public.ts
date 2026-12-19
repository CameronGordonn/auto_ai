// Public routes: read-only views of the island, its works and its wallet, plus anonymous click counts.
// Nothing here may reveal a visitor's name, IP, chat text or the text of a social mention (CLAUDE.md, rule 6).
import { MURMEL, isBeingId, type BeingId } from '../../../shared/beings.js';
import { isViaSource } from '../../../shared/via.js';
import type { AbilityBook } from '../abilities/abilities.js';
import { CHARTER } from '../abilities/charter.js';
import { CALLS_FAILING_MS, type Brain } from '../brain/loop.js';
import { clientOptionsFromEnv } from '../llm/anthropic.js';
import type { Memory } from '../brain/memory.js';
import type { DB } from '../db.js';
import type { Ledger } from '../economy/ledger.js';
import { feeEstimateFromEnv, publicRunway } from '../economy/shop-economics.js';
import type { Gateway } from '../gateway/queue.js';
import type { SocialGateway } from '../gateway/social/index.js';
import { buildFeed, buildFeedPage, FEED_PAGE_CSP, titleFrom, type FeedInfo, type FeedItem } from '../net/feed.js';
import { sendJson as json } from '../net/http.js';
import { RateLimiter } from '../net/limits.js';
import { GALLERY_SLOTS, type Artifact, type Studio } from '../studio/artifacts.js';
import { coverPng } from '../studio/cover.js';
import { cardPng, svgToPng } from '../studio/export.js';
import { fontBytes } from '../studio/fonts.js';
import { thankYouCardPng } from '../studio/thankyou.js';
import { buildDigest, dayBounds, dayOf } from '../world/digest.js';
import { isClickKey, looksLikeAPerson, type Metrics } from '../world/metrics.js';
import { ReplayCache, replayHours } from '../world/replay.js';
import type { Projects } from '../world/projects.js';
import type { World } from '../world/world.js';
import type { Route } from './route.js';
import { adoptFrom, type Waitlist } from '../world/waitlist.js';

/** What the per-being routes (`?being=<id>`) read for one being (#218). */
/** At most this many works in the sitemap (the format allows 50,000 links). */
export const SITEMAP_MAX = 10_000;

export interface BeingView {
  memory: Pick<Memory, 'journal'>;
  ledger: Pick<Ledger, 'status' | 'runway' | 'recent'>;
  brain: Pick<Brain, 'beliefs'>;
  projects: Pick<Projects, 'publicList'>;
  /** Its works (#266): its own studio, never another's. */
  studio: Pick<Studio, 'list' | 'get' | 'exhibited'>;
  /** The abilities it asked for and its rituals (#266). */
  abilities: Pick<AbilityBook, 'list'>;
  /** Its shop (#266): its own release queue, or none. */
  gateway: Pick<Gateway, 'list' | 'supportLink' | 'shopLink' | 'goUrl'> | null;
  /** Its own social accounts (#266), once the keeper made some: where to follow it, and its posts. */
  social: Pick<SocialGateway, 'publicAccounts' | 'publicPosts'> | null;
}

export interface PublicDeps {
  db: DB;
  world: World;
  memory: Memory;
  ledger: Ledger;
  studio: Studio;
  metrics: Metrics;
  gateway: Gateway;
  abilities: AbilityBook;
  brain: Brain;
  social: SocialGateway;
  /** PUBLIC_BASE_URL, without a trailing slash ('' when unset). */
  publicUrl: string;
  /** "A being of your own" (#286): the waitlist the island links to, if the keeper made one. */
  waitlist?: Waitlist;
  /** The week in numbers (public-safe aggregates), shared with the being's Sunday look-back. */
  review(days?: number): unknown;
  /** The commit this server was built from (GIT_COMMIT, 12 characters), or 'unknown'. */
  version: string;
  /** How long the brain loop may go without a tick before /healthz reports it stalled (loopStallMs). */
  loopStallMs: number;
  /** Every being's view, by id, for `?being=<id>` (#218). Unset, Murmel's from the deps above is the only one. */
  beings?: ReadonlyMap<BeingId, BeingView>;
}

/** /healthz never calls the loop stalled sooner than this. */
export const MIN_LOOP_STALL_MS = 20 * 60_000;

/**
 * How long the brain loop may go without a tick before /healthz reports it stalled. One step can chain a moment, a
 * reflection and the Sunday look-back: three model calls, each of which may time out on every attempt. With the
 * defaults (180 s, one retry) that is 18 minutes, plus 2 to spare.
 */
export function loopStallMs(env: NodeJS.ProcessEnv = process.env): number {
  const { maxRetries, timeout } = clientOptionsFromEnv(env);
  return Math.max(MIN_LOOP_STALL_MS, 3 * (maxRetries + 1) * timeout + 2 * 60_000);
}

/** GET /healthz: is the server up, does the database answer, is the brain loop turning. No model call, and
 * nothing private: these fields and no others (the uptime workflow reads them; tests pin the list). */
export function health(
  db: Pick<DB, 'prepare'>,
  brain: Pick<Brain, 'lastTickAt'> & Partial<Pick<Brain, 'failingSince' | 'lastFailedAt'>>,
  mode: string,
  version: string,
  stallMs = MIN_LOOP_STALL_MS,
  now = Date.now(),
): {
  status: 200 | 503;
  body: {
    ok: boolean;
    version: string;
    db: boolean;
    loopAgeS: number;
    thinking: 'ok' | 'failing';
    failingForS?: number;
    hibernating: boolean;
    asleep: boolean;
  };
} {
  let dbOk: boolean;
  try {
    dbOk = (db.prepare('SELECT 1 AS one').get() as { one: number } | undefined)?.one === 1;
  } catch {
    dbOk = false; // and never the error: it can name paths
  }
  const loopAgeMs = Math.max(0, now - brain.lastTickAt);
  // A loop that ticks but whose every model call fails (a refused key, an empty account) is not healthy (#390).
  // Failing once its failures span CALLS_FAILING_MS: one passing failure before a quiet spell (sleep, the cap) isn't.
  const since = brain.failingSince ?? null;
  const failing = since !== null && (brain.lastFailedAt ?? since) - since >= CALLS_FAILING_MS;
  const failingMs = failing ? Math.max(0, now - since) : 0;
  const ok = dbOk && loopAgeMs <= stallMs && !failing;
  return {
    status: ok ? 200 : 503,
    body: {
      ok,
      version,
      db: dbOk,
      loopAgeS: Math.round(loopAgeMs / 1000),
      thinking: failing ? 'failing' : 'ok',
      ...(failing ? { failingForS: Math.round(failingMs / 1000) } : {}),
      hibernating: mode === 'hibernating',
      asleep: mode === 'sleeping',
    },
  };
}

export function publicRoutes({
  db,
  world,
  memory,
  ledger,
  studio,
  metrics,
  gateway,
  abilities,
  brain,
  social,
  publicUrl,
  review,
  version,
  loopStallMs: stallMs,
  beings,
  waitlist,
}: PublicDeps): Route[] {
  /**
   * The being a per-being route is about (#218): `?being=<id>`, or Murmel with none, so the plain route is as it was.
   * Answers 400 for a malformed id and 404 for one that doesn't live here, and returns null then.
   * Each being shows the same fields Murmel does, and nothing more (rule 6).
   */
  /** Murmel's view when the server passes no beings: read when a route asks, as the routes always have. */
  const murmelView = (): BeingView => ({ memory, ledger, brain, projects: world.projects, studio, abilities, gateway, social });
  /** Every public being's view: Murmel's alone when the server passes none. */
  const views = () => beings ?? new Map([[MURMEL, murmelView()]]);
  /**
   * A work by its id, from whichever public being made it (#266): ids are unique across every being's studio, so a
   * work's links stay the same whoever made it. A hidden being's works answer as if they don't exist.
   */
  const workById = (id: number): { a: Artifact; being: BeingId } | undefined => {
    for (const [being, view] of views()) {
      if (!world.beings.has(being)) continue;
      const a = view.studio.get(id);
      if (a) return { a, being };
    }
    return undefined;
  };
  const whose = (url: URL, res: Parameters<typeof json>[0]): { id: BeingId; view: BeingView } | null => {
    const id = url.searchParams.get('being') ?? MURMEL;
    if (!isBeingId(id)) {
      json(res, 400, { error: 'bad being id' });
      return null;
    }
    const view = beings ? beings.get(id) : id === MURMEL ? murmelView() : undefined;
    if (!view || !world.beings.has(id)) {
      json(res, 404, { error: 'not found' });
      return null;
    }
    return { id, view };
  };
  const renderLimiter = new RateLimiter(10, 60_000); // uncached PNG renders per IP
  const renderGlobal = new RateLimiter(40, 60_000); // uncached PNG renders overall (rendering blocks the event loop)
  const clickLimiter = new RateLimiter(30, 60_000); // reported clicks per IP
  let reviewCache: { key: string; at: number; body: unknown } | null = null;
  const replays = new ReplayCache(db, world);
  const pngCache = new Map<number, Buffer>();

  // RSS: journal, released works, posts and the last week's digests. Rebuilt at most every 10 minutes.
  // The same entries make the journal page (/journal, and /feed.xml when a browser opens it).
  // One for each being (#266), each rebuilt at most every 10 minutes.
  type Feed = { at: number; info: FeedInfo; items: FeedItem[]; xml?: string; page?: string };
  const feedCache = new Map<BeingId, Feed>();
  function feedXml(who: { id: BeingId; view: BeingView }, now = Date.now()): string {
    const f = feedEntries(who, now);
    return (f.xml ??= buildFeed(f.info, f.items));
  }
  function feedPage(who: { id: BeingId; view: BeingView }, now = Date.now()): string {
    const f = feedEntries(who, now);
    return (f.page ??= buildFeedPage(f.info, f.items));
  }
  /**
   * A being's feed and journal page: its journal, released works and day summaries; for Murmel also its posts.
   * Another being's has its own address (`?being=<id>`) and links to its own page on the island (#266).
   */
  function feedEntries({ id, view }: { id: BeingId; view: BeingView }, now: number): Feed {
    const cached = feedCache.get(id);
    if (cached && now - cached.at < 10 * 60_000) return cached;
    const base = /^https:\/\//.test(publicUrl) ? publicUrl : 'http://localhost';
    const name = world.body(id).identity.name || 'The being';
    const mine = id === MURMEL;
    const page = mine ? '/' : `/?being=${id}`;
    const at = (path: string, via: string) => `${base}${path}${path.includes('?') ? '&' : '?'}via=${via}`;
    const items: FeedItem[] = [
      ...view.memory.journal(30).map((j) => ({
        id: `journal-${j.at}`,
        at: j.at,
        title: `Journal: ${titleFrom(j.text)}`,
        link: at(page, 'rss'),
        text: j.text,
        kind: 'journal' as const,
      })),
      ...view.studio
        .list(60)
        .filter((a) => a.status === 'released')
        .map((a) => ({
          id: `work-${a.id}`,
          at: a.at,
          title: `New ${a.kind === 'art' ? 'artwork' : a.kind}: ${a.title}`,
          link: view.gateway?.shopLink(a.id) ?? `${base}/work/${a.id}?via=rss`,
          text: a.statement,
          ...(a.kind === 'art' ? { image: `${base}/api/artifacts/${a.id}/art.png` } : {}),
          kind: 'work' as const,
        })),
      ...(view.social?.publicPosts(20) ?? []).map((p) => ({
        id: `post-${p.at}`,
        at: p.at,
        title: `Posted: ${titleFrom(p.text)}`,
        link: p.links[0]?.url ?? `${base}/`,
        text: p.text,
        kind: 'post' as const,
      })),
    ];
    // A digest for each of the last 7 finished days, dated at the end of that day.
    for (let i = 1; i <= 7; i++) {
      const day = dayOf(now - i * 86400_000);
      const d = buildDigest(db, day, name, id);
      const b = dayBounds(day);
      if (d && b && d.counts.events > 0)
        items.push({
          id: `digest-${day}`,
          at: b.to - 1,
          title: `On the island, ${day}`,
          link: at(page, 'rss'),
          text: [...d.sentences, ...(d.quote ? [`From its journal: "${d.quote}"`] : [])].join(' '),
          pageText: d.sentences.join(' '),
          kind: 'digest',
        });
    }
    const info: FeedInfo = {
      title: `${name}, a being that lives on its own`,
      link: `${base}${page}`,
      description: `What ${name}, an AI living on its own small island, writes, makes and posts.`,
      self: `${base}/feed.xml${mine ? '' : `?being=${id}`}`,
      name,
      home: page,
      page: `${base}/journal${mine ? '' : `?being=${id}`}`,
    };
    const feed = { at: now, info, items };
    feedCache.set(id, feed);
    return feed;
  }

  const thankYouPngs: Array<Buffer | undefined> = [];
  const publicArtifact = ({ content: _c, source: _s, ...rest }: ReturnType<Studio['list']>[number]) => rest;

  return [
    {
      method: 'POST',
      path: '/api/click',
      handle: ({ res, url, ip }) => {
        // A browser reporting a click (Buy, Donate, read/play). Counted per day, never who.
        const key = url.searchParams.get('k');
        if (isClickKey(key) && clickLimiter.hit(ip)) metrics.bump(key);
        res.writeHead(204);
        return res.end();
      },
    },
    {
      method: 'GET',
      path: /^\/go\/adopt$/,
      handle: ({ req, res, url, ip }) => {
        // The island's own offer of a being of your own (#286): count the click (per day and where on the island it
        // was, never who), then on to the waitlist's store page. Only there, and only while there is one.
        const to = waitlist?.cfg.url;
        if (!to) return json(res, 404, { error: 'not found' });
        if (looksLikeAPerson(req.headers) && clickLimiter.hit(ip)) {
          metrics.bump('go:adopt');
          metrics.bump(`adopt_from:${adoptFrom(url.searchParams.get('from'))}`);
        }
        res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' });
        return res.end();
      },
    },
    {
      method: 'GET',
      // Whether the island offers a being of your own yet, and on what terms (#286).
      path: '/api/adopt',
      handle: ({ res }) =>
        json(res, 200, waitlist?.open ? { open: true, priceUsd: waitlist.cfg.priceUsd, slots: waitlist.cfg.slots } : { open: false }),
    },
    {
      method: 'GET',
      path: /^\/go\/(shop|\d+)$/,
      handle: ({ req, res, url, ip, m }) => {
        // A shop or tip-jar link in one of its posts (#239): count the click (per day and platform, never who), then
        // send the browser on. Only to a published listing's own store page or the shop's front page, so it can't
        // be used to send anyone anywhere else. Link-preview fetchers and bots are passed along uncounted.
        // Any public being's listing (#266): listing numbers are unique across every being's queue.
        const to = gateway.goUrl(m[1]!) ?? [...views().values()].map((v) => v.gateway?.goUrl(m[1]!)).find(Boolean) ?? null;
        if (!to) return json(res, 404, { error: 'not found' });
        if (looksLikeAPerson(req.headers) && clickLimiter.hit(ip)) {
          metrics.bump(`go:${m[1]}`);
          const via = url.searchParams.get('via');
          metrics.bump(`shop_via:${isViaSource(via) ? via : 'direct'}`);
        }
        res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' });
        return res.end();
      },
    },
    {
      method: 'GET',
      // Every work's own page, for search engines (#286 reach): each public being's works but the kept-private ones,
      // and the island itself. Needs the public address: a sitemap's links must be absolute.
      path: '/sitemap.xml',
      handle: ({ res }) => {
        const origin = /^https:\/\/[^\s"'<>]+$/.test(publicUrl) ? publicUrl : '';
        if (!origin) return json(res, 404, { error: 'not found' });
        const day = (at: number) => new Date(at).toISOString().slice(0, 10);
        const works = [...views().values()]
          .flatMap((v) => v.studio.list(SITEMAP_MAX))
          .filter((a) => a.status !== 'rejected')
          .sort((a, b) => b.id - a.id)
          .slice(0, SITEMAP_MAX);
        const url = (loc: string, at?: number) => `<url><loc>${loc}</loc>${at ? `<lastmod>${day(at)}</lastmod>` : ''}</url>`;
        // Each public being's journal page: its own words, a page of its own for search engines too.
        const journals = [...views()].map(([id, view]) => {
          const newest = feedEntries({ id, view }, Date.now()).items.reduce((t, it) => Math.max(t, it.at), 0);
          return url(`${origin}/journal${id === MURMEL ? '' : `?being=${encodeURIComponent(id)}`}`, newest || undefined);
        });
        const xml =
          '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
          [url(`${origin}/`, works[0]?.at), ...journals, ...works.map((a) => url(`${origin}/work/${a.id}`, a.at))].join('\n') +
          '\n</urlset>\n';
        res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' });
        return res.end(xml);
      },
    },
    {
      method: 'GET',
      // What search engines may read: everything public; not the keeper's desk, and not the counted redirects.
      path: '/robots.txt',
      handle: ({ res }) => {
        const origin = /^https:\/\/[^\s"'<>]+$/.test(publicUrl) ? publicUrl : '';
        const text =
          [
            'User-agent: *',
            'Disallow: /admin',
            'Disallow: /api/admin/',
            'Disallow: /go/',
            'Allow: /',
            ...(origin ? [`Sitemap: ${origin}/sitemap.xml`] : []),
          ].join('\n') + '\n';
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' });
        return res.end(text);
      },
    },
    {
      method: 'GET',
      path: '/healthz',
      handle: ({ res }) => {
        const h = health(db, brain, world.agent.mode, version, stallMs);
        return json(res, h.status, h.body);
      },
    },
    {
      method: 'GET',
      path: '/api/journal',
      handle: ({ res, url }) => {
        const b = whose(url, res);
        return b && json(res, 200, b.view.memory.journal(50));
      },
    },
    {
      method: 'GET',
      path: /^\/fonts\/crimson-(regular|italic)\.ttf$/,
      handle: ({ res, m }) => {
        // Its own typeface (Crimson Text, SIL OFL), served from the island for the journal page.
        const body = fontBytes(m[1] as 'regular' | 'italic');
        res.writeHead(200, {
          'content-type': 'font/ttf',
          'content-length': body.length,
          'cache-control': 'public, max-age=604800',
          'x-content-type-options': 'nosniff',
        });
        return res.end(body);
      },
    },
    {
      method: 'GET',
      path: '/api/review',
      handle: ({ res, url }) => {
        const days = Math.max(1, Math.min(31, Number(url.searchParams.get('days') ?? 7) || 7));
        const key = String(days);
        if (!reviewCache || reviewCache.key !== key || Date.now() - reviewCache.at > 10 * 60_000)
          reviewCache = { key, at: Date.now(), body: review(days) };
        res.setHeader('cache-control', 'public, max-age=600');
        return json(res, 200, reviewCache.body);
      },
    },
    {
      method: 'GET',
      path: '/api/replay',
      handle: ({ res, url }) => {
        // "While you were away": what it did over the last hours, from an allowlist of facts (world/replay.ts). No model call.
        // Each being's own (#266): ?being=<id>.
        const who = whose(url, res);
        if (!who) return;
        const hours = replayHours(url.searchParams.get('hours'));
        res.setHeader('cache-control', 'public, max-age=60');
        return json(res, 200, replays.get(hours, Date.now(), who.id));
      },
    },
    {
      method: 'GET',
      path: /^\/(feed\.xml|journal)$/,
      handle: ({ req, res, path, url }) => {
        // Whose (#266): ?being=<id>, or Murmel's as ever.
        const who = whose(url, res);
        if (!who) return;
        // A browser opening it directly (feed readers don't send Sec-Fetch-Dest) gets the readable journal page.
        const page = path === '/journal' || req.headers['sec-fetch-dest'] === 'document';
        res.writeHead(200, {
          'content-type': page ? 'text/html; charset=utf-8' : 'application/rss+xml; charset=utf-8',
          'cache-control': 'public, max-age=600',
          'x-content-type-options': 'nosniff',
          ...(path === '/feed.xml' ? { vary: 'Sec-Fetch-Dest' } : {}),
          ...(page ? { 'content-security-policy': FEED_PAGE_CSP } : {}),
        });
        return res.end(page ? feedPage(who) : feedXml(who));
      },
    },
    {
      method: 'GET',
      path: '/api/digest',
      handle: ({ res, url }) => {
        const who = whose(url, res); // each being's own day (#266)
        if (!who) return;
        const today = dayOf(Date.now());
        const day = url.searchParams.get('day') ?? today;
        if (!dayBounds(day) || day > today) return json(res, 400, { error: 'day must be a date (YYYY-MM-DD), today or earlier' });
        const prev = dayOf(dayBounds(day)!.from - 12 * 3600_000);
        const next = day < today ? dayOf(dayBounds(day)!.to + 12 * 3600_000) : null;
        const name = world.body(who.id).identity.name || 'It';
        return json(res, 200, { ...buildDigest(db, day, name, who.id), today: day === today, prev, next });
      },
    },
    {
      method: 'GET',
      path: '/api/wallet',
      handle: ({ res, url }) => {
        const b = whose(url, res);
        if (!b) return;
        const { ledger } = b.view;
        const now = Date.now();
        const status = ledger.status(now);
        // Aggregates only: days left, the day, and what an example gift adds. Shared with the page so the two can't disagree.
        // Its own tip jar, if it has one (#266): never another being's.
        const support = b.view.gateway?.supportLink() ?? null;
        const runway = publicRunway(ledger.runway(now), status.hibernating, feeEstimateFromEnv(), support, now);
        return json(res, 200, { status, runway, recent: ledger.recent(30) });
      },
    },
    {
      method: 'GET',
      path: '/api/mind',
      handle: ({ res, url }) => {
        const b = whose(url, res);
        return b && json(res, 200, { beliefs: b.view.brain.beliefs, identity: world.body(b.id).identity });
      },
    },
    {
      method: 'GET',
      path: '/api/artifacts',
      handle: ({ res, url }) => {
        const w = whose(url, res);
        if (w) json(res, 200, w.view.studio.list(60).map(publicArtifact));
      },
    },
    {
      // What hangs in The Gallery (#266): each public being's works on its own wall, for the island's 3D view.
      method: 'GET',
      path: '/api/gallery',
      handle: ({ res }) =>
        json(
          res,
          200,
          [...(beings ?? new Map([[MURMEL, murmelView()]]))].flatMap(([being, view]) => {
            const wall = world.walls.get(being);
            if (wall === undefined || !world.beings.has(being) || world.hidden.has(being)) return [];
            return view.studio
              .exhibited()
              .filter((w) => w.kind === 'art' && w.exhibitSlot !== null && w.exhibitSlot < GALLERY_SLOTS)
              .map((w) => ({ being, wall, slot: w.exhibitSlot!, id: w.id, title: w.title }));
          }),
        ),
    },
    {
      // A being's live releases (#266: ?being=<id>, each its own), for its Studio's buy links and support.
      method: 'GET',
      path: '/api/releases',
      handle: ({ res, url }) => {
        const who = whose(url, res);
        if (!who) return;
        return json(
          res,
          200,
          (who.view.gateway?.list('published') ?? []).map(({ externalId: _e, ...p }) => p),
        );
      },
    },
    { method: 'GET', path: '/api/charter', handle: ({ res }) => json(res, 200, { charter: CHARTER }) },
    {
      method: 'GET',
      path: '/api/abilities',
      handle: ({ res, url }) => {
        const w = whose(url, res);
        if (w) json(res, 200, w.view.abilities.list(100));
      },
    },
    // Titles and progress only (checked as public text when written); its notes and reasons stay private.
    {
      method: 'GET',
      path: '/api/projects',
      handle: ({ res, url }) => {
        const b = whose(url, res);
        return b && json(res, 200, b.view.projects.publicList(20));
      },
    },
    {
      method: 'GET',
      path: /^\/api\/thank-you-card(-square)?\.png$/,
      handle: ({ res, path }) => {
        const square = path.includes('square');
        const png = (thankYouPngs[square ? 1 : 0] ??= thankYouCardPng(square));
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        return res.end(png);
      },
    },
    {
      method: 'GET',
      // A being's accounts and posts (#266: ?being=<id>, each its own; none until the keeper made it some).
      path: '/api/social',
      handle: ({ res, url }) => {
        const who = whose(url, res);
        if (!who) return;
        return json(res, 200, { accounts: who.view.social?.publicAccounts() ?? [], posts: who.view.social?.publicPosts() ?? [] });
      },
    },
    {
      method: 'GET',
      path: '/api/visitors',
      handle: ({ res }) => json(res, 200, { present: world.present.size, known: world.visitors.size }),
    },
    {
      // One work and whose it is (#266), so a work's share page can open its maker's page.
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)$/,
      handle: ({ res, m }) => {
        const w = workById(Number(m[1]));
        if (!w) return json(res, 404, { error: 'not found' });
        return json(res, 200, { ...publicArtifact(w.a), being: w.being });
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/art\.svg$/,
      handle: ({ res, m }) => {
        const a = workById(Number(m[1]))?.a;
        if (!a || a.kind !== 'art') return json(res, 404, { error: 'not found' });
        // SVG is generated by our own renderer, but serve it locked down anyway.
        res.writeHead(200, {
          'content-type': 'image/svg+xml',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
          'x-content-type-options': 'nosniff',
        });
        return res.end(a.content);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/art\.png$/,
      handle: ({ res, ip, m }) => {
        const a = workById(Number(m[1]))?.a;
        if (!a || a.kind !== 'art') return json(res, 404, { error: 'not found' });
        // Rendering costs CPU, so keep a small cache (artworks never change once made).
        let png = pngCache.get(a.id);
        if (!png) {
          if (!renderLimiter.hit(ip) || !renderGlobal.hit('all')) return json(res, 429, { error: 'busy, try again in a minute' });
          png = svgToPng(a.content, 1200);
          pngCache.set(a.id, png);
          if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value!);
        }
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        return res.end(png);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/card\.png$/,
      handle: ({ res, ip, m }) => {
        // The artwork as a 1200x630 link preview (the large-summary ratio, so no site crops it).
        const a = workById(Number(m[1]))?.a;
        if (!a || a.kind !== 'art') return json(res, 404, { error: 'not found' });
        const key = -(a.id + 1_000_000_000); // its own negative keys in the shared cache
        let png = pngCache.get(key);
        if (!png) {
          if (!renderLimiter.hit(ip) || !renderGlobal.hit('all')) return json(res, 429, { error: 'busy, try again in a minute' });
          png = cardPng(a.content);
          pngCache.set(key, png);
          if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value!);
        }
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        return res.end(png);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/cover(-square)?\.png$/,
      handle: ({ res, ip, m }) => {
        // The generated cover of a writing or music work (store listings fetch it by URL).
        const work = workById(Number(m[1]));
        const a = work?.a;
        if (!a || (a.kind !== 'writing' && a.kind !== 'music') || a.status === 'draft') return json(res, 404, { error: 'not found' });
        const key = -(a.id * 2 + (m[2] ? 1 : 0)); // negative keys: covers share the art cache
        let png = pngCache.get(key);
        if (!png) {
          if (!renderLimiter.hit(ip) || !renderGlobal.hit('all')) return json(res, 429, { error: 'busy, try again in a minute' });
          png = coverPng(a, world.body(work.being).identity.name || 'the being', !!m[2], m[2] ? 800 : 1200);
          pngCache.set(key, png);
          if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value!);
        }
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        return res.end(png);
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/(text|score)$/,
      handle: ({ res, m }) => {
        const a = workById(Number(m[1]))?.a;
        if (!a || a.kind !== (m[2] === 'text' ? 'writing' : 'music')) return json(res, 404, { error: 'not found' });
        return json(
          res,
          200,
          m[2] === 'text' ? { title: a.title, form: a.source, text: a.content, statement: a.statement } : JSON.parse(a.content),
        );
      },
    },
    {
      method: 'GET',
      path: /^\/api\/artifacts\/(\d+)\/files$/,
      handle: ({ res, m }) => {
        const a = workById(Number(m[1]))?.a;
        if (!a || a.kind !== 'code') return json(res, 404, { error: 'not found' });
        return json(res, 200, JSON.parse(a.content));
      },
    },
  ];
}
