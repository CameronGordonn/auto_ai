import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildCreature, coreGeometry, Limb } from '../client/src/creature/builder';
import { APPENDAGE_KINDS, CORE_SHAPES, GLOW_PATTERNS, LOCOMOTIONS, MATERIALS, PLACEMENTS, type BodySpec } from '../shared/types';

const murmel: BodySpec = {
  core: { shape: 'crystal', size: 0.7, segments: 2, segmentTaper: 0.7 },
  palette: { primary: '#cfe3e8', secondary: '#6b8f71', glow: '#ffd27a' },
  material: 'glass',
  appendages: [
    { kind: 'antenna', count: 2, length: 1.2, placement: 'top' },
    { kind: 'tentacle', count: 5, length: 0.8, placement: 'bottom' },
    { kind: 'petal', count: 4, length: 0.4, placement: 'sides' },
  ],
  eyes: { count: 3, size: 0.12 },
  glowPattern: 'veins',
  locomotion: 'float',
  voice: 'soft',
};

/** Every vertex of every mesh is a real number. */
function finite(c: { group: THREE.Object3D }) {
  let ok = true;
  c.group.updateMatrixWorld(true);
  c.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const p = m.geometry.attributes.position.array;
    for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i])) ok = false;
  });
  return ok;
}

const eyesOf = (g: THREE.Object3D) => {
  const out: THREE.Object3D[] = [];
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && (m.material as THREE.Material).type === 'MeshBasicMaterial' && !out.includes(m.parent!)) out.push(m.parent!);
  });
  return out;
};

describe("the being's body", () => {
  it('builds every shape, material, glow, limb and way of moving without broken geometry', () => {
    for (const shape of CORE_SHAPES)
      for (const material of MATERIALS)
        for (const glowPattern of GLOW_PATTERNS) {
          const spec: BodySpec = {
            ...murmel,
            core: { ...murmel.core, shape },
            material,
            glowPattern,
            appendages: APPENDAGE_KINDS.map((kind, i) => ({ kind, count: 2, length: 1, placement: PLACEMENTS[i % PLACEMENTS.length] })).slice(0, 6),
            locomotion: LOCOMOTIONS[(CORE_SHAPES.indexOf(shape) + MATERIALS.indexOf(material)) % LOCOMOTIONS.length],
          };
          const c = buildCreature(spec);
          c.setNight(1);
          for (const t of [0, 1.3, 7.9]) for (const moving of [false, true]) c.update(t, moving, t > 5);
          expect(finite(c), `${shape} ${material} ${glowPattern}`).toBe(true);
          c.dispose();
        }
  }, 30_000); // 175 bodies

  it('draws the same form the same way every time', () => {
    const count = (g: THREE.Object3D) => {
      let n = 0;
      g.traverse((o) => ((o as THREE.Mesh).isMesh ? (n += (o as THREE.Mesh).geometry.attributes.position.count) : 0));
      return n;
    };
    expect(count(buildCreature(murmel).group)).toBe(count(buildCreature(murmel).group));
  });

  it('sets its eyes into the surface of its head, whatever the shape', () => {
    for (const shape of ['crystal', 'cube', 'sphere', 'cone'] as const) {
      const c = buildCreature({ ...murmel, core: { ...murmel.core, shape } });
      const eyes = eyesOf(c.group);
      expect(eyes).toHaveLength(3);
      // Each eye sits within a little of the head's own surface.
      const head = new THREE.Mesh(coreGeometry(shape));
      head.updateMatrixWorld(true);
      const ray = new THREE.Raycaster();
      for (const lid of eyes) {
        const at = lid.parent!.position.clone(); // body space, head at the origin
        ray.set(at.clone().multiplyScalar(4), at.clone().negate().normalize());
        const hit = ray.intersectObject(head)[0];
        expect(hit, shape).toBeTruthy();
        expect(Math.abs(hit.point.length() - at.length()), shape).toBeLessThan(0.02);
      }
    }
  });

  it('blinks now and then, and keeps its eyes closed while it sleeps', () => {
    const c = buildCreature(murmel);
    const eyes = eyesOf(c.group);
    let closedAt = 0;
    for (let t = 0; t < 12; t += 0.02) {
      c.update(t, false);
      if (eyes[0].scale.y < 0.5) closedAt++;
    }
    expect(closedAt).toBeGreaterThan(0); // it blinked
    expect(closedAt).toBeLessThan(40); // but only briefly
    c.update(3, false, true);
    for (const e of eyes) expect(e.scale.y).toBeLessThan(0.2);
  });

  it('lights the ground with its glow after dark, but not by day, and not if it chose no glow', () => {
    const lightOf = (g: THREE.Object3D) => {
      let l: THREE.PointLight | undefined;
      g.traverse((o) => ((o as THREE.PointLight).isPointLight ? (l = o as THREE.PointLight) : 0));
      return l;
    };
    const c = buildCreature(murmel);
    c.update(1, false);
    expect(lightOf(c.group)!.intensity).toBe(0);
    c.setNight(1);
    c.update(1, false);
    expect(lightOf(c.group)!.intensity).toBeGreaterThan(0);
    expect(lightOf(c.group)!.color.getHexString()).toBe('ffd27a');
    expect(lightOf(buildCreature({ ...murmel, glowPattern: 'none' }).group)).toBeUndefined();
  });

  it('bends a limb as one smooth piece that keeps its length', () => {
    const limb = new Limb(2, 0.1, 0.01, new THREE.MeshBasicMaterial());
    expect(limb.tip.x).toBeCloseTo(0);
    expect(limb.tip.y).toBeGreaterThan(2);
    limb.bend(() => [1.2, 0.3]);
    expect(limb.tip.x).toBeLessThan(-0.3); // curled over
    expect(limb.tip.length()).toBeLessThan(2.01);
    expect(limb.tip.length()).toBeGreaterThan(1.5);
  });

  it('knows roughly how big it is, so the camera can stand close to a small one', () => {
    const small = buildCreature(murmel);
    const big = buildCreature({ ...murmel, core: { ...murmel.core, size: 1.8 } });
    expect(small.radius).toBeGreaterThan(1);
    expect(big.radius).toBeGreaterThan(small.radius * 2);
  });
});
