// Builds a Three.js creature from the being's self-chosen BodySpec.
// Everything here is about drawing its choices faithfully: the shape, colours, material, limbs, eyes,
// glow and way of moving are the being's own; how smooth, lit and alive they look is ours.
import * as THREE from 'three';
import type { BodySpec } from '../../../shared/types';
import { addRim, coreGeometry, haloTexture, seeded, surfaceMaterial } from './materials';
import { appendage, type Part } from './limbs';

export { coreGeometry } from './materials';
export { Limb } from './limbs';

/** Rendering intensity of Murmel's glow (colour and whether it glows are its own; this only tames the brightness). */
const GLOW_SCALE = 0.7;

export interface Creature {
  group: THREE.Group; // positioned by the caller
  body: THREE.Group; // inner group animated by locomotion (bob, roll, squash)
  /** t: seconds; moving: currently traveling; asleep: eyes closed, breathing slow. */
  update(t: number, moving: boolean, asleep?: boolean): void;
  /** 0 by day to 1 at night: how strongly its glow lights the ground around it. */
  setNight(night: number): void;
  /** Height (above ground) at which the creature's center rides. */
  rideHeight: number;
  /** Roughly how far it reaches from its center, in world units. */
  radius: number;
  dispose(): void;
}

// ---------- the surface of the body ----------

const ray = new THREE.Raycaster();

/** Where a ray from far out along dir, aimed back at `from`, first meets the body: point and outward normal. */
function surface(meshes: THREE.Mesh[], from: THREE.Vector3, dir: THREE.Vector3): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
  const d = dir.clone().normalize();
  // A ray aimed exactly along a seam between two faces can slip through it, so a miss is retried a hair to one side.
  let hit: THREE.Intersection | undefined;
  for (const nudge of [0, 1e-3, -1e-3]) {
    const aim = d
      .clone()
      .add(new THREE.Vector3(nudge, nudge * 0.7, -nudge * 0.3))
      .normalize();
    ray.set(from.clone().addScaledVector(aim, 6), aim.negate());
    hit = ray.intersectObjects(meshes, false)[0];
    if (hit?.face) break;
  }
  if (!hit?.face) return null;
  const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  return { point: hit.point, normal };
}

/** The segment whose middle is closest to a point. */
function nearest(segments: THREE.Mesh[], p: THREE.Vector3): THREE.Mesh {
  return segments.reduce((a, b) => (b.position.distanceTo(p) < a.position.distanceTo(p) ? b : a));
}

/** light: whether its glow lights its surroundings after dark (off on low-quality devices, to save their GPU). */
export function buildCreature(spec: BodySpec, opts: { light?: boolean } = {}): Creature {
  const rand = seeded(JSON.stringify(spec));
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const glass = spec.material === 'glass';

  const primary = surfaceMaterial(spec, spec.palette.primary);
  const secondary = surfaceMaterial(spec, spec.palette.secondary);
  const glow = new THREE.MeshStandardMaterial({
    color: spec.palette.glow,
    emissive: new THREE.Color(spec.palette.glow),
    emissiveIntensity: 1.5 * GLOW_SCALE,
    roughness: 0.6,
  });
  // Thin parts (petals, fins, wings) are seen from both sides; glass ones are drawn as frosted film.
  const flatOf = (m: THREE.MeshStandardMaterial) => {
    const f =
      glass && m !== glow
        ? new THREE.MeshPhysicalMaterial({
            color: m.color,
            roughness: 0.3,
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
          })
        : m.clone();
    f.side = THREE.DoubleSide;
    return f;
  };
  const flats = new Map<THREE.Material, THREE.Material>();
  const flat = (m: THREE.MeshStandardMaterial) => flats.get(m) ?? flats.set(m, flatOf(m)).get(m)!;
  // Glass too thin to see through (limbs, stalks) is drawn as polished solid glass in its colour.
  const solidGlass = glass
    ? new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(spec.palette.secondary).lerp(new THREE.Color('#ffffff'), 0.15),
        roughness: 0.3,
        clearcoat: 1,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.4,
      })
    : null;

  // ----- core segments, chained toward -Z (the front is +Z) -----
  const coreGeo = coreGeometry(spec.core.shape);
  const segments: THREE.Mesh[] = [];
  let z = 0;
  let scale = 1;
  for (let i = 0; i < spec.core.segments; i++) {
    const m = new THREE.Mesh(coreGeo, i % 2 === 0 ? primary : secondary);
    m.scale.setScalar(scale);
    m.position.z = z;
    m.castShadow = true;
    body.add(m);
    segments.push(m);
    const next = scale * spec.core.segmentTaper;
    z -= (scale + next) * 0.42;
    scale = next;
  }
  const head = segments[0];
  const length = Math.abs(z);

  // A lantern's light inside each segment of a glass body, seen softly through the frosted glass.
  const innerMat =
    glass && spec.glowPattern !== 'none'
      ? new THREE.MeshStandardMaterial({
          color: spec.palette.glow,
          emissive: new THREE.Color(spec.palette.glow),
          emissiveIntensity: 1.6 * GLOW_SCALE,
          roughness: 1,
        })
      : null;
  if (innerMat) {
    const innerGeo = new THREE.IcosahedronGeometry(0.16, 3);
    for (const sgm of segments) {
      const core = new THREE.Mesh(innerGeo, innerMat);
      core.position.copy(sgm.position);
      core.scale.setScalar(sgm.scale.x);
      body.add(core);
    }
  }
  const rims = spec.glowPattern === 'none' ? [] : [addRim(primary, spec.palette.glow, 0.25), addRim(secondary, spec.palette.glow, 0.25)];
  // A faint halo of its glow around it, stronger after dark.
  const haloMat =
    spec.glowPattern === 'none'
      ? null
      : new THREE.SpriteMaterial({
          map: haloTexture(),
          color: spec.palette.glow,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          opacity: 0.1,
        });
  if (haloMat) {
    const halo = new THREE.Sprite(haloMat);
    halo.position.set(0, 0, z / 2 + 0.2);
    halo.scale.setScalar(2.6 + Math.abs(z));
    body.add(halo);
  }
  body.updateMatrixWorld(true);

  /** How far the surface of a segment is from its center, along a direction; a little inside it for glass, so glow shows through. */
  const reach = (s: THREE.Mesh, dir: THREE.Vector3, fallback = 0.48) => {
    const hit = surface([s], s.position, dir);
    return hit ? hit.point.distanceTo(s.position) : fallback * s.scale.x;
  };
  const inset = glass ? 0.62 : 1.005;

  // ----- glow pattern -----
  const glowParts: THREE.Mesh[] = [];
  if (spec.glowPattern === 'pulse') {
    for (const m of [primary, secondary]) {
      m.emissive = new THREE.Color(spec.palette.glow);
      m.emissiveIntensity = 0.3;
    }
  } else if (spec.glowPattern === 'spots') {
    const spotGeo = new THREE.SphereGeometry(0.055, 14, 10).scale(1, 1, 0.4);
    for (const s of segments) {
      const n = 4 + Math.floor(rand() * 5);
      for (let i = 0; i < n; i++) {
        const dir = new THREE.Vector3(rand() - 0.5, rand() * 0.8, rand() - 0.5).normalize();
        const spot = new THREE.Mesh(spotGeo, glow);
        spot.position.copy(s.position).addScaledVector(dir, reach(s, dir) * inset);
        spot.lookAt(s.position.clone().addScaledVector(dir, 10));
        spot.scale.setScalar(s.scale.x * (0.8 + rand() * 0.5));
        body.add(spot);
        glowParts.push(spot);
      }
    }
  } else if (spec.glowPattern === 'stripes') {
    for (const s of segments) {
      // A ring that follows the segment's own outline, around its middle.
      const pts = Array.from({ length: 48 }, (_, k) => {
        const a = (k / 48) * Math.PI * 2;
        const dir = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
        return s.position.clone().addScaledVector(dir, reach(s, dir) * (glass ? 0.7 : 1.01));
      });
      const ring = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 96, 0.024 * s.scale.x, 8, true), glow);
      body.add(ring);
      glowParts.push(ring);
    }
  } else if (spec.glowPattern === 'veins') {
    for (const s of segments) {
      for (let i = 0; i < (glass ? 4 : 3); i++) {
        // A vein wanders up the body from below, following (or, in glass, glowing just under) its surface.
        let a = rand() * Math.PI * 2;
        const pts = Array.from({ length: 9 }, (_, k) => {
          a += (rand() - 0.5) * 0.7;
          const y = -0.85 + k * 0.21;
          const xz = Math.sqrt(Math.max(0.0001, 1 - y * y));
          const dir = new THREE.Vector3(Math.cos(a) * xz, y, Math.sin(a) * xz);
          return s.position.clone().addScaledVector(dir, reach(s, dir) * inset);
        });
        const vein = new THREE.Mesh(
          new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, (glass ? 0.018 : 0.013) * s.scale.x, 6),
          glow,
        );
        body.add(vein);
        glowParts.push(vein);
      }
    }
  }

  // ----- eyes, set into the surface of the head -----
  const iris = new THREE.Color('#0b1114').lerp(new THREE.Color(spec.palette.glow), 0.04);
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: iris,
    roughness: 0.08,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  });
  const sparkMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const eyes: THREE.Group[] = [];
  for (let i = 0; i < spec.eyes.count; i++) {
    const size = spec.eyes.size;
    const spread = spec.eyes.count === 1 ? 0 : (i / (spec.eyes.count - 1) - 0.5) * 1.4;
    const row = spec.eyes.count > 4 ? (i % 2) * 0.18 : 0;
    const dir = new THREE.Vector3(Math.sin(spread), 0.25 + row, Math.cos(spread)).normalize();
    // Aim at the head's middle; if that's a hole (a ring), aim at the upper rim instead.
    const hit =
      surface([head], head.position, dir) ?? surface([head], head.position.clone().add(new THREE.Vector3(0, 0.38 * head.scale.x, 0)), dir);
    const at = hit ? hit.point : dir.clone().multiplyScalar(0.48 * head.scale.x);
    const outward = hit ? hit.normal.clone().lerp(dir, 0.35).normalize() : dir;
    const eye = new THREE.Group();
    eye.position.copy(at);
    eye.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), outward);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(size, 28, 20), eyeMat);
    ball.position.z = -size * 0.4;
    ball.scale.z = 0.85;
    // Two catch-lights, up and toward the light, so the eye looks wet and alive.
    const spark = new THREE.Mesh(new THREE.SphereGeometry(size * 0.2, 12, 8), sparkMat);
    spark.position.set(size * 0.3, size * 0.36, size * 0.42);
    const spark2 = new THREE.Mesh(new THREE.SphereGeometry(size * 0.09, 10, 6), sparkMat);
    spark2.position.set(-size * 0.24, -size * 0.22, size * 0.5);
    const lid = new THREE.Group(); // squashed to blink
    lid.add(ball, spark, spark2);
    eye.add(lid);
    body.add(eye);
    eyes.push(lid);
  }

  // ----- appendages, rooted on the surface -----
  const parts: Part[] = [];
  const midZ = -length / 2;
  const lastZ = segments[segments.length - 1].position.z; // the middle of the rearmost segment
  const r = 0.45; // where to aim for the attach point, before finding the surface
  for (const a of spec.appendages) {
    const thin = a.kind === 'tentacle' || a.kind === 'tail' || a.kind === 'antenna' || a.kind === 'horn' || a.kind === 'leg';
    const base = a.kind === 'petal' ? glow : thin && solidGlass ? solidGlass : secondary;
    for (let i = 0; i < a.count; i++) {
      const { obj, limb, bulb } = appendage(a.kind, a.length, base, flat(base));
      const holder = new THREE.Group();
      holder.add(obj);
      const f = a.count === 1 ? 0.5 : i / (a.count - 1);
      let side = 1;
      const out = new THREE.Vector3();
      switch (a.placement) {
        case 'top':
          holder.position.set((f - 0.5) * 0.5, r, midZ + (f - 0.5) * length * 0.5);
          holder.rotation.set(-0.3, 0, -(f - 0.5) * 0.8); // leaning outward, apart
          out.set(0, 1, 0);
          break;
        case 'bottom':
          side = i % 2 === 0 ? 1 : -1;
          holder.position.set(side * 0.22, -r * 0.8, -Math.floor(i / 2) * 0.35 * Math.max(1, length / Math.max(1, a.count / 2)));
          holder.rotation.set(0, 0, Math.PI + side * 0.25);
          out.set(0, -1, 0);
          break;
        case 'sides': {
          side = i % 2 === 0 ? 1 : -1;
          const k = Math.floor(i / 2);
          const pairs = Math.ceil(a.count / 2);
          // Spread along the body, from the head's middle to the rearmost segment's (a lone body: around its middle).
          const [front, back] = segments.length > 1 ? [0, lastZ] : [0.2, -0.2];
          holder.position.set(side * r, 0.05, pairs > 1 ? front + (k / (pairs - 1)) * (back - front) : (front + back) / 2);
          holder.rotation.set(0, 0, -side * 1.2);
          out.set(side, 0, 0);
          break;
        }
        case 'back':
          holder.position.set((f - 0.5) * 0.4 * segments[segments.length - 1].scale.x, 0, z + 0.15); // spread to fit the rearmost segment
          holder.rotation.set(-Math.PI / 2 - 0.2, 0, (f - 0.5) * 0.9);
          out.set(0, 0, -1);
          break;
        case 'front':
          holder.position.set((f - 0.5) * 0.4, 0.1, r);
          holder.rotation.set(Math.PI / 2 - 0.4, 0, (f - 0.5) * 0.6);
          out.set(0, 0, 1);
          break;
        case 'around': {
          const ang = (i / a.count) * Math.PI * 2;
          holder.position.set(Math.cos(ang) * r, 0, midZ + Math.sin(ang) * r);
          holder.rotation.set(Math.sin(ang) * 1.3, 0, -Math.cos(ang) * 1.3);
          out.set(Math.cos(ang), 0, Math.sin(ang));
          break;
        }
      }
      // Root it on the body's real surface (just inside, so no seam shows), whatever the shape. Petals, fins and
      // wings have a broad base, so they sit deeper: the whole base stays inside, with no gap from any side.
      // Aim through the segment it belongs to (the nearest), keeping only its sideways offset from that segment's middle.
      const target = holder.position.clone();
      target.z = THREE.MathUtils.clamp(target.z, lastZ, 0); // never aim past the ends of the body
      const seg = nearest(segments, target).position;
      const along = target.clone().sub(out.clone().multiplyScalar(target.clone().sub(seg).dot(out)));
      const hit = surface(segments, along, out) ?? surface(segments, seg, out);
      const broad = a.kind === 'petal' || a.kind === 'fin' || a.kind === 'wing';
      if (hit) holder.position.copy(hit.point).addScaledVector(out, broad ? -0.09 : -0.03);
      body.add(holder);
      parts.push({
        obj: holder,
        kind: a.kind,
        phase: rand() * Math.PI * 2,
        side,
        base: holder.rotation.clone(),
        limb,
        bulb,
      });
    }
  }

  // ----- its glow, lighting what's around it after dark -----
  const light = spec.glowPattern === 'none' || opts.light === false ? null : new THREE.PointLight(spec.palette.glow, 0, 0, 2);
  if (light) {
    light.position.set(0, -0.2, midZ);
    body.add(light);
  }
  let night = 0;

  // Center the body on its own length and scale to chosen size.
  body.position.z = length / 2;
  // The body system is unit-sized; the world is built at a larger scale.
  const WORLD_SCALE = 2.2;
  const sizeScale = spec.core.size * WORLD_SCALE;
  group.scale.setScalar(sizeScale);
  if (light) light.distance = 7 * Math.max(1, sizeScale);

  const hasLegs = spec.appendages.some((a) => a.kind === 'leg' && a.placement === 'bottom');
  const baseHeights: Record<BodySpec['locomotion'], number> = {
    fly: 3.2,
    float: 1.4,
    swim: 0.9,
    hop: 0.5,
    crawl: 0.5,
    roll: 0.5,
  };
  const rideHeight = (baseHeights[spec.locomotion] + (hasLegs ? 0.5 : 0)) * Math.max(0.7, spec.core.size) * WORLD_SCALE;
  const reachOut = Math.max(0.6, ...spec.appendages.map((a) => a.length * 0.8)) + Math.max(0.5, length * 0.6);
  const radius = reachOut * sizeScale;

  // Blinks come every few seconds, from the same seeded randomness as the rest of it.
  let nextBlink = 2 + rand() * 3;
  const BLINK = 0.18;

  const update = (t: number, moving: boolean, asleep = false) => {
    const L = spec.locomotion;
    // whole-body motion
    body.position.y = 0;
    body.rotation.set(0, 0, 0);
    const breath = 1 + Math.sin(t * (asleep ? 0.8 : 1.4)) * (asleep ? 0.025 : 0.015);
    body.scale.set(breath, breath, breath);
    if (L === 'fly') {
      body.position.y = Math.sin(t * 2) * 0.15;
      body.rotation.z = Math.sin(t * 1.1) * 0.06;
    }
    if (L === 'float') {
      body.position.y = Math.sin(t * 0.9) * 0.25;
      body.rotation.z = Math.sin(t * 0.6) * 0.06;
      body.rotation.x = Math.sin(t * 0.45 + 1) * 0.05 + (moving ? 0.12 : 0); // leans into its drift
    }
    if (L === 'swim') {
      body.rotation.y = Math.sin(t * 3) * (moving ? 0.25 : 0.08);
      body.position.y = Math.sin(t * 1.5) * 0.1;
    }
    if (L === 'hop' && moving) body.position.y = Math.abs(Math.sin(t * 5)) * 0.9;
    if (L === 'crawl') {
      const s = moving ? Math.sin(t * 6) * 0.06 : Math.sin(t * 1.5) * 0.02;
      body.scale.set(breath - s, breath + s, breath + s);
    }
    if (L === 'roll' && moving) body.rotation.x = t * 4;

    // appendage motion
    const speed = moving ? 1 : 0.35;
    for (const p of parts) {
      const w = t * (moving ? 9 : 3) + p.phase;
      p.obj.rotation.copy(p.base);
      switch (p.kind) {
        case 'wing':
          p.obj.rotation.z += p.side * Math.sin(w * (L === 'fly' ? 1.4 : 0.6)) * (L === 'fly' ? 0.7 : 0.25);
          break;
        case 'fin':
        case 'petal':
          p.obj.rotation.x += Math.sin(w * 0.6) * 0.25 * speed;
          break;
        case 'leg':
          p.obj.rotation.x += moving ? Math.sin(w + (p.side > 0 ? 0 : Math.PI)) * 0.5 : 0;
          break;
        case 'antenna':
          p.obj.rotation.x += Math.sin(t * 2.3 + p.phase) * 0.12;
          break;
        default:
          break;
      }
      if (p.limb) {
        if (p.kind === 'tentacle' || p.kind === 'tail') {
          // A wave travelling down the limb, quicker and wider when it moves.
          const f = moving ? 4.5 : 1.6;
          const amp = moving ? 1.6 : 0.9;
          p.limb.bend((s) => [
            amp * Math.sin(t * f + p.phase - s * 4) * (0.3 + s),
            amp * 0.5 * Math.sin(t * f * 0.7 + p.phase * 1.3 - s * 3) * s,
          ]);
        } else if (p.kind === 'antenna') {
          p.limb.bend((s) => [0.25 * Math.sin(t * 1.7 + p.phase - s * 2), 0.9 + 0.1 * Math.sin(t + p.phase)]); // arched forward
        } else if (p.kind === 'leg') {
          p.limb.bend(() => [0, moving ? 0.6 * Math.sin(t * 9 + p.phase) : 0.3]);
        }
        p.bulb?.position.copy(p.limb.tip);
      }
    }

    // eyes: a blink every few seconds; closed while it sleeps
    if (t > nextBlink + BLINK) nextBlink = t + 2.5 + rand() * 4;
    const blinking = t >= nextBlink && t <= nextBlink + BLINK;
    const open = asleep ? 0.08 : blinking ? 1 - Math.sin(((t - nextBlink) / BLINK) * Math.PI) * 0.92 : 1;
    for (const e of eyes) e.scale.y = open;

    // glow
    const g = (1.2 + Math.sin(t * 2) * 0.6) * GLOW_SCALE;
    glow.emissiveIntensity = g;
    const glowFilm = flats.get(glow) as THREE.MeshStandardMaterial | undefined;
    if (glowFilm) glowFilm.emissiveIntensity = g * 0.25; // thin, so lit more gently, keeping its colour
    if (spec.glowPattern === 'pulse') {
      const k = 0.15 + (Math.sin(t * 1.6) + 1) * 0.3;
      primary.emissiveIntensity = k;
      secondary.emissiveIntensity = k;
    }
    if (glass && light && spec.glowPattern !== 'pulse') {
      // After dark, the light of its glow scatters through frosted glass, so the whole body glows faintly.
      for (const m of [primary, secondary]) {
        m.emissive.set(spec.palette.glow);
        m.emissiveIntensity = night * 0.1 * (g / (1.2 * GLOW_SCALE));
      }
    }
    if (light) light.intensity = night * (asleep ? 2 : 4) * (0.85 + Math.sin(t * 2) * 0.15) * Math.max(1, sizeScale);
    const breathGlow = 0.85 + Math.sin(t * (asleep ? 0.8 : 1.4)) * 0.15;
    if (innerMat) innerMat.emissiveIntensity = (1.2 + night * 1.6) * GLOW_SCALE * breathGlow;
    for (const rim of rims) rim.set((0.18 + night * 0.35) * breathGlow);
    if (haloMat) haloMat.opacity = (0.06 + night * 0.3) * breathGlow;
  };

  const dispose = () => {
    const mats = new Set<THREE.Material>([primary, secondary, glow, eyeMat, sparkMat, ...flats.values()]);
    if (innerMat) mats.add(innerMat);
    if (haloMat) mats.add(haloMat);
    if (solidGlass) mats.add(solidGlass);
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        for (const x of Array.isArray(m.material) ? m.material : [m.material]) mats.add(x);
      }
    });
    for (const m of mats) m.dispose();
    light?.dispose();
  };

  update(0, false);
  return {
    group,
    body,
    update,
    setNight: (n) => (night = THREE.MathUtils.clamp(n, 0, 1)),
    rideHeight,
    radius,
    dispose,
  };
}
