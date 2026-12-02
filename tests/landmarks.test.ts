import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

// Textures are drawn on canvases in the browser; here any texture will do.
vi.mock('../client/src/gfx/textures', async () => {
  const T = await import('three');
  const tex = () => new T.Texture();
  return { noiseNormal: tex, stripes: tex, woodGrain: tex, stoneGrain: tex, groundGrain: tex, glowDot: tex, cloudPuff: tex };
});
import { buildLandmark, type Refs } from '../client/src/gfx/landmarks';
import { mergeStatic } from '../client/src/gfx/merge';
import { LOCATIONS } from '../server/src/world/map';
import { FOOTPRINT, OVERHEAD } from '../shared/spots';

const refs = (): Refs => ({ lanterns: [], beacon: null, water: null, frames: [] });
const meshes = (o: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  o.traverse((m) => (m as THREE.Mesh).isMesh && out.push(m as THREE.Mesh));
  return out;
};

describe("the island's landmarks", () => {
  it('merges the many small parts of a place into one mesh per material, keeping where they were', () => {
    const g = new THREE.Group();
    g.position.set(10, 2, -4);
    g.rotation.y = 1.1;
    const mat = new THREE.MeshStandardMaterial();
    const inner = new THREE.Group();
    inner.position.x = 3;
    g.add(inner);
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      m.position.set(i, 0, 0);
      inner.add(m);
    }
    const before = new THREE.Box3().setFromObject(g);
    mergeStatic(g);
    const after = meshes(g);
    expect(after).toHaveLength(1);
    expect(after[0].material).toBe(mat); // shared, so night-time brightening still reaches it
    const box = new THREE.Box3().setFromObject(g);
    expect(box.min.distanceTo(before.min)).toBeLessThan(1e-6);
    expect(box.max.distanceTo(before.max)).toBeLessThan(1e-6);
  });

  it('leaves alone what changes later: the gallery frames, its lamps still reachable for the night', () => {
    const gallery = LOCATIONS.find((l) => l.kind === 'gallery')!;
    const g = new THREE.Group();
    const night = refs();
    buildLandmark(gallery, g, night);
    expect(night.frames).toHaveLength(3);
    for (const f of night.frames) expect(f.parent).toBe(g);
    const mats = new Set(meshes(g).map((m) => m.material));
    for (const lamp of night.lanterns) expect(mats.has(lamp)).toBe(true);
  });

  it('stays inside the footprint the being stands outside of (shared/spots.ts), with a little to spare', () => {
    for (const l of LOCATIONS) {
      const g = new THREE.Group();
      buildLandmark(l, g, refs());
      g.updateMatrixWorld(true);
      // What it could bump into: everything below head height, and all of the steps, which it would climb.
      const below = l.kind === 'steps' ? Infinity : OVERHEAD;
      let reach = 0;
      const v = new THREE.Vector3();
      for (const m of meshes(g)) {
        const p = m.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
          if (v.y < below) reach = Math.max(reach, Math.hypot(v.x, v.z));
        }
      }
      expect(reach, l.kind).toBeLessThanOrEqual(FOOTPRINT[l.kind]);
      expect(FOOTPRINT[l.kind] - reach, `${l.kind} footprint is loose`).toBeLessThan(0.5);
    }
  });

  it('builds every starting place in a handful of draw calls', () => {
    for (const l of LOCATIONS) {
      const g = new THREE.Group();
      buildLandmark(l, g, refs());
      const n = meshes(g).length;
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(45);
    }
  });
});
