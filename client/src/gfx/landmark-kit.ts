// What every place is built with (split from landmarks.ts, #180): shared painted materials, the photographic
// surfaces, and the small pieces many places use (pools, stones, lamps, crates).
import * as THREE from 'three';
import type { Location } from '../../../shared/types';
import { material } from './materials';
import { hash } from './noise';
import { photo } from './photo';
import { noiseNormal, stripes } from './textures';
import type { Refs } from './landmarks';

const paints = new Map<string, THREE.MeshStandardMaterial>();
/** A plain painted material, shared by colour, so parts that share it merge into one mesh. */
export function paint(color: string, opts: { flat?: boolean; rough?: number; metal?: number } = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${opts.flat ?? false}|${opts.rough ?? 0.8}|${opts.metal ?? 0}`;
  let m = paints.get(key);
  if (!m)
    paints.set(
      key,
      (m = new THREE.MeshStandardMaterial({
        color,
        roughness: opts.rough ?? 0.8,
        metalness: opts.metal ?? 0,
        flatShading: opts.flat ?? false,
      })),
    );
  return m;
}

const awnings = new Map<string, THREE.Material>();
/** Striped canvas for a market awning. */
export function awning(color: string): THREE.Material {
  let m = awnings.get(color);
  if (!m)
    awnings.set(color, (m = new THREE.MeshStandardMaterial({ map: stripes(color, '#f4ecdc'), roughness: 0.9, side: THREE.DoubleSide })));
  return m;
}

/** A warm lamp that brightens after dark. */
export function lamp(night: Refs, color = '#ffcf7a', glow = '#ffb347'): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, emissive: new THREE.Color(glow), emissiveIntensity: 1 });
  night.lanterns.push(m);
  return m;
}

/** Everything a place's builder works with: the place, its group, the night's refs, and the shared pieces. */
export function landmarkKit(l: Location, g: THREE.Group, night: Refs) {
  const r = (k: string | number) => hash(`${l.id}:${k}`);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  // Photographic surfaces, tinted toward each part's colour (photo.ts).
  const wood = (c = '#6b4f3a') => photo('planks', c, { strength: 0.55 });
  const stone = (c = '#a7a294') => photo('stonewall', c, { strength: 0.35 });
  const rock = (c = '#a7a294') => photo('rock', c, { strength: 0.25 });
  const plaster = (c = '#f4ede0') => photo('plaster', c, { strength: 0.3 });
  const leaf = (c: string) => material('moss', c);

  // ---- small shared pieces ----
  const waterMat = () => {
    if (night.water) return night.water;
    const w = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.12,
      metalness: 0.05,
      envMapIntensity: 0.9,
      transparent: true,
      opacity: 0.9,
      emissive: new THREE.Color('#3fb8c4'),
      emissiveIntensity: 0.02,
      normalMap: noiseNormal(5, 1.6).clone(),
      normalScale: new THREE.Vector2(0.08, 0.08), // still water: only the faintest ripple
    });
    w.normalMap!.wrapS = w.normalMap!.wrapT = THREE.RepeatWrapping;
    w.normalMap!.repeat.set(2, 2);
    w.normalMap!.needsUpdate = true;
    night.water = w;
    return w;
  };
  /** A pool's surface, its colour deepening toward the middle. */
  const poolGeometry = (rad: number, segments: number) => {
    const geo = new THREE.CircleGeometry(rad, segments).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const edge = new THREE.Color('#2f8a8a');
    const middle = new THREE.Color('#0d3440');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      c.copy(middle).lerp(edge, Math.pow(Math.hypot(pos.getX(i), pos.getZ(i)) / rad, 1.5));
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return geo;
  };
  const ringOfStones = (rad: number, n: number, size = 0.6) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r(i) * 0.3;
      const s = add(new THREE.DodecahedronGeometry(size * (0.7 + r('s' + i) * 0.6), 1), rock(), Math.cos(a) * rad, 0.12, Math.sin(a) * rad);
      s.scale.y = 0.65;
      s.rotation.set(r('x' + i) * 3, r('y' + i) * 3, 0);
    }
  };
  const mushroom = (x: number, z: number, s: number, cap = '#c8452f') => {
    add(new THREE.CylinderGeometry(0.06 * s, 0.08 * s, 0.3 * s, 8), paint('#efe6d2'), x, 0.15 * s, z);
    add(new THREE.SphereGeometry(0.2 * s, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), paint(cap), x, 0.28 * s, z);
  };
  const fern = (x: number, z: number, s: number) => {
    for (let k = 0; k < 6; k++) {
      const f = add(new THREE.ConeGeometry(0.12 * s, 0.9 * s, 4).translate(0, 0.45 * s, 0), leaf('#4e7d3a'), x, 0, z);
      f.rotation.set(0.9, (k / 6) * Math.PI * 2, 0, 'YXZ');
    }
  };
  const postLamp = (x: number, z: number, h = 1.8, y = 0) => {
    add(new THREE.CylinderGeometry(0.06, 0.08, h, 8), paint('#3b3430', { metal: 0.5, rough: 0.5 }), x, y + h / 2, z);
    add(new THREE.BoxGeometry(0.32, 0.36, 0.32), lamp(night), x, y + h + 0.18, z);
    add(new THREE.ConeGeometry(0.28, 0.2, 4).rotateY(Math.PI / 4), paint('#3b3430', { metal: 0.5, rough: 0.5 }), x, y + h + 0.46, z);
  };
  const crate = (x: number, z: number, y = 0, s = 0.6, turn = 0) => {
    const c = add(new THREE.BoxGeometry(s, s, s), wood('#9a7a52'), x, y + s / 2, z);
    c.rotation.y = turn;
    return c;
  };
  const barrel = (x: number, z: number) => {
    add(new THREE.CylinderGeometry(0.34, 0.3, 0.8, 14), wood('#7a5636'), x, 0.4, z);
    for (const y of [0.15, 0.65])
      add(new THREE.TorusGeometry(0.33, 0.025, 6, 18).rotateX(Math.PI / 2), paint('#4a4440', { metal: 0.6, rough: 0.4 }), x, y, z);
  };

  return {
    l,
    g,
    night,
    r,
    add,
    wood,
    stone,
    rock,
    plaster,
    leaf,
    waterMat,
    poolGeometry,
    ringOfStones,
    mushroom,
    fern,
    postLamp,
    crate,
    barrel,
  };
}

export type Kit = ReturnType<typeof landmarkKit>;
