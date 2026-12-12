// Shared materials, and the builder that turns the being's designs (shapes + materials) into 3D.
import * as THREE from 'three';
import { glassMaterial } from './glass';
import type { Design, DesignMaterial, DesignShape } from '../../../shared/types';
import { noiseNormal, stoneGrain, woodGrain } from './textures';

/** Every glowing material, so the day/night cycle can brighten them after dark. */
export const glowMaterials = new Set<THREE.MeshStandardMaterial>();

const cache = new Map<string, THREE.Material>();

/** A material of a kind, tinted with a color. Cached and shared. */
export function material(kind: DesignMaterial, color: string): THREE.Material {
  const key = `${kind}|${color}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let m: THREE.Material;
  const c = new THREE.Color(color);
  switch (kind) {
    case 'wood':
      m = new THREE.MeshStandardMaterial({
        color: c,
        map: woodGrain(),
        roughness: 0.78,
        normalMap: noiseNormal(9, 1.2),
        normalScale: new THREE.Vector2(0.2, 0.2),
      });
      break;
    case 'stone':
      m = new THREE.MeshStandardMaterial({
        color: c,
        map: stoneGrain(),
        roughness: 0.95,
        normalMap: noiseNormal(6, 1),
        normalScale: new THREE.Vector2(0.3, 0.3),
      });
      break;
    case 'glass':
      m = glassMaterial(
        { color: c, roughness: 0.06, transmission: 0.92, thickness: 0.6, ior: 1.45, transparent: true, envMapIntensity: 1.2 },
        0.4,
      );
      break;
    case 'metal':
      m = new THREE.MeshStandardMaterial({ color: c, metalness: 0.92, roughness: 0.32, envMapIntensity: 1.3 });
      break;
    case 'glow': {
      const g = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 1.2, roughness: 0.5 });
      glowMaterials.add(g);
      m = g;
      break;
    }
    case 'moss':
      m = new THREE.MeshStandardMaterial({
        color: c,
        roughness: 1,
        normalMap: noiseNormal(14, 0.6),
        normalScale: new THREE.Vector2(0.35, 0.35),
      });
      break;
    case 'water':
      m = glassMaterial(
        {
          color: c,
          roughness: 0.04,
          transmission: 0.6,
          thickness: 1,
          ior: 1.33,
          transparent: true,
          normalMap: noiseNormal(5, 1.5),
          normalScale: new THREE.Vector2(0.3, 0.3),
        },
        0.7,
      );
      break;
    case 'cloth':
      m = new THREE.MeshPhysicalMaterial({
        color: c,
        roughness: 0.9,
        sheen: 1,
        sheenColor: c.clone().lerp(new THREE.Color('#ffffff'), 0.4),
        sheenRoughness: 0.6,
        side: THREE.DoubleSide,
      });
      break;
    default:
      m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 });
  }
  cache.set(key, m);
  return m;
}

const shapeCache = new Map<DesignShape, THREE.BufferGeometry>();

/** Each shape as a unit-sized geometry centered on the origin, so a part's size scales it exactly. */
export function unitShape(shape: DesignShape): THREE.BufferGeometry {
  const hit = shapeCache.get(shape);
  if (hit) return hit;
  let g: THREE.BufferGeometry;
  switch (shape) {
    case 'box':
      g = new THREE.BoxGeometry(1, 1, 1);
      break;
    case 'cylinder':
      g = new THREE.CylinderGeometry(0.5, 0.5, 1, 28);
      break;
    case 'cone':
      g = new THREE.ConeGeometry(0.5, 1, 28);
      break;
    case 'sphere':
      g = new THREE.SphereGeometry(0.5, 28, 18);
      break;
    case 'dome':
      g = new THREE.SphereGeometry(0.5, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 2, 1).translate(0, -0.5, 0);
      break;
    case 'torus': // a flat ring; size y is its thickness
      g = new THREE.TorusGeometry(0.4, 0.1, 14, 40).rotateX(Math.PI / 2).scale(1, 5, 1);
      break;
    case 'arch': // a half ring standing up; size z is its depth
      g = new THREE.TorusGeometry(0.4, 0.1, 12, 28, Math.PI).translate(0, -0.25, 0).scale(1, 2, 5);
      break;
    case 'pyramid':
      g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4);
      break;
    case 'capsule':
      g = new THREE.CapsuleGeometry(0.5, 1, 8, 20).scale(1, 0.5, 1);
      break;
  }
  shapeCache.set(shape, g);
  return g;
}

const DEG = Math.PI / 180;

/** Build a design. The origin is its center on the ground. */
export function buildDesign(design: Design): THREE.Group {
  const g = new THREE.Group();
  for (const p of design.parts) {
    const m = new THREE.Mesh(unitShape(p.shape), material(p.material, p.color));
    m.position.set(p.at[0], p.at[1], p.at[2]);
    m.scale.set(p.size[0], p.size[1], p.size[2]);
    m.rotation.set(p.rot[0] * DEG, p.rot[1] * DEG, p.rot[2] * DEG);
    m.castShadow = p.material !== 'glow' && p.material !== 'water';
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}
