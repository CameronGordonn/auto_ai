// Grass that sways, trees, rocks and wildflowers, scattered on open ground (never on paths or places).
import * as THREE from 'three';
import type { Location } from '../../../shared/types';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, rng } from './noise';
import { photo, photoMaterial } from './photo';
import { growAllTrees, TREE_VARIANTS, unpackGeometry, type PackedGeometry, type TreeGeometry } from './trees';
import { offThread } from './off-thread';
import { grassCountFor, placeGrass, type GrassPlacing } from './grass';
import { glowDot, leafCluster, needleSpray } from './textures';
import { COAST_REACH, ISLAND_RADIUS, treeSpots } from './layout';
import { coastOffset, type Ground } from './terrain';
import { withCloudShadows } from './cloud-shadow';
import { addSeason } from './season';

export interface Vegetation {
  group: THREE.Group;
  /** Re-scatter after places or paths change. */
  rebuild(): void;
  update(t: number): void;
}

const windUniforms = { uTime: { value: 0 }, uWind: { value: 1 } };

/** How hard the wind blows through the plants: 1 is a usual breeze (weather.ts sets it). */
export function setWindStrength(k: number) {
  windUniforms.uWind.value = k;
}

/** Bends a mesh's vertices with the wind, more toward the top (local y). */
function addWind(mat: THREE.Material, amount: number) {
  const before = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${key()}|wind${amount}`;
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    shader.uniforms.uTime = windUniforms.uTime;
    shader.uniforms.uWind = windUniforms.uWind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 root = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #else
          vec3 root = vec3(0.0);
        #endif
        float bend = max(position.y, 0.0);
        float gust = (sin(uTime * 1.6 + root.x * 0.18 + root.z * 0.11) * 0.6 + sin(uTime * 3.7 + root.x * 0.9) * 0.25) * uWind;
        transformed.x += gust * bend * bend * ${amount.toFixed(3)};
        transformed.z += gust * bend * bend * ${(amount * 0.5).toFixed(3)};`,
      );
  };
}

function bladeGeometry(): THREE.BufferGeometry {
  // A tapered, gently curved blade, 0..1 tall. Normals point mostly up so a field of them shades softly like a
  // lawn; darker at the root, where the blades shade each other.
  const w = 0.055;
  const pos = [-w, 0, 0, w, 0, 0, -w * 0.8, 0.35, 0.03, w * 0.8, 0.35, 0.03, -w * 0.5, 0.7, 0.1, w * 0.5, 0.7, 0.1, 0, 1, 0.22];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0.15, 0, 1, 0.15, 0, 1, 0.25, 0, 1, 0.25, 0, 1, 0.35], 3),
  );
  const shade = [0.5, 0.5, 0.75, 0.75, 0.95, 0.95, 1.08];
  geo.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(
      shade.flatMap((s) => [s, s, s]),
      3,
    ),
  );
  geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);
  return geo;
}

/** The island's trees grown in a worker (island-worker.ts), or null where there is none: buildVegetation grows them. */
export async function treesOffThread(): Promise<TreeGeometry[][] | null> {
  const packed = await offThread<Array<Array<{ wood: PackedGeometry; leaves: PackedGeometry }>>>({ job: 'trees' });
  return packed && packed.map((variants) => variants.map((t) => ({ wood: unpackGeometry(t.wood), leaves: unpackGeometry(t.leaves) })));
}

/** Where the grass grows, worked out in a worker (island-worker.ts), or null where there is none. */
export function grassOffThread(locations: Location[], quality: 'high' | 'low'): Promise<GrassPlacing | null> {
  return offThread<GrassPlacing>({ job: 'grass', locations, count: grassCountFor(quality) });
}

/**
 * The grass, trees, rocks and flowers. `grown`: the trees, if a worker has grown them (treesOffThread); `placed`: the
 * grass, if a worker has placed it (grassOffThread). Without them they are worked out here.
 */
export function buildVegetation(
  ground: Ground,
  quality: 'high' | 'low',
  grown: TreeGeometry[][] | null = null,
  placed: GrassPlacing | null = null,
): Vegetation {
  const group = new THREE.Group();
  const grassCount = grassCountFor(quality);

  const grassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  addWind(grassMat, 0.35);
  addSeason(grassMat, 0.75);
  withCloudShadows(grassMat);
  const grass = new THREE.InstancedMesh(bladeGeometry(), grassMat, grassCount);
  grass.receiveShadow = true;
  grass.frustumCulled = false;
  group.add(grass);

  // Trees grown in code (trees.ts): bark-textured wood and cards of leaves or needles, a few variants of each style.
  const barkMat = photoMaterial('bark', '#8a7060', 0.3);
  addWind(barkMat, 0.004);
  const leafMat = (map: THREE.Texture) => {
    const m = new THREE.MeshStandardMaterial({ map, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.85 });
    addWind(m, 0.004);
    addSeason(m, 0.45);
    return m;
  };
  const leafMats = [leafMat(leafCluster()), leafMat(needleSpray())];
  // Shadows the shape of the leaves, not of the cards they are drawn on.
  const leafDepth = leafMats.map((m) => new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: m.map, alphaTest: 0.45 }));
  const trees = (grown ?? growAllTrees()).map((variants, style) =>
    variants.map((geo) => {
      const wood = new THREE.InstancedMesh(geo.wood, barkMat, 48);
      const k = style === 1 ? 1 : 0;
      const leaves = new THREE.InstancedMesh(geo.leaves, leafMats[k], 48);
      leaves.customDepthMaterial = leafDepth[k];
      wood.castShadow = wood.receiveShadow = leaves.castShadow = leaves.receiveShadow = true;
      wood.name = leaves.name = ['broadleaf', 'pine', 'bush'][style];
      group.add(wood, leaves);
      return { wood, leaves };
    }),
  );

  const rockGeo = new THREE.DodecahedronGeometry(1, 1);
  const rp = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < rp.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(rp, i);
    v.multiplyScalar(0.8 + fbm(v.x * 2 + 5, v.z * 2 + v.y, 2) * 0.45);
    rp.setXYZ(i, v.x, v.y * 0.7, v.z);
  }
  rockGeo.computeVertexNormals();
  const rocks = new THREE.InstancedMesh(rockGeo, photo('rock', '#a8a294', { strength: 0.2 }), 70);
  rocks.castShadow = rocks.receiveShadow = true;
  group.add(rocks);

  const flowerGeo = mergeGeometries([
    new THREE.CylinderGeometry(0.015, 0.015, 0.35, 3).translate(0, 0.17, 0).toNonIndexed(),
    new THREE.IcosahedronGeometry(0.07, 0).translate(0, 0.37, 0),
  ]);
  const flowerMat = new THREE.MeshStandardMaterial({ roughness: 0.7 });
  addWind(flowerMat, 0.3);
  const flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, quality === 'high' ? 1400 : 400);
  group.add(flowers);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();

  /** Lay a placing of the grass onto its blades (the rest keep what they had, hidden past `count`). */
  const layGrass = (g: GrassPlacing) => {
    (grass.instanceMatrix.array as Float32Array).set(g.matrices.subarray(0, g.count * 16));
    // As setColorAt would make it: white for every blade, then the colours of those placed.
    grass.instanceColor ??= new THREE.InstancedBufferAttribute(new Float32Array(grass.instanceMatrix.count * 3).fill(1), 3);
    (grass.instanceColor.array as Float32Array).set(g.colors.subarray(0, g.count * 3));
    grass.count = g.count;
    grass.instanceMatrix.needsUpdate = true;
    grass.instanceColor.needsUpdate = true;
  };

  const rebuild = (grassPlaced: GrassPlacing | null = null) => {
    layGrass(grassPlaced ?? placeGrass(ground, grassCount));

    const counts = trees.map((v) => v.map(() => 0));
    for (const t of treeSpots(ground, quality)) {
      const v = Math.floor(((t.yaw / (Math.PI * 2)) * 997) % TREE_VARIANTS);
      const { wood, leaves } = trees[t.style][v];
      const n = counts[t.style][v]++;
      q.setFromAxisAngle(up, t.yaw);
      m4.compose(p.set(t.x, ground.heightAt(t.x, t.z) - 0.1, t.z), q, s.set(t.k, t.k * t.tall, t.k));
      wood.setMatrixAt(n, m4);
      leaves.setMatrixAt(n, m4);
      // Each tree's leaves a slightly different green.
      leaves.setColorAt(n, c.setHSL(0.24 + t.hue * 1.5, 0.3, 0.78 + t.light * 0.5).multiplyScalar(1.15));
    }
    trees.forEach((variants, i) =>
      variants.forEach(({ wood, leaves }, v) => {
        wood.count = leaves.count = counts[i][v];
        wood.instanceMatrix.needsUpdate = leaves.instanceMatrix.needsUpdate = true;
        if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
      }),
    );

    let r = rng(13);
    let k = 0;
    for (let tries = 0; tries < 1400 && k < 70; tries++) {
      const x = (r() * 2 - 1) * (ISLAND_RADIUS + COAST_REACH); // as far as the furthest headland
      const z = (r() * 2 - 1) * (ISLAND_RADIUS + COAST_REACH);
      const shore = Math.hypot(x, z) - coastOffset(x, z);
      if (!(shore > ISLAND_RADIUS - 2 && shore < ISLAND_RADIUS + 5) && !ground.clearAt(x, z, 1.8, 6.5)) continue;
      if (r() < 0.5 && shore < ISLAND_RADIUS - 2) continue;
      const sc = 0.3 + r() * 0.9;
      q.setFromEuler(new THREE.Euler(r() * 0.4, r() * 6, r() * 0.4));
      rocks.setMatrixAt(k++, m4.compose(p.set(x, ground.heightAt(x, z) - sc * 0.2, z), q, s.set(sc * (1 + r() * 0.6), sc, sc)));
    }
    rocks.count = k;
    rocks.instanceMatrix.needsUpdate = true;

    r = rng(31);
    const palette = ['#f2d14e', '#e86aa0', '#ffffff', '#a77be0', '#f08a4b'].map((h) => new THREE.Color(h));
    let f = 0;
    for (let tries = 0; tries < 6000 && f < flowers.count; tries++) {
      // Flowers come in little patches.
      const cx = (r() * 2 - 1) * ISLAND_RADIUS;
      const cz = (r() * 2 - 1) * ISLAND_RADIUS;
      if (fbm(cx * 0.05 + 30, cz * 0.05, 2) < 0.55) continue;
      const col = palette[Math.floor(r() * palette.length)];
      for (let j = 0; j < 8 && f < flowers.count; j++) {
        const x = cx + (r() - 0.5) * 3;
        const z = cz + (r() - 0.5) * 3;
        if (!ground.clearAt(x, z, 1.1, 5)) continue;
        const sc = 0.7 + r() * 0.7;
        flowers.setMatrixAt(f, m4.compose(p.set(x, ground.heightAt(x, z), z), q.setFromAxisAngle(up, r() * 6), s.set(sc, sc, sc)));
        flowers.setColorAt(f, col);
        f++;
      }
    }
    flowers.count = f;
    flowers.instanceMatrix.needsUpdate = true;
    if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
  };
  rebuild(placed);

  return {
    group,
    rebuild,
    update(t) {
      windUniforms.uTime.value = t;
    },
  };
}

/** Fireflies after dark; a few drifting motes by day. */
export function buildFireflies(ground: Ground): { points: THREE.Points; update(t: number, night: number): void } {
  const n = 220;
  const r = rng(77);
  const base: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 44;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    base.push(x, ground.heightAt(x, z) + 0.6 + r() * 2.2, z);
  }
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(base);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: '#ffe48a',
    size: 0.35,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    map: glowDot(),
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return {
    points,
    update(t, night) {
      for (let i = 0; i < n; i++) {
        pos[i * 3] = base[i * 3] + Math.sin(t * 0.3 + i) * 1.2;
        pos[i * 3 + 1] = base[i * 3 + 1] + Math.sin(t * 0.7 + i * 1.7) * 0.4;
        pos[i * 3 + 2] = base[i * 3 + 2] + Math.cos(t * 0.25 + i * 0.6) * 1.2;
      }
      geo.attributes.position.needsUpdate = true;
      mat.opacity = 0.12 + night * 0.85 * (0.75 + Math.sin(t * 2) * 0.25);
      mat.size = 0.18 + night * 0.25;
      mat.color.set(night > 0.5 ? '#ffe48a' : '#fffbe8');
    },
  };
}
