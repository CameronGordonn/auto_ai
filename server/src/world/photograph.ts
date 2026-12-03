// What a camera sees from where the being stands: the island's places, what it built and grew, as solid shapes
// for the photograph renderer (studio/photo.ts). Sizes and colours follow the island scene (client/src/scene.ts).
import { ISLAND_RADIUS } from '../../../shared/map.js';
import type { Design, Location, Plant, Structure, Vec3 } from '../../../shared/types.js';
import { PlaceLayout, type TreeSpot, treeSpots } from '../../../client/src/gfx/layout.js';
import { type PhotoPart, type PhotoScene, WATER } from '../studio/photo.js';
import { skyAtHour } from '../studio/sky.js';
import { COMPASS, COMPASS_ANGLE, type Compass, World } from './world.js';

export const FRAMINGS = { wide: 72, close: 38 } as const;
export type Framing = keyof typeof FRAMINGS;
export type Aim = 'here' | Compass;
export const AIMS: readonly Aim[] = ['here', ...COMPASS];

/** Where land meets sea, for the camera: the coast runs up to about 3 m past the island's radius. */
export const COAST = ISLAND_RADIUS + 3;
const EYE = 1.6;
/** How far from a place's middle its edge is, where the being stands to look out. */
const EDGE = 7.5;
/** How many degrees wider a photograph is from the top of a landmark it climbed. */
export const VANTAGE_WIDER = 20;

/** The same hash the island scene uses to lay things out, so a photograph matches what visitors see. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Where a slot around a place is on the ground (as in the island scene). */
export function slotPos(l: Location, slot: number): [number, number] {
  const a = (slot / 8) * Math.PI * 2 + hash(l.id) * 6.28 + 0.4;
  const r = 5.6 + (slot % 2) * 1.1;
  return [l.position[0] + Math.cos(a) * r, l.position[2] + Math.sin(a) * r];
}

type Local = Omit<PhotoPart, 'at' | 'yaw'> & { at: Vec3; yaw?: number };
const P = (shape: PhotoPart['shape'], at: Vec3, size: Vec3, color: string, more: Partial<PhotoPart> = {}): Local => ({
  shape,
  at,
  size,
  color,
  ...more,
});

const GROUND_COLOR: Record<string, string | undefined> = {
  sand: '#d8c8a0',
  stone: '#9a958a',
  moss: '#5f8a4a',
  meadow: '#8fb06a',
  pond: '#cdbb92',
};

/** A place's own building, roughly as the island draws it. */
function placeParts(l: Location): Local[] {
  const out: Local[] = [];
  const g = l.ground ? GROUND_COLOR[l.ground] : undefined;
  if (g) out.push(P('patch', [0, 0.02, 0], [14, 0, 14], g));
  if (l.ground === 'pond') out.push(P('patch', [0, 0.05, 0], [7, 0, 7], WATER));
  switch (l.kind) {
    case 'burrow':
      out.push(P('cylinder', [0, 3.2, 0], [4.4, 6.5, 4.4], '#5e4433'), P('sphere', [0, 0.6, 2.2], [2.5, 1.3, 0.4], '#140f0b'));
      out.push(
        P('sphere', [3, 7.4, 1], [6.8, 6.4, 6.8], '#4f7a45'),
        P('sphere', [-2.6, 7.8, -1.6], [6.4, 6, 6.4], '#4f7a45'),
        P('sphere', [0, 8.6, 0], [10, 9, 10], '#4f7a45'),
      );
      out.push(P('sphere', [0.9, 2.1, 2.4], [0.36, 0.36, 0.36], '#ffcf7a', { glow: true }));
      break;
    case 'water':
      out.push(P('patch', [0, 0.04, 0], [12.4, 0, 12.4], '#cdbb92'), P('patch', [0, 0.12, 0], [11.2, 0, 11.2], WATER));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3;
        out.push(P('cone', [Math.cos(a) * 5.6, 0.65, Math.sin(a) * 5.6], [0.6, 1.3, 0.6], '#6e8f4a'));
      }
      break;
    case 'steps':
      for (let i = 0; i < 7; i++)
        out.push(P('box', [0, 0.28 + i * 0.55, -i * 1.05], [4.2 - i * 0.1, 0.55, 1.2], i % 2 ? '#8f8f80' : '#87917a'));
      break;
    case 'observatory':
      out.push(
        P('cylinder', [0, 1.6, 0], [7.1, 3.2, 7.1], '#bdb6a6'),
        P('dome', [0, 4.9, 0], [6.8, 3.4, 6.8], '#c9c2b2'),
        P('cylinder', [1, 5.6, 0], [0.8, 4, 0.8], '#8a6a3a'),
      );
      out.push(P('box', [0, 1, 3.6], [1.2, 2, 0.2], '#4a3626'));
      break;
    case 'garden':
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        const [x, z] = [Math.cos(a) * 3.5, Math.sin(a) * 3.5];
        const h = 1.2 + (i % 3) * 0.5;
        out.push(
          P('sphere', [x, h * 0.55, z], [0.7, 0.7, 0.7], ['#e86aa0', '#f2c14e', '#a77be0'][i % 3]),
          P('capsule', [x, h / 2 + 0.2, z], [1.2, h + 0.4, 1.2], '#d8f3ea', { glass: true }),
        );
      }
      break;
    case 'market': {
      const cloths = ['#c4553d', '#3d8ac4', '#c4a83d', '#5aa05a'];
      for (let i = 0; i < 4; i++) {
        const x = (i - 1.5) * 3;
        out.push(
          P('box', [x, 0.5, 0], [2.2, 1, 1.2], '#8a6a4a'),
          P('cylinder', [x - 1, 1.2, -0.5], [0.1, 2.4, 0.1], '#5a4030'),
          P('cylinder', [x + 1, 1.2, -0.5], [0.1, 2.4, 0.1], '#5a4030'),
        );
        out.push(P('box', [x, 2.4, 0], [2.6, 0.2, 1.9], cloths[i]));
      }
      for (let i = 0; i < 9; i++)
        out.push(P('sphere', [(i - 4) * 1.4, 3.3 - Math.sin((i / 8) * Math.PI) * 0.5, 1.2], [0.34, 0.34, 0.34], '#ffcf7a', { glow: true }));
      break;
    }
    case 'library': {
      const spines = ['#aa3344', '#33aa77', '#4466aa', '#cc9933', '#7a4b8a'];
      for (let i = 0; i < 3; i++) {
        const x = (i - 1) * 3.2;
        out.push(P('box', [x, 1.6, 0], [3, 3.2, 0.8], '#6e4f36'));
        for (let row = 0; row < 3; row++)
          out.push(P('box', [x, 0.7 + row * 0.95, 0.42], [2.6, 0.6, 0.05], spines[(i + row) % spines.length]));
      }
      break;
    }
    case 'tower':
      out.push(P('cylinder', [0, 7, 0], [1.9, 14, 1.9], '#cfc8b8'));
      for (let i = 0; i < 4; i++) out.push(P('cylinder', [0, 2 + i * 3, 0.01], [2.1, 0.6, 2.1], '#b2463c'));
      out.push(
        P('cylinder', [0, 14.2, 0], [2.6, 0.4, 2.6], '#4a4a4a'),
        P('sphere', [0, 14.9, 0], [1, 1, 1], '#ff6b5a', { glow: true }),
        P('cone', [0, 15.9, 0], [2.2, 1, 2.2], '#3a3a3a'),
      );
      break;
    case 'gallery':
      out.push(
        P('box', [0, 0.1, 0], [9.4, 0.2, 6.4], '#b89a76'),
        P('box', [0, 2, -3], [9, 4, 0.4], '#ece6da'),
        P('box', [-4.5, 2, 0], [0.4, 4, 6], '#ece6da'),
        P('box', [4.5, 2, 0], [0.4, 4, 6], '#ece6da'),
      );
      out.push(P('box', [0, 4.1, -3], [9.6, 0.25, 0.7], '#5a4030'));
      for (let i = 0; i < 3; i++)
        out.push(
          P('box', [(i - 1) * 2.9, 2.2, -2.75], [2.5, 2.5, 0.1], '#3a2f25'),
          P('box', [(i - 1) * 2.9, 2.2, -2.7], [2.2, 2.2, 0.05], '#f8f6f0'),
        );
      break;
    case 'clearing':
      out.push(P('patch', [0, 0.1, 0], [6.8, 0, 6.8], WATER));
      break;
  }
  if (l.landmark) out.push(...designParts(l.landmark));
  return out;
}

function designParts(d: Design): Local[] {
  return d.parts.map((p) =>
    P(p.shape, p.at, p.size, p.color, {
      yaw: (-p.rot[1] * Math.PI) / 180,
      glow: p.material === 'glow',
      glass: p.material === 'glass' || p.material === 'water',
    }),
  );
}

function structureParts(st: Structure): Local[] {
  if (st.kind === 'custom') return st.design ? designParts(st.design) : [];
  const c = st.color;
  const wood = '#7a5a3e';
  switch (st.kind) {
    case 'bench':
      return [
        P('box', [-0.9, 0.3, 0], [0.15, 0.6, 0.5], wood),
        P('box', [0.9, 0.3, 0], [0.15, 0.6, 0.5], wood),
        P('box', [0, 0.6, 0], [2.2, 0.15, 0.6], c),
      ];
    case 'lantern':
      return [P('cylinder', [0, 1.2, 0], [0.18, 2.4, 0.18], wood), P('sphere', [0, 2.6, 0], [0.7, 0.7, 0.7], c, { glow: true })];
    case 'sculpture':
      return [P('box', [0, 0.25, 0], [0.9, 0.5, 0.9], '#9a958a'), P('torus', [0, 1.3, 0], [1.2, 1.2, 0.4], c)];
    case 'shelter':
      return [...[-1, 1].map((x) => P('cylinder', [x, 0.9, 0], [0.16, 1.8, 0.16], wood)), P('pyramid', [0, 2.3, 0], [3.8, 1.1, 3.8], c)];
    case 'signpost':
      return [P('cylinder', [0, 0.95, 0], [0.18, 1.9, 0.18], wood), P('box', [0, 1.7, 0], [1.4, 0.5, 0.08], c)];
    case 'garden_bed':
      return [
        P('box', [0, 0.15, 0], [2, 0.3, 1.2], wood),
        ...[0, 1, 2, 3, 4].map((i) => P('cone', [-0.7 + i * 0.35, 0.55, 0], [0.24, 0.4, 0.24], c)),
      ];
    case 'totem':
      return [0, 1, 2]
        .map((i) => P('cylinder', [0, 0.4 + i * 0.8, 0], [0.8 - i * 0.1, 0.8, 0.8 - i * 0.1], i % 2 ? c : wood))
        .concat(P('sphere', [0, 2.7, 0], [0.6, 0.6, 0.6], c));
    case 'arch':
      return [P('arch', [0, 0.72, 0], [2.9, 1.45, 0.3], c)];
    case 'wind_chime':
      return [
        P('cylinder', [0, 1.2, 0], [0.14, 2.4, 0.14], wood),
        P('box', [0.4, 2.35, 0], [1, 0.06, 0.06], wood),
        ...[0, 1, 2, 3].map((i) => P('cylinder', [0.05 + i * 0.25, 2.1 - i * 0.06, 0], [0.08, 0.4 + i * 0.12, 0.08], c)),
      ];
  }
}

function plantParts(p: Plant): Local[] {
  const g = 0.3 + 0.7 * Math.min(1, p.growth);
  switch (p.kind) {
    case 'berry_bush': {
      const out = [P('sphere', [0, 0.6 * g, 0], [1.4 * g, 1.2 * g, 1.4 * g], '#3f7a3a')];
      if (p.growth >= 1)
        for (let i = 0; i < 5; i++)
          out.push(P('sphere', [Math.cos(i * 1.3) * 0.5, 0.5 + (i % 2) * 0.35, Math.sin(i * 1.3) * 0.5], [0.16, 0.16, 0.16], '#c0304a'));
      return out;
    }
    case 'flower':
      return [
        P('cylinder', [0, 0.4 * g, 0], [0.06, 0.8 * g, 0.06], '#5f9a4c'),
        P('sphere', [0, 0.85 * g, 0], [0.4 * g, 0.3 * g, 0.4 * g], ['#e86aa0', '#f2c14e', '#a77be0'][Math.floor(hash(p.id) * 3)]),
      ];
    case 'seed_grass':
      return [-0.25, 0, 0.25].map((x) => P('cone', [x, 0.5 * g, 0], [0.18, g, 0.18], '#a8b860'));
  }
}

/** The island's tint for one tree (as the scene colours each tree a little differently): hsl(0.25 + hue, 0.5, 0.5 + light) × 1.6. */
function treeTint(t: TreeSpot, base: string): string {
  const l = 0.5 + t.light;
  const h = (0.25 + t.hue) * 6;
  const c = (1 - Math.abs(2 * l - 1)) * 0.5;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 1 ? [c, x, 0] : [x, c, 0];
  const v = [r + m, g + m, b + m].map((k) => k * 1.6);
  const rgb = [1, 3, 5].map((i) => parseInt(base.slice(i, i + 2), 16));
  return (
    '#' +
    rgb
      .map((k, i) =>
        Math.min(255, Math.round(k * v[i]))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

/** A tree of the island's three kinds, roughly as drawn there. */
function treeParts(t: TreeSpot): Local[] {
  const trunk = (h: number, w: number) => P('cylinder', [0, h / 2, 0], [w, h, w], '#6b4f3a');
  switch (t.style) {
    case 0:
      return [
        trunk(3, 0.5),
        P('sphere', [0.5, 3.6, 0.3], [3.2, 3, 3.2], treeTint(t, '#4b6f38')),
        P('sphere', [-0.6, 4.3, -0.2], [3, 2.8, 3], treeTint(t, '#557a3f')),
        P('sphere', [0, 4.9, 0], [2.6, 2.4, 2.6], treeTint(t, '#557a3f')),
      ];
    case 1:
      return [
        trunk(2, 0.4),
        ...[0, 1, 2, 3].map((i) => P('cone', [0, 2 + i * 1.25, 0], [3.8 - i * 0.76, 2.2, 3.8 - i * 0.76], treeTint(t, '#3d6136'))),
      ];
    case 2:
      return [
        trunk(1, 0.3),
        P('sphere', [0.4, 1.5, 0], [2.2, 1.9, 2.2], treeTint(t, '#6a8a3e')),
        P('sphere', [-0.5, 1.8, 0.2], [2, 1.8, 2], treeTint(t, '#6a8a3e')),
      ];
  }
}

/** Place local parts at a point in the world, turned by `rotY` the way the island scene turns objects. */
function placeAt(parts: Local[], x: number, y: number, z: number, rotY: number, scale: Vec3 = [1, 1, 1]): PhotoPart[] {
  const [c, s] = [Math.cos(rotY), Math.sin(rotY)];
  return parts.map((p) => {
    const [px, py, pz] = [p.at[0] * scale[0], p.at[1] * scale[1], p.at[2] * scale[2]];
    return {
      ...p,
      at: [x + px * c + pz * s, y + py, z - px * s + pz * c],
      size: [p.size[0] * scale[0], p.size[1] * scale[1], p.size[2] * scale[2]],
      yaw: (p.yaw ?? 0) - rotY,
    };
  });
}

export interface Framed {
  scene: PhotoScene;
  /** What each part belongs to, for saying what ended up in the picture. */
  labels: Array<{ what: string; key: string }>;
  /** Whether the sea shows. */
  sea: boolean;
}

/** Set up a shot from where the being is: of the place itself ('here', seen from a little way off) or looking out one way. */
export function frameShot(world: World, aim: Aim, framing: Framing, now: number): Framed {
  const a = world.agent;
  const here = world.loc(a.locationId);
  const ground = here.position[1];
  let eye: Vec3;
  let facing: number;
  let fov: number = FRAMINGS[framing];
  const up = world.vantageAt(here.id, now);
  if (up !== null) {
    // From the top of the landmark it climbed: looking out over the hamlet ('here') or one way, and wider.
    const [x, z] = [here.position[0], here.position[2]];
    facing = aim === 'here' ? (Math.hypot(x, z) > 4 ? Math.atan2(-z, -x) : Math.PI / 2) : COMPASS_ANGLE[aim];
    eye = [x + Math.cos(facing) * 1.6, ground + up, z + Math.sin(facing) * 1.6];
    fov += VANTAGE_WIDER;
  } else if (aim === 'here') {
    // Stand on the island side of the place, looking out past it, so the sea is behind it.
    const [x, z] = [here.position[0], here.position[2]];
    const out = Math.hypot(x, z) > 4 ? Math.atan2(z, x) : Math.PI / 2;
    const back = framing === 'wide' ? 13 : 9;
    eye = [x - Math.cos(out) * back, ground + 2.2, z - Math.sin(out) * back];
    facing = out;
  } else {
    // Step to the edge of the place, past its own building, and look out.
    facing = COMPASS_ANGLE[aim];
    eye = [here.position[0] + Math.cos(facing) * EDGE, ground + EYE, here.position[2] + Math.sin(facing) * EDGE];
  }

  const parts: PhotoPart[] = [];
  const labels: Framed['labels'] = [];
  const add = (ps: PhotoPart[], what: string, key: string) => {
    parts.push(...ps);
    for (let i = 0; i < ps.length; i++) labels.push({ what, key });
  };
  for (const l of world.locations.values()) add(placeAt(placeParts(l), l.position[0], l.position[1], l.position[2], 0), l.name, l.id);
  const layout = new PlaceLayout();
  layout.setLocations([...world.locations.values()]);
  treeSpots(layout).forEach((t, i) => add(placeAt(treeParts(t), t.x, 0, t.z, t.yaw, [t.k, t.k * t.tall, t.k]), TREE[0], `tree${i}`));
  for (const st of world.structures.values()) {
    const l = world.locations.get(st.locationId);
    if (!l) continue;
    const [x, z] = slotPos(l, st.slot);
    add(
      placeAt(structureParts(st), x, l.position[1], z, Math.atan2(l.position[0] - x, l.position[2] - z)),
      st.kind === 'custom' ? st.name : `${st.name} (${st.kind.replace('_', ' ')})`,
      st.id,
    );
  }
  for (const p of world.plants.values()) {
    const l = world.locations.get(p.locationId);
    if (!l) continue;
    const [x, z] = slotPos(l, p.slot);
    add(placeAt(plantParts(p), x, l.position[1], z, 0), PLANT_NAMES[p.kind][0], p.id);
  }
  for (const it of world.items.values()) {
    const l = it.locationId ? world.locations.get(it.locationId) : undefined;
    if (!l || it.heldByAgent) continue;
    const ang = hash(it.id) * Math.PI * 2;
    const r = 2 + hash(it.id + 'r') * 2;
    add(
      [
        {
          shape: 'sphere',
          at: [l.position[0] + Math.cos(ang) * r, l.position[1] + 0.18, l.position[2] + Math.sin(ang) * r],
          size: [0.35, 0.3, 0.35],
          yaw: 0,
          color: '#e0d4b8',
        },
      ],
      SMALL[0],
      it.id,
    );
  }

  const dir = [Math.cos(facing), Math.sin(facing)];
  // The sea shows unless the view ends on land well before the coast in every direction of the frame: true for any island this size.
  const sea = Math.hypot(eye[0] + dir[0] * 200, eye[2] + dir[1] * 200) > COAST;
  const phase = World.dayPhase(now);
  return {
    scene: {
      eye,
      facing,
      fov,
      sky: skyAtHour(phase * 24),
      dayPhase: phase,
      coast: COAST,
      parts,
      seed: Math.floor(now / 1000) ^ Math.floor(hash(`${aim}${framing}${a.locationId}`) * 1e9),
      weather: world.weather(now),
    },
    labels,
    sea,
  };
}

const PLANT_NAMES: Record<Plant['kind'], [string, string]> = {
  berry_bush: ['a berry bush', 'berry bushes'],
  flower: ['a flower', 'flowers'],
  seed_grass: ['a clump of seed grass', 'clumps of seed grass'],
};
const SMALL: [string, string] = ['a small thing on the ground', 'small things on the ground'];
const TREE: [string, string] = ['a tree', 'trees'];
const COUNTED = new Map<string, string>([...Object.values(PLANT_NAMES), SMALL, TREE].map(([one, many]) => [one, many]));

/** "The Tide Pool, Glass Garden, 3 berry bushes, the sea": what showed in the picture. */
export function describeShot(f: Framed, seen: Set<number>): string {
  const things = new Map<string, Set<string>>();
  for (const i of seen) {
    const l = f.labels[i];
    if (l) things.set(l.what, (things.get(l.what) ?? new Set()).add(l.key));
  }
  const bits = [...things].map(([what, keys]) => (COUNTED.has(what) && keys.size > 1 ? `${keys.size} ${COUNTED.get(what)}` : what));
  if (f.sea) bits.push('the sea');
  return bits.length ? bits.join(', ') : 'open ground and sky';
}
