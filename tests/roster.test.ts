// #266 step 2: the beings after Murmel come from the keeper's settings (BEINGS, BEING_<ID>_*), each with its own home,
// switches and features, so a new being is a settings change, not new code.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FEATURES, MURMEL, NEIGHBOUR, otherBeingIds, parseFeatures } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { beingPlan, beingSettings, NEIGHBOUR_MODELS } from '../server/src/beings';
import type { Decider } from '../server/src/brain/loop';
import { MockProvider } from '../server/src/llm/mock';
import type { DecideRequest } from '../server/src/llm/provider';
import { settingsProblems } from '../server/src/settings';
import { BASE_TOOLS, FEATURE_TOOLS, mayUse, READY_FOR_ALL, toolsFor, WORLD_TOOLS } from '../server/src/world/actions';

const BASE = { ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const apps: App[] = [];
const app = (env: Record<string, string> = {}, overrides: Parameters<typeof createApp>[1] = {}) => {
  const a = createApp({ ...BASE, ...env }, overrides);
  apps.push(a);
  return a;
};
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
const listen = async (a: App) => {
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
};

describe('the list of beings', () => {
  it('is the neighbour alone when BEINGS is unset, as since #187', () => {
    expect(otherBeingIds({})).toEqual([NEIGHBOUR]);
    expect(otherBeingIds({ BEINGS: ' ' })).toEqual([NEIGHBOUR]);
    expect(otherBeingIds({ BEINGS: 'neighbour, wren ,,' })).toEqual([NEIGHBOUR, 'wren']);
    expect(otherBeingIds({ BEINGS: 'wren' })).toEqual(['wren']);
  });

  it('is checked before the server starts: ids, Murmel, repeats, switches, features and a home', () => {
    expect(settingsProblems({ BEINGS: 'neighbour,wren', BEING_WREN_HOME: 'tidepool' })).toEqual([]);
    const bad = settingsProblems({
      BEINGS: 'neighbour,Wren!,murmel,neighbour,ash',
      BEING_ASH_PUBLIC: 'maybe',
      BEING_ASH_FEATURES: 'shop,flying',
      BEING_ASH_DAILY_CAP_USD: 'lots',
    });
    expect(bad.join('\n')).toMatch(/"Wren!" is not a being id/);
    expect(bad.join('\n')).toMatch(/murmel is always there/);
    expect(bad.join('\n')).toMatch(/neighbour is listed twice/);
    expect(bad.join('\n')).toMatch(/BEING_ASH_PUBLIC="maybe" must be true or false/);
    expect(bad.join('\n')).toMatch(/BEING_ASH_FEATURES: "flying" is not a feature/);
    expect(bad.join('\n')).toMatch(/BEING_ASH_DAILY_CAP_USD/);
    expect(bad.join('\n')).toMatch(/BEING_ASH_HOME must name the place ash is born at/);
    // The neighbour's own numbers are still checked when BEINGS is unset (#187).
    expect(settingsProblems({ BEING_NEIGHBOUR_DAILY_CAP_USD: '-1' })[0]).toMatch(/BEING_NEIGHBOUR_DAILY_CAP_USD/);
  });

  it("reads each being's plan, the neighbour keeping its older switches and its home at the shrine", () => {
    expect(beingPlan({}, NEIGHBOUR)).toEqual({ id: NEIGHBOUR, enabled: true, public: true, home: 'shrine', features: new Set(FEATURES) });
    expect(beingPlan({ ENABLE_NEIGHBOUR: 'false', NEIGHBOUR_PUBLIC: 'no' }, NEIGHBOUR)).toMatchObject({ enabled: false, public: false });
    expect(beingPlan({ NEIGHBOUR_PUBLIC: 'no', BEING_NEIGHBOUR_PUBLIC: 'yes' }, NEIGHBOUR).public).toBe(true);
    const wren = beingPlan({ BEING_WREN_HOME: ' tidepool ', BEING_WREN_FEATURES: 'projects, visitors' }, 'wren');
    expect(wren).toEqual({ id: 'wren', enabled: true, public: true, home: 'tidepool', features: new Set(['projects', 'visitors']) });
    expect(parseFeatures('none')).toEqual(new Set());
    expect(parseFeatures(undefined)).toEqual(new Set(FEATURES));
  });

  it("gives every new being the neighbour's cheap defaults, never Murmel's models or budget", () => {
    const env = { ANTHROPIC_API_KEY: 'k', BRAIN_ALL: 'anthropic:claude-opus-5-5', WALLET_START_USD: '20', DAILY_CAP_USD: '3' };
    const wren = beingSettings(env, 'wren');
    expect(wren.env.BRAIN_QUICK).toBe(NEIGHBOUR_MODELS.BRAIN_QUICK);
    expect(wren.env.BRAIN_DEEP).toBe(NEIGHBOUR_MODELS.BRAIN_DEEP);
    expect(wren.ledger.startUsd).toBe(5);
    expect(wren.ledger.dailyCapUsd).toBe(0.5);
    expect(beingSettings({ ...env, BEING_WREN_DAILY_CAP_USD: '0.2' }, 'wren').ledger.dailyCapUsd).toBe(0.2);
    expect(beingSettings(env, MURMEL).ledger.dailyCapUsd).toBe(3); // Murmel's, as ever
  });
});

describe('features: groups of tools', () => {
  it('places every tool in the base set or in exactly one feature', () => {
    const grouped = [...BASE_TOOLS, ...Object.values(FEATURE_TOOLS).flat()];
    expect(new Set(grouped).size).toBe(grouped.length); // no tool in two places
    expect([...grouped].sort()).toEqual(WORLD_TOOLS.map((t) => t.name).sort()); // and none left out
    expect(Object.keys(FEATURE_TOOLS).sort()).toEqual([...FEATURES].sort());
  });

  it('take effect only once built for every being; until then a being has the base tools, whatever its switches say', () => {
    const all = new Set(FEATURES);
    const names = (features: ReadonlySet<(typeof FEATURES)[number]>) => toolsFor('wren', true, features).map((t) => t.name);
    const ready = [...READY_FOR_ALL].flatMap((f) => FEATURE_TOOLS[f]);
    expect(names(all).sort()).toEqual([...BASE_TOOLS, ...ready].sort());
    expect(names(new Set()).sort()).toEqual([...BASE_TOOLS].sort());
    for (const f of FEATURES.filter((x) => !READY_FOR_ALL.has(x)))
      for (const t of FEATURE_TOOLS[f]) expect(mayUse('wren', t, all), t).toBe(false);
    // Murmel keeps every tool, its social ones when it has accounts.
    expect(toolsFor(MURMEL, true)).toEqual(WORLD_TOOLS);
    expect(toolsFor(MURMEL, false).map((t) => t.name)).not.toContain('post_update');
  });
});

describe('a third being, from settings alone', () => {
  const WREN = { BEINGS: 'neighbour,wren', BEING_WREN_HOME: 'tidepool' };

  it('is placed unborn at its home with its own wallet, then born through its own brain', async () => {
    const seen: DecideRequest[] = [];
    const decider: Decider = { decide: (req) => (seen.push(req), new MockProvider(3).decide(req)) };
    const a = app(WREN, { deciders: { wren: decider } });
    expect([...a.others.keys()]).toEqual([NEIGHBOUR, 'wren']);
    expect(a.neighbour).toBe(a.others.get(NEIGHBOUR));
    const body = a.world.body('wren');
    expect(body).toMatchObject({ mode: 'unborn', locationId: 'tidepool', home: 'tidepool' });
    const wren = a.others.get('wren')!;
    expect(wren.ledger.balance()).toBe(5);
    expect(wren.ledger.cfg.dailyCapUsd).toBe(0.5);
    await wren.brain.step(Date.now());
    expect(seen[0].tools.map((t) => t.name)).toEqual(['be_born']);
    expect(a.world.body('wren').mode).toBe('awake');
    expect(a.world.body('wren').identity.name).not.toBe('');
    expect(a.world.body(NEIGHBOUR).mode).toBe('unborn'); // the others are untouched
  });

  it('answers on the public routes as its own page, and is hidden or switched off by its own settings', async () => {
    const a = app(WREN);
    const base = await listen(a);
    const wallet = await (await fetch(`${base}/api/wallet?being=wren`)).json();
    expect(wallet.status.balance).toBe(5);
    expect((await fetch(`${base}/api/artifacts?being=wren`)).status).toBe(200);
    expect(a.world.snapshot(Date.now(), false).beings.map((b) => b.id)).toEqual([MURMEL, NEIGHBOUR, 'wren']);

    const hidden = app({ ...WREN, BEING_WREN_PUBLIC: 'false' });
    const hb = await listen(hidden);
    expect((await fetch(`${hb}/api/wallet?being=wren`)).status).toBe(404);
    expect(hidden.world.snapshot(Date.now(), false).beings.map((b) => b.id)).toEqual([MURMEL, NEIGHBOUR]);
    expect(hidden.world.snapshot(Date.now(), true).beings.map((b) => b.id)).toContain('wren'); // the keeper sees it

    const off = app({ ...WREN, BEING_WREN_ENABLED: 'false' });
    expect(off.others.has('wren')).toBe(false);
    expect(off.world.beings.has('wren')).toBe(false);
  });

  it('answers to the keeper: its own wallet is topped up by ?being=wren', async () => {
    const a = app(WREN);
    const base = await listen(a);
    const r = await fetch(`${base}/api/admin/credit?being=wren`, {
      method: 'POST',
      headers: { authorization: `Bearer ${BASE.ADMIN_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 2 }),
    });
    expect(await r.json()).toEqual({ balance: 7 });
    expect(a.others.get(NEIGHBOUR)!.ledger.balance()).toBe(5);
  });

  it('BEINGS without the neighbour has no neighbour', () => {
    const a = app({ BEINGS: 'wren', BEING_WREN_HOME: 'tidepool' });
    expect(a.neighbour).toBeNull();
    expect([...a.others.keys()]).toEqual(['wren']);
    expect(a.world.beings.has(NEIGHBOUR)).toBe(false);
  });
});
