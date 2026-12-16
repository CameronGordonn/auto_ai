// The neighbour (#187): a second being born once on Murmel's island, in the world only, with its own wallet, studio
// and memory, and isolated from Murmel until #188 decides how they meet.
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hearerOf } from '../client/src/beings';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { beingSettings, NEIGHBOUR_MODELS } from '../server/src/beings';
import type { Decider } from '../server/src/brain/loop';
import { kvGet, recentEvents } from '../server/src/db';
import type { DecideRequest, Decision } from '../server/src/llm/provider';
import { MockProvider } from '../server/src/llm/mock';
import { envFlag, settingsProblems } from '../server/src/settings';
import { executeAction, BASE_TOOLS, FEATURE_TOOLS, mayUse, toolsFor, WORLD_TOOLS } from '../server/src/world/actions';
import { sealed } from '../server/src/neighbour';
import type { Gateway } from '../server/src/gateway/queue';

const TOKEN = 'a-long-enough-keeper-token';
const BASE = { ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' };
const apps: App[] = [];
const dirs: string[] = [];
function app(env: Record<string, string> = {}, overrides: Parameters<typeof createApp>[1] = {}): App {
  const a = createApp({ DB_PATH: ':memory:', ...BASE, ...env }, overrides);
  apps.push(a);
  return a;
}
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    try {
      a.db.close();
    } catch {
      /* closed */
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const listen = async (a: App) => {
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
};
/** Wakes a being with a name, as if born, without a model call. */
function bornAwake(a: App, being: string, name: string) {
  const b = a.world.body(being);
  b.identity = { ...b.identity, name, bornAt: 1 };
  b.mode = 'awake';
}
const usage = (usd: number) => ({
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  inputTokens: 0,
  outputTokens: Math.round(usd * 100_000),
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

describe('its tools: in the world only (#187)', () => {
  const EXPECTED = [
    'move_to',
    'look_around',
    'pick_up',
    'drop',
    'eat',
    'say',
    'give_to_being', // #235
    'write_journal',
    'remember',
    'set_goal',
    'sleep_for',
    'set_thinking_mode',
    'change_form',
    'use_landmark',
    'create_artwork',
    'take_photograph',
    'create_code_project',
    'build',
    'build_custom',
    'plant',
    'leave_note',
    'write',
    'compose_music',
    'perform',
  ];
  const OUTWARD = [
    'post_update',
    'reply_to_mention',
    'propose_release',
    'propose_bundle',
    'propose_support',
    'set_price',
    'propose_description',
    'check_shop',
    'propose_ability',
    'perform_ritual',
  ];

  it('is offered exactly this list, in the order the model sees tools', () => {
    expect(toolsFor(NEIGHBOUR, true).map((t) => t.name)).toEqual(EXPECTED);
    expect(toolsFor(NEIGHBOUR, false).map((t) => t.name)).toEqual(EXPECTED);
    expect([...BASE_TOOLS].sort()).toEqual([...EXPECTED].sort());
    for (const name of EXPECTED)
      expect(
        WORLD_TOOLS.some((t) => t.name === name),
        name,
      ).toBe(true);
    for (const name of OUTWARD) expect(BASE_TOOLS.has(name), name).toBe(false);
  });

  it("leaves Murmel's tools as they were", () => {
    expect(toolsFor(MURMEL, true)).toEqual(WORLD_TOOLS);
    expect(toolsFor(MURMEL, false).map((t) => t.name)).not.toContain('post_update');
    expect(toolsFor(MURMEL, false).map((t) => t.name)).toContain('propose_release');
  });

  it("can never run a tool it doesn't have, whatever the model asks: outward ones, and features not yet built for it (#266)", () => {
    const a = app();
    bornAwake(a, NEIGHBOUR, 'Wren');
    const n = a.neighbour!;
    const ctx = {
      world: a.world,
      being: NEIGHBOUR,
      memory: n.memory,
      studio: n.studio,
      gateway: sealed<Gateway>('test'),
      abilities: a.abilities,
      now: Date.now(),
    };
    const withheld = WORLD_TOOLS.map((t) => t.name).filter((x) => !mayUse(NEIGHBOUR, x, a.world.featuresOf(NEIGHBOUR)));
    expect(withheld).toEqual(expect.arrayContaining([...FEATURE_TOOLS.social])); // social accounts are Murmel's
    // Its projects, abilities, visitors, a hand in reshaping the island, a wall of the gallery and a shop are its own now (#266).
    for (const f of ['projects', 'abilities', 'visitors', 'reshape', 'gallery', 'shop'] as const)
      for (const name of FEATURE_TOOLS[f]) expect(withheld).not.toContain(name);
    for (const name of withheld) expect(executeAction(ctx, { name, input: {} }).result, name).toBe(`unknown action ${name}`);
    expect(a.gateway.list(undefined, 100)).toEqual([]);
  });

  it('its sealed gateway throws on any use, so nothing can reach the queue by accident', () => {
    const g = sealed<Gateway>('The release queue');
    expect(() => g.propose({ artifactId: 1, channel: 'shop', title: 't', description: 'd', priceUsd: 5 })).toThrow(/Murmel's alone/);
  });
});

describe('birth (#187)', () => {
  it('is placed unborn at the Quiet Shrine, then born once through the birth call, choosing its own name and body', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'neighbour-'));
    dirs.push(dir);
    const path = join(dir, 'world.db');
    const seen: DecideRequest[] = [];
    const decider: Decider = {
      decide: (req) => {
        seen.push(req);
        return new MockProvider(5).decide(req);
      },
    };
    const a = createApp({ ...BASE, DB_PATH: path }, { neighbourDecider: decider });
    const body = a.world.body(NEIGHBOUR);
    expect(body.mode).toBe('unborn');
    expect(body.locationId).toBe('shrine');
    expect(body.home).toBe('shrine');
    expect(kvGet<string[]>(a.db, 'beings')).toEqual([MURMEL, NEIGHBOUR]);

    await a.neighbour!.brain.step(Date.now());
    expect(seen[0].tools.map((t) => t.name)).toEqual(['be_born']);
    expect(seen[0].mode).toBe('deep');
    // Its rules say what it can do (#266): asking for abilities, and its own shop, but no accounts outside the island.
    expect(seen[0].system).toContain('propose_ability');
    expect(seen[0].system).toContain('Run your shop');
    expect(seen[0].system).toContain('until you propose releasing them; you have no accounts outside the island');
    expect(a.world.body(NEIGHBOUR).mode).toBe('awake');
    const name = a.world.body(NEIGHBOUR).identity.name;
    expect(name).not.toBe('');
    expect(recentEvents(a.db, 10, 0, NEIGHBOUR).some((e) => e.type === 'born')).toBe(true);
    expect(recentEvents(a.db, 10, 0, MURMEL).some((e) => e.type === 'born')).toBe(false); // not Murmel's birth
    a.world.save();
    a.db.close();

    // A restart keeps it: born once, its name kept, not placed or born again.
    const again = createApp({ ...BASE, DB_PATH: path }, { neighbourDecider: decider });
    apps.push(again);
    expect(again.world.body(NEIGHBOUR).identity.name).toBe(name);
    expect(again.world.body(NEIGHBOUR).mode).not.toBe('unborn');
    expect(kvGet<string[]>(again.db, 'beings')).toEqual([MURMEL, NEIGHBOUR]);
  });

  it('ENABLE_NEIGHBOUR=false: never born; once born, it rests asleep, does not tick, and no visitor wakes it', () => {
    const off = app({ ENABLE_NEIGHBOUR: 'false' });
    expect(off.neighbour).toBeNull();
    expect(off.world.beings.has(NEIGHBOUR)).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'neighbour-'));
    dirs.push(dir);
    const path = join(dir, 'world.db');
    const on = createApp({ ...BASE, DB_PATH: path });
    bornAwake(on, NEIGHBOUR, 'Wren');
    on.world.save();
    on.db.close();
    const later = createApp({ ...BASE, DB_PATH: path, ENABLE_NEIGHBOUR: 'false' });
    apps.push(later);
    const b = later.world.body(NEIGHBOUR);
    expect(later.neighbour).toBeNull();
    expect(b.mode).toBe('sleeping');
    const energy = b.needs.energy;
    later.world.tick(60_000, Date.now() + 60_000);
    expect(b.needs.energy).toBe(energy);
    expect(later.world.wakeForVisitor(Date.now(), 0, true, NEIGHBOUR)).toBe(false);
  });
});

describe('settings (#187)', () => {
  it('are on by default, read only true/false words, and a typo stops the server', () => {
    expect(envFlag({}, 'ENABLE_NEIGHBOUR')).toBe(true);
    expect(envFlag({}, 'NEIGHBOUR_PUBLIC')).toBe(true);
    expect(envFlag({ ENABLE_NEIGHBOUR: 'off' }, 'ENABLE_NEIGHBOUR')).toBe(false);
    expect(envFlag({ NEIGHBOUR_PUBLIC: '0' }, 'NEIGHBOUR_PUBLIC')).toBe(false);
    expect(settingsProblems({ ENABLE_NEIGHBOUR: 'nope' })).toEqual(['ENABLE_NEIGHBOUR="nope" must be true or false']);
    expect(settingsProblems({ BEING_NEIGHBOUR_DAILY_CAP_USD: '-1' })[0]).toMatch(/BEING_NEIGHBOUR_DAILY_CAP_USD/);
    expect(settingsProblems({ ENABLE_NEIGHBOUR: 'true', NEIGHBOUR_PUBLIC: 'false' })).toEqual([]);
  });
});

describe('money (#187)', () => {
  it('has its own $5 wallet and $0.50 cap, Haiku when the server has a key, and BEING_NEIGHBOUR_ settings win', () => {
    const s = beingSettings({ ANTHROPIC_API_KEY: 'k', BRAIN_NORMAL: 'anthropic:claude-sonnet-5-5:medium' }, NEIGHBOUR);
    expect(s.ledger.startUsd).toBe(5);
    expect(s.ledger.dailyCapUsd).toBe(0.5);
    expect(s.env).toMatchObject(NEIGHBOUR_MODELS);
    // Murmel's pace.
    expect(s.brain).toEqual(beingSettings({ ANTHROPIC_API_KEY: 'k' }).brain);
    // The mock or a local model stays as the server has it, and no key means no paid model.
    expect(beingSettings({ BRAIN_ALL: 'mock', ANTHROPIC_API_KEY: 'k' }, NEIGHBOUR).env.BRAIN_QUICK).toBeUndefined();
    expect(beingSettings({}, NEIGHBOUR).env.BRAIN_QUICK).toBeUndefined();
    const own = beingSettings({ BEING_NEIGHBOUR_DAILY_CAP_USD: '0.3', BEING_NEIGHBOUR_WALLET_START_USD: '7' }, NEIGHBOUR);
    expect([own.ledger.dailyCapUsd, own.ledger.startUsd]).toEqual([0.3, 7]);
    // Murmel's settings are untouched by the neighbour's defaults.
    expect(beingSettings({}).ledger.startUsd).toBe(50);
  });

  it("one being's spending never touches the other's wallet or own cap; together they respect the island cap", () => {
    const a = app({ DAILY_CAP_USD: '1', ISLAND_DAILY_CAP_USD: '1' });
    const n = a.neighbour!;
    const t = Date.now();
    expect(n.ledger.balance()).toBe(5);
    const murmelBefore = a.ledger.balance();

    n.ledger.charge(usage(0.5), t);
    expect(a.ledger.balance()).toBe(murmelBefore);
    expect(a.ledger.status(t).spentToday).toBeCloseTo(0);
    expect(n.ledger.balance()).toBeCloseTo(4.5);
    // At its own cap, the neighbour stops; Murmel thinks on.
    expect(n.ledger.canThink(t)).toEqual({ ok: false, reason: 'daily_cap' });
    expect(a.ledger.canThink(t)).toEqual({ ok: true });

    a.ledger.charge(usage(0.3), t);
    expect(n.ledger.balance()).toBeCloseTo(4.5);
    expect(a.ledger.canThink(t)).toEqual({ ok: true });
    // $0.80 together; $0.20 more of Murmel's reaches the island's $1, though Murmel's own $1 is not reached.
    a.ledger.charge(usage(0.2), t);
    expect(a.ledger.status(t).spentToday).toBeCloseTo(0.5);
    expect(a.ledger.canThink(t)).toEqual({ ok: false, reason: 'daily_cap' });
  });
});

describe('isolation until #188 (#187)', () => {
  it("events carry the acting being's id, and each brain perceives only its own", () => {
    const a = app();
    bornAwake(a, MURMEL, 'Murmel');
    bornAwake(a, NEIGHBOUR, 'Wren');
    const n = a.neighbour!;
    const ctx = { world: a.world, being: NEIGHBOUR, memory: n.memory, studio: n.studio, gateway: a.gateway, abilities: a.abilities };
    expect(executeAction({ ...ctx, now: Date.now() }, { name: 'say', input: { text: 'Hello, shrine.' } }).ok).toBe(true);
    expect(executeAction({ ...ctx, now: Date.now() }, { name: 'write_journal', input: { text: 'A quiet day.' } }).ok).toBe(true);
    const said = recentEvents(a.db, 5).find((e) => e.type === 'said')!;
    expect(said.being).toBe(NEIGHBOUR);
    expect(recentEvents(a.db, 50, 0, MURMEL).some((e) => e.text.includes('shrine'))).toBe(false);
    expect(recentEvents(a.db, 50, 0, NEIGHBOUR).some((e) => e.text.includes('shrine'))).toBe(true);
    // Its journal is its own.
    expect(a.memory.journal(10)).toEqual([]);
    expect(n.memory.journal(10).map((j) => j.text)).toEqual(['A quiet day.']);
    // Murmel's events still carry no being, as before.
    a.world.emit({ type: 'system', actor: 'world', text: 'hello' });
    expect(recentEvents(a.db, 1)[0].being).toBeUndefined();
  });

  it('items are held per being, and neither perceives what the other made, dropped or holds', () => {
    const a = app();
    bornAwake(a, MURMEL, 'Murmel');
    bornAwake(a, NEIGHBOUR, 'Wren');
    const n = a.neighbour!;
    const now = Date.now();
    const m = a.world.body(MURMEL);
    const w = a.world.body(NEIGHBOUR);
    // Both at the tide pool, where a shell lies (Murmel's world, as it always was).
    for (const b of [m, w]) b.locationId = 'tidepool';
    const nctx = { world: a.world, being: NEIGHBOUR, memory: n.memory, studio: n.studio, gateway: a.gateway, abilities: a.abilities, now };
    const mctx = { world: a.world, memory: a.memory, studio: a.studio, gateway: a.gateway, abilities: a.abilities, now };
    expect(executeAction(nctx, { name: 'pick_up', input: { item_id: 'i-shell-1' } }).result).toBe('that item is not here');
    expect(executeAction(mctx, { name: 'pick_up', input: { item_id: 'i-shell-1' } }).ok).toBe(true);
    expect(a.world.heldItems(MURMEL).map((i) => i.id)).toEqual(['i-shell-1']);
    expect(a.world.heldItems(NEIGHBOUR)).toEqual([]);
    expect(executeAction(nctx, { name: 'drop', input: { item_id: 'i-shell-1' } }).result).toBe('you are not holding that');

    // A note the neighbour leaves is its own: Murmel standing beside it doesn't see it.
    expect(executeAction(nctx, { name: 'leave_note', input: { text: 'I was here.', to_visitor: '' } }).ok).toBe(true);
    expect(a.world.itemsAt('tidepool', MURMEL).some((i) => i.kind === 'note')).toBe(false);
    expect(a.world.itemsAt('tidepool', NEIGHBOUR).some((i) => i.kind === 'note')).toBe(true);
    expect(executeAction(mctx, { name: 'look_around', input: {} }).result).not.toContain('I was here');
  });

  it("its works stay in its own studio: never in Murmel's, the gateway or the shop; public on its own page (#266)", async () => {
    const a = app();
    const n = a.neighbour!;
    const work = n.studio.create({ kind: 'art', title: 'Shrine Moss', statement: 'mine', content: '<svg/>', source: 'test' });
    expect(a.studio.get(work.id)).toBeUndefined();
    expect(a.studio.list(50)).toEqual([]);
    const r = a.gateway.propose({ artifactId: work.id, channel: 'shop', title: 'Shrine Moss', description: 'A work.', priceUsd: 5 });
    expect(r.ok).toBe(false);
    expect(a.gateway.list(undefined, 100).filter((p) => p.status !== 'rejected')).toEqual([]);
    const base = await listen(a);
    expect(await (await fetch(`${base}/api/artifacts`)).json()).toEqual([]);
    expect(await (await fetch(`${base}/api/releases`)).json()).toEqual([]);
    // The keeper's decision (#266): its works show on its own page, by their own ids.
    const mine = await (await fetch(`${base}/api/artifacts?being=${NEIGHBOUR}`)).json();
    expect(mine.map((w: { title: string }) => w.title)).toEqual(['Shrine Moss']);
    expect((await fetch(`${base}/api/artifacts/${work.id}/art.svg`)).status).toBe(200);
  });

  it("a hidden neighbour's works answer as if they do not exist (#266)", async () => {
    const a = app({ NEIGHBOUR_PUBLIC: 'false' });
    const work = a.neighbour!.studio.create({ kind: 'art', title: 'Shrine Moss', statement: 'mine', content: '<svg/>', source: 'test' });
    const base = await listen(a);
    expect((await fetch(`${base}/api/artifacts?being=${NEIGHBOUR}`)).status).toBe(404);
    expect((await fetch(`${base}/api/artifacts/${work.id}/art.svg`)).status).toBe(404);
    expect((await fetch(`${base}/api/artifacts/${work.id}/art.png`)).status).toBe(404);
  });

  it('wakes for visitors on its own clock, not sharing Murmel’s', () => {
    const a = app();
    const now = Date.now();
    for (const id of [MURMEL, NEIGHBOUR]) {
      bornAwake(a, id, id);
      a.world.body(id).mode = 'sleeping';
      a.world.body(id).sleepUntil = now + 3600_000;
    }
    expect(a.world.wakeForVisitor(now, 3600_000, true, MURMEL)).toBe(true);
    expect(a.world.wakeForVisitor(now + 1, 3600_000, true, NEIGHBOUR)).toBe(true);
    expect(a.world.body(MURMEL).mode).toBe('awake');
    expect(recentEvents(a.db, 1)[0].being).toBe(NEIGHBOUR);
  });

  it("a neighbour's moment never nudges Murmel's brain, and what it says reaches only its own perception", async () => {
    const murmelSaw: string[] = [];
    const a = app(
      {},
      {
        decider: { decide: async (req): Promise<Decision> => (murmelSaw.push(req.perception), new MockProvider(1).decide(req)) },
      },
    );
    bornAwake(a, MURMEL, 'Murmel');
    bornAwake(a, NEIGHBOUR, 'Wren');
    a.world.emit({ type: 'chat', actor: 'visitor', text: 'a secret for the shrine', data: { visitor: 'Ode' }, being: NEIGHBOUR });
    await a.brain.step(Date.now());
    expect(murmelSaw.join('\n')).not.toContain('a secret for the shrine');
    expect(murmelSaw.join('\n')).not.toContain('Wren');
  });
});

describe('visibility (#187)', () => {
  const MURMEL_KEYS = async (base: string, path: string, being?: string) => {
    const res = await fetch(`${base}${path}${being ? `?being=${being}` : ''}`);
    return { status: res.status, keys: res.ok ? Object.keys(await res.json()).sort() : [] };
  };

  it('public from birth: its routes show the same kinds of fields as Murmel’s, and no tip jar', async () => {
    const a = app();
    bornAwake(a, NEIGHBOUR, 'Wren');
    const base = await listen(a);
    for (const path of ['/api/wallet', '/api/mind'])
      expect(await MURMEL_KEYS(base, path, NEIGHBOUR)).toEqual(await MURMEL_KEYS(base, path));
    expect((await fetch(`${base}/api/journal?being=${NEIGHBOUR}`)).status).toBe(200);
    const wallet = await (await fetch(`${base}/api/wallet?being=${NEIGHBOUR}`)).json();
    expect(wallet.status.balance).toBe(5);
    expect(wallet.runway.supportUrl ?? null).toBeNull();
    expect(a.world.snapshot(Date.now(), false).beings.map((b) => b.id)).toEqual([MURMEL, NEIGHBOUR]);
  });

  it('NEIGHBOUR_PUBLIC=false: hidden from visitors and its routes, shown to the keeper and on the desk', async () => {
    const a = app({ NEIGHBOUR_PUBLIC: 'false' });
    bornAwake(a, NEIGHBOUR, 'Wren');
    a.world.emit({ type: 'said', actor: 'agent', text: 'Wren hums.', being: NEIGHBOUR });
    const visitor = a.world.snapshot(Date.now(), false);
    expect(visitor.beings.map((b) => b.id)).toEqual([MURMEL]);
    expect(visitor.recentEvents.some((e) => e.text === 'Wren hums.')).toBe(false);
    const keeper = a.world.snapshot(Date.now(), true);
    expect(keeper.beings.map((b) => b.id)).toEqual([MURMEL, NEIGHBOUR]);
    expect(keeper.recentEvents.some((e) => e.text === 'Wren hums.')).toBe(true);

    const base = await listen(a);
    expect((await fetch(`${base}/api/journal?being=${NEIGHBOUR}`)).status).toBe(404);
    expect((await fetch(`${base}/api/admin/neighbour`)).status).toBe(401);
    const desk = await (await fetch(`${base}/api/admin/neighbour`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    expect(desk).toMatchObject({ born: true, enabled: true, public: false, body: { identity: { name: 'Wren' } } });

    // The keeper tops up its own wallet; Murmel's is untouched.
    const before = a.ledger.balance();
    const r = await fetch(`${base}/api/admin/credit?being=${NEIGHBOUR}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 2, kind: 'income' }),
    });
    expect(await r.json()).toEqual({ balance: 7 });
    expect(a.ledger.balance()).toBe(before);
    expect(a.neighbour!.ledger.lastSupport()?.amount).toBe(2); // support, never income: it has no shop
  });
});

describe('who hears a visitor (client, #187)', () => {
  const m = { x: 0, z: 0 };
  const wren = { id: NEIGHBOUR, x: 50, z: 0, born: true };
  it('Murmel while following it or when nobody else is near; the neighbour when the view is by it', () => {
    expect(hearerOf(true, { x: 50, z: 0 }, m, [wren])).toBe(MURMEL);
    expect(hearerOf(false, { x: 48, z: 2 }, m, [wren])).toBe(NEIGHBOUR);
    expect(hearerOf(false, { x: 10, z: 0 }, m, [wren])).toBe(MURMEL);
    expect(hearerOf(false, { x: 48, z: 2 }, m, [{ ...wren, born: false }])).toBe(MURMEL);
  });
});

describe('boot with the shrine gone (#187)', () => {
  it('a founded place on the shrine does not stop the neighbour from arriving', async () => {
    const { openDb, kvSet } = await import('../server/src/db');
    const { World } = await import('../server/src/world/world');
    const db = openDb(':memory:');
    kvSet(db, 'foundedPlaces', [
      { id: 'on-the-shrine', name: 'On It', description: 'x', position: [4, 0, 44], neighbors: [], kind: 'clearing', foundedAt: 1 },
    ]);
    const w = new World(db, Date.now());
    expect(w.locations.has('shrine')).toBe(false);
    expect(() => w.addBeing(NEIGHBOUR, 'shrine')).not.toThrow();
    const home = w.body(NEIGHBOUR).locationId;
    expect(w.locations.has(home)).toBe(true);
    expect(home).not.toBe('on-the-shrine');
  });
});

describe('?keeper=1 opens nothing (#187)', () => {
  async function client(a: App, query: string) {
    const { default: WS } = await import('ws');
    const base = await listen(a);
    const ws = new WS(`${base.replace('http', 'ws')}/ws${query}`);
    const got: Array<{ type: string; snapshot?: { beings: Array<{ id: string }> } }> = [];
    ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
    await new Promise((r) => ws.once('open', r));
    await new Promise((r) => setTimeout(r, 100));
    return { ws, got };
  }

  it('NEIGHBOUR_PUBLIC=false: a ?keeper=1 client sees no neighbour and cannot chat with it', async () => {
    const a = app({ NEIGHBOUR_PUBLIC: 'false' });
    bornAwake(a, NEIGHBOUR, 'Wren');
    a.world.emit({ type: 'said', actor: 'agent', text: 'Wren hums.', being: NEIGHBOUR });
    const { ws, got } = await client(a, '?keeper=1');
    const snap = got.find((m) => m.type === 'snapshot')!;
    expect(snap.snapshot!.beings.map((b) => b.id)).toEqual([MURMEL]);
    expect(JSON.stringify(snap)).not.toContain('Wren hums.');
    ws.send(JSON.stringify({ type: 'chat', text: 'hello there', to: NEIGHBOUR }));
    await new Promise((r) => setTimeout(r, 100));
    const chat = recentEvents(a.db, 20).filter((e) => e.type === 'chat');
    expect(chat.length).toBe(1);
    expect(chat[0].being ?? MURMEL).toBe(MURMEL);
    ws.close();
  });

  it('public (default): chat to the neighbour is routed to it', async () => {
    const a = app();
    bornAwake(a, NEIGHBOUR, 'Wren');
    const { ws } = await client(a, '');
    ws.send(JSON.stringify({ type: 'chat', text: 'hello there', to: NEIGHBOUR }));
    await new Promise((r) => setTimeout(r, 100));
    const chat = recentEvents(a.db, 20).filter((e) => e.type === 'chat');
    expect(chat[0]?.being).toBe(NEIGHBOUR);
    ws.close();
  });
});

describe("the digest stays Murmel's (#187)", () => {
  it('quote and spend ignore the neighbour', async () => {
    const { buildDigest } = await import('../server/src/world/digest');
    const a = app();
    const t = new Date(2026, 0, 5, 12).getTime();
    const ins = (sql: string, ...p: unknown[]) => a.db.prepare(sql).run(...p);
    ins('INSERT INTO journal (at, text, being) VALUES (?, ?, ?)', t, 'the neighbour wrote first', NEIGHBOUR);
    ins('INSERT INTO journal (at, text, being) VALUES (?, ?, ?)', t + 1, 'murmel wrote second', MURMEL);
    ins("INSERT INTO ledger (at, kind, amount, detail, being) VALUES (?, 'compute', ?, '', ?)", t, -5, NEIGHBOUR);
    ins("INSERT INTO ledger (at, kind, amount, detail, being) VALUES (?, 'compute', ?, '', ?)", t, -1, MURMEL);
    const d = buildDigest(a.db, '2026-01-05', 'Murmel');
    expect(d?.quote).toBe('murmel wrote second');
    expect(d?.counts.spentUsd).toBe(1);
  });
});
