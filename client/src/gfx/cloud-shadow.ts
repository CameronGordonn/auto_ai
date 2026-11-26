// Slow shadows of clouds passing over the island: patches where the sun's direct light is dimmed, drifting with the
// wind. Added to the ground's and the grass's materials, so both darken together.
import type * as THREE from 'three';

const uniforms = { uCloudTime: { value: 0 }, uCloudStrength: { value: 0 } };

/** Set each frame: the time, and how bright the day is (no cloud shadows at night). */
export function updateCloudShadows(t: number, day: number): void {
  uniforms.uCloudTime.value = t;
  uniforms.uCloudStrength.value = 0.38 * day;
}

const NOISE = /* glsl */ `
uniform float uCloudTime;
uniform float uCloudStrength;
varying vec3 vCloudPos;
float cloudHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cloudNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cloudHash(i), cloudHash(i + vec2(1.0, 0.0)), f.x), mix(cloudHash(i + vec2(0.0, 1.0)), cloudHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cloudShade(vec2 p) {
  vec2 q = p / 38.0 + vec2(uCloudTime * 0.012, uCloudTime * 0.005);
  float n = cloudNoise(q) * 0.65 + cloudNoise(q * 2.3 + 7.0) * 0.35;
  return 1.0 - uCloudStrength * smoothstep(0.52, 0.72, n);
}`;

/** Give a standard material cloud shadows, keeping anything it already changes in its shaders. */
export function withCloudShadows(mat: THREE.MeshStandardMaterial): void {
  const before = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCloudPos;').replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      #ifdef USE_INSTANCING
        vCloudPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      #else
        vCloudPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #endif`,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${NOISE}`).replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      float cloudK = cloudShade(vCloudPos.xz);
      reflectedLight.directDiffuse *= cloudK;
      reflectedLight.directSpecular *= cloudK;`,
    );
  };
  mat.customProgramCacheKey = () => `${key()}|clouds`;
}
