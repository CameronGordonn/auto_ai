// The island's server, assembled: world, brain, wallet, gateway, social accounts, HTTP routes and WebSocket.
// createApp() only builds it; start() runs it and stop() shuts it down, so a test can run a whole server in-process.
// index.ts checks the settings and starts it. The routes live in routes/: public ones are read-only, and
// keeper ones run only after the ADMIN_TOKEN check below.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AbilityBook } from './abilities/abilities.js';
import { MURMEL, NEIGHBOUR, otherBeingIds, type BeingId } from '../../shared/beings.js';
import { accountSettings, beingPlan, beingSettings } from './beings.js';
import { Brain, CALL_FAILURE_WORDS, callsFailing, type CallFailure, type Decider } from './brain/loop.js';
import { Memory, recallSettingsFromEnv } from './brain/memory.js';
import { openDb, type DB } from './db.js';
import { Ledger } from './economy/ledger.js';
import { GitHubPublisher, ManualShopPublisher, type Publisher } from './gateway/github.js';
import { GumroadClient, GumroadPublisher, GumroadSales } from './gateway/gumroad.js';
import { gatewayConfigFromEnv, type Channel } from './gateway/policy.js';
import { Waitlist, waitlistFromEnv } from './world/waitlist.js';
import { Gateway, type DescriptionChange, type Proposal } from './gateway/queue.js';
import { BlueskyClient, MastodonClient, mentionEvent, PinterestClient, pngSize, SocialGateway } from './gateway/social/index.js';
import type { SocialClient } from './gateway/social/types.js';
import { Router } from './llm/router.js';
import { aWork, HOME_WORKS, staticFiles } from './net/static.js';
import { attachWebSocket } from './net/ws.js';
import { adminTokenMatches, bearer, ClientError, sendJson } from './net/http.js';
import { adminRoutes } from './routes/admin.js';
import { loopStallMs, publicRoutes, type BeingView } from './routes/public.js';
import { findRoute } from './routes/route.js';
import { clientIp, RateLimiter } from './net/limits.js';
import { Alerts } from './notify/alerts.js';
import { checkDisk } from './notify/disk.js';
import { Metrics, RecallOverlap } from './world/metrics.js';
import { PrivateWords } from './world/privacy.js';
import { WORLD_TOOLS } from './world/actions.js';
import { CHARTER } from './abilities/charter.js';
import { Traces } from './brain/traces.js';
import { buildReview, weekInNumbers } from './world/review.js';
import { Studio, type Artifact } from './studio/artifacts.js';
import { coverPng } from './studio/cover.js';
import { svgToPng } from './studio/export.js';
import { whose, World } from './world/world.js';
import { isPhotograph } from './studio/photo.js';
import { envNumber } from './settings.js';
import { setUpBeing, type Neighbour, type OtherBeing } from './neighbour.js';
import { meetingRulesFromEnv } from './world/meeting.js';
import { AgentUpdates } from './net/updates.js';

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
  /** The keeper's trace of each moment (admin routes only, never public). */
  traces: Traces;
  abilities: AbilityBook;
  /** The second being (#187), when ENABLE_NEIGHBOUR is on: its own brain, memory, wallet, studio and traces. */
  neighbour: Neighbour | null;
  /** Every being after Murmel that is switched on, by id (#266): the neighbour and any others BEINGS lists. */
  others: ReadonlyMap<BeingId, OtherBeing>;
  /** Reads new mentions from its social accounts and tells the being (start() runs this on a timer). */
  pollSocial(): Promise<void>;
  /** Resolves with the port it listens on. */
  start(port: number): Promise<number>;
  stop(): Promise<void>;
}

const SIM_MS = 250;

/**
 * For tests only: stand-ins for the parts that reach outside the island, so a test can play the model and
 * watch what would leave (tests/adversarial). The server itself never passes these.
 */
export interface AppOverrides {
  decider?: Decider;
  /** The neighbour's model (#187); unset, its own router (the mock when BRAIN_ALL=mock or there is no API key). */
  neighbourDecider?: Decider;
  /** Any other being's model, by id (#266); the same fallback. */
  deciders?: Partial<Record<BeingId, Decider>>;
  socialClients?: SocialClient[];
  /** Another being's accounts, by id (#266), in place of its BEING_<ID>_ settings. */
  socialClientsOf?: Partial<Record<BeingId, SocialClient[]>>;
  publishers?: Partial<Record<Channel, Publisher>>;
}

export function createApp(env: NodeJS.ProcessEnv = process.env, overrides: AppOverrides = {}): App {
  // rel="me" links to its own profiles, written into the page so Mastodon can verify the website (no JS needed).
  const sentence = (t: string) => (/[.!?…"”]$/.test(t) ? t : `${t}.`);
  // /work/<id>: the island with that work's own link preview (kept-private works get the plain page).
  /** What a work is, in words: "artwork", "poem", "piece of music"… */
  const whatOf = (a: Artifact) =>
    isPhotograph(a)
      ? 'photograph'
      : a.kind === 'art'
        ? 'artwork'
        : a.kind === 'code'
          ? 'code project'
          : a.kind === 'music'
            ? 'piece of music'
            : (a.source ?? 'writing').replace('_', ' ');
  /** Each public being's studio: Murmel's, and any other's the keeper shows (#266). */
  const publicStudios = (): Array<[BeingId, Studio]> => [
    [MURMEL, studio],
    ...[...others].filter(([b]) => !world.hidden.has(b)).map(([b, o]): [BeingId, Studio] => [b, o.studio]),
  ];
  /** A work's link preview and page (/work/<id>), or null for one kept private; Bluesky's link cards use it too. */
  const workMeta = (id: number) => {
    // Whichever public being made it (#266): work ids are unique across every being's studio.
    const maker = [MURMEL, ...[...others.keys()].filter((b) => !world.hidden.has(b))].find((b) =>
      (b === MURMEL ? studio : others.get(b)!.studio).get(id),
    );
    if (!maker) return null;
    const own = maker === MURMEL ? studio : others.get(maker)!.studio;
    const a = own.get(id)!;
    if (a.status === 'rejected') return null;
    const name = world.body(maker).identity.name || 'an AI';
    const what = whatOf(a);
    return {
      being: maker,
      title: `${a.title}, by ${name}`,
      // Murmel's words as ever; another being shares the island, so it isn't its own.
      description: `${sentence((a.statement || `${aWork(what, true)} by ${name}`).trim().slice(0, 200))} Made on ${maker === MURMEL ? `${name}'s own small island` : `the small island where ${name} lives`}. Come visit.`,
      path: `/work/${a.id}`,
      // Covers exist once a work is shared beyond a draft (see the cover route); until then, the island's own image.
      imageSize: a.kind === 'art' ? ([1200, 630] as [number, number]) : undefined,
      image:
        a.kind === 'art'
          ? `/api/artifacts/${a.id}/card.png`
          : (a.kind === 'writing' || a.kind === 'music') && a.status !== 'draft'
            ? `/api/artifacts/${a.id}/cover.png`
            : null,
      // The work itself, for search engines and for anyone whose browser can't show the island (#286 reach).
      page: {
        name: a.title,
        maker: name,
        what,
        madeAt: a.at,
        statement: a.statement.trim(),
        ...(a.kind === 'writing' ? { text: a.content } : {}),
        more: own
          .list(7)
          .filter((w) => w.id !== a.id && w.status !== 'rejected')
          .slice(0, 6)
          .map((w) => ({ id: w.id, title: w.title })),
      },
    };
  };
  const staticDir = env.STATIC_DIR ?? 'dist';
  const statics = staticFiles(
    staticDir,
    () => social.publicAccounts().map((a) => a.url),
    workMeta,
    () =>
      publicStudios()
        .flatMap(([b, s]) =>
          s
            .list(HOME_WORKS)
            .filter((a) => a.status !== 'rejected')
            .map((a) => ({ id: a.id, title: a.title, maker: world.body(b).identity.name || 'an AI', what: whatOf(a) })),
        )
        .sort((x, y) => y.id - x.id)
        .slice(0, HOME_WORKS),
    // The page's own being as the island first draws it (main.ts), once born and named; Murmel's for an unknown or
    // hidden one, as the island then shows Murmel.
    (asked) => {
      const id = asked && others.has(asked as BeingId) && !world.hidden.has(asked as BeingId) ? (asked as BeingId) : MURMEL;
      const b = world.body(id);
      return b.mode === 'unborn' || !b.identity.name ? null : { id, name: b.identity.name, self: b.identity.selfDescription };
    },
  );
  /** The island's own share picture (og.jpg), read once; null if the site isn't built here. */
  let siteImage: Buffer | null | undefined;
  const sitePicture = () => {
    if (siteImage === undefined)
      try {
        siteImage = readFileSync(join(staticDir, 'og.jpg'));
      } catch {
        siteImage = null;
      }
    return siteImage ? { data: siteImage, mime: 'image/jpeg' as const } : undefined;
  };

  const db = openDb(env.DB_PATH ?? 'data/world.db');
  /** The world's file, if it has one (not an in-memory world). */
  const dbFile = (env.DB_PATH ?? 'data/world.db') === ':memory:' ? null : (env.DB_PATH ?? 'data/world.db');
  const world = new World(db);
  // One being for now (#186): Murmel, with the server's settings as its own.
  const murmel = beingSettings(env, MURMEL);
  const memory = new Memory(db, murmel.id, recallSettingsFromEnv(env));
  const ledger = new Ledger(db, murmel.ledger, Date.now(), murmel.id);
  const studio = new Studio(db);
  const metrics = new Metrics(db);
  const traces = new Traces(db, undefined, murmel.id);
  const github = GitHubPublisher.fromEnv(env);
  const gumroad = GumroadPublisher.fromEnv(env, github ? (name, png) => github.hostPreview(name, png) : undefined);
  const tell = (text: string, importance: number) => {
    world.emit({ type: 'system', actor: 'world', text });
    memory.add('event', text, importance);
  };
  // One policy and one store for every being (#266); each being's queue is its own (gateway/queue.ts).
  const gatewayCfg = gatewayConfigFromEnv(env);
  const publishers = { shop: gumroad ?? new ManualShopPublisher(), ...(github ? { github } : {}), ...overrides.publishers };
  const gateway = new Gateway(db, studio, gatewayCfg, publishers, tell, () => world.agent.identity.name || 'an unnamed being');
  // Phone alerts for the keeper (ntfy). A no-op unless NTFY_TOPIC is set.
  const alerts = Alerts.fromEnv(env);
  const publicUrl = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const deskUrl = /^https:\/\//.test(publicUrl) ? `${publicUrl}/admin` : undefined;
  const beingName = () => world.agent.identity.name || 'The being';
  const pendingAlert = (name: () => string) => (p: Proposal) =>
    void alerts.send(
      `pending-${p.id}`,
      `${name()} wants your approval`,
      `${p.kind === 'work' ? 'A release' : `A ${p.kind.replace('_', ' ')}`}: "${p.title}"${p.channel === 'shop' ? ` at $${p.priceUsd.toFixed(2)}` : ` on ${p.channel}`}.`,
      { priority: 'high', click: deskUrl, tags: ['inbox_tray'] },
    );
  gateway.onPending = pendingAlert(beingName);
  const describeAlert = (name: () => string) => (c: DescriptionChange) =>
    void alerts.send(`describe-${c.id}`, `${name()} wants your approval`, `New words for "${c.title}" in its shop.`, {
      priority: 'high',
      click: deskUrl,
      tags: ['inbox_tray'],
    });
  gateway.onPendingDescription = describeAlert(beingName);
  const abilities = new AbilityBook(db, tell);
  abilities.onPending = (a) =>
    void alerts.send(`ability-${a.id}`, `${beingName()} asked for an ability`, `"${a.name}" (${a.kind}) is waiting on the keeper's desk.`, {
      click: deskUrl,
      tags: ['sparkles'],
    });
  const router = new Router(murmel.env);
  const brain = new Brain(db, world, memory, ledger, overrides.decider ?? router, studio, gateway, abilities, murmel.brain);

  // Its own social accounts (created by the keeper; credentials stay in the clients). Posts pass the rules
  // in gateway/social/policy.ts and go out automatically; the keeper can pause or take posts down.
  const publicBase = (env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const site = /^https:\/\/[^\s"'<>]+$/.test(publicBase);
  /**
   * One being's social gateway (#266): its own accounts, from its own settings only (accountSettings), with links to its
   * own page and shop. The rules, the blocklist, the shared mute list and the keeper's alerts are the same for every being.
   */
  const makeSocial = (
    being: BeingId,
    clients: SocialClient[],
    own: { studio: Studio; tell: (text: string, importance: number) => void; gateway: Gateway | null; name: () => string },
  ) =>
    new SocialGateway(
      db,
      clients,
      {
        studio: own.studio,
        notify: own.tell,
        blocklist: gateway.cfg.blocklist,
        alert: (key, title, body, opts) =>
          void alerts.send(being === MURMEL ? key : `${being}-${key}`, `${own.name()} · ${title}`, body, opts),
        onHeld: (m) =>
          void alerts.send(
            `held-${m.id}`,
            `Held back a mention${being === MURMEL ? '' : ` for ${own.name()}`} (${m.held})`,
            `@${m.author}: ${m.text.slice(0, 300)}`,
            { priority: 'low', click: deskUrl },
          ),
        siteOrigin: site ? publicBase : undefined,
        linkFor: (target, artifactId) =>
          target === 'world'
            ? site
              ? artifactId
                ? `${publicBase}/work/${artifactId}`
                : being === MURMEL
                  ? publicBase
                  : `${publicBase}/?being=${being}`
              : null
            : (() => {
                // Shop and tip-jar links go through the island's /go/<listing> (#239), so a click from a post is counted
                // (per day and platform, never who) before the browser goes on to the store. Only its own listings.
                const l = target === 'shop' ? own.gateway?.shopListing(artifactId) : own.gateway?.supportListing();
                if (!l) return null;
                return site ? `${publicBase}/go/${l.key}` : l.url;
              })(),
        card: (a) => {
          const name = own.name() || 'an AI';
          if (!a)
            return {
              title: `${name}, a being that lives on its own`,
              description: 'An AI living on its own little island. Watch it think, talk to it, leave it a gift, or buy something it made.',
              thumb: sitePicture(),
            };
          const m = workMeta(a.id);
          if (!m) return null;
          const cover = m.image?.endsWith('/cover.png') ? { data: coverPng(a, name, false, 800), mime: 'image/png' as const } : undefined;
          return { title: m.title, description: m.description, thumb: cover ?? sitePicture() };
        },
        image: (a) => {
          let png = svgToPng(a.content, 1200);
          if (png.length > 950_000) png = svgToPng(a.content, 700); // Bluesky takes images up to ~1 MB
          return { png, ...pngSize(png), alt: `${a.title}. ${a.statement}`.slice(0, 900) + ' (An AI-made artwork.)' };
        },
      },
      being,
    );
  const accountsOf = (being: BeingId): SocialClient[] => {
    const own = accountSettings(env, being);
    return (
      overrides.socialClientsOf?.[being] ??
      (being === MURMEL ? overrides.socialClients : undefined) ??
      [
        BlueskyClient.fromEnv(own),
        MastodonClient.fromEnv(own),
        // Its refreshed tokens live in a file of their own next to the world, never in it (so never in a backup).
        PinterestClient.fromEnv(own, {
          tokenFile: dbFile
            ? join(dirname(dbFile), being === MURMEL ? 'pinterest-token.json' : `pinterest-token-${being}.json`)
            : undefined,
        }),
      ].filter((c) => c !== null)
    );
  };
  const socialClients = accountsOf(MURMEL);
  const social = makeSocial(MURMEL, socialClients, { studio, tell, gateway, name: beingName });
  brain.social = social;
  brain.metrics = metrics;
  const recallOverlap = new RecallOverlap(metrics);
  brain.recallOverlap = recallOverlap;
  // Visitors' names and words stay out of anything stored or public (rule 6). Its tools and charter are its first words.
  /** The keeper's alert when a being's every model call has failed for a while (#390): it looks healthy otherwise. */
  const failingAlert = (name: () => string) => (kind: CallFailure, forMs: number) =>
    void alerts.send(
      `calls-failing-${name()}`,
      `${name()} can't think`,
      `${CALL_FAILURE_WORDS[kind]} Every model call has failed for ${Math.round(forMs / 60_000)} minutes.`,
      {
        priority: 'urgent',
        click: deskUrl,
        tags: ['warning'],
        cooldownMs: 6 * 3_600_000,
      },
    );
  brain.onCallsFailing = failingAlert(beingName);
  brain.privacy = new PrivateWords(db, world, () => `${JSON.stringify(WORLD_TOOLS)} ${CHARTER}`);
  brain.traces = traces;
  // The beings after Murmel (#187, #266): the neighbour, born once at the Quiet Shrine, and any others BEINGS lists, each
  // born once at its own home under the same charter and privacy checks.
  const others = new Map<BeingId, OtherBeing>();
  for (const id of otherBeingIds(env)) {
    const decider = overrides.deciders?.[id] ?? (id === NEIGHBOUR ? overrides.neighbourDecider : undefined);
    const b = setUpBeing(db, world, env, beingPlan(env, id), {
      decider,
      gateway: (being, own, told) =>
        new Gateway(db, own, gatewayCfg, publishers, told, () => world.body(being).identity.name || 'an unnamed being', being),
      // Its own accounts (#266), off until the keeper adds BEING_<ID>_ settings for them. One account is never two beings'.
      social: (being, own, told, queue) => {
        const clients = accountsOf(being).filter((c) => {
          const shared = socialClients.some((m) => m.platform === c.platform && !!c.handle && m.handle === c.handle);
          if (shared) console.warn(`[social] ${being}'s ${c.platform} account is Murmel's (@${c.handle}): left off`);
          return !shared;
        });
        return clients.length
          ? makeSocial(being, clients, {
              studio: own,
              tell: told,
              gateway: queue,
              name: () => world.body(being).identity.name || 'A being',
            })
          : null;
      },
    });
    if (!b) continue;
    b.brain.privacy = brain.privacy;
    b.brain.onCallsFailing = failingAlert(() => world.body(id).identity.name || 'A being');
    b.brain.recallOverlap = recallOverlap;
    b.abilities.onPending = (a) =>
      void alerts.send(
        `ability-${a.id}`,
        `${world.body(id).identity.name || 'A being'} asked for an ability`,
        `"${a.name}" (${a.kind}) is waiting on the keeper's desk.`,
        { click: deskUrl, tags: ['sparkles'] },
      );
    if (b.gateway) {
      b.gateway.onPending = pendingAlert(() => world.body(id).identity.name || 'A being');
      b.gateway.onPendingDescription = describeAlert(() => world.body(id).identity.name || 'A being');
    }
    others.set(id, b);
  }
  const neighbour = others.get(NEIGHBOUR) ?? null;
  /** Every being's accounts (#266), Murmel's first, each with whose mentions they are and how to tell it. */
  const socials = () => [
    { being: MURMEL, social, tell, name: () => world.agent.identity.name || 'it' },
    ...[...others.values()].flatMap((b) =>
      b.social ? [{ being: b.id, social: b.social, tell: b.tell, name: () => world.body(b.id).identity.name || 'it' }] : [],
    ),
  ];
  const pollSocial = async () => {
    for (const s of socials()) {
      const { delivered, skipped } = await s.social.poll();
      // Public events say who and where (with a link to their post), never a stranger's words; the being reads those from
      // storage. Each is its own being's, so only that being's brain perceives it (#266).
      for (const m of [...delivered].reverse())
        world.emit({ ...(s.being === MURMEL ? {} : whose(s.being)), type: 'social', actor: 'visitor', ...mentionEvent(m, s.name()) });
      if (skipped) s.tell(`${skipped} more people wrote to you on social media than you could read this time.`, 3);
    }
  };

  /**
   * Whose a store product is (#266): the being whose own queue listed it, with its wallet and voice. Every being sells
   * through the one store, so each sale is credited to the being that made the listing, and only it hears of it.
   */
  const sellerOf = (productId: string | undefined) => {
    if (productId)
      for (const [id, b] of others)
        if (b.gateway?.listingFor(productId))
          return { id, gateway: b.gateway, ledger: b.ledger, tell: b.tell, name: () => world.body(id).identity.name || 'A being' };
    return { id: MURMEL, gateway, ledger, tell, name: beingName };
  };
  // "A being of your own" (#286, phase 0): the waitlist the island links to, and its sign-up count.
  const waitlist = new Waitlist(db, waitlistFromEnv(env));
  // Store income: poll Gumroad's sales API (no public webhook needed). Only the beings' own listings count.
  const sales = env.GUMROAD_TOKEN
    ? new GumroadSales(
        db,
        new GumroadClient(env.GUMROAD_TOKEN),
        {
          productTitle: (id) => sellerOf(id).gateway.titleForListing(id),
          income: (amount, detail, now, productId) => {
            const seller = sellerOf(productId);
            seller.ledger.credit(amount, detail, now);
            world.feelMet(0.12, now, seller.id); // a sale, tip or patron payment: someone valued its work
            const kindOf = productId ? seller.gateway.listingFor(productId)?.kind : undefined;
            const forWhom = seller.id === MURMEL ? '' : ` for ${seller.name()}`;
            void alerts.send(
              `sale-${now}-${detail}`,
              kindOf === 'tip_jar'
                ? `A tip for ${seller.name()}!`
                : kindOf === 'membership'
                  ? `A patron payment${forWhom}`
                  : `A sale${forWhom}!`,
              `${detail.replace(/^sale: /, '')}: $${amount.toFixed(2)} after fees.`,
              { priority: 'high', tags: ['moneybag'] },
            );
            const what = detail.replace(/^sale: /, '');
            const kind = kindOf;
            const after = `$${amount.toFixed(2)} after the store's fee`;
            seller.tell(
              kind === 'membership'
                ? `A patron's monthly gift arrived through ${what}: ${after}.`
                : kind === 'tip_jar'
                  ? `Someone left you a tip through ${what}: ${after}.`
                  : `Someone bought ${kind === 'bundle' ? 'your collection' : 'your work'}! ${what} earned you ${after}.`,
              8,
            );
          },
          reversal: (amount, detail, now, productId) => {
            const seller = sellerOf(productId);
            seller.ledger.reverse(amount, detail, now);
            void alerts.send(`refund-${now}`, 'A refund', `${detail.replace(/^refund: /, '')}: -$${amount.toFixed(2)}.`, {
              tags: ['leftwards_arrow_with_hook'],
            });
            seller.tell(`A buyer was refunded for ${detail.replace(/^refund: /, '')}; $${amount.toFixed(2)} left your wallet.`, 6);
          },
        },
        (s, now) => {
          // A sign-up for "a being of your own" (#286): counted, never who, and never any being's income.
          if (!waitlist.isSignup(s.product_id)) return false;
          const soldAt = Date.parse(s.created_at);
          const joined = waitlist.record(
            s.id,
            Number.isFinite(soldAt) && soldAt <= now ? soldAt : now,
            s.refunded === true || s.chargedback === true,
          );
          if (joined && !s.refunded && !s.chargedback)
            void alerts.send(
              `waitlist-${s.id.slice(0, 40)}`,
              'A new name on the waitlist',
              `${waitlist.total()} so far for a being of their own.`,
              {
                tags: ['seedling'],
              },
            );
          return joined;
        },
      )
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

  // Abuse limits (per client IP; see TRUST_PROXY in net/limits.ts).
  const apiLimiter = new RateLimiter(envNumber(env, 'API_RATE_PER_MIN', 240), 60_000);
  const adminFailures = new RateLimiter(10, 15 * 60_000); // wrong admin tokens per IP before a lockout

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
        waitlist,
        metrics,
        // Every public being's requests (#266), each saying whose, so the weekly routine opens an issue for any accepted one.
        requests: [abilities, ...[...others.values()].filter((b) => !world.hidden.has(b.id)).map((b) => b.abilities)].flatMap((book) =>
          book
            .list(200)
            .filter((a) => a.kind === 'request')
            .map(({ id, name, description, why, status, note, at }) => ({
              id,
              name,
              description,
              why,
              status,
              note,
              at,
              being: world.body(book.being).identity.name || book.being,
            })),
        ),
        beliefs: brain.beliefs,
        goal: world.agent.goal,
        journal: memory.journal(40),
        version: VERSION,
      },
      days,
      now,
    );
  brain.weekInNumbers = () => weekInNumbers(review(7));

  function isAdmin(req: IncomingMessage, ip: string): boolean | 'locked' {
    if (adminFailures.blocked(ip)) return 'locked';
    if (adminTokenMatches(bearer(req), env.ADMIN_TOKEN)) return true;
    adminFailures.hit(ip);
    return false;
  }

  const publicTable = publicRoutes({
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
    waitlist,
    version: VERSION,
    loopStallMs: loopStallMs(env),
    // ?being= views (#218): Murmel's, and each other being's that is switched on and public (#266); a hidden one's routes
    // answer 404.
    beings: new Map<BeingId, BeingView>([
      [MURMEL, { memory, ledger, brain, projects: world.projects, studio, abilities, gateway, social }],
      ...[...others.values()]
        .filter((b) => !world.hidden.has(b.id))
        .map((b): [BeingId, BeingView] => [
          b.id,
          {
            memory: b.memory,
            ledger: b.ledger,
            brain: b.brain,
            projects: world.projectsOf(b.id),
            studio: b.studio,
            abilities: b.abilities,
            gateway: b.gateway,
            social: b.social,
          },
        ]),
    ]),
  });
  const adminTable = adminRoutes({
    world,
    brain,
    memory,
    ledger,
    studio,
    gateway,
    abilities,
    social,
    alerts,
    gumroad,
    sales,
    traces,
    deskUrl,
    beingName,
    tell,
    neighbour,
    others,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const ip = clientIp(req, env.TRUST_PROXY === '1');
    let admin = false;
    try {
      if (path.startsWith('/api/') && !apiLimiter.hit(ip)) return json(res, 429, { error: 'slow down' });
      // ----- public, read-only (routes/public.ts) -----
      // HEAD (feed readers, link checkers) is answered like GET, which Node sends without the body; not the counted /go/ links.
      const pub = findRoute(publicTable, req.method === 'HEAD' && !path.startsWith('/go/') ? 'GET' : req.method, path);
      if (pub) return await pub.route.handle({ req, res, url, path, ip, m: pub.m });

      // ----- keeper (routes/admin.ts): every route under /api/admin/ needs the token -----
      if (path.startsWith('/api/admin/')) {
        const auth = isAdmin(req, ip);
        if (auth === 'locked') return json(res, 429, { error: 'too many failed attempts; try again later' });
        if (!auth) return json(res, 401, { error: 'unauthorized' });
        admin = true;
        const route = findRoute(adminTable, req.method, path);
        if (route) return await route.route.handle({ req, res, url, path, ip, m: route.m });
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

  /** Whether a being may think right now (its ledger's gate): what a visitor's or another being's words may wake. */
  const mayThink = (b: string) => (b === MURMEL ? ledger.canThink().ok : !!others.get(b)?.ledger.canThink().ok);
  const brainOf = (b: string) => (b === MURMEL ? brain : others.get(b as BeingId)?.brain);
  const net = attachWebSocket(
    server,
    world,
    (k) => metrics.bump(k),
    mayThink,
    (b) => {
      const x = brainOf(b);
      return !!x && callsFailing(x);
    },
  );
  // Two beings meeting (#188): how often the other's words may wake it, and how many lines a pair hears an hour.
  world.meeting = meetingRulesFromEnv(env, mayThink);

  // Push changes to clients: events immediately, agent state throttled, items on change.
  let agentDirty = false;
  let itemsDirty = false;
  let worldDirty = false;
  world.on((m) => {
    // A being kept off the public site (#187) is narrated to the keeper's browser only.
    if (m.kind === 'event') net.broadcast((keeper) => (keeper || world.publicEvent(m.event) ? { type: 'event', event: m.event } : null));
    else if (m.kind === 'hidden') net.broadcast({ type: 'hidden', id: m.id });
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
      for (const id of otherBeingIds(env)) {
        const n = others.get(id);
        const nModel = n ? (n.settings.env.BRAIN_QUICK ?? n.settings.env.BRAIN_ALL ?? 'default models') : '';
        const nLine = n
          ? `on (${nModel}, wallet $` + n.ledger.balance().toFixed(2) + `, daily cap $` + n.ledger.cfg.dailyCapUsd + ')'
          : 'off';
        console.log(`[server] ${id}: ${nLine}${world.hidden.has(id) ? ' (keeper only)' : ''}`);
      }
      console.log(`[server] alerts: ${alerts.enabled ? 'ntfy on' : 'off (set NTFY_TOPIC)'}`);
      for (const s of socials())
        console.log(
          `[server] social${s.being === MURMEL ? '' : ` (${s.being})`}: ${
            s.social.platforms.length
              ? s.social
                  .status()
                  .accounts.map((c) => `${c.platform}${c.handle ? ` (@${c.handle})` : ''}`)
                  .join(', ')
              : 'no accounts configured'
          }${s.social.paused ? ' (paused)' : ''}`,
        );
      console.log(
        `[server] gateway: channels=${gateway.cfg.enabledChannels.join(',')} github=${github ? 'configured' : 'not configured'} shop=${gumroad ? 'gumroad' : 'manual'} admin=${env.ADMIN_TOKEN ? 'on' : 'off (set ADMIN_TOKEN)'}`,
      );

      if (socials().some((s) => s.social.platforms.length)) {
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
      if (dbFile) {
        const diskWatch = () => void checkDisk(dirname(dbFile), alerts);
        once(90_000, diskWatch);
        every(3600_000, diskWatch);
      }
      void alerts.send('started', `${beingName()}'s server started`, 'It is back up and running.', { priority: 'min' });

      let last = Date.now();
      every(SIM_MS, () => {
        const now = Date.now();
        // Event-loop stall watchdog: the sim should tick every SIM_MS.
        if (now - last > 2000) console.warn(`[server] event loop stalled for ${now - last}ms`);
        world.tick(now - last, now);
        last = now;
        void brain.step(now);
        for (const b of others.values()) void b.brain.step(now);
      });
      const agentUpdates = new AgentUpdates();
      every(200, () => {
        if (agentDirty) {
          const now = Date.now();
          // The whole of the beings only when more than their movement changed (net/updates.ts); else just the moves.
          // Worked out from what visitors may see (every socket gets the public view), so a hidden being is never in it.
          const update = agentUpdates.next(world.bodies(false), now);
          if (update === 'full')
            net.broadcast((keeper) => ({
              type: 'agent',
              beings: world.bodies(keeper),
              agent: world.agent,
              dayPhase: World.dayPhase(now),
              weather: world.weather(now),
            }));
          else net.broadcast({ type: 'moves', beings: update, dayPhase: World.dayPhase(now) });
        }
        if (itemsDirty) net.broadcast((keeper) => ({ type: 'items', items: world.shownTo(world.items.values(), keeper) }));
        if (worldDirty)
          net.broadcast((keeper) => ({
            type: 'world',
            locations: [...world.locations.values()],
            structures: world.shownTo(world.structures.values(), keeper),
            plants: world.shownTo(world.plants.values(), keeper),
          }));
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

  return {
    server,
    db,
    world,
    brain,
    ledger,
    memory,
    studio,
    gateway,
    social,
    metrics,
    traces,
    abilities,
    neighbour,
    others,
    pollSocial,
    start,
    stop,
  };
}
