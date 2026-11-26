import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { photo, triplanar } from '../client/src/gfx/photo';

/** Run a material's shader changes on the real standard shader, as the renderer would. */
function compiled(m: THREE.Material) {
  const shader = {
    uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms),
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
  m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}

describe('photographic surfaces', () => {
  it('shares one material per surface and tint, so the parts of a landmark still merge into few draw calls', () => {
    expect(photo('planks', '#8a6a4a')).toBe(photo('planks', '#8a6a4a'));
    expect(photo('planks', '#8a6a4a')).not.toBe(photo('planks', '#5a4a3a'));
    expect(photo('rock')).not.toBe(photo('stonewall'));
    expect(photo('rock').map).toBe(photo('rock', '#ff0000').map); // the image itself is loaded once
  });

  it('projects its photo and its bumps from three sides in world space, whatever the shape', () => {
    const s = compiled(photo('slate'));
    expect(s.vertexShader).toContain('vTriPos = (triM * vec4(transformed, 1.0)).xyz');
    expect(s.vertexShader).toContain('instanceMatrix'); // instanced rocks keep their own place in the texture
    expect(s.fragmentShader).not.toContain('#include <map_fragment>');
    expect(s.fragmentShader).not.toContain('#include <normal_fragment_maps>');
    expect(s.fragmentShader).toContain('texture2D(normalMap, tp.xz)');
    expect((s.uniforms.triSize as { value: number }).value).toBeGreaterThan(1);
  });

  it('keeps shader changes made before it, such as cloud shadows', () => {
    const m = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), normalMap: new THREE.Texture() });
    m.onBeforeCompile = (shader) => void (shader.vertexShader += '\n// earlier change');
    triplanar(m, 2, 1);
    const s = compiled(m);
    expect(s.vertexShader).toContain('// earlier change');
    expect(s.vertexShader).toContain('vTriPos');
    expect(m.customProgramCacheKey()).toContain('tri');
  });
});
