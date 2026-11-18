import 'dotenv/config';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AbilityBook } from './abilities/abilities.js';
import { CHARTER } from './abilities/charter.js';
import { Brain } from './brain/loop.js';
import { Memory } from './brain/memory.js';
import { openDb } from './db.js';
import { configFromEnv, Ledger } from './economy/ledger.js';
import { GitHubPublisher, ManualShopPublisher } from './gateway/github.js';
import { GumroadClient, GumroadPublisher, GumroadSales } from './gateway/gumroad.js';
import { gatewayConfigFromEnv } from './gateway/policy.js';
import { Gateway } from './gateway/queue.js';
import { BlueskyClient, MastodonClient, PLATFORM_LABEL, pngSize, SocialGateway } from './gateway/social/index.js';
import { Router } from './llm/router.js';
import { staticFiles } from './net/static.js';
import { attachWebSocket } from './net/ws.js';
import { adminTokenMatches, bearer, ClientError, readJsonBody, sendJson } from './net/http.js';
import { clientIp, RateLimiter } from './net/limits.js';
import { cleanInput } from './safety/text.js';
import { Studio } from './studio/artifacts.js';
import { svgToPng } from './studio/export.js';
import { thankYouCardPng } from './studio/thankyou.js';
import { World } from './world/world.js';

const PORT = Number(process.env.PORT ?? 8787);

// In production the keeper's desk is on the public internet: require a strong admin token.
if (process.env.NODE_ENV === 'production' && (process.env.ADMIN_TOKEN ?? '').length < 24) {
  console.error('[server] refusing to start: NODE_ENV=production needs ADMIN_TOKEN of at least 24 characters (try: openssl rand -hex 32)');
  process.exit(1);
}
// rel="me" links to its own profiles, written into the page so Mastodon can verify the website (no JS needed).
const statics = staticFiles(undefined, () => social.publicAccounts().map((a) => a.url));
const SIM_MS = 250;

const db = openDb(process.env.DB_PATH ?? 'data/world.db');
const world = new World(db);
const memory = new Memory(db);
const ledger = new Ledger(db, configFromEnv());
const studio = new Studio(db);
const github = GitHubPublisher.fromEnv();
const gumroad = GumroadPublisher.fromEnv(process.env, github ? (name, png) => github.hostPreview(name, png) : undefined);
const tell = (text: string, importance: number) => {
  world.emit({ type: 'system', actor: 'world', text });
  memory.add('event', text, importance);
};
const gateway = new Gateway(
  db,
  studio,
  gatewayConfigFromEnv(),
  { shop: gumroad ?? new ManualShopPublisher(), ...(github ? { github } : {}) },
  tell,
  () => world.agent.identity.name || 'an unnamed being',
);
const abilities = new AbilityBook(db, tell);
const router = new Router();
const brain = new Brain(db, world, memory, ledger, router, studio, gateway, abilities);

// Its own social accounts (created by the keeper; credentials stay in the clients). Posts pass the rules
// in gateway/social/policy.ts and go out automatically; the keeper can pause or take posts down.
const publicBase = (process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
const socialClients = [BlueskyClient.fromEnv(), MastodonClient.fromEnv()].filter((c) => c !== null);
const social = new SocialGateway(db, socialClients, {
  studio,
  notify: tell,
  blocklist: gateway.cfg.blocklist,
  linkFor: (target, artifactId) =>
    target === 'world' ? (/^https:\/\/[^\s"'<>]+$/.test(publicBase) ? publicBase : null) : target === 'shop' ? gateway.shopLink(artifactId) : gateway.supportLink(),
  image: (a) => {
    let png = svgToPng(a.content, 1200);
    if (png.length > 950_000) png = svgToPng(a.content, 700); // Bluesky takes images up to ~1 MB
    return { png, ...pngSize(png), alt: `${a.title}. ${a.statement}`.slice(0, 900) + ' (An AI-made artwork.)' };
  },
});
brain.social = social;
const pollSocial = async () => {
  const { delivered, skipped } = await social.poll();
  for (const m of [...delivered].reverse()) {
    const where = PLATFORM_LABEL[m.platform];
    const verb = m.kind === 'reply' ? 'replied' : m.kind === 'quote' ? 'quoted it' : 'mentioned it';
    world.emit({ type: 'social', actor: 'visitor', text: `@${m.author} on ${where} ${verb}: ${m.text}`, data: { mentionId: m.id, platform: where, author: m.author, said: m.text, kind: m.kind } });
  }
  if (skipped) tell(`${skipped} more people wrote to you on social media than you could read this time.`, 3);
};
if (socialClients.length) {
  setTimeout(() => void pollSocial().catch((e) => console.warn('[social] poll failed:', String(e).slice(0, 200))), 20_000);
  setInterval(() => void pollSocial().catch((e) => console.warn('[social] poll failed:', String(e).slice(0, 200))), Number(process.env.SOCIAL_POLL_MINUTES ?? 10) * 60_000);
}

// Store income: poll Gumroad's sales API (no public webhook needed). Only the being's own listings count.
const sales = process.env.GUMROAD_TOKEN
  ? new GumroadSales(db, new GumroadClient(process.env.GUMROAD_TOKEN), {
      productTitle: (id) => gateway.titleForListing(id),
      income: (amount, detail, now, productId) => {
        ledger.credit(amount, detail, now);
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
        tell(`A buyer was refunded for ${detail.replace(/^refund: /, '')}; $${amount.toFixed(2)} left your wallet.`, 6);
      },
    })
  : null;
const pollSales = () => sales?.poll().catch((e) => console.warn('[gumroad] sales poll failed:', String(e).slice(0, 200)));
if (sales) {
  setTimeout(pollSales, 5_000);
  setInterval(pollSales, Number(process.env.SALES_POLL_MINUTES ?? 10) * 60_000);
}

console.log(`[server] brain: quick=${router.specs.quick} normal=${router.specs.normal} deep=${router.specs.deep}`);
console.log(`[server] wallet: $${ledger.balance().toFixed(2)} (daily cap $${ledger.cfg.dailyCapUsd})`);
console.log(`[server] social: ${socialClients.length ? socialClients.map((c) => `${c.platform}${c.handle ? ` (@${c.handle})` : ''}`).join(', ') : 'no accounts configured'}${social.paused ? ' (paused)' : ''}`);
console.log(`[server] gateway: channels=${gateway.cfg.enabledChannels.join(',')} github=${github ? 'configured' : 'not configured'} shop=${gumroad ? 'gumroad' : 'manual'} admin=${process.env.ADMIN_TOKEN ? 'on' : 'off (set ADMIN_TOKEN)'}`);

const json = (res: ServerResponse, status: number, body: unknown) => sendJson(res, status, body);
const readBody = (req: IncomingMessage) => readJsonBody(req);

// Abuse limits (per client IP; see TRUST_PROXY in net/limits.ts).
const apiLimiter = new RateLimiter(Number(process.env.API_RATE_PER_MIN ?? 240), 60_000);
const renderLimiter = new RateLimiter(10, 60_000); // uncached PNG renders per IP
const renderGlobal = new RateLimiter(40, 60_000); // uncached PNG renders overall (rendering blocks the event loop)
const adminFailures = new RateLimiter(10, 15 * 60_000); // wrong admin tokens per IP before a lockout

function isAdmin(req: IncomingMessage, ip: string): boolean | 'locked' {
  if (adminFailures.blocked(ip)) return 'locked';
  if (adminTokenMatches(bearer(req), process.env.ADMIN_TOKEN)) return true;
  adminFailures.hit(ip);
  return false;
}

const pngCache = new Map<number, Buffer>();
const thankYouPngs: Array<Buffer | undefined> = [];
const publicArtifact = ({ content: _c, source: _s, ...rest }: ReturnType<Studio['list']>[number]) => rest;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  const ip = clientIp(req);
  let admin = false;
  try {
    if (path.startsWith('/api/') && !apiLimiter.hit(ip)) return json(res, 429, { error: 'slow down' });
    // ----- public, read-only -----
    if (req.method === 'GET') {
      if (path === '/api/journal') return json(res, 200, memory.journal(50));
      if (path === '/api/wallet') return json(res, 200, { status: ledger.status(), recent: ledger.recent(30) });
      if (path === '/api/mind') return json(res, 200, { beliefs: brain.beliefs, identity: world.agent.identity });
      if (path === '/api/artifacts') return json(res, 200, studio.list(60).map(publicArtifact));
      if (path === '/api/releases') return json(res, 200, gateway.list('published').map(({ externalId: _e, ...p }) => p));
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
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff' });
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
      m = path.match(/^\/api\/artifacts\/(\d+)\/(text|score)$/);
      if (m) {
        const a = studio.get(Number(m[1]));
        if (!a || a.kind !== (m[2] === 'text' ? 'writing' : 'music')) return json(res, 404, { error: 'not found' });
        return json(res, 200, m[2] === 'text' ? { title: a.title, form: a.source, text: a.content, statement: a.statement } : JSON.parse(a.content));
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
      if (req.method === 'POST' && path === '/api/admin/sales/poll') return json(res, 200, { handled: sales ? await sales.poll() : 0, configured: !!sales });
      const am = path.match(/^\/api\/admin\/abilities\/(\d+)\/(approve|decline|built|retire)$/);
      if (req.method === 'POST' && am) {
        const body = await readBody(req);
        return json(res, 200, abilities.decide(Number(am[1]), am[2] as 'approve' | 'decline' | 'built' | 'retire', String(body.note ?? '').slice(0, 500)));
      }
      // Money into the wallet: the keeper's monthly support (default), or income the store could not report.
      if (req.method === 'POST' && path === '/api/admin/credit') {
        const body = await readBody(req);
        const amount = Number(body.amount);
        if (!(amount > 0 && amount <= 500)) return json(res, 400, { error: 'amount must be between 0 and 500' });
        const kind = body.kind === 'income' ? 'income' : 'support';
        const note = String(body.note ?? '').trim().slice(0, 200) || (kind === 'support' ? "your keeper's monthly support" : 'income');
        if (kind === 'support') ledger.support(amount, note);
        else ledger.credit(amount, note);
        const who = world.agent.identity.name || 'The being';
        world.emit({ type: 'system', actor: 'world', text: kind === 'support' ? `${who}'s keeper topped up its wallet with $${amount.toFixed(2)} (${note}).` : `${who} received $${amount.toFixed(2)} (${note}).` });
        memory.add('event', kind === 'support' ? `My keeper topped up my wallet with $${amount.toFixed(2)}: ${note}` : `I received $${amount.toFixed(2)}: ${note}`, 7);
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
      if (req.method === 'GET' && path === '/api/admin/wallet') return json(res, 200, { balance: ledger.balance(), lastSupport: ledger.lastSupport(), status: ledger.status() });
      // The keeper opens a tip jar (or membership) on the being's behalf; same rules and store path as the being's own.
      if (req.method === 'POST' && path === '/api/admin/support') {
        const body = await readBody(req);
        const r = gateway.proposeSupport(
          { kind: String(body.kind ?? 'tip_jar'), title: String(body.title ?? ''), description: String(body.description ?? ''), priceUsd: Number(body.price_usd ?? 1) },
          Date.now(),
          { byKeeper: true },
        );
        if (!r.ok || r.id === undefined) return json(res, 400, { error: r.result });
        return json(res, 200, await gateway.approve(r.id, String(body.note ?? '').slice(0, 300) || 'your keeper opened this for you'));
      }
      if (req.method === 'GET' && path === '/api/admin/social') return json(res, 200, { ...social.status(), posts: social.recent(60) });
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
        return json(res, 200, { added: await gumroad.setImages(p.externalId, works) });
      }
      const m = path.match(/^\/api\/admin\/proposals\/(\d+)\/(approve|reject|listed)$/);
      if (req.method === 'POST' && m) {
        const id = Number(m[1]);
        const body = await readBody(req);
        if (m[2] === 'approve') return json(res, 200, await gateway.approve(id, String(body.note ?? '').slice(0, 500)));
        if (m[2] === 'reject') return json(res, 200, gateway.reject(id, String(body.note ?? '').slice(0, 500)));
        return json(res, 200, gateway.markListed(id, String(body.url ?? ''), body.product_id ? String(body.product_id).slice(0, 100) : undefined));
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

const net = attachWebSocket(server, world);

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

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  // Event-loop stall watchdog: the sim should tick every SIM_MS.
  if (now - last > 2000) console.warn(`[server] event loop stalled for ${now - last}ms`);
  world.tick(now - last, now);
  last = now;
  void brain.step(now);
}, SIM_MS);

setInterval(() => {
  if (agentDirty) net.broadcast({ type: 'agent', agent: world.agent, dayPhase: World.dayPhase(Date.now()) });
  if (itemsDirty) net.broadcast({ type: 'items', items: [...world.items.values()] });
  if (worldDirty) net.broadcast({ type: 'world', locations: [...world.locations.values()], structures: [...world.structures.values()], plants: [...world.plants.values()] });
  agentDirty = itemsDirty = worldDirty = false;
}, 200);

setInterval(() => world.saveIfDirty(), 10_000);

const shutdown = () => {
  world.save();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => console.log(`[server] listening on http://localhost:${PORT}`));
