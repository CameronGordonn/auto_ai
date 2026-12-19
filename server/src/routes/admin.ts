// The keeper's routes (/api/admin/...). app.ts runs these only after the ADMIN_TOKEN check and its lockout,
// so none of them checks auth itself. Money in, approvals, ability decisions and social controls all live here.
import type { AbilityBook } from '../abilities/abilities.js';
import { CALL_FAILURE_WORDS, callsFailing, type Brain } from '../brain/loop.js';
import type { Memory } from '../brain/memory.js';
import type { Traces } from '../brain/traces.js';
import type { Ledger } from '../economy/ledger.js';
import type { GumroadPublisher, GumroadSales } from '../gateway/gumroad.js';
import type { Gateway } from '../gateway/queue.js';
import type { SocialGateway } from '../gateway/social/index.js';
import { ClientError, readJsonBody as readBody, sendJson as json } from '../net/http.js';
import type { Alerts } from '../notify/alerts.js';
import { cleanInput } from '../safety/text.js';
import type { Studio } from '../studio/artifacts.js';
import { MURMEL, NEIGHBOUR, type BeingId } from '../../../shared/beings.js';
import type { Neighbour, OtherBeing } from '../neighbour.js';
import { whose, type World } from '../world/world.js';
import type { Route } from './route.js';

export interface AdminDeps {
  world: World;
  /** Murmel's brain: whether its model calls work (#396). Every other being's comes with it in `others`. */
  brain: BrainCalls;
  memory: Memory;
  ledger: Ledger;
  studio: Studio;
  gateway: Gateway;
  abilities: AbilityBook;
  social: SocialGateway;
  alerts: Alerts;
  gumroad: GumroadPublisher | null;
  sales: GumroadSales | null;
  /** What it thought and tried, moment by moment. Keeper-only: it can quote visitors (rule 6). */
  traces: Traces;
  /** The keeper's desk, linked from alerts (undefined without an https PUBLIC_BASE_URL). */
  deskUrl: string | undefined;
  beingName(): string;
  /** Something the being hears: a world event and a memory. */
  tell(text: string, importance: number): void;
  /** The second being (#187), when enabled: its wallet, memory and moments answer to `?being=neighbour`. */
  neighbour?: Pick<Neighbour, 'memory' | 'ledger' | 'traces' | 'studio' | 'brain'> | null;
  /** Every being after Murmel that is switched on (#266): its wallet, memory and moments answer to `?being=<id>`. */
  others?: ReadonlyMap<BeingId, Pick<OtherBeing, 'memory' | 'ledger' | 'traces' | 'studio' | 'brain' | 'abilities' | 'gateway' | 'social'>>;
}

type BrainCalls = Pick<Brain, 'failingSince' | 'lastFailedAt' | 'lastFailure' | 'lastCallOkAt'>;

/** One being's model calls, for the desk (#396): whether they keep failing, since when, and why in plain words. */
export function brainCalls(being: BeingId, name: string, b: BrainCalls) {
  const failing = callsFailing(b);
  return {
    being,
    name,
    failing,
    failingSince: failing ? b.failingSince : null,
    why: failing && b.lastFailure ? CALL_FAILURE_WORDS[b.lastFailure] : '',
    lastCallOkAt: b.lastCallOkAt || null,
  };
}

export function adminRoutes({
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
}: AdminDeps): Route[] {
  /** Whose wallet, memory and moments a route is about: `?being=<id>` (#187, #266), or Murmel's. */
  const whom = (url: URL): { being: BeingId; memory: Memory; ledger: Ledger; traces: Traces } => {
    const id = url.searchParams.get('being') ?? MURMEL;
    if (id === MURMEL) return { being: MURMEL, memory, ledger, traces };
    const other = others?.get(id) ?? (id === NEIGHBOUR ? neighbour : null);
    if (other) return { being: id, ...other };
    throw new ClientError('no such being here', 404);
  };
  /** Every being's ability book (#266): Murmel's, then each other's. */
  const books = (): AbilityBook[] => [abilities, ...[...(others?.values() ?? [])].map((o) => o.abilities)];
  /** Every being's release queue (#266): Murmel's, then each other's that has a shop. */
  const queues = (): Gateway[] => [gateway, ...[...(others?.values() ?? [])].flatMap((o) => (o.gateway ? [o.gateway] : []))];
  /** The queue a proposal is in: proposal ids are unique across every being's. */
  const queueOf = (id: number): Gateway => queues().find((q) => q.get(id)) ?? gateway;
  /** The queue a new description is in (#279): ids are unique across every being's, too. */
  const describerOf = (id: number): Gateway => queues().find((q) => q.description(id)) ?? gateway;
  const nameOf = (being: BeingId) => world.body(being).identity.name || being;
  /** Every being's accounts (#266): Murmel's, then each other being's that has some. */
  const socials = (): SocialGateway[] => [social, ...[...(others?.values() ?? [])].flatMap((o) => (o.social ? [o.social] : []))];
  /** Whose rows these are, for the desk: Murmel's read as before; another's carry its id and name. */
  const marked = <T>(g: SocialGateway, rows: T[]) => rows.map((r) => ({ ...r, being: g.being, beingName: nameOf(g.being) }));
  return [
    {
      // The neighbour as the keeper sees it (#187), whether or not it is public: body, wallet, journal, beliefs, works.
      method: 'GET',
      path: '/api/admin/neighbour',
      handle: ({ res }) => {
        const body = world.beings.get(NEIGHBOUR);
        if (!body) return json(res, 200, { born: false, enabled: !!neighbour });
        return json(res, 200, {
          born: body.mode !== 'unborn',
          enabled: !!neighbour,
          public: !world.hidden.has(NEIGHBOUR),
          body,
          wallet: neighbour?.ledger.status() ?? null,
          journal: neighbour?.memory.journal(20) ?? [],
          beliefs: neighbour?.brain.beliefs ?? [],
          works: (neighbour?.studio.list(20) ?? []).map(({ content: _c, ...w }) => w),
        });
      },
    },
    {
      // Every being's proposals, newest first, each with whose it is (#266).
      method: 'GET',
      path: '/api/admin/proposals',
      handle: ({ res }) =>
        json(
          res,
          200,
          queues()
            .flatMap((q) => q.list(undefined, 100).map((p) => ({ ...p, being: q.being, beingName: nameOf(q.being) })))
            .sort((x, y) => y.id - x.id)
            .slice(0, 100),
        ),
    },
    {
      // Every being's proposed listing descriptions, newest first, with the words before and after (#279).
      method: 'GET',
      path: '/api/admin/descriptions',
      handle: ({ res }) =>
        json(
          res,
          200,
          queues()
            .flatMap((q) => q.descriptionChanges(undefined, 50).map((c) => ({ ...c, being: q.being, beingName: nameOf(q.being) })))
            .sort((x, y) => y.id - x.id)
            .slice(0, 50),
        ),
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/descriptions\/(\d+)\/(approve|reject)$/,
      handle: async ({ req, res, m }) => {
        const id = Number(m[1]);
        const note = String((await readBody(req)).note ?? '').slice(0, 500);
        const queue = describerOf(id);
        if (m[2] === 'approve') return json(res, 200, await queue.approveDescription(id, note));
        return json(res, 200, queue.rejectDescription(id, note));
      },
    },
    {
      // Every being's requests and rituals, newest first, each with whose it is (#266).
      method: 'GET',
      path: '/api/admin/abilities',
      handle: ({ res }) =>
        json(
          res,
          200,
          books()
            .flatMap((b) => b.list(100).map((a) => ({ ...a, being: b.being, beingName: world.body(b.being).identity.name || b.being })))
            .sort((x, y) => y.id - x.id)
            .slice(0, 100),
        ),
    },
    {
      // ?limit= (1 to 200, default 50) and ?failedOnly=1 for only the moments where a tool call failed.
      method: 'GET',
      path: '/api/admin/moments',
      handle: ({ res, url }) => {
        const { traces } = whom(url);
        return json(res, 200, {
          summary: traces.summary(),
          moments: traces.list({
            limit: Number(url.searchParams.get('limit') ?? 50),
            failedOnly: ['1', 'true'].includes(url.searchParams.get('failedOnly') ?? ''),
          }),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/admin/sales/poll',
      handle: async ({ res }) => json(res, 200, { handled: sales ? await sales.poll() : 0, configured: !!sales }),
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/abilities\/(\d+)\/(approve|decline|built|retire)$/,
      handle: async ({ req, res, m }) => {
        const body = await readBody(req);
        return json(
          res,
          200,
          // Decided in the book of the being that asked (#266), which is the one that hears about it.
          (books().find((b) => b.get(Number(m[1]))) ?? abilities).decide(
            Number(m[1]),
            m[2] as 'approve' | 'decline' | 'built' | 'retire',
            String(body.note ?? '').slice(0, 500),
          ),
        );
      },
    },
    {
      // Money into the wallet: the keeper's monthly support (default), or income the store could not report.
      method: 'POST',
      path: '/api/admin/credit',
      handle: async ({ req, res, url }) => {
        // ?being=neighbour tops up the neighbour's own wallet (#187); it has no income, so only support.
        const { being, memory, ledger } = whom(url);
        const body = await readBody(req);
        const amount = Number(body.amount);
        if (!(amount > 0 && amount <= 500)) return json(res, 400, { error: 'amount must be between 0 and 500' });
        const kind = body.kind === 'income' && being === MURMEL ? 'income' : 'support';
        const note =
          String(body.note ?? '')
            .trim()
            .slice(0, 200) || (kind === 'support' ? "your keeper's monthly support" : 'income');
        if (kind === 'support') ledger.support(amount, note);
        else ledger.credit(amount, note);
        const who = world.body(being).identity.name || 'The being';
        world.emit({
          ...whose(being),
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
      },
    },
    {
      // The keeper speaks to the being (and can wake it). Like anything it hears, it decides what to do with it.
      method: 'POST',
      path: '/api/admin/tell',
      handle: async ({ req, res }) => {
        const body = await readBody(req);
        const text = cleanInput(body.text, 600);
        if (text.length < 2) return json(res, 400, { error: 'say something' });
        const a = world.agent;
        const woke = body.wake === true && a.mode === 'sleeping';
        if (woke) a.sleepUntil = 0; // wakes on the next tick
        tell(`Your keeper says: "${text}"`, 7);
        return json(res, 200, { delivered: true, woke, mode: a.mode });
      },
    },
    {
      method: 'GET',
      path: '/api/admin/wallet',
      handle: ({ res, url }) => {
        const { ledger } = whom(url);
        return json(res, 200, { balance: ledger.balance(), lastSupport: ledger.lastSupport(), status: ledger.status() });
      },
    },
    {
      // The keeper opens a tip jar (or membership) on a being's behalf (?being=<id>, #266); same rules and store path as
      // the being's own.
      method: 'POST',
      path: '/api/admin/support',
      handle: async ({ req, res, url }) => {
        const { being } = whom(url);
        const queue = queues().find((q) => q.being === being);
        if (!queue) throw new ClientError('that being has no shop', 400);
        const body = await readBody(req);
        const r = queue.proposeSupport(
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
        return json(res, 200, await queue.approve(r.id, String(body.note ?? '').slice(0, 300) || 'your keeper opened this for you'));
      },
    },
    // Visitors' chat lines, and taking one off the public stream (or putting it back): for a troll on a busy day.
    {
      // Whether each being can think (#396): a loop can tick while every model call fails, as it did from 17 Dec 2026.
      method: 'GET',
      path: '/api/admin/brains',
      handle: ({ res }) =>
        json(res, 200, [
          brainCalls(MURMEL, beingName(), brain),
          ...[...(others ?? new Map())].map(([id, o]) => brainCalls(id, world.body(id).identity.name || id, o.brain)),
        ]),
    },
    { method: 'GET', path: '/api/admin/chats', handle: ({ res }) => json(res, 200, { chats: world.visitorChats(60) }) },
    {
      method: 'POST',
      path: '/api/admin/chats/hide',
      handle: async ({ req, res }) => {
        const body = await readBody(req);
        const id = Number(body.id);
        if (!Number.isInteger(id) || id < 1) return json(res, 400, { error: 'which line?' });
        const hidden = body.hidden !== false;
        if (!world.hideChat(id, hidden)) return json(res, 404, { error: "no visitor's chat line with that id" });
        return json(res, 200, { id, hidden });
      },
    },
    {
      // Murmel's accounts and pause, every other being's accounts, and every being's posts, newest first (#266).
      method: 'GET',
      path: '/api/admin/social',
      handle: ({ res }) =>
        json(res, 200, {
          ...social.status(),
          others: socials()
            .slice(1)
            .map((g) => ({ being: g.being, name: nameOf(g.being), ...g.status() })),
          posts: socials()
            .flatMap((g) => marked(g, g.recent(60)))
            .sort((a, b) => b.at - a.at || b.id - a.id)
            .slice(0, 60),
        }),
    },
    { method: 'GET', path: '/api/admin/alerts', handle: ({ res }) => json(res, 200, { enabled: alerts.enabled }) },
    {
      method: 'POST',
      path: '/api/admin/alerts/test',
      handle: async ({ res }) => {
        const sent = await alerts.send(`test-${Date.now()}`, 'Test alert', `Alerts from ${beingName()}'s island work.`, {
          click: deskUrl,
        });
        return json(res, 200, { enabled: alerts.enabled, sent });
      },
    },
    {
      method: 'GET',
      path: '/api/admin/social/mentions',
      // The mute list is the keeper's, for every being's accounts; the mentions are every being's, newest first (#266).
      handle: ({ res }) =>
        json(res, 200, {
          muted: social.muted,
          mentions: socials()
            .flatMap((g) => marked(g, g.recentMentions(60)))
            .sort((a, b) => b.at - a.at || b.id - a.id)
            .slice(0, 60),
        }),
    },
    {
      method: 'POST',
      path: '/api/admin/social/mute',
      handle: async ({ req, res }) => {
        const body = await readBody(req);
        return json(res, 200, { muted: social.setMuted(String(body.handle ?? ''), body.muted !== false) });
      },
    },
    {
      method: 'POST',
      path: '/api/admin/social/pause',
      handle: async ({ req, res }) => {
        const body = await readBody(req);
        // Murmel's switch pauses every being's posting, as it always paused all of it; another's pauses only its own.
        const g = body.being === undefined ? social : socials().find((x) => x.being === body.being);
        if (!g) throw new ClientError('that being has no social accounts', 404);
        g.setPaused(body.paused === true);
        return json(res, 200, g.status());
      },
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/social\/posts\/(\d+)\/delete$/,
      handle: async ({ req, res, m }) => {
        const body = await readBody(req);
        // In the gateway of the being that posted it (#266).
        const g = socials().find((x) => x.getPost(Number(m[1]))) ?? social;
        return json(res, 200, await g.remove(Number(m[1]), String(body.note ?? '').slice(0, 300)));
      },
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/proposals\/(\d+)\/images$/,
      handle: async ({ res, m }) => {
        // Add the art's preview as cover + thumbnail to an existing Gumroad listing (e.g. one made before this existed).
        const queue = queueOf(Number(m[1]));
        const p = queue.get(Number(m[1]));
        if (!p || p.channel !== 'shop' || !p.externalId) throw new ClientError('not a shop listing with a store id', 400);
        if (!gumroad) throw new ClientError('Gumroad is not configured', 400);
        const own = queue.being === MURMEL ? studio : others?.get(queue.being)?.studio;
        const works = p.artifactIds.map((i) => own?.get(i)).filter((a): a is NonNullable<typeof a> => !!a);
        return json(res, 200, {
          added: await gumroad.setImages(p.externalId, works, world.body(queue.being).identity.name || 'the being'),
        });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/admin\/proposals\/(\d+)\/(approve|reject|listed)$/,
      handle: async ({ req, res, m }) => {
        const id = Number(m[1]);
        const body = await readBody(req);
        // In the queue of the being that proposed it (#266), so only that being hears the answer.
        const queue = queueOf(id);
        if (m[2] === 'approve') return json(res, 200, await queue.approve(id, String(body.note ?? '').slice(0, 500)));
        if (m[2] === 'reject') return json(res, 200, queue.reject(id, String(body.note ?? '').slice(0, 500)));
        return json(
          res,
          200,
          queue.markListed(id, String(body.url ?? ''), body.product_id ? String(body.product_id).slice(0, 100) : undefined),
        );
      },
    },
  ];
}
