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
  /** What the scene itself is drawn into (null: straight to the screen), so its shaders can be compiled for it. */
  target: THREE.WebGLRenderTarget | null;
  /**
   * Compile the passes' own shaders (bloom, grade, output) without waiting on each, as the scene's are: left to the
   * first frame, they held it for over a second.
   */
  compile(): Promise<unknown>;
}

/** Bloom strength by time of night: soft by day, lantern-lit but not blinding at night. */
export const BLOOM = { dayStrength: 0.25, nightStrength: 0.5, radius: 0.35, dayThreshold: 0.95, nightThreshold: 0.85 };

/**
 * How much bloom survives at a camera height: a camera low over the ground sits inside the lanterns' glow, so it
 * gets only 30% of the bloom, rising smoothly to full strength from a height of 25 up.
 */
export function bloomCloseUp(cameraHeight: number): number {
  const t = Math.min(1, Math.max(0, (cameraHeight - 3) / 22));
  return 0.3 + 0.7 * t * t * (3 - 2 * t);
}

export function buildPost(renderer: THREE.WebGLRenderer, enabled: boolean): Post {
  if (!enabled) {
    return { render: (s, c) => renderer.render(s, c), setSize() {}, setNight() {}, target: null, compile: async () => {} };
  }
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, BLOOM.radius, BLOOM.dayThreshold);
  const grade = new ShaderPass(GRADE);
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(grade);
  const output = new OutputPass();
  composer.addPass(output);
  let night = 0;
  return {
    target,
    compile() {
      const passes = [
        bloom.materialHighPassFilter,
        ...bloom.separableBlurMaterials,
        bloom.compositeMaterial,
        bloom.blendMaterial,
        grade.material,
      ];
      // The output pass picks its shader's defines on its first frame: let it, drawing nothing, then compile that one.
      output.render(definesOnly(renderer), target, target, 0, false);
      const was = renderer.getRenderTarget();
      try {
        // The others each draw into a render target of their own, which gives the same shaders as the scene's target;
        // the output pass draws to the screen.
        renderer.setRenderTarget(target);
        const offScreen = renderer.compileAsync(quads(passes), passCamera);
        renderer.setRenderTarget(null);
        return Promise.all([offScreen, renderer.compileAsync(quads([output.material]), passCamera)]);
      } finally {
        renderer.setRenderTarget(was);
      }
    },
    render(scene, camera) {
      bloom.strength = (BLOOM.dayStrength + night * (BLOOM.nightStrength - BLOOM.dayStrength)) * bloomCloseUp(camera.position.y);
      renderPass.scene = scene;
      renderPass.camera = camera;
      composer.render();
    },
    setSize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    },
    setNight(n) {
      night = n;
      grade.uniforms.night.value = n;
      bloom.threshold = BLOOM.dayThreshold - n * (BLOOM.dayThreshold - BLOOM.nightThreshold);
    },
  };
}

/** The one triangle the passes draw the screen with (three's FullScreenQuad), with the same attributes. */
const fullScreen = new THREE.BufferGeometry()
  .setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3))
  .setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
const passCamera = new THREE.OrthographicCamera();

/** A scene of one full-screen triangle per material, to compile them as the passes will draw them. */
export function quads(materials: THREE.Material[]): THREE.Scene {
  const scene = new THREE.Scene();
  for (const m of materials) scene.add(new THREE.Mesh(fullScreen, m));
  return scene;
}

/**
 * A stand-in renderer with the real one's colour space and tone mapping that draws nothing: a pass run against it
 * sets up its shader as it would on its first real frame.
 */
export function definesOnly(renderer: THREE.WebGLRenderer): THREE.WebGLRenderer {
  const { outputColorSpace, toneMapping, toneMappingExposure } = renderer;
  const none = () => {};
  return {
    outputColorSpace,
    toneMapping,
    toneMappingExposure,
    setRenderTarget: none,
    render: none,
    clear: none,
  } as unknown as THREE.WebGLRenderer;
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
