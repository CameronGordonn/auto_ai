// Sky, sun, moon, stars, clouds and the light they cast, all driven by the time of day.
import * as THREE from 'three';
import { rng } from './noise';
import { cloudPuff, glowDot } from './textures';
import type { SeaLight } from './water';

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // always at the far plane
}`;
const SKY_FRAG = /* glsl */ `
uniform vec3 top; uniform vec3 horizon; uniform vec3 below; uniform vec3 sunDir; uniform vec3 sunColor; uniform vec3 glow;
uniform float glowStrength; uniform float sunDisc; uniform vec3 moonDir; uniform float moonDisc;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 c = mix(horizon, top, pow(smoothstep(0.0, 0.65, h), 0.8));
  c = mix(c, below, smoothstep(0.0, -0.25, h));
  float s = max(dot(d, sunDir), 0.0);
  c += glow * glowStrength * (pow(s, 6.0) * 0.6 + pow(s, 40.0) * 0.6) * smoothstep(-0.3, 0.1, h);
  c += sunColor * sunDisc * smoothstep(0.9993, 0.9997, s);
  float m = max(dot(d, moonDir), 0.0);
  c += vec3(0.85, 0.9, 1.0) * moonDisc * (smoothstep(0.9990, 0.9994, m) + pow(m, 80.0) * 0.08);
  gl_FragColor = vec4(c, 1.0);
}`;

interface Palette {
  top: THREE.Color;
  horizon: THREE.Color;
  glow: THREE.Color;
}
const WHITE = new THREE.Color('#ffffff');
const GREY = new THREE.Color();
const OVERCAST_GREY = new THREE.Color('#8f9ba3');
const cloudTint = new THREE.Color();
const scratch = new THREE.Color();
const P = {
  day: { top: new THREE.Color('#3f7fc4'), horizon: new THREE.Color('#bcd6e8'), glow: new THREE.Color('#fff2d0') },
  dusk: { top: new THREE.Color('#33466f'), horizon: new THREE.Color('#f2a173'), glow: new THREE.Color('#ff9a52') },
  night: { top: new THREE.Color('#050913'), horizon: new THREE.Color('#152038'), glow: new THREE.Color('#2a3a66') },
};

export interface SkyRig {
  group: THREE.Group;
  sun: THREE.DirectionalLight;
  /** 0 at night, 1 in full day. */
  day: number;
  /** The sun, moon and sky colours, for the sea's shader. */
  light: SeaLight;
  /** The weather's part (weather.ts), 0..1: grey sky and a hidden sun, and fog. Set before update(). */
  overcast: number;
  haze: number;
  update(dayPhase: number, t: number, renderer: THREE.WebGLRenderer, scene: THREE.Scene, quality: 'high' | 'low'): void;
}

export function buildSky(): SkyRig {
  const group = new THREE.Group();
  const uniforms = {
    top: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    below: { value: new THREE.Color('#29434a') },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
    sunColor: { value: new THREE.Color('#fff6dc').multiplyScalar(6) },
    glow: { value: new THREE.Color() },
    glowStrength: { value: 1 },
    sunDisc: { value: 1 },
    moonDir: { value: new THREE.Vector3(0, -1, 0) },
    moonDisc: { value: 0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), skyMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1;
  group.add(dome);

  // Stars: fade in at night, turn slowly.
  const r = rng(3);
  const starPos: number[] = [];
  for (let i = 0; i < 1800; i++) {
    const u = r() * 2 - 1;
    const a = r() * Math.PI * 2;
    const y = Math.abs(u) * 0.95 + 0.05;
    const s = Math.sqrt(1 - y * y);
    starPos.push(Math.cos(a) * s * 800, y * 800, Math.sin(a) * s * 800);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({
    size: 3.2,
    map: glowDot(),
    transparent: true,
    depthWrite: false,
    opacity: 0,
    sizeAttenuation: false,
    fog: false,
  });
  const stars = new THREE.Points(starGeo, starMat);
  group.add(stars);

  // Clouds: soft puffs in loose clusters, drifting high over the island and well above any view of it.
  const puff = cloudPuff();
  const clouds = new THREE.Group();
  const cloudMats: THREE.SpriteMaterial[] = [];
  for (let i = 0; i < 22; i++) {
    const c = new THREE.Group();
    const mat = new THREE.SpriteMaterial({ map: puff, transparent: true, depthWrite: false, opacity: 0.9, fog: true });
    cloudMats.push(mat);
    const n = 7 + Math.floor(r() * 8);
    const long = 14 + r() * 18;
    for (let k = 0; k < n; k++) {
      const s = new THREE.Sprite(mat);
      const u = k / (n - 1) - 0.5;
      const size = (16 + r() * 16) * (1 - Math.abs(u) * 0.9);
      s.scale.set(size * 1.3, size, 1);
      s.position.set(u * long * 2 + (r() - 0.5) * 6, (1 - Math.abs(u) * 2) * 4 + r() * 3, (r() - 0.5) * 14);
      c.add(s);
    }
    const a = r() * Math.PI * 2;
    // Far enough out that no view of the island comes near one; low enough to sit along the horizon.
    const d = 200 + r() * 260;
    c.position.set(Math.cos(a) * d, 38 + r() * 55, Math.sin(a) * d);
    c.scale.setScalar(1 + r() * 0.8);
    clouds.add(c);
  }
  group.add(clouds);

  const sun = new THREE.DirectionalLight('#fff1d6', 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -62, right: 62, top: 62, bottom: -62, near: 1, far: 260 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  const moon = new THREE.DirectionalLight('#9fb4ff', 0);
  const hemi = new THREE.HemisphereLight('#cfe3ff', '#4a5a3a', 0.9);
  group.add(sun, sun.target, moon, hemi);

  // The environment (reflections and soft sky light) is re-rendered from the sky when the time changes.
  const envScene = new THREE.Scene();
  const envDome = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), skyMat);
  envScene.add(envDome);
  let pmrem: THREE.PMREMGenerator | null = null;
  let envTarget: THREE.WebGLRenderTarget | null = null;
  let envPhase = -1;

  const pal: Palette = { top: new THREE.Color(), horizon: new THREE.Color(), glow: new THREE.Color() };
  const rig: SkyRig = {
    group,
    sun,
    day: 1,
    overcast: 0,
    haze: 0,
    light: {
      sunDir: new THREE.Vector3(),
      sunColor: new THREE.Color(),
      moonDir: new THREE.Vector3(),
      moonColor: new THREE.Color(),
      ambient: new THREE.Color(),
      skyTop: new THREE.Color(),
      skyHorizon: new THREE.Color(),
    },
    update(dayPhase, t, renderer, scene, quality) {
      const a = (dayPhase - 0.25) * Math.PI * 2; // sunrise at 6am, sunset at 6pm
      const sunDir = new THREE.Vector3(Math.cos(a), Math.sin(a), 0.35).normalize();
      const elev = sunDir.y;
      const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.22);
      const dusk = Math.max(0, 1 - Math.abs(elev) / 0.28);
      rig.day = day;
      pal.top
        .copy(P.night.top)
        .lerp(P.day.top, day)
        .lerp(P.dusk.top, dusk * 0.5);
      pal.horizon
        .copy(P.night.horizon)
        .lerp(P.day.horizon, day)
        .lerp(P.dusk.horizon, dusk * 0.75);
      pal.glow.copy(P.night.glow).lerp(P.day.glow, day).lerp(P.dusk.glow, dusk);
      // Under cloud the sky greys over, as dark as the hour.
      const oc = rig.overcast;
      if (oc > 0) {
        GREY.copy(OVERCAST_GREY).multiplyScalar(0.12 + day * 0.88);
        pal.top.lerp(GREY, oc * 0.8);
        pal.horizon.lerp(GREY, oc * 0.6);
        pal.glow.lerp(GREY, oc * 0.7);
      }
      uniforms.top.value.copy(pal.top);
      uniforms.horizon.value.copy(pal.horizon);
      uniforms.below.value.copy(pal.horizon).multiplyScalar(0.55);
      uniforms.glow.value.copy(pal.glow);
      uniforms.glowStrength.value = 0.35 + dusk * 0.9;
      uniforms.sunDir.value.copy(sunDir);
      uniforms.sunDisc.value = THREE.MathUtils.smoothstep(elev, -0.05, 0.02) * (1 - oc);
      const moonDir = sunDir.clone().negate().setZ(-0.3).normalize();
      uniforms.moonDir.value.copy(moonDir);
      uniforms.moonDisc.value = THREE.MathUtils.smoothstep(moonDir.y, -0.02, 0.1) * (1 - day);

      sun.position.copy(sunDir).multiplyScalar(120);
      // A golden sun stays on for a while as it sets, so evenings glow rather than going grey.
      sun.intensity = (2.6 * day + 0.9 * dusk * THREE.MathUtils.smoothstep(elev, -0.04, 0.05)) * (1 - oc * 0.8);
      sun.color.set('#fff1d6').lerp(new THREE.Color('#ffb070'), dusk * 0.65);
      sun.castShadow = day > 0.02;
      sun.shadow.intensity = 1 - oc * 0.85; // shadows fade under thick cloud, without recompiling the materials
      moon.position.copy(moonDir).multiplyScalar(120);
      moon.intensity = 0.95 * (1 - day) * THREE.MathUtils.smoothstep(moonDir.y, -0.05, 0.15) * (1 - oc * 0.8);
      hemi.intensity = (0.42 + 0.61 * day + 0.3 * dusk) * (1 - oc * 0.15); // enough sky light after dark for the paths and trees to read
      // Fill light from the whole sky, cooler than the sun: warm light and cool shade keep the greens green at dusk.
      hemi.color.copy(pal.top).lerp(pal.horizon, 0.35).lerp(WHITE, 0.55);
      hemi.groundColor.set('#3e4a30').multiplyScalar(0.4 + day * 0.6);

      starMat.opacity = (1 - day) * 0.95 * (1 - oc);
      stars.rotation.y = t * 0.003;
      clouds.rotation.y = t * 0.0015; // they drift round the island, never across it
      cloudTint
        .copy(pal.horizon)
        .lerp(WHITE, 0.3 + day * 0.6)
        .lerp(P.dusk.glow, dusk * 0.35);
      for (const m of cloudMats) {
        m.color.copy(cloudTint);
        m.opacity = Math.min(1, 0.55 + day * 0.4 + oc * 0.3);
      }

      // What the water mirrors and is lit by.
      const L = rig.light;
      L.sunDir.copy(sunDir);
      L.sunColor.copy(sun.color).multiplyScalar(sun.intensity);
      L.moonDir.copy(moonDir);
      L.moonColor.copy(moon.color).multiplyScalar(moon.intensity);
      L.skyTop.copy(pal.top);
      L.skyHorizon.copy(pal.horizon);
      L.ambient
        .copy(hemi.color)
        .multiplyScalar(hemi.intensity)
        .add(scratch.copy(L.sunColor).multiplyScalar(Math.max(0, sunDir.y)))
        .add(scratch.copy(L.moonColor).multiplyScalar(Math.max(0, moonDir.y)))
        .multiplyScalar(1 / Math.PI);

      const fog = scene.fog as THREE.FogExp2;
      fog.color.copy(pal.horizon).lerp(pal.top, 0.15);
      fog.density = (quality === 'high' ? 0.0022 : 0.003) * (1 + (1 - day) * 0.6) * (1 + rig.haze * 3.5 + oc * 0.8);

      // Rebuild reflections when the light has changed noticeably (every few minutes of world time).
      if (Math.abs(dayPhase - envPhase) > 0.004 || !envTarget) {
        envPhase = dayPhase;
        pmrem ??= new THREE.PMREMGenerator(renderer);
        const next = pmrem.fromScene(envScene, 0.02);
        envTarget?.dispose();
        envTarget = next;
        scene.environment = envTarget.texture;
        scene.environmentIntensity = 0.35 + day * 0.65;
      }
    },
  };
  return rig;
}
