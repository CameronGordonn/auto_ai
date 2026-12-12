import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Replay } from '../shared/replay';
import type { AgentState, Weather } from '../shared/types';

// No DOM here: a stand-in element that accepts whatever the player does to it.
function fakeEl(): unknown {
  const el: Record<string, unknown> = { style: {}, classList: { add() {}, remove() {}, toggle() {} }, hidden: false };
  return new Proxy(el, {
    get: (t, k) => (k in t ? t[k as string] : (t[k as string] = k === 'querySelector' ? () => fakeEl() : () => {})),
    set: (t, k, v) => ((t[k as string] = v), true),
  });
}

const HOUR = 3_600_000;
const w = (cloud: number): Weather => ({ state: 'cloudy', season: 'winter', temp: 'cold', cloud, rain: 0, snow: 0, fog: 0, wind: 0 });
const replay: Replay = {
  from: 0,
  to: 2 * HOUR,
  hours: 2,
  phase: 0.25,
  weather: [w(0.1), w(0.5), w(0.9)],
  name: 'Murmel',
  start: { place: 'burrow', asleep: false },
  places: [{ id: 'burrow', name: 'The Burrow', x: 0, z: 0 }],
  events: [{ at: HOUR, type: 'woke' }],
};

describe('ReplayPlayer and the weather', () => {
  let now = 0;
  beforeEach(() => {
    now = 1000;
    vi.stubGlobal('document', {
      createElement: fakeEl,
      querySelectorAll: () => [],
      body: { append() {}, appendChild() {}, classList: { add() {}, remove() {} } },
    });
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => replay }));
  });
  afterEach(() => vi.unstubAllGlobals());

  async function setup() {
    const { ReplayPlayer } = await import('../client/src/replay');
    const calls: Array<[Weather | null, boolean]> = [];
    const p = new ReplayPlayer({ world: () => null, follow() {}, weather: (x, fast) => calls.push([x, fast]) });
    await p.load();
    p.start();
    return { p, calls };
  }
  const agent = {
    mode: 'awake',
    locationId: 'burrow',
    position: [0, 0, 0],
    heading: 0,
    travel: null,
    lastSaid: null,
  } as unknown as AgentState;

  it('hands each frame the sampled weather, quickly', async () => {
    const { p, calls } = await setup();
    now += 200;
    p.frame(agent, 0.5);
    expect(p.playing).toBe(true);
    expect(calls.at(-1)).toEqual([w(0.1), true]);
  });

  it('gives the live weather back when skipped', async () => {
    const { p, calls } = await setup();
    p.skip();
    p.frame(agent, 0.5);
    expect(p.playing).toBe(false);
    expect(calls.at(-1)).toEqual([null, false]);
  });

  it('gives the live weather back at the natural end', async () => {
    const { p, calls } = await setup();
    for (let i = 0; i < 4000 && p.playing; i++) {
      now += 1000;
      p.frame(agent, 0.5);
    }
    expect(p.playing).toBe(false);
    expect(calls.at(-1)).toEqual([null, false]);
  });
});

describe("another being's day (#266)", () => {
  let asked: string[] = [];
  let answers: Map<string, (r: Replay) => void>;
  const stored = new Map<string, string>();
  beforeEach(() => {
    asked = [];
    answers = new Map();
    stored.clear();
    vi.stubGlobal('document', {
      createElement: fakeEl,
      querySelectorAll: () => [],
      body: { append() {}, appendChild() {}, classList: { add() {}, remove() {} } },
    });
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
    vi.stubGlobal('performance', { now: () => 0 });
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return new Promise((r) => answers.set(url, (body) => r({ ok: true, json: async () => body })));
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const player = async () => {
    const { ReplayPlayer } = await import('../client/src/replay');
    return new ReplayPlayer({ world: () => null, follow() {}, weather() {} });
  };
  const MURMELS = '/api/replay?hours=24';
  const ILOS = '/api/replay?hours=24&being=neighbour';

  it("loads the shown being's own day, and plays it as that being's", async () => {
    const p = await player();
    const loading = p.load('neighbour');
    answers.get(ILOS)!({ ...replay, name: 'Ilo' });
    await loading;
    expect(asked).toEqual([ILOS]);
    expect(p.being).toBe('neighbour');
    p.start();
    expect(p.playing).toBe(true);
    // Seen today for Ilo's day only: Murmel's is still offered.
    expect([...stored.keys()]).toEqual(['replaySeen:neighbour']);
  });

  it('drops a day that arrives after the page moved to another being, and ends one playing without a word', async () => {
    const p = await player();
    const murmels = p.load();
    answers.get(MURMELS)!(replay);
    await murmels;
    p.start();
    expect(p.playing).toBe(true);
    const ilos = p.load('neighbour'); // the visitor opens Ilo's page mid-replay
    expect(p.playing).toBe(false);
    const back = p.load(); // and back to Murmel's before Ilo's day arrives
    answers.get(ILOS)!({ ...replay, name: 'Ilo' });
    await ilos;
    expect(p.being).toBe('murmel');
    p.start();
    expect(p.playing).toBe(false); // Ilo's late answer was not kept; Murmel's isn't here yet
    answers.get(MURMELS)!(replay);
    await back;
    p.start();
    expect(p.playing).toBe(true);
  });
});
