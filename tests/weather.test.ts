import { describe, expect, it } from 'vitest';
import { WEATHER_STATES, type Weather } from '../shared/types';
import { perception } from '../server/src/brain/prompt';
import { kvSet, openDb } from '../server/src/db';
import { photographSvg } from '../server/src/studio/photo';
import { frameShot } from '../server/src/world/photograph';
import { WEATHER_SLOT_MS, seasonOf, weatherAt, weatherWords } from '../server/src/world/weather';
import { World } from '../server/src/world/world';

const HOUR = 3600_000;
const YEAR_START = new Date(2026, 0, 1).getTime();
const SEEDS = [1, 42, 4242, 90210];

/** Every hour of 2026 for a seed. */
const year = (seed: number) =>
  Array.from({ length: 365 * 24 }, (_, h) => YEAR_START + h * HOUR).map((at) => ({ at, w: weatherAt(at, seed) }));

describe('the island weather', () => {
  it('is the same for the same moment and seed, and a restarted world keeps its seed', () => {
    const at = new Date(2026, 11, 2, 9).getTime();
    expect(weatherAt(at, 7)).toEqual(weatherAt(at, 7));
    const db = openDb(':memory:');
    const first = new World(db, at);
    const again = new World(db, at + 1000);
    expect(again.weatherSeed).toBe(first.weatherSeed);
    expect(again.weather(at)).toEqual(first.weather(at));
    // Another seed is another island's weather.
    const week = Array.from({ length: 7 * 24 }, (_, h) => at + h * HOUR);
    expect(week.some((t) => weatherAt(t, 1).state !== weatherAt(t, 2).state)).toBe(true);
  });

  it('follows the seasons of the island calendar', () => {
    expect([0, 1, 11].map(seasonOf)).toEqual(['winter', 'winter', 'winter']);
    expect([2, 3, 4].map(seasonOf)).toEqual(['spring', 'spring', 'spring']);
    expect([5, 6, 7].map(seasonOf)).toEqual(['summer', 'summer', 'summer']);
    expect([8, 9, 10].map(seasonOf)).toEqual(['autumn', 'autumn', 'autumn']);
    expect(weatherAt(new Date(2026, 6, 15, 12).getTime(), 3).season).toBe('summer');
  });

  it('snows only in winter, and every kind of weather comes in a year', () => {
    const seen = new Set<string>();
    let winterSnow = 0;
    for (const seed of SEEDS)
      for (const { at, w } of year(seed)) {
        seen.add(w.state);
        if (w.state === 'snow') {
          expect([11, 0, 1], new Date(at).toISOString()).toContain(new Date(at).getMonth());
          winterSnow++;
        }
        // Snow falls in snow and in snowstorms, never alongside rain.
        if (w.state === 'snow') expect(w.snow).toBeGreaterThan(0);
        if (w.snow > 0) expect(['snow', 'storm']).toContain(w.state);
        expect(w.snow > 0 && w.rain > 0).toBe(false);
      }
    expect(winterSnow).toBeGreaterThan(0);
    expect([...seen].sort()).toEqual([...WEATHER_STATES].sort());
  });

  it('storms in the winter cold bring snow, not rain', () => {
    let snowstorms = 0;
    for (const seed of SEEDS)
      for (const { at, w } of year(seed)) {
        if (w.season !== 'winter' || w.state !== 'storm' || w.temp !== 'cold') continue;
        if (w.snow > 0) {
          snowstorms++;
          expect(w.rain, new Date(at).toISOString()).toBe(0);
        }
      }
    expect(snowstorms).toBeGreaterThan(0);
    // Whenever winter snow is falling, no rain falls with it.
    for (const seed of SEEDS)
      for (const { w } of year(seed)) if (w.season === 'winter' && (w.state === 'snow' || w.snow > 0)) expect(w.rain).toBe(0);
  });

  it('holds a new state for at least half an hour, so it never flickers back and forth', () => {
    for (const seed of [42, 4242]) {
      const slots = Array.from({ length: 365 * 144 }, (_, i) => weatherAt(YEAR_START + i * WEATHER_SLOT_MS, seed).state);
      let runStart = 0;
      const short: number[] = [];
      for (let i = 1; i < slots.length; i++)
        if (slots[i] !== slots[i - 1]) {
          if (runStart > 0 && i - runStart < 3) short.push(i);
          runStart = i;
        }
      // Only the month edge where winter snow becomes rain may cut a state short.
      const notAtSeasonEdge = short.filter((i) => new Date(YEAR_START + i * WEATHER_SLOT_MS).getDate() !== 1);
      expect(notAtSeasonEdge).toEqual([]);
    }
  });

  it('moves through the year without a jump at the season edges', () => {
    // Across the last midnight of February, cloud and wind barely move: the season lean is blended, not switched.
    const edge = new Date(2026, 2, 1).getTime();
    for (const seed of SEEDS) {
      const [a, b] = [weatherAt(edge - 60_000, seed), weatherAt(edge, seed)];
      expect(Math.abs(a.cloud - b.cloud)).toBeLessThanOrEqual(0.02);
      expect(Math.abs(a.wind - b.wind)).toBeLessThanOrEqual(0.02);
    }
    // Mid-January is colder than mid-July on the same seed and hour.
    const cold = ['cold', 'cool', 'mild', 'warm'];
    let colder = 0;
    for (let d = 0; d < 30; d++) {
      const jan = weatherAt(new Date(2026, 0, 1 + d, 14).getTime(), 42).temp;
      const jul = weatherAt(new Date(2026, 6, 1 + d, 14).getTime(), 42).temp;
      if (cold.indexOf(jan) < cold.indexOf(jul)) colder++;
    }
    expect(colder).toBe(30);
  });

  it('changes every few hours, with amounts that move gradually in between', () => {
    const hours = year(42);
    let spells = 1;
    let jumps = 0;
    for (let i = 1; i < hours.length; i++) {
      const [a, b] = [hours[i - 1].w, hours[i].w];
      if (a.state !== b.state) spells++;
      for (const k of ['cloud', 'rain', 'snow', 'fog', 'wind'] as const) {
        expect(b[k]).toBeGreaterThanOrEqual(0);
        expect(b[k]).toBeLessThanOrEqual(1);
      }
      if (Math.abs(a.cloud - b.cloud) > 0.5) jumps++;
    }
    const perSpell = hours.length / spells;
    expect(perSpell).toBeGreaterThan(2);
    expect(perSpell).toBeLessThan(8);
    expect(jumps).toBe(0); // cloud never leaps from one hour to the next
  });

  it('is one plain line of fact in what the being perceives', () => {
    const now = new Date(2026, 11, 2, 9).getTime();
    const db = openDb(':memory:');
    const world = new World(db, now);
    const text = perception({
      world,
      now,
      wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
      newEvents: [],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: [],
    });
    const line = text.split('\n').find((l) => l.startsWith('Weather:'));
    expect(line).toBe(`Weather: ${weatherWords(world.weather(now))}.`);
    expect(line).toMatch(/^Weather: [a-z ]+, (cold|cool|mild|warm), winter\.$/);
    expect(weatherWords({ ...world.weather(now), state: 'light_rain', temp: 'cool', season: 'winter' })).toBe('light rain, cool, winter');
  });

  it('is sent with the world', () => {
    const now = new Date(2026, 11, 2, 9).getTime();
    const world = new World(openDb(':memory:'), now);
    expect(world.snapshot(now).weather).toEqual(world.weather(now));
  });
});

describe('photographs show the weather', () => {
  const now = new Date(2026, 11, 2, 12).getTime();
  const sky = (seed: number) => {
    const db = openDb(':memory:');
    kvSet(db, 'weatherSeed', seed);
    return new World(db, now);
  };
  const base: Weather = { state: 'clear', season: 'summer', temp: 'mild', cloud: 0.1, rain: 0, snow: 0, fog: 0, wind: 0.2 };

  it('hands the renderer the weather at the moment it is taken', () => {
    const world = sky(5);
    world.agent.locationId = 'garden';
    expect(frameShot(world, 'here', 'wide', now).scene.weather).toEqual(world.weather(now));
  });

  it('draws rain streaks, snowflakes, fog and overcast light, and the season in the grass', () => {
    const world = sky(5);
    world.agent.locationId = 'garden';
    const scene = frameShot(world, 'here', 'wide', now).scene;
    const draw = (w: Weather) => photographSvg({ ...scene, weather: w }).svg;
    const lines = (svg: string) => (svg.match(/<line /g) ?? []).length;
    const clear = draw(base);
    const rain = draw({ ...base, state: 'rain', cloud: 0.9, rain: 0.8, wind: 0.6 });
    expect(lines(rain)).toBeGreaterThan(lines(clear) + 100);
    expect(rain).not.toContain('#3f7fc4'); // the clear blue sky has greyed over
    const snow = draw({ ...base, state: 'snow', season: 'winter', temp: 'cold', cloud: 0.8, snow: 0.8 });
    expect((snow.match(/fill="#ffffff" opacity="0.8"/g) ?? []).length).toBeGreaterThan(100);
    expect(draw({ ...base, state: 'fog', fog: 0.8 }).length).toBeGreaterThan(clear.length);
    expect(draw({ ...base, season: 'autumn' })).not.toEqual(clear);
    expect(draw({ ...base, season: 'autumn' })).not.toEqual(draw({ ...base, season: 'winter' }));
  });
});

describe("the keeper's screenshot override (dev builds only)", () => {
  it('shows a chosen weather and season, and ignores anything else', async () => {
    const { weatherOverride } = await import('../client/src/gfx/weather');
    expect(weatherOverride('?weather=snow')).toMatchObject({ state: 'snow', season: 'winter' });
    expect(weatherOverride('?weather=rain&season=autumn')).toMatchObject({ state: 'rain', season: 'autumn' });
    expect(weatherOverride('?weather=rain&season=monsoon')?.season).toBe('summer');
    expect(weatherOverride('?weather=hail')).toBeNull();
    expect(weatherOverride('?phase=0.5')).toBeNull();
  });
});

describe('the weather on screen', () => {
  it('shows the first weather from the server at once, then eases into changes, and snow lies a while', async () => {
    const { Vector3 } = await import('three');
    const { buildWeather } = await import('../client/src/gfx/weather');
    const { seasonUniforms } = await import('../client/src/gfx/season');
    const view = buildWeather('low');
    const viewer = new Vector3(0, 10, 0);
    const snowing: Weather = { state: 'snow', season: 'winter', temp: 'cold', cloud: 0.95, rain: 0, snow: 0.6, fog: 0.2, wind: 0.3 };
    view.set(snowing);
    const first = view.update(10, viewer);
    expect(first.overcast).toBe(1); // no fade in from a clear sky on page load
    expect(first.haze).toBeCloseTo(0.2);
    expect(seasonUniforms.uSnowCover.value).toBeCloseTo(0.84);
    view.set({ ...snowing, state: 'clear', cloud: 0.1, snow: 0, fog: 0 });
    const next = view.update(10.5, viewer);
    expect(next).toBe(first); // the same object every frame
    expect(next.overcast).toBeGreaterThan(0.9); // easing, not jumping
    expect(seasonUniforms.uSnowCover.value).toBeGreaterThan(0.83); // the snow melts slowly
  });
});
