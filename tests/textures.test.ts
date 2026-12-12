import { describe, expect, it, vi } from 'vitest';
import { groundPixels, normalPixels, stonePixels, woodPixels } from '../client/src/gfx/textures';

// The procedural textures are drawn at startup, on the main thread. Their pixel loops write each byte straight into the
// image; on rewriting them so (2026-12-12) every byte of all eight textures the island uses was checked against the
// old loops. These fingerprints keep it that way: a change to how a texture looks should be a deliberate one.

/** FNV-1a over the bytes. */
function fingerprint(d: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

describe('procedural textures', () => {
  it('draw exactly the pixels they always have', () => {
    expect(fingerprint(groundPixels())).toBe('b5a566f8');
    expect(fingerprint(woodPixels())).toBe('57ed2047');
    expect(fingerprint(stonePixels())).toBe('d0a6d692');
    // The normal maps the materials and landmarks ask for (materials.ts, landmarks.ts).
    expect(fingerprint(normalPixels(9, 1.2, 256))).toBe('1bba5c4');
    expect(fingerprint(normalPixels(6, 1, 256))).toBe('8a3c0198');
    expect(fingerprint(normalPixels(14, 0.6, 256))).toBe('28c87576');
    expect(fingerprint(normalPixels(5, 1.5, 256))).toBe('3cea5cb9');
    expect(fingerprint(normalPixels(5, 1.6, 256))).toBe('e8b354dd');
  });

  it('a normal map holds unit normals facing out of the surface, fully opaque', () => {
    const d = normalPixels(5, 1.6, 64);
    for (let i = 0; i < d.length; i += 4) {
      const [x, y, z] = [d[i], d[i + 1], d[i + 2]].map((v) => (v / 255) * 2 - 1);
      expect(Math.hypot(x, y, z)).toBeGreaterThan(0.97);
      expect(Math.hypot(x, y, z)).toBeLessThan(1.03);
      expect(z).toBeGreaterThan(0);
      expect(d[i + 3]).toBe(255);
    }
  });

  it('each texture is drawn from its pixels, once', async () => {
    const drawn: Uint8ClampedArray[] = [];
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (img: { data: Uint8ClampedArray }) => drawn.push(img.data.slice()),
        }),
      }),
    });
    try {
      const t = await import('../client/src/gfx/textures');
      t.groundGrain();
      t.groundGrain();
      t.noiseNormal(14, 0.6);
      t.noiseNormal(14, 0.6);
      expect(drawn).toHaveLength(2);
      expect(fingerprint(drawn[0])).toBe(fingerprint(groundPixels()));
      expect(fingerprint(drawn[1])).toBe(fingerprint(normalPixels(14, 0.6, 256)));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
