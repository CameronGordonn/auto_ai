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

/** How each season leans: cloudier winters, drier summers, windier autumns. Temperatures are rough °C. */
const LEAN: Record<Season, { cloud: number; wind: number; fog: number; temp: number }> = {
  winter: { cloud: 0.08, wind: 0.04, fog: 0.06, temp: 3 },
  spring: { cloud: 0.02, wind: 0, fog: 0.04, temp: 11 },
  summer: { cloud: -0.1, wind: -0.06, fog: -0.08, temp: 20 },
  autumn: { cloud: 0.04, wind: 0.08, fog: 0.08, temp: 12 },
};

/** The weather on the island at a moment, for a world's seed. */
export function weatherAt(now: number, seed: number): Weather {
  const date = new Date(now);
  const season = seasonOf(date.getMonth());
  const lean = LEAN[season];
  const hour = date.getHours() + date.getMinutes() / 60;
  const t = now / (WEATHER_SPELL_HOURS * HOUR);
  // Two octaves each, so spells have some texture inside them.
  const cloud = clamp01(noise(seed, 1, t) * 0.88 + noise(seed, 2, t * 2) * 0.12 + lean.cloud);
  const wind = clamp01(noise(seed, 3, t * 0.8) * 0.88 + noise(seed, 4, t * 2) * 0.12 + lean.wind);
  const mist = clamp01(noise(seed, 5, t * 1.3) + lean.fog);
  // Coolest before dawn, warmest mid-afternoon; cloud keeps the day cooler.
  const temp = lean.temp + 4 * Math.sin(((hour - 9) / 24) * Math.PI * 2) + (noise(seed, 6, t / 4) - 0.5) * 6 - cloud * 2;
  const wet = clamp01((cloud - 0.6) / 0.3);
  const snowy = season === 'winter' && temp <= 2;

  let state: WeatherState;
  if (cloud > 0.8 && wind > 0.62) state = 'storm';
  else if (wet >= 0.5) state = snowy ? 'snow' : 'rain';
  else if (wet >= 0.12) state = snowy ? 'snow' : 'light_rain';
  else if (mist > 0.72 && wind < 0.5) state = 'fog';
  else if (wind > 0.72) state = 'wind';
  else if (cloud > 0.42) state = 'cloudy';
  else state = 'clear';

  const falling = state === 'storm' ? Math.max(0.8, wet) : state === 'rain' || state === 'light_rain' || state === 'snow' ? wet : 0;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    state,
    season,
    temp: temp <= 4 ? 'cold' : temp <= 12 ? 'cool' : temp <= 20 ? 'mild' : 'warm',
    cloud: r2(cloud),
    rain: r2(state === 'snow' ? 0 : falling),
    snow: r2(state === 'snow' ? falling : 0),
    fog: r2(state === 'fog' ? Math.min(1, 0.45 + (mist - 0.72) * 2) : falling * 0.3),
    wind: r2(wind),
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
