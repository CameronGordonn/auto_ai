import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { describe, expect, it } from 'vitest';
import { buildPost, definesOnly, quads } from '../client/src/gfx/post';
import { readBack } from '../client/src/gfx/warm-up';

// The island's shaders are made ready behind the loading screen, and it is shown only once a frame is drawn: shown
// first, it sat still for seconds on its first draw and didn't answer a tap.

/** A renderer that records what it is asked to compile, and into which target. */
function recorder(settings: Partial<THREE.WebGLRenderer> = {}) {
  let target: THREE.WebGLRenderTarget | null = null;
  const compiled: { materials: THREE.Material[]; target: THREE.WebGLRenderTarget | null }[] = [];
  const renderer = {
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NeutralToneMapping,
    toneMappingExposure: 1,
    getPixelRatio: () => 1,
    getSize: (v: THREE.Vector2) => v.set(320, 200),
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => (target = t),
    compileAsync: (scene: THREE.Object3D) => {
      const materials: THREE.Material[] = [];
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) materials.push(o.material as THREE.Material);
      });
      compiled.push({ materials, target });
      return Promise.resolve(scene);
    },
    ...settings,
  } as unknown as THREE.WebGLRenderer;
  return { renderer, compiled, target: () => target };
}

describe('reading the compiled shaders back', () => {
  it('reads each program back once, in its own task', async () => {
    const order: string[] = [];
    const programs = ['a', 'b', 'c'].map((n) => ({ getUniforms: () => order.push(n) }));
    const renderer = { info: { programs } } as unknown as THREE.WebGLRenderer;
    await readBack(renderer, async () => order.push('yield'));
    expect(order).toEqual(['a', 'yield', 'b', 'yield', 'c', 'yield']);
  });

  it('does nothing when there are no programs', async () => {
    await expect(readBack({ info: { programs: null } } as unknown as THREE.WebGLRenderer)).resolves.toBeUndefined();
  });
});

describe("compiling the post-processing passes' shaders ahead", () => {
  it('compiles bloom and grade for an off-screen target, the output pass for the screen, and puts the target back', async () => {
    const r = recorder();
    const post = buildPost(r.renderer, true);
    const before = new THREE.WebGLRenderTarget(1, 1);
    r.renderer.setRenderTarget(before);
    await post.compile();
    expect(r.target()).toBe(before);
    expect(r.compiled).toHaveLength(2);
    const [offScreen, screen] = r.compiled;
    expect(offScreen.target).toBe(post.target);
    // High-pass, five blurs, composite, blend, grade.
    expect(offScreen.materials).toHaveLength(9);
    expect(new Set(offScreen.materials).size).toBe(9);
    expect(screen.target).toBeNull();
    expect(screen.materials).toHaveLength(1);
    // The output pass's shader is already set up as on its first real frame.
    expect(screen.materials[0].defines).toEqual({ SRGB_TRANSFER: '', NEUTRAL_TONE_MAPPING: '' });
  });

  it('has nothing to compile without post-processing', async () => {
    const r = recorder();
    await buildPost(r.renderer, false).compile();
    expect(r.compiled).toHaveLength(0);
  });

  it("sets up the output pass's shader exactly as a real first frame does, without drawing", () => {
    const drawn: unknown[] = [];
    const real = {
      outputColorSpace: THREE.SRGBColorSpace,
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: 1.2,
      setRenderTarget() {},
      clear() {},
      render: (o: unknown) => drawn.push(o),
    } as unknown as THREE.WebGLRenderer;
    const rt = new THREE.WebGLRenderTarget(1, 1);
    const ahead = new OutputPass();
    ahead.render(definesOnly(real), rt, rt, 0, false);
    const first = new OutputPass();
    first.render(real, rt, rt, 0, false);
    expect(drawn).toHaveLength(1); // the stand-in draws nothing
    expect(ahead.material.defines).toEqual(first.material.defines);
    expect(ahead.material.defines).toHaveProperty('ACES_FILMIC_TONE_MAPPING');
    // Its next real frame keeps that shader rather than setting it up again.
    const version = ahead.material.version;
    ahead.render(real, rt, rt, 0, false);
    expect(ahead.material.version).toBe(version);
  });

  it("draws each pass on a triangle with three's own full-screen attributes", () => {
    const ours = (quads([new THREE.MeshBasicMaterial()]).children[0] as THREE.Mesh).geometry;
    const three = (new FullScreenQuad() as unknown as { _mesh: THREE.Mesh })._mesh.geometry;
    expect(Object.keys(ours.attributes).sort()).toEqual(Object.keys(three.attributes).sort());
    for (const name of Object.keys(three.attributes))
      expect(Array.from(ours.getAttribute(name).array)).toEqual(Array.from(three.getAttribute(name).array));
  });
});

describe('showing the island', () => {
  const main = readFileSync(new URL('../client/src/main.ts', import.meta.url), 'utf8');

  it('draws it behind the loading screen once its shaders are ready, and lifts the screen only after that frame', () => {
    const warm = main.match(/function warmUp\(\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(warm).toMatch(/world\.compile\(camera\)\.then\(ready, ready\)/);
    expect(warm).not.toMatch(/then\(showIsland/);
    // (Anything else drawn after the island, such as its labels, may come between.)
    expect(main).toMatch(
      /if \(world && \(islandShown \|\| warmed\)\) \{\s*world\.render\(camera\);[^}]{0,160}?if \(!islandShown\) setTimeout\(showIsland, 0\);\s*\} else \{/,
    );
  });

  it("compiles the scene's and the passes' shaders together, then reads them all back", () => {
    const scene = readFileSync(new URL('../client/src/scene.ts', import.meta.url), 'utf8');
    expect(scene).toMatch(/await Promise\.all\(\[ready, post\.compile\(\)\]\);\s*await readBack\(renderer\);/);
  });

  it('still shows it after a while if compiling never settles', () => {
    expect(main).toMatch(/setTimeout\(showIsland, 20_000\)/);
  });
});
