import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { contactShadow, shadowLook } from '../client/src/creature/shadow';

describe("the being's shadow", () => {
  it('is darkest and tightest close to the ground, fainter and wider the higher it floats', () => {
    const low = shadowLook(0.3, 0.6, 0);
    const mid = shadowLook(2, 0.6, 0);
    const high = shadowLook(5, 0.6, 0);
    expect(low.opacity).toBeGreaterThan(mid.opacity);
    expect(mid.opacity).toBeGreaterThan(high.opacity);
    expect(high.opacity).toBeGreaterThan(0.05); // still there, to show where it is over the ground
    expect(low.size).toBeLessThan(high.size);
    expect(low.opacity).toBeLessThanOrEqual(0.6); // a soft shadow, never a black hole
  });

  it('is lighter at night, when its own glow lights the ground', () => {
    expect(shadowLook(2, 0.6, 1).opacity).toBeLessThan(shadowLook(2, 0.6, 0).opacity * 0.5);
  });

  it('is a little wider than its body, since its edge fades', () => {
    expect(shadowLook(0, 0.6, 0).size).toBeCloseTo(1.56, 1);
    expect(shadowLook(0, 1.2, 0).size).toBeGreaterThan(shadowLook(0, 0.6, 0).size);
  });

  it('lies on the ground under it, tilted to the slope, just above it', () => {
    const s = contactShadow();
    s.setHalfWidth(0.6);
    const slope = (x: number) => x * 0.25;
    s.place(4, -2, (x) => slope(x), 3, 0);
    expect(s.mesh.position.x).toBe(4);
    expect(s.mesh.position.z).toBe(-2);
    expect(s.mesh.position.y).toBeGreaterThan(slope(4));
    expect(s.mesh.position.y).toBeLessThan(slope(4) + 0.1);
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(s.mesh.quaternion);
    expect(normal.x).toBeLessThan(-0.2); // leaning the way the ground falls
    expect(normal.y).toBeGreaterThan(0.9);
    s.dispose();
  });

  it('is a soft round spot: solid in the middle, clear at the edge', () => {
    const s = contactShadow();
    const tex = (s.mesh.material as THREE.MeshBasicMaterial).map as THREE.DataTexture;
    const { data, width } = tex.image as { data: Uint8Array; width: number };
    const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
    expect(alpha(width / 2, width / 2)).toBeGreaterThan(200);
    expect(alpha(0, width / 2)).toBe(0);
    expect(alpha(0, 0)).toBe(0);
    s.dispose();
  });
});
