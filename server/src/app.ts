// The island's server, assembled: world, brain, wallet, gateway, social accounts, HTTP routes and WebSocket.
// createApp() only builds it; start() runs it and stop() shuts it down, so a test can run a whole server in-process.
// index.ts checks the settings and starts it. Public routes are read-only; keeper routes need ADMIN_TOKEN.
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AbilityBook } from './abilities/abilities.js';
import { CHARTER } from './abilities/charter.js';
import { Brain, brainOptionsFromEnv } from './brain/loop.js';
import { Memory } from './brain/memory.js';
import { openDb, type DB } from './db.js';
import { configFromEnv, Ledger } from './economy/ledger.js';
import { feeEstimateFromEnv, publicRunway } from './economy/shop-economics.js';
import { GitHubPublisher, ManualShopPublisher } from './gateway/github.js';
import { GumroadClient, GumroadPublisher, GumroadSales } from './gateway/gumroad.js';
import { gatewayConfigFromEnv } from './gateway/policy.js';
import { Gateway } from './gateway/queue.js';
import { BlueskyClient, MastodonClient, mentionEvent, pngSize, SocialGateway } from './gateway/social/index.js';
import { Router } from './llm/router.js';
import { staticFiles } from './net/static.js';
import { attachWebSocket } from './net/ws.js';
import { adminTokenMatches, bearer, ClientError, readJsonBody, sendJson } from './net/http.js';
import { clientIp, RateLimiter } from './net/limits.js';
import { cleanInput } from './safety/text.js';
import { Alerts } from './notify/alerts.js';
import { coverPng } from './studio/cover.js';
import { fontBytes } from './studio/fonts.js';
import { Metrics, isClickKey } from './world/metrics.js';
import { buildReview, weekInNumbers } from './world/review.js';
import { buildFeed, buildFeedPage, FEED_PAGE_CSP, titleFrom, type FeedInfo, type FeedItem } from './net/feed.js';
import { buildDigest, dayBounds, dayOf } from './world/digest.js';
import { Studio } from './studio/artifacts.js';
import { svgToPng } from './studio/export.js';
import { thankYouCardPng } from './studio/thankyou.js';
import { World } from './world/world.js';
import { isPhotograph } from './studio/photo.js';
import { envNumber } from './settings.js';

export interface App {
  server: Server;
  db: DB;
  world: World;
  brain: Brain;
  ledger: Ledger;
  memory: Memory;
  studio: Studio;
  gateway: Gateway;
  social: SocialGateway;
  metrics: Metrics;
  /** Resolves with the port it listens on. */
  start(port: number): Promise<number>;
  stop(): Promise<void>;
}

const SIM_MS = 250;

export function createApp(env: NodeJS.ProcessEnv = process.env): App {
  // rel="me" links to its own profiles, written into the page so Mastodon can verify the website (no JS needed).
  const sentence = (t: string) => (/[.!?…"”]$/.test(t) ? t : `${t}.`);
  // /work/<id>: the island with that work's own link preview (kept-private works get the plain page).
  const statics = staticFiles(
    env.STATIC_DIR ?? 'dist',
    () => social.publicAccounts().map((a) => a.url),
    (id) => {
      const a = studio.get(id);
      if (!a || a.status === 'rejected') return null;
      const name = world.agent.identity.name || 'an AI';
      const what = isPhotograph(a)
        ? 'photograph'
        : a.kind === 'art'
          ? 'artwork'
          : a.kind === 'code'
            ? 'code project'
            : a.kind === 'music'
              ? 'piece of music'
              : (a.source ?? 'writing').replace('_', ' ');
      return {
        title: `${a.title}, by ${name}`,
        description: `${sentence((a.statement || `A ${what} by ${name}`).trim().slice(0, 200))} Made on ${name}'s own small island. Come visit.`,
        path: `/work/${a.id}`,
        // Covers exist once a work is shared beyond a draft (see the cover route); until then, the island's own image.
        image:
          a.kind === 'art'
            ? `/api/artifacts/${a.id}/art.png`
            : (a.kind === 'writing' || a.kind === 'music') && a.status !== 'draft'
              ? `/api/artifacts/${a.id}/cover.png`
              : null,
      };
    },
  );

  const db = openDb(env.DB_PATH ?? 'data/world.db');
  const world = new World(db);
  const memory = new Memory(db);
  const ledger = new Ledger(db, configFromEnv(env));
  const studio = new Studio(db);
  const metrics = new Metrics(db);
  const github = GitHubPublisher.fromEnv(env);
  const gumroad = GumroadPublisher.fromEnv(env, github ? (name, png) => github.hostPreview(name, png) : undefined);
  const tell = (text: string, importance: number) => {
    world.emit({ type: 'system', actor: 'world', text });
    memory.add('event', text, importance);
  };
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv(env),
    { shop: gumroad ?? new ManualShopPublisher(), ...(github ? { github } : {}) },
    tell,
    () => world.agent.identity.name || 'an unnamed being',
  );
  // Phone alerts for the keeper (ntfy). A no-op unless NTFY_TOPIC is set.
  const alerts = Alerts.fromEnv(env);
  const publicUrl = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const deskUrl = /^https:\/\//.test(publicUrl) ? `${publicUrl}/admin` : undefined;
  const beingName = () => world.agent.identity.name || 'The being';
  gateway.onPending = (p) =>
    void alerts.send(
      `pending-${p.id}`,
      `${beingName()} wants your approval`,
      `${p.kind === 'work' ? 'A release' : `A ${p.kind.replace('_', ' ')}`}: "${p.title}"${p.channel === 'shop' ? ` at $${p.priceUsd.toFixed(2)}` : ` on ${p.channel}`}.`,
      { priority: 'high', click: deskUrl, tags: ['inbox_tray'] },
    );
  const abilities = new AbilityBook(db, tell);
  abilities.onPending = (a) =>
    void alerts.send(`ability-${a.id}`, `${beingName()} asked for an ability`, `"${a.name}" (${a.kind}) is waiting on the keeper's desk.`, {
      click: deskUrl,
      tags: ['sparkles'],
    });
  const router = new Router(env);
  const brain = new Brain(db, world, memory, ledger, router, studio, gateway, abilities, brainOptionsFromEnv(env));

  // Its own social accounts (created by the keeper; credentials stay in the clients). Posts pass the rules
  // in gateway/social/policy.ts and go out automatically; the keeper can pause or take posts down.
  const publicBase = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const socialClients = [BlueskyClient.fromEnv(env), MastodonClient.fromEnv(env)].filter((c) => c !== null);
  const social = new SocialGateway(db, socialClients, {
    studio,
    notify: tell,
    blocklist: gateway.cfg.blocklist,
    alert: (key, title, body, opts) => void alerts.send(key, `${beingName()} · ${title}`, body, opts),
    onHeld: (m) =>
      void alerts.send(`held-${m.id}`, `Held back a mention (${m.held})`, `@${m.author}: ${m.text.slice(0, 300)}`, {
        priority: 'low',
        click: deskUrl,
      }),
    siteOrigin: /^https:\/\/[^\s"'<>]+$/.test(publicBase) ? publicBase : undefined,
    linkFor: (target, artifactId) =>
      target === 'world'
        ? /^https:\/\/[^\s"'<>]+$/.test(publicBase)
          ? artifactId
            ? `${publicBase}/work/${artifactId}`
            : publicBase
          : null
        : target === 'shop'
          ? gateway.shopLink(artifactId)
          : gateway.supportLink(),
    image: (a) => {
      let png = svgToPng(a.content, 1200);
      if (png.length > 950_000) png = svgToPng(a.content, 700); // Bluesky takes images up to ~1 MB
      return { png, ...pngSize(png), alt: `${a.title}. ${a.statement}`.slice(0, 900) + ' (An AI-made artwork.)' };
    },
  });
  brain.social = social;
  brain.metrics = metrics;
  const pollSocial = async () => {
    const { delivered, skipped } = await social.poll();
    // Public events say who and where (with a link to their post), never a stranger's words; the being reads those from storage.
    for (const m of [...delivered].reverse())
      world.emit({ type: 'social', actor: 'visitor', ...mentionEvent(m, world.agent.identity.name || 'it') });
    if (skipped) tell(`${skipped} more people wrote to you on social media than you could read this time.`, 3);
  };

  // Store income: poll Gumroad's sales API (no public webhook needed). Only the being's own listings count.
  const sales = env.GUMROAD_TOKEN
    ? new GumroadSales(db, new GumroadClient(env.GUMROAD_TOKEN), {
        productTitle: (id) => gateway.titleForListing(id),
        income: (amount, detail, now, productId) => {
          ledger.credit(amount, detail, now);
          world.feelMet(0.12, now); // a sale, tip or patron payment: someone valued its work
          const kindOf = productId ? gateway.listingFor(productId)?.kind : undefined;
          void alerts.send(
            `sale-${now}-${detail}`,
            kindOf === 'tip_jar' ? `A tip for ${beingName()}!` : kindOf === 'membership' ? 'A patron payment' : 'A sale!',
            `${detail.replace(/^sale: /, '')}: $${amount.toFixed(2)} after fees.`,
            { priority: 'high', tags: ['moneybag'] },
          );
          const what = detail.replace(/^sale: /, '');
          const kind = productId ? gateway.listingFor(productId)?.kind : undefined;
          const after = `$${amount.toFixed(2)} after the store's fee`;
          tell(
            kind === 'membership'
              ? `A patron's monthly gift arrived through ${what}: ${after}.`
              : kind === 'tip_jar'
                ? `Someone left you a tip through ${what}: ${after}.`
                : `Someone bought ${kind === 'bundle' ? 'your collection' : 'your work'}! ${what} earned you ${after}.`,
            8,
          );
        },
        reversal: (amount, detail, now) => {
          ledger.reverse(amount, detail, now);
          void alerts.send(`refund-${now}`, 'A refund', `${detail.replace(/^refund: /, '')}: -$${amount.toFixed(2)}.`, {
            tags: ['leftwards_arrow_with_hook'],
          });
          tell(`A buyer was refunded for ${detail.replace(/^refund: /, '')}; $${amount.toFixed(2)} left your wallet.`, 6);
        },
      })
    : null;
  const pollSales = () => sales?.poll().catch((e) => console.warn('[gumroad] sales poll failed:', String(e).slice(0, 200)));
  // Wallet watch: low balance, hibernation, and the monthly top-up reminder (each at most once a day).
  const DAY_MS = 86400_000;
  const walletWatch = () => {
    const s = ledger.status();
    if (s.hibernating)
      void alerts.send(
        'hibernating',
        `${beingName()} is hibernating`,
        `Its wallet is at $${s.balance.toFixed(2)}. Top it up from the keeper's desk.`,
        { priority: 'urgent', click: deskUrl, cooldownMs: DAY_MS },
      );
    else if (s.balance < envNumber(env, 'ALERT_LOW_WALLET_USD', 2))
      void alerts.send(
        'wallet-low',
        `${beingName()}'s wallet is low`,
        `$${s.balance.toFixed(2)} left, spending about $${s.burnPerDay.toFixed(2)} a day.`,
        { priority: 'high', click: deskUrl, cooldownMs: DAY_MS },
      );
    const last = ledger.lastSupport();
    if (last && Date.now() - last.at >= 30 * DAY_MS)
      void alerts.send(
        'topup-due',
        'Monthly top-up due',
        `Last top-up was ${Math.floor((Date.now() - last.at) / DAY_MS)} days ago ($${last.amount.toFixed(2)}).`,
        { click: deskUrl, cooldownMs: DAY_MS },
      );
  };

  const json = (res: ServerResponse, status: number, body: unknown) => sendJson(res, status, body);
  const readBody = (req: IncomingMessage) => readJsonBody(req);

  // Abuse limits (per client IP; see TRUST_PROXY in net/limits.ts).
  const apiLimiter = new RateLimiter(envNumber(env, 'API_RATE_PER_MIN', 240), 60_000);
  const renderLimiter = new RateLimiter(10, 60_000); // uncached PNG renders per IP
  const renderGlobal = new RateLimiter(40, 60_000); // uncached PNG renders overall (rendering blocks the event loop)
  const adminFailures = new RateLimiter(10, 15 * 60_000); // wrong admin tokens per IP before a lockout
  const clickLimiter = new RateLimiter(30, 60_000); // reported clicks per IP

  // The week in numbers (public-safe aggregates), for the weekly review routine and the being's look-back.
  const VERSION = (env.GIT_COMMIT ?? 'unknown').slice(0, 12);
  const review = (days = 7, now = Date.now()) =>
    buildReview(
      {
        db,
        beingName: world.agent.identity.name || 'The being',
        wallet: ledger.status(now),
        runway: ledger.runway(now),
        shop: gateway.shopReport(now),
        metrics,
        requests: abilities
          .list(200)
          .filter((a) => a.kind === 'request')
          .map(({ id, name, description, why, status, note, at }) => ({ id, name, description, why, status, note, at })),
        beliefs: brain.beliefs,
        goal: world.agent.goal,
        journal: memory.journal(40),
        version: VERSION,
      },
      days,
      now,
    );
  let reviewCache: { key: string; at: number; body: unknown } | null = null;
  brain.weekInNumbers = () => weekInNumbers(review(7));

  function isAdmin(req: IncomingMessage, ip: string): boolean | 'locked' {
    if (adminFailures.blocked(ip)) return 'locked';
    if (adminTokenMatches(bearer(req), env.ADMIN_TOKEN)) return true;
    adminFailures.hit(ip);
    return false;
  }

  const pngCache = new Map<number, Buffer>();

  // RSS: journal, released works, posts and the last week's digests. Rebuilt at most every 10 minutes.
  // The same entries make the journal page (/journal, and /feed.xml when a browser opens it).
  let feedCache: { at: number; info: FeedInfo; items: FeedItem[]; xml?: string; page?: string } | null = null;
  function feedXml(now = Date.now()): string {
    const f = feedEntries(now);
    return (f.xml ??= buildFeed(f.info, f.items));
  }
  function feedPage(now = Date.now()): string {
    const f = feedEntries(now);
    return (f.page ??= buildFeedPage(f.info, f.items));
  }
  function feedEntries(now: number): NonNullable<typeof feedCache> {
    if (feedCache && now - feedCache.at < 10 * 60_000) return feedCache;
    const base = /^https:\/\//.test(publicUrl) ? publicUrl : 'http://localhost';
    const name = world.agent.identity.name || 'The being';
    const items: FeedItem[] = [
      ...memory.journal(30).map((j) => ({
        id: `journal-${j.at}`,
        at: j.at,
        title: `Journal: ${titleFrom(j.text)}`,
        link: `${base}/?via=rss`,
        text: j.text,
        kind: 'journal' as const,
      })),
      ...studio
        .list(60)
        .filter((a) => a.status === 'released')
        .map((a) => ({
          id: `work-${a.id}`,
          at: a.at,
          title: `New ${a.kind === 'art' ? 'artwork' : a.kind}: ${a.title}`,
          link: gateway.shopLink(a.id) ?? `${base}/work/${a.id}?via=rss`,
          text: a.statement,
          ...(a.kind === 'art' ? { image: `${base}/api/artifacts/${a.id}/art.png` } : {}),
          kind: 'work' as const,
        })),
      ...social.publicPosts(20).map((p) => ({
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
      const d = buildDigest(db, day, name);
      const b = dayBounds(day);
      if (d && b && d.counts.events > 0)
        items.push({
          id: `digest-${day}`,
          at: b.to - 1,
          title: `On the island, ${day}`,
          link: `${base}/?via=rss`,
          text: [...d.sentences, ...(d.quote ? [`From its journal: "${d.quote}"`] : [])].join(' '),
          pageText: d.sentences.join(' '),
          kind: 'digest',
        });
    }
    const info: FeedInfo = {
      title: `${name}, a being that lives on its own`,
      link: `${base}/`,
      description: `What ${name}, an AI living on its own small island, writes, makes and posts.`,
      self: `${base}/feed.xml`,
      name,
    };
    return (feedCache = { at: now, info, items });
  }
  const thankYouPngs: Array<Buffer | undefined> = [];
  const publicArtifact = ({ content: _c, source: _s, ...rest }: ReturnType<Studio['list']>[number]) => rest;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const ip = clientIp(req, env.TRUST_PROXY === '1');
    let admin = false;
    try {
      if (path.startsWith('/api/') && !apiLimiter.hit(ip)) return json(res, 429, { error: 'slow down' });
      if (req.method === 'POST' && path === '/api/click') {
        // A browser reporting a click (Buy, Donate, read/play). Counted per day, never who.
        const key = url.searchParams.get('k');
        if (isClickKey(key) && clickLimiter.hit(ip)) metrics.bump(key);
        res.writeHead(204);
        return res.end();
      }
      // ----- public, read-only -----
      if (req.method === 'GET') {
        if (path === '/api/journal') return json(res, 200, memory.journal(50));
        const font = path.match(/^\/fonts\/crimson-(regular|italic)\.ttf$/);
        if (font) {
          // Its own typeface (Crimson Text, SIL OFL), served from the island for the journal page.
          const body = fontBytes(font[1] as 'regular' | 'italic');
          res.writeHead(200, {
            'content-type': 'font/ttf',
            'content-length': body.length,
            'cache-control': 'public, max-age=604800',
            'x-content-type-options': 'nosniff',
          });
          return res.end(body);
        }
        if (path === '/api/review') {
          const days = Math.max(1, Math.min(31, Number(url.searchParams.get('days') ?? 7) || 7));
          const key = String(days);
          if (!reviewCache || reviewCache.key !== key || Date.now() - reviewCache.at > 10 * 60_000)
            reviewCache = { key, at: Date.now(), body: review(days) };
          res.setHeader('cache-control', 'public, max-age=600');
          return json(res, 200, reviewCache.body);
        }
        if (path === '/feed.xml' || path === '/journal') {
          // A browser opening it directly (feed readers don't send Sec-Fetch-Dest) gets the readable journal page.
          const page = path === '/journal' || req.headers['sec-fetch-dest'] === 'document';
          res.writeHead(200, {
            'content-type': page ? 'text/html; charset=utf-8' : 'application/rss+xml; charset=utf-8',
            'cache-control': 'public, max-age=600',
            'x-content-type-options': 'nosniff',
            ...(path === '/feed.xml' ? { vary: 'Sec-Fetch-Dest' } : {}),
            ...(page ? { 'content-security-policy': FEED_PAGE_CSP } : {}),
          });
          return res.end(page ? feedPage() : feedXml());
        }
        if (path === '/api/digest') {
          const today = dayOf(Date.now());
          const day = url.searchParams.get('day') ?? today;
          if (!dayBounds(day) || day > today) return json(res, 400, { error: 'day must be a date (YYYY-MM-DD), today or earlier' });
          const prev = dayOf(dayBounds(day)!.from - 12 * 3600_000);
          const next = day < today ? dayOf(dayBounds(day)!.to + 12 * 3600_000) : null;
          return json(res, 200, { ...buildDigest(db, day, world.agent.identity.name || 'It'), today: day === today, prev, next });
        }
        if (path === '/api/wallet') {
          const now = Date.now();
          const status = ledger.status(now);
          // Aggregates only: days left, the day, and what an example gift adds. Shared with the page so the two can't disagree.
          const runway = publicRunway(ledger.runway(now), status.hibernating, feeEstimateFromEnv(), gateway.supportLink(), now);
          return json(res, 200, { status, runway, recent: ledger.recent(30) });
        }
        if (path === '/api/mind') return json(res, 200, { beliefs: brain.beliefs, identity: world.agent.identity });
        if (path === '/api/artifacts') return json(res, 200, studio.list(60).map(publicArtifact));
        if (path === '/api/releases')
          return json(
            res,
            200,
            gateway.list('published').map(({ externalId: _e, ...p }) => p),
          );
        if (path === '/api/charter') return json(res, 200, { charter: CHARTER });
        if (path === '/api/abilities') return json(res, 200, abilities.list(100));
        if (path === '/api/thank-you-card.png' || path === '/api/thank-you-card-square.png') {
          const square = path.includes('square');
          const png = (thankYouPngs[square ? 1 : 0] ??= thankYouCardPng(square));
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
          return res.end(png);
        }
        if (path === '/api/social') return json(res, 200, { accounts: social.publicAccounts(), posts: social.publicPosts() });
        if (path === '/api/visitors') return json(res, 200, { present: world.present.size, known: world.visitors.size });
        let m = path.match(/^\/api\/artifacts\/(\d+)\/art\.svg$/);
        if (m) {
          const a = studio.get(Number(m[1]));
          if (!a || a.kind !== 'art') return json(res, 404, { error: 'not found' });
          // SVG is generated by our own renderer, but serve it locked down anyway.
          res.writeHead(200, {
            'content-type': 'image/svg+xml',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
            'x-content-type-options': 'nosniff',
          });
          return res.end(a.content);
        }
        m = path.match(/^\/api\/artifacts\/(\d+)\/art\.png$/);
        if (m) {
          const a = studio.get(Number(m[1]));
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
        }
        m = path.match(/^\/api\/artifacts\/(\d+)\/cover(-square)?\.png$/);
        if (m) {
          // The generated cover of a writing or music work (store listings fetch it by URL).
          const a = studio.get(Number(m[1]));
          if (!a || (a.kind !== 'writing' && a.kind !== 'music') || a.status === 'draft') return json(res, 404, { error: 'not found' });
          const key = -(a.id * 2 + (m[2] ? 1 : 0)); // negative keys: covers share the art cache
          let png = pngCache.get(key);
          if (!png) {
            if (!renderLimiter.hit(ip) || !renderGlobal.hit('all')) return json(res, 429, { error: 'busy, try again in a minute' });
            png = coverPng(a, world.agent.identity.name || 'the being', !!m[2], m[2] ? 800 : 1200);
            pngCache.set(key, png);
            if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value!);
          }
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
          return res.end(png);
        }
        m = path.match(/^\/api\/artifacts\/(\d+)\/(text|score)$/);
        if (m) {
          const a = studio.get(Number(m[1]));
          if (!a || a.kind !== (m[2] === 'text' ? 'writing' : 'music')) return json(res, 404, { error: 'not found' });
          return json(
            res,
            200,
            m[2] === 'text' ? { title: a.title, form: a.source, text: a.content, statement: a.statement } : JSON.parse(a.content),
          );
        }
        m = path.match(/^\/api\/artifacts\/(\d+)\/files$/);
        if (m) {
          const a = studio.get(Number(m[1]));
          if (!a || a.kind !== 'code') return json(res, 404, { error: 'not found' });
          return json(res, 200, JSON.parse(a.content));
        }
      }

      // ----- keeper (admin) -----
      if (path.startsWith('/api/admin/')) {
        const auth = isAdmin(req, ip);
        if (auth === 'locked') return json(res, 429, { error: 'too many failed attempts; try again later' });
        if (!auth) return json(res, 401, { error: 'unauthorized' });
        admin = true;
        if (req.method === 'GET' && path === '/api/admin/proposals') return json(res, 200, gateway.list(undefined, 100));
        if (req.method === 'GET' && path === '/api/admin/abilities') return json(res, 200, abilities.list(100));
        if (req.method === 'POST' && path === '/api/admin/sales/poll')
          return json(res, 200, { handled: sales ? await sales.poll() : 0, configured: !!sales });
        const am = path.match(/^\/api\/admin\/abilities\/(\d+)\/(approve|decline|built|retire)$/);
        if (req.method === 'POST' && am) {
          const body = await readBody(req);
          return json(
            res,
            200,
            abilities.decide(Number(am[1]), am[2] as 'approve' | 'decline' | 'built' | 'retire', String(body.note ?? '').slice(0, 500)),
          );
        }
        // Money into the wallet: the keeper's monthly support (default), or income the store could not report.
        if (req.method === 'POST' && path === '/api/admin/credit') {
          const body = await readBody(req);
          const amount = Number(body.amount);
          if (!(amount > 0 && amount <= 500)) return json(res, 400, { error: 'amount must be between 0 and 500' });
          const kind = body.kind === 'income' ? 'income' : 'support';
          const note =
            String(body.note ?? '')
              .trim()
              .slice(0, 200) || (kind === 'support' ? "your keeper's monthly support" : 'income');
          if (kind === 'support') ledger.support(amount, note);
          else ledger.credit(amount, note);
          const who = world.agent.identity.name || 'The being';
          world.emit({
            type: 'system',
            actor: 'world',
            text:
              kind === 'support'
                ? `${who}'s keeper topped up its wallet with $${amount.toFixed(2)} (${note}).`
                : `${who} received $${amount.toFixed(2)} (${note}).`,
          });
          memory.add(
            'event',
            kind === 'support'
              ? `My keeper topped up my wallet with $${amount.toFixed(2)}: ${note}`
              : `I received $${amount.toFixed(2)}: ${note}`,
            7,
          );
          return json(res, 200, { balance: ledger.balance() });
        }
        // The keeper speaks to the being (and can wake it). Like anything it hears, it decides what to do with it.
        if (req.method === 'POST' && path === '/api/admin/tell') {
          const body = await readBody(req);
          const text = cleanInput(body.text, 600);
          if (text.length < 2) return json(res, 400, { error: 'say something' });
          const a = world.agent;
          const woke = body.wake === true && a.mode === 'sleeping';
          if (woke) a.sleepUntil = 0; // wakes on the next tick
          tell(`Your keeper says: "${text}"`, 7);
          return json(res, 200, { delivered: true, woke, mode: a.mode });
        }
        if (req.method === 'GET' && path === '/api/admin/wallet')
          return json(res, 200, { balance: ledger.balance(), lastSupport: ledger.lastSupport(), status: ledger.status() });
        // The keeper opens a tip jar (or membership) on the being's behalf; same rules and store path as the being's own.
        if (req.method === 'POST' && path === '/api/admin/support') {
          const body = await readBody(req);
          const r = gateway.proposeSupport(
            {
              kind: String(body.kind ?? 'tip_jar'),
              title: String(body.title ?? ''),
              description: String(body.description ?? ''),
              priceUsd: Number(body.price_usd ?? 1),
            },
            Date.now(),
            { byKeeper: true },
          );
          if (!r.ok || r.id === undefined) return json(res, 400, { error: r.result });
          return json(res, 200, await gateway.approve(r.id, String(body.note ?? '').slice(0, 300) || 'your keeper opened this for you'));
        }
        if (req.method === 'GET' && path === '/api/admin/social') return json(res, 200, { ...social.status(), posts: social.recent(60) });
        if (req.method === 'GET' && path === '/api/admin/alerts') return json(res, 200, { enabled: alerts.enabled });
        if (req.method === 'POST' && path === '/api/admin/alerts/test') {
          const sent = await alerts.send(`test-${Date.now()}`, 'Test alert', `Alerts from ${beingName()}'s island work.`, {
            click: deskUrl,
          });
          return json(res, 200, { enabled: alerts.enabled, sent });
        }
        if (req.method === 'GET' && path === '/api/admin/social/mentions')
          return json(res, 200, { muted: social.muted, mentions: social.recentMentions(60) });
        if (req.method === 'POST' && path === '/api/admin/social/mute') {
          const body = await readBody(req);
          return json(res, 200, { muted: social.setMuted(String(body.handle ?? ''), body.muted !== false) });
        }
        if (req.method === 'POST' && path === '/api/admin/social/pause') {
          const body = await readBody(req);
          social.setPaused(body.paused === true);
          return json(res, 200, social.status());
        }
        const sp = path.match(/^\/api\/admin\/social\/posts\/(\d+)\/delete$/);
        if (req.method === 'POST' && sp) {
          const body = await readBody(req);
          return json(res, 200, await social.remove(Number(sp[1]), String(body.note ?? '').slice(0, 300)));
        }
        const img = path.match(/^\/api\/admin\/proposals\/(\d+)\/images$/);
        if (req.method === 'POST' && img) {
          // Add the art's preview as cover + thumbnail to an existing Gumroad listing (e.g. one made before this existed).
          const p = gateway.get(Number(img[1]));
          if (!p || p.channel !== 'shop' || !p.externalId) throw new ClientError('not a shop listing with a store id', 400);
          if (!gumroad) throw new ClientError('Gumroad is not configured', 400);
          const works = p.artifactIds.map((i) => studio.get(i)).filter((a): a is NonNullable<typeof a> => !!a);
          return json(res, 200, { added: await gumroad.setImages(p.externalId, works, world.agent.identity.name || 'the being') });
        }
        const m = path.match(/^\/api\/admin\/proposals\/(\d+)\/(approve|reject|listed)$/);
        if (req.method === 'POST' && m) {
          const id = Number(m[1]);
          const body = await readBody(req);
          if (m[2] === 'approve') return json(res, 200, await gateway.approve(id, String(body.note ?? '').slice(0, 500)));
          if (m[2] === 'reject') return json(res, 200, gateway.reject(id, String(body.note ?? '').slice(0, 500)));
          return json(
            res,
            200,
            gateway.markListed(id, String(body.url ?? ''), body.product_id ? String(body.product_id).slice(0, 100) : undefined),
          );
        }
      }
      if (statics.handle(req, res, path)) return;
      json(res, 404, { error: 'not found' });
    } catch (err) {
      if (res.headersSent) return void res.end();
      if (err instanceof ClientError) return json(res, err.status, { error: err.message });
      // The keeper sees why an action failed; the public never sees internals.
      if (admin) return json(res, 400, { error: (err as Error).message });
      console.error('[server] request failed:', req.method, path, err);
      json(res, 500, { error: 'internal error' });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  const net = attachWebSocket(server, world, (k) => metrics.bump(k));

  // Push changes to clients: events immediately, agent state throttled, items on change.
  let agentDirty = false;
  let itemsDirty = false;
  let worldDirty = false;
  world.on((m) => {
    if (m.kind === 'event') net.broadcast({ type: 'event', event: m.event });
    else if (m.kind === 'agent') agentDirty = true;
    else if (m.kind === 'items') itemsDirty = true;
    else if (m.kind === 'world') worldDirty = true;
  });

  const timers: Array<ReturnType<typeof setInterval>> = [];
  const every = (ms: number, fn: () => void) => timers.push(setInterval(fn, ms));
  const once = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));

  /** Starts the world's clock, the brain, the polls and the alerts, and listens on `port` (0 picks a free one). */
  const start = (port: number) =>
    new Promise<number>((resolve) => {
      console.log(`[server] brain: quick=${router.specs.quick} normal=${router.specs.normal} deep=${router.specs.deep}`);
      console.log(`[server] wallet: $${ledger.balance().toFixed(2)} (daily cap $${ledger.cfg.dailyCapUsd})`);
      // Its days, the daily cap, day and night and the Sunday look-back follow local time: say which.
      console.log(
        `[server] time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}${env.TZ ? '' : " (TZ not set: using the machine's zone)"}`,
      );
      console.log(`[server] alerts: ${alerts.enabled ? 'ntfy on' : 'off (set NTFY_TOPIC)'}`);
      console.log(
        `[server] social: ${socialClients.length ? socialClients.map((c) => `${c.platform}${c.handle ? ` (@${c.handle})` : ''}`).join(', ') : 'no accounts configured'}${social.paused ? ' (paused)' : ''}`,
      );
      console.log(
        `[server] gateway: channels=${gateway.cfg.enabledChannels.join(',')} github=${github ? 'configured' : 'not configured'} shop=${gumroad ? 'gumroad' : 'manual'} admin=${env.ADMIN_TOKEN ? 'on' : 'off (set ADMIN_TOKEN)'}`,
      );

      if (socialClients.length) {
        once(20_000, () => void pollSocial().catch((e) => console.warn('[social] poll failed:', String(e).slice(0, 200))));
        every(
          envNumber(env, 'SOCIAL_POLL_MINUTES', 10) * 60_000,
          () => void pollSocial().catch((e) => console.warn('[social] poll failed:', String(e).slice(0, 200))),
        );
      }
      if (sales) {
        once(5_000, pollSales);
        every(envNumber(env, 'SALES_POLL_MINUTES', 10) * 60_000, pollSales);
      }
      once(60_000, walletWatch);
      every(3600_000, walletWatch);
      void alerts.send('started', `${beingName()}'s server started`, 'It is back up and running.', { priority: 'min' });

      let last = Date.now();
      every(SIM_MS, () => {
        const now = Date.now();
        // Event-loop stall watchdog: the sim should tick every SIM_MS.
        if (now - last > 2000) console.warn(`[server] event loop stalled for ${now - last}ms`);
        world.tick(now - last, now);
        last = now;
        void brain.step(now);
      });
      every(200, () => {
        if (agentDirty) net.broadcast({ type: 'agent', agent: world.agent, dayPhase: World.dayPhase(Date.now()) });
        if (itemsDirty) net.broadcast({ type: 'items', items: [...world.items.values()] });
        if (worldDirty)
          net.broadcast({
            type: 'world',
            locations: [...world.locations.values()],
            structures: [...world.structures.values()],
            plants: [...world.plants.values()],
          });
        agentDirty = itemsDirty = worldDirty = false;
      });
      every(10_000, () => world.saveIfDirty());

      server.listen(port, () => {
        const actual = (server.address() as AddressInfo).port;
        console.log(`[server] listening on http://localhost:${actual}`);
        resolve(actual);
      });
    });

  /** Stops the clock and the polls, closes connections, saves the world and closes the database. */
  const stop = () =>
    new Promise<void>((resolve) => {
      for (const t of timers) clearInterval(t);
      timers.length = 0;
      world.save(); // first, so nothing is lost if closing the connections is slow
      net.close();
      server.closeAllConnections();
      server.close(() => {
        db.close();
        resolve();
      });
    });

  return { server, db, world, brain, ledger, memory, studio, gateway, social, metrics, start, stop };
}
