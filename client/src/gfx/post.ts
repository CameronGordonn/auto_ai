// Post-processing: soft bloom on things that glow, a gentle colour grade and vignette, with multisampled anti-aliasing.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export interface Post {
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  setSize(w: number, h: number): void;
  /** Stronger bloom at night, when the lanterns matter. */
  setNight(night: number): void;
}

export function buildPost(renderer: THREE.WebGLRenderer, enabled: boolean): Post {
  if (!enabled) {
    return { render: (s, c) => renderer.render(s, c), setSize() {}, setNight() {} };
  }
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.55, 0.9);
  const grade = new ShaderPass(GRADE);
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(grade);
  composer.addPass(new OutputPass());
  return {
    render(scene, camera) {
      renderPass.scene = scene;
      renderPass.camera = camera;
      composer.render();
    },
    setSize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    },
    setNight(night) {
      bloom.strength = 0.35 + night * 0.55;
      grade.uniforms.night.value = night;
      bloom.threshold = 0.92 - night * 0.2;
    },
  };
}

/**
 * A light grade, in linear light before tone mapping: a little more colour, shadows lifted toward a warm tone by
 * day and a cool one by night, and the corners softly darkened, so the island sits in the middle of the frame.
 */
export const GRADE = {
  uniforms: { tDiffuse: { value: null }, night: { value: 0 } },
  vertexShader: /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform float night;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  c.rgb = mix(vec3(l), c.rgb, 1.1);
  vec3 tint = mix(vec3(1.04, 1.0, 0.94), vec3(0.94, 0.98, 1.06), night);
  c.rgb *= mix(tint, vec3(1.0), smoothstep(0.0, 0.6, l));
  vec2 d = vUv - 0.5;
  c.rgb *= 1.0 - smoothstep(0.35, 0.85, length(d * vec2(1.15, 1.0))) * 0.28;
  gl_FragColor = max(c, 0.0);
}`,
};
