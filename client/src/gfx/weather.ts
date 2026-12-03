// The island's weather on screen (#190): rain and snow falling around the viewer, fog, overcast light, wind in the
// plants and on the water, and the season's colours. The server decides the weather; this only shows it, easing from
// one spell into the next. Particles are one draw call each, and few on the low graphics tier.
import * as THREE from 'three';
import { SEASONS, WEATHER_STATES, type Season, type Weather, type WeatherState } from '../../../shared/types';
import { SEASON_TINT, seasonUniforms } from './season';
import { setWindStrength } from './vegetation';
import { seaChop } from './water';

/** What the scene needs from the weather each frame. */
export interface WeatherEffects {
  /** 0..1: how grey the sky is and how much the sun is hidden. */
  overcast: number;
  /** 0..1: how thick the fog is. */
  haze: number;
}

export interface WeatherView {
  group: THREE.Group;
  /** `fast`: true while a replay plays (ease at its pace), false once it ends (catch up fast to live, then go slow
   * again); left out by the live feed, which keeps whichever it was. */
  set(w: Weather | null, fast?: boolean): void;
  /** Ease toward the weather and move the rain and snow around the viewer. */
  update(t: number, viewer: THREE.Vector3): WeatherEffects;
}

/** The amounts for each kind of weather, for the dev-only ?weather= override. */
const PRESET: Record<WeatherState, Omit<Weather, 'state' | 'season' | 'temp'>> = {
  clear: { cloud: 0.15, rain: 0, snow: 0, fog: 0, wind: 0.2 },
  cloudy: { cloud: 0.7, rain: 0, snow: 0, fog: 0.05, wind: 0.35 },
  fog: { cloud: 0.5, rain: 0, snow: 0, fog: 0.9, wind: 0.1 },
  light_rain: { cloud: 0.7, rain: 0.3, snow: 0, fog: 0.1, wind: 0.3 },
  rain: { cloud: 0.88, rain: 0.75, snow: 0, fog: 0.22, wind: 0.5 },
  wind: { cloud: 0.35, rain: 0, snow: 0, fog: 0, wind: 0.95 },
  storm: { cloud: 0.95, rain: 1, snow: 0, fog: 0.3, wind: 0.95 },
  snow: { cloud: 0.8, rain: 0, snow: 0.7, fog: 0.2, wind: 0.25 },
};

/** Dev builds only: ?weather=rain (and ?season=autumn) shows that weather, for the keeper's screenshots. */
export function weatherOverride(search: string): Weather | null {
  const q = new URLSearchParams(search);
  const state = q.get('weather') as WeatherState | null;
  const season = q.get('season') as Season | null;
  if (!state || !WEATHER_STATES.includes(state)) return null;
  return {
    state,
    season: season && SEASONS.includes(season) ? season : state === 'snow' ? 'winter' : 'summer',
    temp: state === 'snow' ? 'cold' : 'mild',
    ...PRESET[state],
  };
}

const BOX = 48; // the width of the falling weather around the viewer
const HIGH = 26;

/** How much faster the weather eases while a replay plays (its hours pass in a second or two). */
const REPLAY_EASE = 15;

export function buildWeather(quality: 'high' | 'low'): WeatherView {
  const group = new THREE.Group();
  const pinned = import.meta.env.DEV ? weatherOverride(globalThis.location?.search ?? '') : null;
  let target: Weather | null = pinned;
  const shown = { cloud: 0, rain: 0, snow: 0, fog: 0, wind: 0.3, cover: 0 };
  const tint = new THREE.Color(1, 1, 1);
  let snapped = !!pinned;
  let hurry = false;
  let replaying = false;
  let last = -1;

  // Rain: short streaks.
  const drops = quality === 'high' ? 1600 : 220;
  const rainPos = new Float32Array(drops * 6);
  const rainSeed = new Float32Array(drops * 3);
  for (let i = 0; i < drops; i++) rainSeed.set([Math.random() * BOX, Math.random() * HIGH, Math.random() * BOX], i * 3);
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.LineBasicMaterial({ color: '#dde8ef', transparent: true, opacity: 0.5, depthWrite: false });
  const rain = new THREE.LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;

  // Snow: soft points.
  const flakes = quality === 'high' ? 1400 : 200;
  const snowPos = new Float32Array(flakes * 3);
  const snowSeed = new Float32Array(flakes * 3);
  for (let i = 0; i < flakes; i++) snowSeed.set([Math.random() * BOX, Math.random() * HIGH, Math.random() * BOX], i * 3);
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snowMat = new THREE.PointsMaterial({
    color: '#ffffff',
    size: quality === 'high' ? 0.22 : 0.3,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const snow = new THREE.Points(snowGeo, snowMat);
  snow.frustumCulled = false;
  group.add(rain, snow);

  const wrap = (v: number, size: number) => ((v % size) + size) % size;
  const effects: WeatherEffects = { overcast: 0, haze: 0 }; // reused every frame

  return {
    group,
    set(w, fast) {
      if (pinned) return;
      if (fast !== undefined) {
        replaying = fast;
        if (fast) hurry = true;
      }
      // The first weather from the server is shown at once, not faded into from a clear sky; later changes ease.
      if (!target && w) snapped = true;
      target = w;
    },
    update(t, viewer) {
      const dt = last < 0 ? 0 : Math.min(0.5, t - last);
      last = t;
      const w = target;
      if (w) {
        const quick = hurry ? REPLAY_EASE : 1;
        // About ten seconds to pass from one spell to the next; snow takes a minute or two to settle, and lies longer.
        const k = snapped ? 1 : 1 - Math.exp((-dt * quick) / 10);
        const cover = w.season === 'winter' ? Math.min(1, w.snow * 1.4) : 0;
        const kc = snapped ? 1 : 1 - Math.exp((-dt * quick) / (cover > shown.cover ? 90 : 600));
        shown.cloud += (w.cloud - shown.cloud) * k;
        shown.rain += (w.rain - shown.rain) * k;
        shown.snow += (w.snow - shown.snow) * k;
        shown.fog += (w.fog - shown.fog) * k;
        shown.wind += (w.wind - shown.wind) * k;
        shown.cover += (cover - shown.cover) * kc;
        tint.lerp(SEASON_TINT[w.season], snapped ? 1 : 1 - Math.exp(-dt / 20));
        snapped = false;
        // After a replay, the quick pace holds until the weather and the snow cover are near the live ones.
        if (hurry && !replaying) {
          const near = (a: number, b: number) => Math.abs(a - b) < 0.03;
          if (near(shown.cover, cover) && near(shown.cloud, w.cloud) && near(shown.rain, w.rain) && near(shown.snow, w.snow)) hurry = false;
        }
      }
      seasonUniforms.uSeasonTint.value.copy(tint);
      seasonUniforms.uSnowCover.value = shown.cover;
      setWindStrength(0.6 + shown.wind * 1.8);
      seaChop.value = 0.7 + shown.wind * 1.1;

      // The falling weather, in a box that moves with the viewer and wraps round it.
      const ox = viewer.x - BOX / 2;
      const oz = viewer.z - BOX / 2;
      const oy = Math.max(-1, viewer.y - HIGH * 0.75); // mostly below the eye, wherever the viewer is
      const lean = 0.08 + shown.wind * 0.3;
      const nRain = Math.round(drops * shown.rain);
      rain.visible = nRain > 0;
      if (rain.visible) {
        for (let i = 0; i < nRain; i++) {
          const y = wrap(rainSeed[i * 3 + 1] - t * 24, HIGH);
          const x = ox + wrap(rainSeed[i * 3] - ox + lean * (HIGH - y), BOX);
          const z = oz + wrap(rainSeed[i * 3 + 2] - oz, BOX);
          const j = i * 6;
          rainPos[j] = x;
          rainPos[j + 1] = oy + y;
          rainPos[j + 2] = z;
          rainPos[j + 3] = x + lean * 1.2;
          rainPos[j + 4] = oy + y + 1.6;
          rainPos[j + 5] = z;
        }
        rainGeo.setDrawRange(0, nRain * 2);
        rainGeo.attributes.position.needsUpdate = true;
        rainMat.opacity = 0.4 + shown.rain * 0.4;
      }
      const nSnow = Math.round(flakes * shown.snow);
      snow.visible = nSnow > 0;
      if (snow.visible) {
        for (let i = 0; i < nSnow; i++) {
          const s = snowSeed[i * 3];
          const y = wrap(snowSeed[i * 3 + 1] - t * 1.6, HIGH);
          const x = ox + wrap(s - ox + Math.sin(t * 0.7 + s) * 0.8 + shown.wind * (HIGH - y) * 0.3, BOX);
          const z = oz + wrap(snowSeed[i * 3 + 2] - oz + Math.cos(t * 0.6 + s) * 0.8, BOX);
          snowPos[i * 3] = x;
          snowPos[i * 3 + 1] = oy + y;
          snowPos[i * 3 + 2] = z;
        }
        snowGeo.setDrawRange(0, nSnow);
        snowGeo.attributes.position.needsUpdate = true;
      }
      effects.overcast = THREE.MathUtils.smoothstep(shown.cloud, 0.45, 0.95);
      effects.haze = shown.fog;
      return effects;
    },
  };
}
