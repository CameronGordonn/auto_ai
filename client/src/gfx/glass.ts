// Glass that bends the light behind it (three.js "transmission") makes the renderer draw every solid thing a second
// time, into a picture of what lies behind the glass, on every frame, and compile each solid material twice over.
// Phones can't spare that (#249), so on the low tier glass is drawn as plain see-through colour instead.
import * as THREE from 'three';

/** Whether glass refracts what is behind it. main.ts turns it off on the low tier, before anything is built. */
export const glassLook = { refract: true };

/**
 * A glass material: refracting on the high tier; on the low tier the same surface (colour, roughness, clear coat)
 * without the refraction, see-through at `opacity`, which stands in for how much light the glass lets through.
 */
export function glassMaterial(params: THREE.MeshPhysicalMaterialParameters, opacity: number): THREE.MeshPhysicalMaterial {
  if (glassLook.refract) return new THREE.MeshPhysicalMaterial(params);
  const plain = { ...params };
  for (const k of ['transmission', 'thickness', 'ior', 'attenuationColor', 'attenuationDistance'] as const) delete plain[k];
  return new THREE.MeshPhysicalMaterial({ ...plain, transparent: true, opacity });
}
