// How the being's body is shaded and shaped (split from builder.ts, #180): its surface material, the rim light,
// the core's geometry, its glow's halo, and a seeded random so the same body always looks the same.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BodySpec } from '../../../shared/types';
import { glassMaterial } from '../gfx/glass';

export function surfaceMaterial(spec: BodySpec, color: string): THREE.MeshStandardMaterial {
  const c = new THREE.Color(color);
  switch (spec.material) {
    case 'glossy':
      return new THREE.MeshPhysicalMaterial({
        color: c,
        roughness: 0.22,
        clearcoat: 1,
        clearcoatRoughness: 0.06,
      });
    case 'metallic':
      return new THREE.MeshStandardMaterial({
        color: c,
        roughness: 0.28,
        metalness: 0.95,
        envMapIntensity: 1.3,
      });
    case 'glass':
      // Like sea glass: frosted inside, so light glows through it softly, under a polished skin that catches
      // the sky on every face. Tinted through its depth by its own colour.
      // On the low tier, frosted see-through glass without the refraction (gfx/glass.ts, #249).
      return glassMaterial(
        {
          color: c,
          roughness: 0.42,
          transmission: 1,
          thickness: 0.7,
          ior: 1.4,
          attenuationColor: c,
          attenuationDistance: 1.2,
          clearcoat: 1,
          clearcoatRoughness: 0.04,
          envMapIntensity: 1.4,
        },
        0.9,
      );
    case 'fuzzy':
      return new THREE.MeshPhysicalMaterial({
        color: c,
        roughness: 1,
        sheen: 1,
        sheenRoughness: 0.45,
        sheenColor: c.clone().lerp(new THREE.Color('#ffffff'), 0.55),
      });
    default:
      return new THREE.MeshStandardMaterial({
        color: c,
        roughness: 0.8,
        metalness: 0,
      });
  }
}

/**
 * A soft rim of its own glow colour round its outline, brightest where the surface turns away from the viewer,
 * so it stands out from the grass and reads as lit from within.
 */
export function addRim(mat: THREE.MeshStandardMaterial, color: string, strength: number): { set(k: number): void } {
  const uniforms = { rimColor: { value: new THREE.Color(color) }, rimStrength: { value: strength } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 rimColor;\nuniform float rimStrength;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += rimColor * rimStrength * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.5);`,
      );
  };
  mat.customProgramCacheKey = () => 'rim';
  return { set: (k) => (uniforms.rimStrength.value = k) };
}

/** A smooth (shared-vertex) version of a geometry, so lighting doesn't show its facets. */
export function smooth(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  const m = mergeVertices(g, 1e-5);
  m.computeVertexNormals();
  return m;
}

export function coreGeometry(shape: BodySpec['core']['shape']): THREE.BufferGeometry {
  switch (shape) {
    case 'capsule':
      return new THREE.CapsuleGeometry(0.35, 0.5, 12, 36).rotateX(Math.PI / 2);
    case 'crystal': {
      // A cut crystal: a point above a short girdle and a shorter point below, cut in rows of flat facets that
      // each catch the light (crown facets above the girdle, pavilion facets below).
      const profile = [
        new THREE.Vector2(0, -0.6),
        new THREE.Vector2(0.24, -0.38),
        new THREE.Vector2(0.44, -0.12),
        new THREE.Vector2(0.46, 0),
        new THREE.Vector2(0.44, 0.1),
        new THREE.Vector2(0.34, 0.36),
        new THREE.Vector2(0.15, 0.62),
        new THREE.Vector2(0, 0.72),
      ];
      const g = new THREE.LatheGeometry(profile, 8).toNonIndexed();
      g.computeVertexNormals();
      return g;
    }
    case 'torus':
      return new THREE.TorusGeometry(0.38, 0.17, 24, 64);
    case 'blob': {
      const g = smooth(new THREE.IcosahedronGeometry(0.5, 12));
      const p = g.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = 1 + 0.12 * Math.sin(v.x * 7) * Math.cos(v.y * 5) + 0.08 * Math.sin(v.z * 9);
        v.multiplyScalar(n);
        p.setXYZ(i, v.x, v.y, v.z);
      }
      g.computeVertexNormals();
      return g;
    }
    case 'cube':
      return new RoundedBoxGeometry(0.8, 0.8, 0.8, 4, 0.09);
    case 'cone':
      return new THREE.ConeGeometry(0.45, 0.9, 48, 4).rotateX(Math.PI / 2);
    default:
      return new THREE.SphereGeometry(0.5, 48, 32);
  }
}

let halo: THREE.Texture | null = null;
/** A soft round falloff, for the halo of its glow. */
export function haloTexture(): THREE.Texture {
  if (halo) return halo;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2);
      const a = Math.max(0, 1 - d) ** 2.2;
      data.set([255, 255, 255, Math.round(a * 255)], (y * size + x) * 4);
    }
  halo = new THREE.DataTexture(data, size, size);
  halo.needsUpdate = true;
  return halo;
}

/** Deterministic pseudo-random from a string, so the same spec always looks the same. */
export function seeded(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
