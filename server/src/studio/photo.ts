// Photographs: a view of the island drawn from what is really there, in perspective, as a small instant print.
// The being chooses where to stand, which way to look and how wide to frame; this draws what that camera sees.
// Plain shapes only, from numbers and #rrggbb colours: no text, links or outside references.
import type { DesignShape, Vec3, Weather } from '../../../shared/types.js';
import { SKIES, type Sky } from './sky.js';

/** One solid thing in the world, in world coordinates (metres; y is up, `at` is its centre). */
export interface PhotoPart {
  shape: DesignShape | 'patch';
  at: Vec3;
  size: Vec3;
  /** Turn around the vertical axis, radians. */
  yaw: number;
  color: string;
  glow?: boolean;
  glass?: boolean;
}

export interface PhotoScene {
  /** Where the camera is (y is its height). */
  eye: Vec3;
  /** Direction it faces on the ground, radians: 0 = east (+x), π/2 = south (+z). */
  facing: number;
  /** Horizontal field of view, degrees. */
  fov: number;
  sky: Sky;
  /** 0..1 through the island's day, for where the sun and moon are. */
  dayPhase: number;
  /** Distance from the island's middle to where the land meets the sea. */
  coast: number;
  parts: PhotoPart[];
  seed: number;
  /** The weather and season when it was taken (world/weather.ts): overcast light, fog, rain or snow, the grass's colour. */
  weather?: Weather;
}

export const PRINT = 1000;
const MARGIN = 40;
const IW = PRINT - 2 * MARGIN;
const IH = 780;
const HORIZON = IH * 0.56;

const PAPER = '#f4f1e8';
const GRASS = { day: '#7fa36a', dusk: '#5d6a4f', night: '#14201c' } as const;
/** How each season turns the grass: ochre in autumn, a paler, browner green in winter. */
const SEASON_GRASS = {
  spring: ['#8fbf5a', 0.15],
  summer: ['#9aa85a', 0.12],
  autumn: ['#b39a4f', 0.35],
  winter: ['#8e9a86', 0.35],
} as const;
const OVERCAST = '#9aa6ad';
const SNOW = '#eef2f4';
const NIGHT_INK = '#0b1220';

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const rgb = (h: string) => (HEX.test(h) ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : [128, 128, 128]);
/** Mix two #rrggbb colours: t = 0 gives a, 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  const k = Math.min(1, Math.max(0, t));
  return (
    '#' +
    x
      .map((v, i) =>
        Math.round(v + (y[i] - v) * k)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
/** Coordinates and sizes stay within ±10× the frame; anything further out is unseen, and only invites a rasteriser failure. */
const LIMIT = IW * 10;
const n = (v: number) => (Math.round(Math.max(-LIMIT, Math.min(LIMIT, v)) * 10) / 10).toString();

const SIMPLE_SHAPE = /<(ellipse|circle|rect)\b[^>]*\/>/g;

/**
 * Drops the simple shapes that would be invisible or that resvg can't take: non-finite numbers, zero or negative sizes, and
 * shapes wholly outside the frame (resvg panics natively on those when translucent, which aborts the whole process; see #215).
 */
export function dropUnsoundShapes(markup: string): string {
  return markup.replace(SIMPLE_SHAPE, (tag, kind: string) => {
    const a: Record<string, number> = {};
    for (const [, k, v] of tag.matchAll(/\s(cx|cy|rx|ry|r|x|y|width|height|stroke-width)="([^"]*)"/g)) a[k] = Number(v);
    if (Object.values(a).some((v) => !Number.isFinite(v))) return '';
    const stroke = tag.includes('stroke="') && !tag.includes('stroke="none"') ? (a['stroke-width'] ?? 1) / 2 : 0;
    let box: [number, number, number, number]; // left, top, right, bottom
    if (kind === 'ellipse') {
      if (!(a.rx > 0 && a.ry > 0)) return '';
      box = [(a.cx ?? 0) - a.rx, (a.cy ?? 0) - a.ry, (a.cx ?? 0) + a.rx, (a.cy ?? 0) + a.ry];
    } else if (kind === 'circle') {
      if (!(a.r > 0)) return '';
      box = [(a.cx ?? 0) - a.r, (a.cy ?? 0) - a.r, (a.cx ?? 0) + a.r, (a.cy ?? 0) + a.r];
    } else {
      if ((a.width !== undefined && !(a.width > 0)) || (a.height !== undefined && !(a.height > 0))) return '';
      box = [a.x ?? 0, a.y ?? 0, (a.x ?? 0) + (a.width ?? IW), (a.y ?? 0) + (a.height ?? IH)];
    }
    return box[2] + stroke < 0 || box[0] - stroke > IW || box[3] + stroke < 0 || box[1] - stroke > IH ? '' : tag;
  });
}

/** The camera: where a point in the world lands on the print, and how far ahead of the camera it is. */
export function camera(scene: Pick<PhotoScene, 'eye' | 'facing' | 'fov'>) {
  const d = [Math.cos(scene.facing), Math.sin(scene.facing)];
  const right = [-d[1], d[0]];
  const f = IW / 2 / Math.tan((scene.fov * Math.PI) / 360);
  return {
    f,
    d,
    right,
    project(p: Vec3): { x: number; y: number; depth: number } {
      const rx = p[0] - scene.eye[0];
      const rz = p[2] - scene.eye[2];
      const depth = rx * d[0] + rz * d[1];
      const side = rx * right[0] + rz * right[1];
      return { x: IW / 2 + (f * side) / depth, y: HORIZON - (f * (p[1] - scene.eye[1])) / depth, depth };
    },
  };
}

/** How far the land runs before the sea, along a ray from (x, z) in direction (dx, dz). */
function toCoast(x: number, z: number, dx: number, dz: number, R: number): number {
  const a = dx * dx + dz * dz;
  const b = 2 * (x * dx + z * dz);
  const c = x * x + z * z - R * R;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || c > 0) return 0;
  return (-b + Math.sqrt(disc)) / (2 * a);
}

export interface Shot {
  svg: string;
  /** Indexes of the parts that ended up in the picture. */
  seen: Set<number>;
}

/** Draw the photograph. 1000×1000: the picture on an instant print, wider at the bottom. */
export function photographSvg(scene: PhotoScene): Shot {
  const wx = scene.weather;
  // Overcast light: the sky and its glints grey over as the cloud thickens.
  const grey = wx ? Math.max(0, Math.min(0.7, (wx.cloud - 0.45) * 1.6)) : 0;
  const base = SKIES[scene.sky];
  const sky = grey
    ? {
        ...base,
        top: mix(base.top, OVERCAST, grey),
        horizon: mix(base.horizon, OVERCAST, grey * 0.8),
        glint: mix(base.glint, OVERCAST, grey),
      }
    : base;
  const night = scene.sky === 'night';
  const dusk = scene.sky === 'dusk';
  const cam = camera(scene);
  const r = rng(scene.seed);
  const id = `p${(scene.seed >>> 0).toString(36)}`;
  const out: string[] = [];
  const seen = new Set<number>();

  // Sky, sun or moon, clouds or stars.
  out.push(`<rect width="${IW}" height="${n(HORIZON + 1)}" fill="url(#${id}s)"/>`);
  const a = (scene.dayPhase - 0.25) * Math.PI * 2;
  const sunDir: Vec3 = [Math.cos(a), Math.sin(a), 0.35];
  const moonDir: Vec3 = [-sunDir[0], -sunDir[1], -0.3];
  const lightDir = night ? moonDir : sunDir;
  const lamp = cam.project([scene.eye[0] + lightDir[0] * 1000, scene.eye[1] + lightDir[1] * 1000, scene.eye[2] + lightDir[2] * 1000]);
  if (night) {
    for (let i = 0; i < 90; i++)
      out.push(
        `<circle cx="${n(r() * IW)}" cy="${n(r() * r() * HORIZON)}" r="${n(0.6 + r() * 1.3)}" fill="#e8eef8" opacity="${n(0.3 + r() * 0.6)}"/>`,
      );
  } else {
    for (let i = 0; i < 5 + Math.round(grey * 12); i++) {
      const cx = r() * IW;
      const cy = 40 + r() * HORIZON * 0.5;
      const w = 60 + r() * 120;
      const c = mix(dusk ? '#f6c9a6' : '#ffffff', OVERCAST, grey);
      for (let k = 0; k < 4; k++)
        out.push(
          `<ellipse cx="${n(cx + (k - 1.5) * w * 0.35)}" cy="${n(cy - (k % 2) * 10)}" rx="${n(w * 0.38)}" ry="${n(w * 0.16)}" fill="${c}" opacity="${dusk ? 0.45 : 0.55}"/>`,
        );
    }
  }
  const hidden = grey > 0.5; // the sun or moon behind thick cloud
  if (!hidden && lamp.depth > 0 && lamp.x > -80 && lamp.x < IW + 80 && lamp.y > -80 && lamp.y < HORIZON + 30) {
    const big = night ? 22 : dusk ? 34 : 30;
    out.push(`<circle cx="${n(lamp.x)}" cy="${n(lamp.y)}" r="${big * 4}" fill="url(#${id}g)"/>`);
    out.push(`<circle cx="${n(lamp.x)}" cy="${n(lamp.y)}" r="${big}" fill="${sky.light}"/>`);
  }

  // Land, then the sea where the land runs out before the horizon.
  out.push(`<rect y="${n(HORIZON)}" width="${IW}" height="${n(IH - HORIZON)}" fill="url(#${id}l)"/>`);
  const coastLine: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const x = (i / 40) * IW;
    const u = (x - IW / 2) / cam.f;
    const dx = cam.d[0] + cam.right[0] * u;
    const dz = cam.d[1] + cam.right[1] * u;
    const t = toCoast(scene.eye[0], scene.eye[2], dx, dz, scene.coast);
    const y = t > 0 ? Math.min(IH, HORIZON + (cam.f * scene.eye[1]) / t) : IH;
    coastLine.push(`${n(x)},${n(y)}`);
  }
  out.push(`<polygon points="0,${n(HORIZON)} ${coastLine.join(' ')} ${IW},${n(HORIZON)}" fill="url(#${id}w)"/>`);
  if (!hidden && lamp.depth > 0 && lamp.x > 0 && lamp.x < IW) {
    // Light on the water under the sun or moon.
    for (let i = 0; i < 9; i++) {
      const y = HORIZON + 2 + i * i * 0.6;
      out.push(
        `<rect x="${n(lamp.x - (30 - i * 2) * (0.6 + r()))}" y="${n(y)}" width="${n((60 - i * 4) * (0.6 + r()))}" height="1.6" fill="${sky.glint}" opacity="${n(0.6 - i * 0.05)}"/>`,
      );
    }
  }
  out.push(`<rect y="${n(HORIZON - 0.5)}" width="${IW}" height="1.2" fill="${sky.horizon}" opacity="0.5"/>`);

  // Grass, sparse, bigger nearer the camera.
  const [seasonGrass, seasonK] = wx ? SEASON_GRASS[wx.season] : [GRASS.day, 0];
  const lying = wx && wx.season === 'winter' ? Math.min(0.75, wx.snow * 0.9) : 0; // snow lies on the ground
  const grass = mix(
    mix(GRASS[scene.sky], seasonGrass, scene.sky === 'night' ? seasonK * 0.3 : seasonK),
    SNOW,
    lying * (scene.sky === 'night' ? 0.4 : 1),
  );
  for (let i = 0; i < 140; i++) {
    const y = HORIZON + 24 + Math.pow(r(), 0.7) * (IH - HORIZON - 24);
    const x = r() * IW;
    const k = (y - HORIZON) / (IH - HORIZON);
    const h = 3 + k * 26;
    out.push(
      `<path d="M${n(x)} ${n(y)}l${n(-h * 0.25)} ${n(-h)}M${n(x)} ${n(y)}l${n(h * 0.05)} ${n(-h * 1.1)}M${n(x)} ${n(y)}l${n(h * 0.3)} ${n(-h * 0.9)}" stroke="${mix(grass, night ? '#000000' : '#2f4a2a', 0.35)}" stroke-width="${n(0.6 + k * 1.6)}" opacity="0.6"/>`,
    );
  }

  // Everything standing on the island, farthest first.
  const tint = (c: string, depth: number) => {
    let col = c;
    if (night) col = mix(col, NIGHT_INK, 0.72);
    else if (dusk) col = mix(col, '#3a3651', 0.3);
    const fog = wx?.fog ?? 0;
    return mix(col, sky.horizon, Math.min(0.55 + fog * 0.35, depth / (110 - fog * 80)));
  };
  const lightSide = lamp.x < IW / 2 ? -1 : 1;
  const order = scene.parts.map((p, i) => ({ p, i, c: cam.project(p.at) })).filter((o) => o.c.depth > 0.9);
  order.sort((x, y) => y.c.depth - x.c.depth);
  const glows: string[] = [];
  for (const { p, i, c } of order) {
    const across =
      Math.abs(p.size[0] * Math.cos(p.yaw - scene.facing + Math.PI / 2)) +
      Math.abs(p.size[2] * Math.sin(p.yaw - scene.facing + Math.PI / 2));
    const w = (cam.f * Math.max(0.05, across)) / c.depth;
    const h = (cam.f * p.size[1]) / c.depth;
    // Anything wholly off the frame is skipped (resvg panics on large translucent shapes that sit far outside it).
    if (c.x + w / 2 < 0 || c.x - w / 2 > IW || c.y - h > IH + 40) continue;
    seen.add(i);
    const fill = p.glow ? p.color : tint(p.color, c.depth);
    const op = p.glass ? ' opacity="0.45"' : '';
    const top = c.y - h / 2;
    const bottom = c.y + h / 2;
    switch (p.shape) {
      case 'patch': {
        // Something flat on the ground: a pool, a sandy floor.
        const near = cam.project([p.at[0] - cam.d[0] * p.size[2] * 0.5, p.at[1], p.at[2] - cam.d[1] * p.size[2] * 0.5]);
        const far = cam.project([p.at[0] + cam.d[0] * p.size[2] * 0.5, p.at[1], p.at[2] + cam.d[1] * p.size[2] * 0.5]);
        const yn = near.depth > 0.3 ? Math.min(near.y, IH + 200) : IH + 200;
        out.push(
          `<ellipse cx="${n(c.x)}" cy="${n((yn + far.y) / 2)}" rx="${n(w / 2)}" ry="${n(Math.max(0.5, (yn - far.y) / 2))}" fill="${fill}"${op}/>`,
        );
        if (p.color === WATER && !night)
          out.push(
            `<ellipse cx="${n(c.x - w * 0.1)}" cy="${n((yn + far.y) / 2 - (yn - far.y) * 0.15)}" rx="${n(w * 0.3)}" ry="${n(Math.max(0.3, (yn - far.y) * 0.12))}" fill="#ffffff" opacity="0.18"/>`,
          );
        continue;
      }
      case 'sphere':
        out.push(`<ellipse cx="${n(c.x)}" cy="${n(c.y)}" rx="${n(w / 2)}" ry="${n(h / 2)}" fill="${fill}"${op}/>`);
        if (!p.glow && !night)
          out.push(
            `<ellipse cx="${n(c.x + lightSide * w * 0.15)}" cy="${n(c.y - h * 0.15)}" rx="${n(w * 0.25)}" ry="${n(h * 0.22)}" fill="#ffffff" opacity="0.14"/>`,
          );
        break;
      case 'dome':
        out.push(
          `<path d="M${n(c.x - w / 2)} ${n(bottom)}A${n(w / 2)} ${n(h)} 0 0 1 ${n(c.x + w / 2)} ${n(bottom)}Z" fill="${fill}"${op}/>`,
        );
        break;
      case 'cone':
      case 'pyramid':
        out.push(
          `<polygon points="${n(c.x - w / 2)},${n(bottom)} ${n(c.x)},${n(top)} ${n(c.x + w / 2)},${n(bottom)}" fill="${fill}"${op}/>`,
        );
        break;
      case 'torus':
        out.push(
          `<ellipse cx="${n(c.x)}" cy="${n(c.y)}" rx="${n(w * 0.4)}" ry="${n(h * 0.4)}" fill="none" stroke="${fill}" stroke-width="${n(Math.max(1, w * 0.18))}"${op}/>`,
        );
        break;
      case 'arch':
        out.push(
          `<path d="M${n(c.x - w * 0.42)} ${n(bottom)}V${n(c.y)}A${n(w * 0.42)} ${n(h / 2)} 0 0 1 ${n(c.x + w * 0.42)} ${n(c.y)}V${n(bottom)}" fill="none" stroke="${fill}" stroke-width="${n(Math.max(1, w * 0.14))}"${op}/>`,
        );
        break;
      default: {
        const rx = p.shape === 'capsule' ? w / 2 : p.shape === 'cylinder' ? w * 0.12 : 0;
        out.push(
          `<rect x="${n(c.x - w / 2)}" y="${n(top)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(rx, h / 2))}" fill="${fill}"${op}/>`,
        );
        // The side away from the light is a little darker.
        if (!p.glow && w > 3)
          out.push(
            `<rect x="${n(lightSide < 0 ? c.x : c.x - w / 2)}" y="${n(top)}" width="${n(w / 2)}" height="${n(h)}" fill="#000000" opacity="${night ? 0.1 : 0.14}"/>`,
          );
      }
    }
    if (p.glow && (night || dusk))
      glows.push(
        `<circle cx="${n(c.x)}" cy="${n(c.y)}" r="${n(Math.min(60, Math.max(6, w * 2.2)))}" fill="url(#${id}h)" opacity="${night ? 0.75 : 0.4}"/>`,
      );
  }
  out.push(...glows);
  if (wx) out.push(weatherLayer(wx, r, scene.sky, sky.horizon));

  const defs =
    `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky.top}"/><stop offset="1" stop-color="${sky.horizon}"/></linearGradient>` +
    `<linearGradient id="${id}w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix(sky.seaLow, sky.horizon, 0.3)}"/><stop offset="0.12" stop-color="${sky.seaTop}"/><stop offset="1" stop-color="${mix(sky.seaTop, '#4fb3b0', night ? 0.05 : 0.35)}"/></linearGradient>` +
    `<linearGradient id="${id}l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix(grass, sky.horizon, 0.45)}"/><stop offset="0.25" stop-color="${grass}"/><stop offset="1" stop-color="${mix(grass, '#000000', night ? 0.3 : 0.18)}"/></linearGradient>` +
    `<radialGradient id="${id}g"><stop offset="0" stop-color="${sky.light}" stop-opacity="0.55"/><stop offset="1" stop-color="${sky.light}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="${id}h"><stop offset="0" stop-color="#ffd38a" stop-opacity="0.7"/><stop offset="1" stop-color="#ffd38a" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="${id}v" r="0.75"><stop offset="0.6" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="${night ? 0.45 : 0.28}"/></radialGradient>`;
  // The print's paper border is laid over the edges, rather than clipping (resvg can fail on clips of far-off shapes).
  const B = PRINT; // generous, to cover anything drawn past the edge
  const border = [
    [-B, -B, IW + 2 * B, B],
    [-B, IH, IW + 2 * B, B],
    [-B, 0, B, IH],
    [IW, 0, B, IH],
  ]
    .map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${PAPER}"/>`)
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PRINT} ${PRINT}" width="${PRINT}" height="${PRINT}"><defs>${defs}</defs>` +
    `<rect width="${PRINT}" height="${PRINT}" fill="${PAPER}"/>` +
    `<g transform="translate(${MARGIN} ${MARGIN})">${dropUnsoundShapes(out.join(''))}<rect width="${IW}" height="${IH}" fill="url(#${id}v)"/>${border}</g>` +
    `<rect x="${MARGIN}" y="${MARGIN}" width="${IW}" height="${IH}" fill="none" stroke="#000000" stroke-opacity="0.12"/></svg>`;
  return { svg, seen };
}

/** Fog, rain and snow, laid over the whole picture. */
function weatherLayer(w: Weather, r: () => number, light: Sky, horizon: string): string {
  const out: string[] = [];
  if (w.fog > 0.05) out.push(`<rect width="${IW}" height="${IH}" fill="${horizon}" opacity="${n(Math.min(0.6, w.fog * 0.75))}"/>`);
  const dark = light === 'night';
  // Rain: thin streaks, leaning with the wind.
  const lean = 6 + w.wind * 22;
  for (let i = 0; i < Math.round(w.rain * 260); i++) {
    const x = r() * (IW + lean) - lean;
    const y = r() * IH;
    const len = 14 + r() * 22;
    out.push(
      `<line x1="${n(x)}" y1="${n(y)}" x2="${n(x + (lean * len) / 40)}" y2="${n(y + len)}" stroke="${dark ? '#8fa3b8' : '#e4edf2'}" stroke-width="${n(0.6 + r() * 0.8)}" opacity="${n(0.25 + r() * 0.3)}"/>`,
    );
  }
  // Snow: soft flakes, bigger nearer the bottom (the camera).
  for (let i = 0; i < Math.round(w.snow * 320); i++) {
    const y = r() * IH;
    out.push(
      `<circle cx="${n(r() * IW)}" cy="${n(y)}" r="${n(0.8 + (y / IH) * 2.6 * r())}" fill="#ffffff" opacity="${n(dark ? 0.45 : 0.75)}"/>`,
    );
  }
  return `<g>${out.join('')}</g>`;
}

/** The island's water colour, so a pool on the ground gets a little sheen. */
export const WATER = '#3f8f96';

/** Whether a work of art is one of the being's photographs (rather than a drawing). */
export const isPhotograph = (a: { kind: string; source?: string }): boolean =>
  a.kind === 'art' && (a.source ?? '').startsWith('{"photograph"');
