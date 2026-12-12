// Several beings on one island (#218): each has its own body, vantage, landmark cooldowns and daily lift from being
// met; tools act on the being acting; the per-being routes answer for `?being=<id>`; the client draws every being.
// Only Murmel lives on the real island; `wren` here is a fake second being for tests.
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SEED_FORM } from '../shared/form';
import type { AgentState } from '../shared/types';
import { castOf } from '../client/src/beings';
import { AbilityBook } from '../server/src/abilities/abilities';
import { createApp, type App } from '../server/src/app';
import { Memory } from '../server/src/brain/memory';
import { systemPrompt } from '../server/src/brain/prompt';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { publicRoutes, type BeingView } from '../server/src/routes/public';
import { findRoute } from '../server/src/routes/route';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { Projects } from '../server/src/world/projects';
import { MET_LIFT_PER_DAY, World } from '../server/src/world/world';

const NOON = new Date(2026, 10, 19, 12).getTime();

const born = (a: AgentState, name: string) => {
  a.mode = 'awake';
  a.identity = { name, selfDescription: `I am ${name}.`, form: SEED_FORM, bornAt: NOON - 86400_000, formHistory: [] };
};

function island() {
  const db = openDb(':memory:');
  const world = new World(db, NOON);
  born(world.agent, 'Murmel');
  world.beings.set('wren', World.newAgent(world.loc('burrow').position));
  born(world.body('wren'), 'Wren');
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Test',
  );
  const abilities = new AbilityBook(db, () => {});
  const act = (being: string, name: string, input: Record<string, unknown> = {}, t = NOON) =>
    executeAction({ world, being, memory: new Memory(db, being), studio, gateway, abilities, now: t }, { name, input });
  const walk = (being: string, to: string) => {
    expect(act(being, 'move_to', { location_id: to }).ok).toBe(true);
    for (let i = 0; i < 20000 && world.body(being).travel; i++) world.tick(250, NOON);
  };
  return { db, world, act, walk };
}

describe('each being has its own place in the world', () => {
  it('a tool moves, lifts and lets climb the being acting, not Murmel', () => {
    const { world, act, walk } = island();
    walk('wren', 'tower');
    expect(world.body('wren').locationId).toBe('tower');
    expect(world.agent.locationId).toBe('burrow');
    expect(act('wren', 'use_landmark').ok).toBe(true);
    expect(world.vantageAt('tower', NOON + 1000, 'wren')).not.toBeNull();
    expect(world.vantageOf()).toBeNull();
    expect(world.landmarkUsedAt('wren').has('tower')).toBe(true);
    expect(world.landmarkUsedAt().size).toBe(0);
    // Its own cooldown: Wren can't use the tower again yet; Murmel, arriving, can.
    expect(act('wren', 'use_landmark', {}, NOON + 60_000).ok).toBe(false);
    walk('murmel', 'tower');
    expect(act('murmel', 'use_landmark', {}, NOON + 60_000).ok).toBe(true);
    // Setting off ends only the traveller's vantage.
    world.startTravel('burrow', 'wren');
    expect(world.vantageOf('wren')).toBeNull();
    expect(world.vantageOf()).not.toBeNull();
  });

  it("being met lifts each being's mood up to its own daily limit", () => {
    const { world } = island();
    world.agent.needs.mood = -1;
    world.body('wren').needs.mood = -1;
    world.feelMet(1, NOON);
    expect(world.agent.needs.mood).toBeCloseTo(-1 + MET_LIFT_PER_DAY);
    world.feelMet(0.1, NOON, 'wren');
    expect(world.body('wren').needs.mood).toBeCloseTo(-0.9);
  });

  it('the world ticks every body, and the snapshot carries them all', () => {
    const { world } = island();
    const [e1, e2] = [world.agent.needs.energy, world.body('wren').needs.energy];
    world.tick(60_000, NOON);
    expect(world.agent.needs.energy).toBeLessThan(e1);
    expect(world.body('wren').needs.energy).toBeLessThan(e2);
    const s = world.snapshot(NOON);
    expect(s.beings.map((b) => [b.id, b.identity.name])).toEqual([
      ['murmel', 'Murmel'],
      ['wren', 'Wren'],
    ]);
    expect(s.agent).toEqual(world.agent);
    expect(() => world.body('nobody')).toThrow();
  });

  it("a being's prompt is about its own body", () => {
    const { world } = island();
    expect(systemPrompt(world, [], 'wren')).toMatch(/^You are Wren,/);
    expect(systemPrompt(world)).toMatch(/^You are Murmel,/);
  });
});

describe('the client draws every being', () => {
  it('follows Murmel and draws the others beside it; an old server sends only `agent`', () => {
    const { world } = island();
    const s = world.snapshot(NOON);
    const cast = castOf(s);
    expect(cast.main.identity.name).toBe('Murmel');
    expect(cast.others.map((b) => b.id)).toEqual(['wren']);
    expect(castOf({ agent: world.agent })).toEqual({ main: world.agent, others: [] });
    world.beings.delete('wren');
    expect(castOf(world.snapshot(NOON)).others).toEqual([]);
  });
});

describe('?being=<id> on the per-being routes', () => {
  let app: App;
  let routes: ReturnType<typeof publicRoutes>;
  let wrenArt = 0;
  let wrenPoem = 0;
  let murmelArt = 0;
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    app = createApp({ DB_PATH: ':memory:', ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    born(app.world.agent, 'Murmel');
    app.world.beings.set('wren', World.newAgent(app.world.loc('burrow').position));
    born(app.world.body('wren'), 'Wren');
    const memory = new Memory(app.db, 'wren');
    memory.addJournal('Wren wrote this.', NOON);
    const projects = new Projects(app.db, 'wren');
    projects.start('A wall of shells', ['find shells'], NOON);
    const studio = new Studio(app.db, 'wren');
    wrenArt = studio.create({
      kind: 'art',
      title: 'Shell Wall',
      statement: 'shells, in a row',
      content: '<svg>wren</svg>',
      source: 't',
    }).id;
    wrenPoem = studio.create({ kind: 'writing', title: 'Tide', statement: 'short', content: 'in, out', source: 'poem' }).id;
    murmelArt = app.studio.create({ kind: 'art', title: 'Lantern', statement: 'glow', content: '<svg>murmel</svg>', source: 't' }).id;
    const wren: BeingView = {
      studio,
      abilities: new AbilityBook(app.db, () => {}, true, 'wren'),
      memory,
      ledger: new Ledger(app.db, { startUsd: 7, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, NOON, 'wren'),
      brain: { beliefs: ['the sea is loud'] },
      projects,
      gateway: null,
      social: null,
    };
    const murmel: BeingView = {
      gateway: app.gateway,
      social: app.social,
      memory: app.memory,
      ledger: app.ledger,
      brain: app.brain,
      projects: app.world.projects,
      studio: app.studio,
      abilities: app.abilities,
    };
    routes = publicRoutes({
      db: app.db,
      world: app.world,
      memory: app.memory,
      ledger: app.ledger,
      studio: app.studio,
      metrics: app.metrics,
      gateway: app.gateway,
      abilities: app.abilities,
      brain: app.brain,
      social: app.social,
      publicUrl: '',
      review: () => ({}),
      version: 'test',
      loopStallMs: 60_000,
      beings: new Map([
        ['murmel', murmel],
        ['wren', wren],
      ]),
    });
  });
  afterAll(() => vi.useRealTimers());

  /** Calls a route as the server would and returns its status and body. */
  const get = (target: string, table = routes) => {
    const url = new URL(target, 'http://island');
    const found = findRoute(table, 'GET', url.pathname)!;
    const out = { status: 0, body: '' };
    const res = { writeHead: (s: number) => (out.status = s), end: (b: string) => (out.body = b) } as unknown as ServerResponse;
    found.route.handle({ req: {} as never, res, url, path: url.pathname, ip: '1.2.3.4', m: found.m });
    return out;
  };

  it.each(['/api/mind', '/api/journal', '/api/wallet', '/api/projects', '/api/artifacts'])('%s?being=murmel is the plain route', (path) => {
    const plain = get(path);
    expect(plain.status).toBe(200);
    expect(get(`${path}?being=murmel`)).toEqual(plain);
  });

  it.each(['/api/mind', '/api/journal', '/api/wallet', '/api/projects', '/api/artifacts'])(
    '%s answers 404 for a being not here and 400 for a bad id',
    (path) => {
      expect(get(`${path}?being=nobody`).status).toBe(404);
      expect(get(`${path}?being=Not%20An%20Id`).status).toBe(400);
      expect(get(`${path}?being=`).status).toBe(400);
    },
  );

  it("answers with the other being's own mind, journal, wallet and projects, in the same fields", () => {
    const mind = JSON.parse(get('/api/mind?being=wren').body);
    expect(mind).toEqual({ beliefs: ['the sea is loud'], identity: app.world.body('wren').identity });
    expect(JSON.parse(get('/api/journal?being=wren').body).map((j: { text: string }) => j.text)).toEqual(['Wren wrote this.']);
    expect(JSON.parse(get('/api/journal').body)).toEqual([]);
    const wallet = JSON.parse(get('/api/wallet?being=wren').body);
    expect(wallet.status.balance).toBe(7);
    expect(Object.keys(wallet).sort()).toEqual(Object.keys(JSON.parse(get('/api/wallet').body)).sort());
    expect(JSON.parse(get('/api/projects?being=wren').body).map((p: { title: string }) => p.title)).toEqual(['A wall of shells']);
    expect(JSON.parse(get('/api/projects').body)).toEqual([]);
  });

  it("lists each being's own works, and serves a work by its id whoever made it (#266)", () => {
    const titles = (target: string) => JSON.parse(get(target).body).map((w: { title: string }) => w.title);
    expect(titles('/api/artifacts?being=wren')).toEqual(['Tide', 'Shell Wall']);
    expect(titles('/api/artifacts')).toEqual(['Lantern']);
    // The list never carries a work's content or source, for either being.
    expect(Object.keys(JSON.parse(get('/api/artifacts?being=wren').body)[0])).not.toContain('content');
    expect(get(`/api/artifacts/${wrenArt}/art.svg`).body).toBe('<svg>wren</svg>');
    expect(get(`/api/artifacts/${murmelArt}/art.svg`).body).toBe('<svg>murmel</svg>');
    expect(JSON.parse(get(`/api/artifacts/${wrenPoem}/text`).body)).toMatchObject({ title: 'Tide', text: 'in, out' });
    expect(get(`/api/artifacts/${wrenArt}/text`).status).toBe(404); // still by kind
  });

  it('the server as wired today knows only Murmel', () => {
    const live = publicRoutes({
      db: app.db,
      world: app.world,
      memory: app.memory,
      ledger: app.ledger,
      studio: app.studio,
      metrics: app.metrics,
      gateway: app.gateway,
      abilities: app.abilities,
      brain: app.brain,
      social: app.social,
      publicUrl: '',
      review: () => ({}),
      version: 'test',
      loopStallMs: 60_000,
    });
    expect(get('/api/mind?being=wren', live).status).toBe(404);
    expect(get(`/api/artifacts/${wrenArt}/art.svg`, live).status).toBe(404); // nor any other being's works
    expect(get('/api/mind?being=murmel', live)).toEqual(get('/api/mind', live));
  });
});
