// The island's weather and seasons, made here in code: no weather service (rule 5).
// It is decided by the island's local date and time (its time zone, #134) and a seed the world keeps, so a restart
// changes nothing and every visitor sees the same sky. Slow noise over time gives a new spell every few hours, and the
// amounts in between (cloud, rain, wind, fog) move smoothly, so the island can pass from one into the next.
import type { Season, Weather, WeatherState } from '../../../shared/types.js';

/** Hours between the noise's knots: roughly how long a spell of weather lasts. */
export const WEATHER_SPELL_HOURS = 4;
const HOUR = 3600_000;

/** Northern seasons by the island's calendar month (0 = January). */
export function seasonOf(month: number): Season {
  if (month === 11 || month <= 1) return 'winter';
  if (month <= 4) return 'spring';
  if (month <= 7) return 'summer';
  return 'autumn';
}

/** A number in [0, 1) for (seed, channel, knot): the same inputs always give the same number. */
function knot(seed: number, channel: number, i: number): number {
  let h = (seed ^ Math.imul(channel + 1, 0x9e3779b1) ^ Math.imul(i, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** Smooth noise in [0, 1) over time, measured in spells. */
function noise(seed: number, channel: number, t: number): number {
  const i = Math.floor(t);
  const f = t - i;
  const s = f * f * (3 - 2 * f);
  return knot(seed, channel, i) * (1 - s) + knot(seed, channel, i + 1) * s;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** How each season leans: cloudier winters, drier summers, windier autumns. */
type Lean = { cloud: number; wind: number; fog: number };
const LEAN: Record<Season, Lean> = {
  winter: { cloud: 0.08, wind: 0.04, fog: 0.06 },
  spring: { cloud: 0.02, wind: 0, fog: 0.04 },
  summer: { cloud: -0.1, wind: -0.06, fog: -0.08 },
  autumn: { cloud: 0.04, wind: 0.08, fog: 0.08 },
};

const DAY = 24 * HOUR;
/** Days either side of a season's first day over which one season's lean gives way to the next. */
const LEAN_BLEND_DAYS = 7;

/** The season's lean at a moment, passing gradually into the next across two weeks around the month edge. */
function leanAt(now: number): Lean {
  const before = new Date(now - LEAN_BLEND_DAYS * DAY);
  const after = new Date(now + LEAN_BLEND_DAYS * DAY);
  const a = LEAN[seasonOf(before.getMonth())];
  const b = LEAN[seasonOf(after.getMonth())];
  if (a === b) return a;
  // Two weeks hold at most one season edge: the first day of the month `after` falls in.
  const edge = new Date(after.getFullYear(), after.getMonth(), 1).getTime();
  const f = clamp01((now - edge + LEAN_BLEND_DAYS * DAY) / (2 * LEAN_BLEND_DAYS * DAY));
  const s = f * f * (3 - 2 * f);
  return { cloud: a.cloud + (b.cloud - a.cloud) * s, wind: a.wind + (b.wind - a.wind) * s, fog: a.fog + (b.fog - a.fog) * s };
}

/** Rough °C by day of the year: coldest in mid-January (3), warmest in mid-July (20), smooth in between. */
function seasonalTemp(date: Date): number {
  const dayOfYear = (date.getTime() - new Date(date.getFullYear(), 0, 1).getTime()) / DAY;
  return 11.5 - 8.5 * Math.cos((2 * Math.PI * (dayOfYear - 15)) / 365);
}

/** The amounts at a moment, before a state is settled on. */
function conditions(now: number, seed: number) {
  const date = new Date(now);
  const lean = leanAt(now);
  const hour = date.getHours() + date.getMinutes() / 60;
  const t = now / (WEATHER_SPELL_HOURS * HOUR);
  // Two octaves each, so spells have some texture inside them.
  const cloud = clamp01(noise(seed, 1, t) * 0.88 + noise(seed, 2, t * 2) * 0.12 + lean.cloud);
  const wind = clamp01(noise(seed, 3, t * 0.8) * 0.88 + noise(seed, 4, t * 2) * 0.12 + lean.wind);
  const mist = clamp01(noise(seed, 5, t * 1.3) + lean.fog);
  // Coolest before dawn, warmest mid-afternoon; cloud keeps the day cooler.
  const temp = seasonalTemp(date) + 4 * Math.sin(((hour - 9) / 24) * Math.PI * 2) + (noise(seed, 6, t / 4) - 0.5) * 6 - cloud * 2;
  const wet = clamp01((cloud - 0.6) / 0.3);
  // Snow needs the cold and a winter month.
  const snowy = seasonOf(date.getMonth()) === 'winter' && temp <= 2;
  return { cloud, wind, mist, temp, wet, snowy };
}

type Kind = { state: WeatherState; snowy: boolean };

/** The state the amounts at a moment point to. A storm in snowy cold is a snowstorm. */
function kindAt(now: number, seed: number): Kind {
  const { cloud, wind, mist, wet, snowy } = conditions(now, seed);
  let state: WeatherState;
  if (cloud > 0.8 && wind > 0.62) state = 'storm';
  else if (wet >= 0.5) state = snowy ? 'snow' : 'rain';
  else if (wet >= 0.12) state = snowy ? 'snow' : 'light_rain';
  else if (mist > 0.72 && wind < 0.5) state = 'fog';
  else if (wind > 0.72) state = 'wind';
  else if (cloud > 0.42) state = 'cloudy';
  else state = 'clear';
  return { state, snowy: snowy && (state === 'snow' || state === 'storm') };
}

/** The state is looked at every ten minutes, and a new one has to hold for half an hour before the island takes it,
 * so amounts hovering at a threshold don't flip the weather back and forth. */
export const WEATHER_SLOT_MS = 10 * 60_000;
const SETTLE_SLOTS = 3;
const LOOK_BACK_SLOTS = 36;

/** The latest state that held for SETTLE_SLOTS slots in a row. */
function settledKind(now: number, seed: number): Kind {
  const slot = Math.floor(now / WEATHER_SLOT_MS);
  let latest: Kind | undefined;
  let prev = '';
  let run = 0;
  for (let k = 0; k < LOOK_BACK_SLOTS; k++) {
    const kind = kindAt((slot - k) * WEATHER_SLOT_MS, seed);
    latest ??= kind;
    const key = `${kind.state}:${kind.snowy}`;
    run = key === prev ? run + 1 : 1;
    prev = key;
    if (run === SETTLE_SLOTS) return kind;
  }
  return latest as Kind;
}

/** The weather on the island at a moment, for a world's seed. */
export function weatherAt(now: number, seed: number): Weather {
  const c = conditions(now, seed);
  const season = seasonOf(new Date(now).getMonth());
  let { state, snowy } = settledKind(now, seed);
  // Snow settled just before a winter month ended turns to rain with the month.
  if (snowy && season !== 'winter') {
    snowy = false;
    if (state === 'snow') state = c.wet >= 0.5 ? 'rain' : 'light_rain';
  }
  const falling =
    state === 'storm' ? Math.max(0.8, c.wet) : state === 'rain' || state === 'light_rain' || state === 'snow' ? Math.max(0.1, c.wet) : 0;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    state,
    season,
    temp: c.temp <= 4 ? 'cold' : c.temp <= 12 ? 'cool' : c.temp <= 20 ? 'mild' : 'warm',
    cloud: r2(c.cloud),
    rain: r2(snowy ? 0 : falling),
    snow: r2(snowy ? falling : 0),
    fog: r2(state === 'fog' ? Math.max(0.3, Math.min(1, 0.45 + (c.mist - 0.72) * 2)) : falling * 0.3),
    wind: r2(c.wind),
  };
}

/** "light rain, cool, winter": the weather as plain words. */
export function weatherWords(w: Weather): string {
  return `${w.state.replace('_', ' ')}, ${w.temp}, ${w.season}`;
}

/** A new world's weather seed. */
export const newWeatherSeed = () => Math.floor(Math.random() * 2 ** 31);

/** How a moment's weather is said after a place or a light: "under a clear sky", "in light rain". */
export const WEATHER_PHRASE: Record<WeatherState, string> = {
  clear: 'under a clear sky',
  cloudy: 'under cloud',
  fog: 'in fog',
  light_rain: 'in light rain',
  rain: 'in the rain',
  wind: 'in the wind',
  storm: 'in a storm',
  snow: 'in falling snow',
};
