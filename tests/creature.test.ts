import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildCreature, coreGeometry, Limb } from '../client/src/creature/builder';
import { glassLook } from '../client/src/gfx/glass';
import { material } from '../client/src/gfx/materials';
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
            appendages: APPENDAGE_KINDS.map((kind, i) => ({
              kind,
              count: 2,
              length: 1,
              placement: PLACEMENTS[i % PLACEMENTS.length],
            })).slice(0, 6),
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

  it('shows a lantern of its glow inside a glass body, and a halo that brightens after dark', () => {
    const glowing = (g: THREE.Object3D) => {
      const out: THREE.Mesh[] = [];
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.geometry.type === 'IcosahedronGeometry' && (m.material as THREE.MeshStandardMaterial).emissiveIntensity > 0)
          out.push(m);
      });
      return out;
    };
    const haloOf = (g: THREE.Object3D) => {
      let h: THREE.Sprite | undefined;
      g.traverse((o) => ((o as THREE.Sprite).isSprite ? (h = o as THREE.Sprite) : 0));
      return h;
    };
    const c = buildCreature(murmel);
    expect(glowing(c.group)).toHaveLength(murmel.core.segments);
    c.update(1, false);
    const day = haloOf(c.group)!.material.opacity;
    c.setNight(1);
    c.update(1, false);
    expect(haloOf(c.group)!.material.opacity).toBeGreaterThan(day * 2);
    // Solid bodies have no inside to see; a body that chose no glow has no halo.
    expect(glowing(buildCreature({ ...murmel, material: 'matte' }).group)).toHaveLength(0);
    expect(haloOf(buildCreature({ ...murmel, glowPattern: 'none' }).group)).toBeUndefined();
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

  it('lights a bending limb as smoothly as working its normals out from its faces would, without the cost (#249)', () => {
    const limb = new Limb(2, 0.1, 0.01, new THREE.MeshBasicMaterial());
    for (const curve of [
      () => [0, 0] as [number, number],
      (s: number) => [1.6 * Math.sin(3 - s * 4) * (0.3 + s), 0.8 * s] as [number, number],
    ]) {
      limb.bend(curve);
      const geo = limb.mesh.geometry;
      const ours = (geo.getAttribute('normal').array as Float32Array).slice();
      const faces = geo.clone();
      faces.computeVertexNormals();
      const theirs = faces.getAttribute('normal');
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      let worst = 0;
      // Every ring but the open base and the last (which meets the rounded tip), where face normals are lopsided.
      for (let i = 10; i < theirs.count - 11; i++) {
        a.fromArray(ours, i * 3);
        b.fromBufferAttribute(theirs, i);
        expect(a.length()).toBeCloseTo(1, 5);
        worst = Math.max(worst, a.angleTo(b));
      }
      expect(worst).toBeLessThan(0.1); // under 6°
    }
  });

  it('draws glass without refraction on the low tier, so phones skip a second drawing of the island (#249)', () => {
    const refracting = (root: THREE.Object3D) => {
      const out: THREE.MeshPhysicalMaterial[] = [];
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshPhysicalMaterial | undefined;
        if (m && 'transmission' in m && m.transmission > 0) out.push(m);
      });
      return out;
    };
    expect(refracting(buildCreature(murmel).group).length).toBeGreaterThan(0);
    expect((material('glass', '#ffffff') as THREE.MeshPhysicalMaterial).transmission).toBeGreaterThan(0);
    glassLook.refract = false;
    try {
      const body = buildCreature(murmel).group;
      expect(refracting(body)).toHaveLength(0);
      // Water goes the same way (gfx/glass.ts); it needs a canvas texture, which tests have no page for.
      const m = material('glass', '#fefefe') as THREE.MeshPhysicalMaterial; // a colour not cached yet
      expect(m.transmission).toBe(0);
      expect(m.transparent).toBe(true);
      expect(m.opacity).toBeLessThan(1); // still see-through
    } finally {
      glassLook.refract = true;
    }
  });

  it('knows roughly how big it is, so the camera can stand close to a small one', () => {
    const small = buildCreature(murmel);
    const big = buildCreature({ ...murmel, core: { ...murmel.core, size: 1.8 } });
    expect(small.radius).toBeGreaterThan(1);
    expect(big.radius).toBeGreaterThan(small.radius * 2);
  });
});

describe("the being's petals", () => {
  /** How far a point (world space) stands off the body's core segments, in body units: 0 when inside or on one. */
  const offBody = (c: ReturnType<typeof buildCreature>, p: THREE.Vector3) => {
    const first = c.body.children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh;
    const segments = c.body.children.filter((o) => (o as THREE.Mesh).geometry === first.geometry) as THREE.Mesh[];
    const ray = new THREE.Raycaster();
    return Math.min(
      ...segments.map((s) => {
        const centre = s.getWorldPosition(new THREE.Vector3());
        // A ray straight through a vertex can slip between faces, so a miss is retried a hair to one side.
        for (const nudge of [0, 1e-4]) {
          const dir = p
            .clone()
            .sub(centre)
            .add(new THREE.Vector3(nudge, nudge * 0.7, -nudge * 0.3))
            .normalize();
          ray.set(centre.clone().addScaledVector(dir, 50), dir.clone().negate());
          const hit = ray.intersectObject(s, false)[0];
          if (hit) return Math.max(0, p.distanceTo(centre) - hit.point.distanceTo(centre)) / c.group.scale.x;
        }
        return Infinity;
      }),
    );
  };

  it('grow from the body: every petal is rooted inside it, whatever the shape, placement or number', () => {
    const loose: string[] = [];
    // Measured from each segment's middle, which a torus doesn't have (its middle is the hole).
    for (const shape of CORE_SHAPES.filter((s) => s !== 'torus'))
      for (const [segments, count] of [
        [1, 1],
        [3, 6],
      ])
        for (const placement of PLACEMENTS) {
          const spec: BodySpec = {
            ...murmel,
            core: { ...murmel.core, shape, segments },
            appendages: [{ kind: 'petal', count, length: 0.4, placement }],
          };
          const c = buildCreature(spec);
          c.update(0, false);
          c.group.updateMatrixWorld(true);
          let petals = 0;
          c.group.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh || (m.material as THREE.Material).side !== THREE.DoubleSide) return;
            petals++;
            const pos = m.geometry.attributes.position;
            for (let i = 0; i < pos.count; i++) {
              if (Math.abs(pos.getY(i)) > 1e-6) continue; // the base edge of the leaf
              const off = offBody(c, new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
              // Its root (the middle of the base) is inside; a corner may stand a hair off a curved or pointed surface.
              const limit = Math.abs(pos.getX(i)) < 1e-6 ? 0.005 : 0.08;
              if (off > limit) loose.push(`${shape}, ${segments} segments, ${count} on the ${placement}: ${off.toFixed(3)} off`);
            }
          });
          expect(petals).toBe(count);
          c.dispose();
        }
    expect(loose).toEqual([]);
  }, 30_000);

  it('have a base with some width, so they read as joined to the body', () => {
    const c = buildCreature({ ...murmel, appendages: [{ kind: 'petal', count: 1, length: 1, placement: 'top' }] });
    let base = 0;
    c.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m.material as THREE.Material).side !== THREE.DoubleSide) return;
      const pos = m.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i)) < 1e-6) base = Math.max(base, Math.abs(pos.getX(i)));
    });
    expect(base).toBeGreaterThan(0.1); // half its widest
  });
});
