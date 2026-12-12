import { GALLERY_WALLS } from '../shared/beings';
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
import { buildDesign } from '../client/src/gfx/materials';
import { LANDMARK_LIMITS, validateDesign } from '../server/src/world/design';
import { OVERHEAD, footprint } from '../shared/spots';
import { DESIGN_SHAPES, type Location } from '../shared/types';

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
    // Three on each wall (#266): the back wall's first, as before, then the side walls'.
    expect(night.frames).toHaveLength(3 * GALLERY_WALLS);
    for (const f of night.frames) expect(f.parent).toBe(g);
    expect(night.frames.slice(0, 3).map((f) => f.rotation.y)).toEqual([0, 0, 0]);
    // Each side wall's frames face into the room, from inside its wall.
    for (const [i, f] of night.frames.slice(3).entries()) {
      const side = i < 3 ? -1 : 1;
      expect(Math.sign(f.position.x)).toBe(side);
      expect(Math.abs(f.position.x)).toBeLessThan(4.3);
      const facing = new THREE.Vector3(0, 0, 1).applyEuler(f.rotation);
      expect(Math.round(facing.x)).toBe(-side);
    }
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
      expect(reach, l.id).toBeLessThanOrEqual(footprint(l) + 1e-6);
      expect(footprint(l) - reach, `${l.id} footprint is loose`).toBeLessThan(l.kind === 'clearing' ? 1 : 0.5); // a design's footprint counts each part's box
    }
  });

  it("keeps a founded place's centerpiece inside its footprint, whatever shapes it is made of and however they turn", () => {
    const turns: Array<[number, number, number]> = [
      [0, 0, 0],
      [0, 45, 0],
      [0, 90, 0],
      [45, 0, 0],
      [90, 0, 0],
      [0, 0, 45],
      [0, 0, 90],
      [45, 45, 0],
      [90, 45, 90],
    ];
    let checked = 0;
    for (const shape of DESIGN_SHAPES)
      for (const rot of turns)
        for (const [at, size] of [
          [
            [0, 0.5, 0],
            [1, 1, 1],
          ], // small, in the middle
          [
            [3.5, 1, -2],
            [2.5, 2, 0.6],
          ], // out to one side, long and thin
          [
            [-4, 2.6, 3],
            [1.5, 1, 3],
          ], // up near head height: may or may not count
          [
            [2, 4, 2],
            [3, 1, 3],
          ], // overhead, it walks under it
          [
            [2, 3.6, 2],
            [3, 1, 3],
          ], // just overhead: its bottom at 3.1 m, unless it is turned
        ] as Array<[[number, number, number], [number, number, number]]>) {
          const v = validateDesign({ parts: [{ shape, at, size, rot, color: '#888888', material: 'stone' }] }, LANDMARK_LIMITS);
          expect(v.ok, `${shape} ${rot} ${at}`).toBe(true);
          if (!v.ok) continue;
          const place: Location = {
            id: 'x',
            name: 'X',
            description: '',
            position: [0, 0, 0],
            neighbors: [],
            kind: 'clearing',
            ground: 'grass',
            foundedAt: 1,
            landmark: v.design,
          };
          const g = buildDesign(v.design);
          g.updateMatrixWorld(true);
          let reach = 0;
          const p = new THREE.Vector3();
          for (const m of meshes(g)) {
            const pos = m.geometry.attributes.position;
            for (let i = 0; i < pos.count; i++) {
              p.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
              if (p.y < OVERHEAD) reach = Math.max(reach, Math.hypot(p.x, p.z));
            }
          }
          expect(reach, `${shape} turned ${rot} at ${at}`).toBeLessThanOrEqual(footprint(place) + 1e-6);
          checked++;
        }
    expect(checked).toBe(DESIGN_SHAPES.length * turns.length * 5);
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
