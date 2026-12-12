// The sea's surface: a small water shader. Colour follows the depth of the water below (turquoise over the sand,
// blue further out), foam rolls in along the shore, and the surface mirrors the sky and catches the sun and moon.
import * as THREE from 'three';
import { SEABED } from './layout';
import type { Ground } from './terrain';

/** The depth map covers the square seabed: this wide, centred on the island (#247: it grows with the island). */
export const DEPTH_SPAN = SEABED;
/** Texels a side: about half a unit each, fine enough for the foam to follow the waterline. */
export const DEPTH_TEXELS = Math.ceil(SEABED / 0.55);
/** Depths are stored up to this many units; deeper reads as open sea. */
export const DEPTH_MAX = 4;

/**
 * How deep the water is across the seabed, as bytes (0 on land, 255 at DEPTH_MAX or deeper), row by row from -z to +z.
 * Fine enough (about half a unit a texel) for foam to follow the waterline round every headland and cove.
 */
export function seaDepthData(ground: Ground, seaLevel: number, size = DEPTH_TEXELS): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size - 0.5) * DEPTH_SPAN;
      const z = ((j + 0.5) / size - 0.5) * DEPTH_SPAN;
      const d = Math.min(1, Math.max(0, (seaLevel - ground.heightAt(x, z)) / DEPTH_MAX));
      const k = (j * size + i) * 4;
      out[k] = out[k + 1] = out[k + 2] = Math.round(d * 255);
      out[k + 3] = 255;
    }
  }
  return out;
}

/** What the sky is doing, for the water to mirror and be lit by. Set every frame. */
export interface SeaLight {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color; // already scaled by its intensity
  moonDir: THREE.Vector3;
  moonColor: THREE.Color;
  /** Light falling on the water from everywhere (sky, sun and moon), already divided out like a lit surface. */
  ambient: THREE.Color;
  skyTop: THREE.Color;
  skyHorizon: THREE.Color;
}

const VERT = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec4 color;
varying vec4 vColor;
varying vec3 vWorld;
void main() {
  vColor = color;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform sampler2D depthMap;
uniform float time;
uniform float span;
uniform float depthMax;
uniform vec3 shallow;
uniform vec3 mid;
uniform vec3 foamColor;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 moonDir;
uniform vec3 moonColor;
uniform vec3 ambient;
uniform vec3 skyTop;
uniform vec3 skyHorizon;
uniform float chop;
varying vec4 vColor;
varying vec3 vWorld;

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  vec2 p = vWorld.xz;
  float dist = length(cameraPosition - vWorld);
  // Detail fades with distance, so far water is calm rather than shimmering.
  float near = 1.0 - smoothstep(60.0, 360.0, dist);

  // How deep the water is here: from the depth map over the seabed, open sea beyond it.
  vec2 uv = p / span + 0.5;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float depth = mix(depthMax, texture2D(depthMap, uv).r * depthMax, inside);

  // The surface: a dozen small waves of different lengths running different ways, long swells to short chop.
  // Each fades out once it is too fine to see at this distance, so far water is calm rather than shimmering.
  vec2 g = vec2(0.0);
  float len = 9.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996 + 0.4;
    vec2 dir = vec2(cos(a), sin(a));
    float k = 6.2831853 / len;
    float ph = k * dot(dir, p) - sqrt(9.8 * k) * time * 0.45 + float(i) * 1.7;
    g += dir * cos(ph) * 0.05 * chop * (1.0 - smoothstep(len * 6.0, len * 30.0, dist));
    len *= 0.79;
  }
  // Calmer in the shallows, so the sand reads through.
  g *= mix(0.4, 1.0, smoothstep(0.1, 1.5, depth));
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));

  vec3 v = normalize(cameraPosition - vWorld);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 refl = reflect(-v, n);
  vec3 sky = mix(skyHorizon, skyTop, smoothstep(0.0, 0.55, refl.y));

  // The water's own colour: turquoise over sand, deepening; the open sea's blue (from the vertex colours) beyond.
  vec3 body = mix(shallow, mid, smoothstep(0.05, 1.6, depth));
  body = mix(body, vColor.rgb, smoothstep(1.4, 3.6, depth));
  body *= ambient;

  vec3 col = mix(body, sky, fres * 0.85);
  // Sun and moon glints.
  col += sunColor * pow(max(dot(refl, sunDir), 0.0), 380.0) * 3.0 * near;
  col += sunColor * pow(max(dot(refl, sunDir), 0.0), 40.0) * 0.06;
  col += moonColor * pow(max(dot(refl, moonDir), 0.0), 220.0) * 2.0 * near;

  // Foam: a broken line at the waterline, and bands that roll in across the shallows and fade.
  float grain = vnoise(p * 1.7 + time * 0.15) * 0.6 + vnoise(p * 5.3 - time * 0.2) * 0.4;
  float line = 1.0 - smoothstep(0.0, 0.07 + grain * 0.07, depth);
  float roll = sin(depth * 26.0 + time * 1.3 + grain * 2.5) * 0.5 + 0.5;
  float bands = smoothstep(0.82, 0.97, roll) * (1.0 - smoothstep(0.04, 0.4, depth)) * smoothstep(0.35, 0.65, grain);
  float foam = clamp(line * (0.55 + grain * 0.45) + bands * 0.7, 0.0, 1.0) * inside;
  col = mix(col, foamColor * ambient * 1.15, foam);

  // See-through over the shallows, so the sand shows; opaque before the square seabed ends.
  float alpha = mix(0.62, 0.96, smoothstep(0.0, 1.6, depth));
  alpha = mix(alpha, 1.0, smoothstep(0.82, 1.0, vColor.a));
  alpha = max(alpha, foam);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export interface SeaMaterial {
  material: THREE.ShaderMaterial;
  /** Redraw the depth map (after the coast changes). */
  setDepth(ground: Ground, seaLevel: number): void;
  update(t: number, light: SeaLight): void;
}

/** How choppy the sea is: 1 is a usual day, more in wind (weather.ts sets it). */
export const seaChop = { value: 1 };

export function seaMaterial(): SeaMaterial {
  const size = DEPTH_TEXELS;
  const depthTex = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size, THREE.RGBAFormat);
  depthTex.magFilter = depthTex.minFilter = THREE.LinearFilter;
  depthTex.wrapS = depthTex.wrapT = THREE.ClampToEdgeWrapping;
  const lin = (hex: string) => new THREE.Color(hex);
  const uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    depthMap: { value: depthTex },
    time: { value: 0 },
    span: { value: DEPTH_SPAN },
    depthMax: { value: DEPTH_MAX },
    shallow: { value: lin('#3fbfb0') },
    mid: { value: lin('#1f7490') },
    foamColor: { value: lin('#f4f8f6') },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
    sunColor: { value: new THREE.Color() },
    moonDir: { value: new THREE.Vector3(0, -1, 0) },
    moonColor: { value: new THREE.Color() },
    ambient: { value: new THREE.Color(1, 1, 1) },
    skyTop: { value: new THREE.Color() },
    skyHorizon: { value: new THREE.Color() },
    chop: seaChop,
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    fog: true,
    depthWrite: true,
  });
  return {
    material,
    setDepth(ground, seaLevel) {
      depthTex.image.data = seaDepthData(ground, seaLevel, size);
      depthTex.needsUpdate = true;
    },
    update(t, light) {
      uniforms.time.value = t;
      uniforms.sunDir.value.copy(light.sunDir);
      uniforms.sunColor.value.copy(light.sunColor);
      uniforms.moonDir.value.copy(light.moonDir);
      uniforms.moonColor.value.copy(light.moonColor);
      uniforms.ambient.value.copy(light.ambient);
      uniforms.skyTop.value.copy(light.skyTop);
      uniforms.skyHorizon.value.copy(light.skyHorizon);
    },
  };
}
