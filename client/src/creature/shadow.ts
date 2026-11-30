// A soft shadow on the ground right under the being, so it reads as hovering over the island rather than pasted on it.
// One flat mesh and one small generated texture: no lights, no extra shadow maps.
import * as THREE from 'three';

/** How dark and how wide the shadow is for a body of a given half-width, floating at a height, at a given darkness. */
export function shadowLook(height: number, halfWidth: number, night: number): { opacity: number; size: number } {
  const h = Math.max(0, height);
  const lift = h / Math.max(0.3, halfWidth); // heights in body widths: the higher, the softer
  const opacity = (0.6 / (1 + lift * 0.3)) * (1 - 0.6 * THREE.MathUtils.clamp(night, 0, 1)); // its glow lights the ground after dark
  const size = halfWidth * 2 * (1.3 + lift * 0.15);
  return { opacity, size };
}

/** A round soft-edged spot: dark in the middle, fading to nothing at the rim. Built from data, so it needs no canvas. */
function spot(n = 64): THREE.DataTexture {
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2);
      const a = Math.pow(1 - THREE.MathUtils.smoothstep(d, 0, 1), 1.2);
      data.set([15, 23, 36, Math.round(a * 255)], (y * n + x) * 4); // the island's night ink, never pure black
    }
  const t = new THREE.DataTexture(data, n, n);
  t.needsUpdate = true;
  return t;
}

export interface ContactShadow {
  mesh: THREE.Mesh;
  /** Lay it on the ground under (x, z), tilted to the slope given by the ground height function. */
  place(x: number, z: number, heightAt: (x: number, z: number) => number, floatY: number, night: number): void;
  setHalfWidth(w: number): void;
  dispose(): void;
}

export function contactShadow(): ContactShadow {
  const mat = new THREE.MeshBasicMaterial({
    map: spot(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat);
  mesh.renderOrder = 1; // over the ground, under the marker ring
  mesh.userData.noShadow = true;
  let halfWidth = 1;
  const up = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3();
  return {
    mesh,
    place(x, z, heightAt, floatY, night) {
      const e = 0.6;
      const y = heightAt(x, z);
      // The ground's slope from its height on either side.
      normal.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
      mesh.quaternion.setFromUnitVectors(up, normal);
      mesh.position.set(x, y + 0.04, z);
      const look = shadowLook(floatY - y, halfWidth, night);
      mesh.scale.setScalar(look.size);
      mat.opacity = look.opacity;
    },
    setHalfWidth(w) {
      halfWidth = w;
    },
    dispose() {
      mat.map?.dispose();
      mat.dispose();
      mesh.geometry.dispose();
    },
  };
}
