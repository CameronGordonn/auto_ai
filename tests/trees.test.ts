import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { growTree, TREE_VARIANTS, type TreeStyle } from '../client/src/gfx/trees';

const STYLES: TreeStyle[] = [0, 1, 2];
const box = (g: THREE.BufferGeometry) => (g.computeBoundingBox(), g.boundingBox!);

describe("the island's trees", () => {
  it('grows every style and variant as sound geometry, within a budget a phone can draw', () => {
    for (const style of STYLES)
      for (let v = 0; v < TREE_VARIANTS; v++) {
        const { wood, leaves } = growTree(style, v);
        for (const g of [wood, leaves]) expect(g.attributes.position.array.every(Number.isFinite), `finite ${style}/${v}`).toBe(true);
        expect(wood.index!.count / 3, `wood ${style}/${v}`).toBeLessThan(2500);
        expect(leaves.attributes.position.count / 4, `leaf cards ${style}/${v}`).toBeLessThan(800);
        expect(leaves.attributes.position.count).toBeGreaterThan(100);
      }
  });

  it('roots each tree at the ground, with its leaves above it, a pine tallest and a bush lowest', () => {
    const top = (s: TreeStyle) => box(growTree(s, 0).leaves).max.y;
    for (const s of STYLES) {
      const { wood, leaves } = growTree(s, 1);
      expect(box(wood).min.y).toBeLessThan(0); // sunk a little, so no gap shows on a slope
      expect(box(wood).min.y).toBeGreaterThan(-0.5);
      expect(box(leaves).min.y).toBeGreaterThan(-0.4); // a bush's lowest leaves brush the ground
    }
    expect(top(1)).toBeGreaterThan(top(0));
    expect(top(0)).toBeGreaterThan(top(2) * 2);
  });

  it('grows the same tree from the same seed, and different variants differently', () => {
    const a = growTree(0, 1).wood.attributes.position.array;
    expect(Array.from(growTree(0, 1).wood.attributes.position.array)).toEqual(Array.from(a));
    expect(Array.from(growTree(0, 2).wood.attributes.position.array)).not.toEqual(Array.from(a));
  });
});
