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
import { Router } from './llm/router.js';
import { staticFiles } from './net/static.js';
import { attachWebSocket } from './net/ws.js';
import { adminTokenMatches, bearer, ClientError, readJsonBody, sendJson } from './net/http.js';
import { clientIp, RateLimiter } from './net/limits.js';
import { Studio } from './studio/artifacts.js';
import { svgToPng } from './studio/export.js';
import { World } from './world/world.js';

const PORT = Number(process.env.PORT ?? 8787);

// In production the keeper's desk is on the public internet: require a strong admin token.
if (process.env.NODE_ENV === 'production' && (process.env.ADMIN_TOKEN ?? '').length < 24) {
  console.error('[server] refusing to start: NODE_ENV=production needs ADMIN_TOKEN of at least 24 characters (try: openssl rand -hex 32)');
  process.exit(1);
}
const statics = staticFiles();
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
      // Phase-1 income: a manual top-up (e.g. after a sale or tip). Store webhooks come later.
      if (req.method === 'POST' && path === '/api/admin/credit') {
        const body = await readBody(req);
        const amount = Number(body.amount);
        if (!(amount > 0 && amount <= 500)) return json(res, 400, { error: 'amount must be between 0 and 500' });
        const note = String(body.note ?? 'manual top-up').slice(0, 200);
        ledger.credit(amount, note);
        world.emit({ type: 'system', actor: 'world', text: `${world.agent.identity.name || 'The being'} received $${amount.toFixed(2)} (${note}).` });
        memory.add('event', `I received $${amount.toFixed(2)}: ${note}`, 7);
        return json(res, 200, { balance: ledger.balance() });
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
