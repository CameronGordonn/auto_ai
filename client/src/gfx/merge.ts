// Merging a landmark's many small parts into a few meshes, one per material, so a detailed place still costs only a
// handful of draw calls (which is what phones run short of).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Merge every mesh under `group` that shares a material (and the same attributes and shadow setting) into one mesh,
 * keeping where each part was. Meshes marked `userData.keep` (things that change later, like the gallery's
 * frames) are left as they are. Materials are shared, never copied, so anything that brightens them at night still does.
 */
export function mergeStatic(group: THREE.Object3D): void {
  group.updateMatrixWorld(true);
  const toGroup = group.matrixWorld.clone().invert();
  const buckets = new Map<string, { material: THREE.Material; noShadow: boolean; geos: THREE.BufferGeometry[] }>();
  const merged: THREE.Mesh[] = [];
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.keep || Array.isArray(m.material) || (m as THREE.InstancedMesh).isInstancedMesh) return;
    const geo = m.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toGroup, m.matrixWorld));
    const noShadow = !!m.userData.noShadow;
    const key = `${m.material.uuid}|${Object.keys(geo.attributes).sort().join(',')}|${geo.index ? 'i' : 'n'}|${noShadow}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { material: m.material, noShadow, geos: [] }));
    b.geos.push(geo);
    merged.push(m);
  });
  for (const m of merged) m.removeFromParent();
  // Groups left empty by the merge go too.
  const empty: THREE.Object3D[] = [];
  group.traverse((o) => o !== group && o.type === 'Group' && o.children.length === 0 && empty.push(o));
  for (const o of empty) o.removeFromParent();
  for (const b of buckets.values()) {
    const geo = b.geos.length === 1 ? b.geos[0] : mergeGeometries(b.geos);
    for (const g of b.geos) if (g !== geo) g.dispose();
    const mesh = new THREE.Mesh(geo, b.material);
    mesh.userData.noShadow = b.noShadow;
    group.add(mesh);
  }
}
