// Grass that sways, trees, rocks and wildflowers, scattered on open ground (never on paths or places).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, rng } from './noise';
import { glowDot, noiseNormal } from './textures';
import { coastOffset, type Ground } from './terrain';

export interface Vegetation {
  group: THREE.Group;
  /** Re-scatter after places or paths change. */
  rebuild(): void;
  update(t: number): void;
}

const windUniforms = { uTime: { value: 0 } };

/** Bends a mesh's vertices with the wind, more toward the top (local y). */
function addWind(mat: THREE.Material, amount: number) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 root = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #else
          vec3 root = vec3(0.0);
        #endif
        float bend = max(position.y, 0.0);
        float gust = sin(uTime * 1.6 + root.x * 0.18 + root.z * 0.11) * 0.6 + sin(uTime * 3.7 + root.x * 0.9) * 0.25;
        transformed.x += gust * bend * bend * ${amount.toFixed(3)};
        transformed.z += gust * bend * bend * ${(amount * 0.5).toFixed(3)};`,
      );
  };
}

function bladeGeometry(): THREE.BufferGeometry {
  // A tapered blade, 0..1 tall; normals point up so it shades softly like a lawn.
  const w = 0.07;
  const pos = [-w, 0, 0, w, 0, 0, -w * 0.7, 0.45, 0.02, w * 0.7, 0.45, 0.02, 0, 1, 0.08];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0.2, 0, 1, 0.2, 0, 1, 0.3], 3));
  const shade = [0.55, 0.55, 0.85, 0.85, 1.15];
  geo.setAttribute('color', new THREE.Float32BufferAttribute(shade.flatMap((s) => [s, s, s]), 3));
  geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
  return geo;
}

function colored(geo: THREE.BufferGeometry, color: string, jitter = 0.08, seed = 1): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(color);
  const r = rng(seed);
  const cols: number[] = [];
  for (let i = 0; i < g.attributes.position.count; i += 3) {
    const k = 1 + (r() - 0.5) * jitter * 2;
    for (let j = 0; j < 3; j++) cols.push(c.r * k, c.g * k, c.b * k);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.deleteAttribute('uv');
  return g;
}

/** Tree styles: a round broadleaf, a tall pine, and a bushy one. Each merged into one geometry. */
function treeStyles(): THREE.BufferGeometry[] {
  const r = rng(21);
  const broad = [colored(new THREE.CylinderGeometry(0.18, 0.32, 3, 7).translate(0, 1.5, 0), '#6b4f3a', 0.1, 2)];
  for (let i = 0; i < 5; i++) {
    const s = 1.2 + r() * 0.8;
    broad.push(colored(new THREE.IcosahedronGeometry(s, 1).translate((r() - 0.5) * 1.6, 3.4 + r() * 1.4, (r() - 0.5) * 1.6), i % 2 ? '#557a3f' : '#4b6f38', 0.12, 3 + i));
  }
  const pine = [colored(new THREE.CylinderGeometry(0.14, 0.24, 2, 6).translate(0, 1, 0), '#5d4433', 0.1, 9)];
  for (let i = 0; i < 4; i++) pine.push(colored(new THREE.ConeGeometry(1.9 - i * 0.38, 2.2, 8).translate(0, 2 + i * 1.25, 0), '#3d6136', 0.12, 10 + i));
  const bush = [colored(new THREE.CylinderGeometry(0.12, 0.2, 1, 6).translate(0, 0.5, 0), '#6b4f3a', 0.1, 14)];
  for (let i = 0; i < 4; i++) bush.push(colored(new THREE.IcosahedronGeometry(0.9 + r() * 0.5, 1).translate((r() - 0.5) * 1.8, 1.4 + r() * 0.6, (r() - 0.5) * 1.8), '#6a8a3e', 0.14, 15 + i));
  return [mergeGeometries(broad), mergeGeometries(pine), mergeGeometries(bush)];
}

export function buildVegetation(ground: Ground, quality: 'high' | 'low'): Vegetation {
  const group = new THREE.Group();
  const grassCount = quality === 'high' ? 90_000 : 22_000;

  const grassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  addWind(grassMat, 0.35);
  const grass = new THREE.InstancedMesh(bladeGeometry(), grassMat, grassCount);
  grass.receiveShadow = true;
  grass.frustumCulled = false;
  group.add(grass);

  const trees = treeStyles().map((geo, i) => {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, flatShading: true });
    addWind(mat, 0.004);
    const m = new THREE.InstancedMesh(geo, mat, 60);
    m.castShadow = m.receiveShadow = true;
    m.name = ['broadleaf', 'pine', 'bush'][i];
    group.add(m);
    return m;
  });

  const rockGeo = new THREE.DodecahedronGeometry(1, 1);
  const rp = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < rp.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(rp, i);
    v.multiplyScalar(0.8 + fbm(v.x * 2 + 5, v.z * 2 + v.y, 2) * 0.45);
    rp.setXYZ(i, v.x, v.y * 0.7, v.z);
  }
  rockGeo.computeVertexNormals();
  const rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: '#9a958a', roughness: 0.95, normalMap: noiseNormal(6, 1), normalScale: new THREE.Vector2(0.3, 0.3), flatShading: true }), 70);
  rocks.castShadow = rocks.receiveShadow = true;
  group.add(rocks);

  const flowerGeo = mergeGeometries([new THREE.CylinderGeometry(0.015, 0.015, 0.35, 3).translate(0, 0.17, 0).toNonIndexed(), new THREE.IcosahedronGeometry(0.07, 0).translate(0, 0.37, 0)]);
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

  const rebuild = () => {
    // Grass grows in clumps, thinner on dry ground.
    let r = rng(42);
    let n = 0;
    for (let tries = 0; n < grassCount && tries < grassCount * 4; tries++) {
      const x = (r() * 2 - 1) * 50;
      const z = (r() * 2 - 1) * 50;
      if (!ground.clearAt(x, z, 0.9, 6.8)) continue;
      const dens = fbm(x * 0.06, z * 0.06, 3);
      if (r() > dens * 1.5) continue;
      const h = ground.heightAt(x, z);
      if (h < 0) continue;
      const tall = 0.18 + r() * 0.22 + dens * 0.2;
      q.setFromAxisAngle(up, r() * Math.PI * 2);
      s.set(1 + r() * 0.5, tall, 1);
      p.set(x, h, z);
      grass.setMatrixAt(n, m4.compose(p, q, s));
      c.setRGB(0.32, 0.5, 0.2).lerp(new THREE.Color('#a6ad5e'), fbm(x * 0.02 + 9, z * 0.02, 3) * 0.7).multiplyScalar(0.85 + r() * 0.3);
      grass.setColorAt(n, c);
      n++;
    }
    grass.count = n;
    grass.instanceMatrix.needsUpdate = true;
    if (grass.instanceColor) grass.instanceColor.needsUpdate = true;

    r = rng(7);
    const counts = [0, 0, 0];
    for (let tries = 0; tries < 600; tries++) {
      const a = r() * Math.PI * 2;
      const d = 6 + Math.sqrt(r()) * 40;
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      if (!ground.clearAt(x, z, 3.2, 9.5)) continue;
      // Trees gather in groves, leaving open meadows between.
      if (fbm(x * 0.045 + 50, z * 0.045 - 20, 3) < 0.5) continue;
      const style = r() < 0.45 ? 0 : r() < 0.6 ? 1 : 2;
      if (counts[style] >= [30, 24, 22][style]) continue;
      const k = 0.75 + r() * 0.6;
      q.setFromAxisAngle(up, r() * Math.PI * 2);
      trees[style].setMatrixAt(counts[style], m4.compose(p.set(x, ground.heightAt(x, z) - 0.1, z), q, s.set(k, k * (0.85 + r() * 0.3), k)));
      trees[style].setColorAt(counts[style], c.setHSL(0.25 + (r() - 0.5) * 0.06, 0.5, 0.5 + (r() - 0.5) * 0.2).multiplyScalar(1.6));
      counts[style]++;
    }
    trees.forEach((t, i) => {
      t.count = counts[i];
      t.instanceMatrix.needsUpdate = true;
      if (t.instanceColor) t.instanceColor.needsUpdate = true;
    });

    r = rng(13);
    let k = 0;
    for (let tries = 0; tries < 800 && k < 70; tries++) {
      const x = (r() * 2 - 1) * 57; // as far as the furthest headland
      const z = (r() * 2 - 1) * 57;
      const shore = Math.hypot(x, z) - coastOffset(x, z);
      if (!(shore > 44 && shore < 51) && !ground.clearAt(x, z, 1.8, 6.5)) continue;
      if (r() < 0.5 && shore < 44) continue;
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
      const cx = (r() * 2 - 1) * 46;
      const cz = (r() * 2 - 1) * 46;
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
  rebuild();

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
  const mat = new THREE.PointsMaterial({ color: '#ffe48a', size: 0.35, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, map: glowDot() });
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
