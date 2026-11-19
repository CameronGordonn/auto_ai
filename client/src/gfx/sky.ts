// Sky, sun, moon, stars, clouds and the light they cast, all driven by the time of day.
import * as THREE from 'three';
import { rng } from './noise';
import { glowDot } from './textures';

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
  const skyMat = new THREE.ShaderMaterial({ uniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false });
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
  const starMat = new THREE.PointsMaterial({ size: 3.2, map: glowDot(), transparent: true, depthWrite: false, opacity: 0, sizeAttenuation: false, fog: false });
  const stars = new THREE.Points(starGeo, starMat);
  group.add(stars);

  // Clouds: soft clusters drifting high over the island.
  const cloudMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, transparent: true, opacity: 0.92, flatShading: true });
  const clouds = new THREE.Group();
  for (let i = 0; i < 11; i++) {
    const c = new THREE.Group();
    const n = 4 + Math.floor(r() * 5);
    for (let k = 0; k < n; k++) {
      const s = 3 + r() * 4;
      const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), cloudMat);
      puff.position.set((k - n / 2) * 3.4 + r() * 2, r() * 2, r() * 4 - 2);
      puff.scale.y = 0.6;
      c.add(puff);
    }
    const a = r() * Math.PI * 2;
    const d = 30 + r() * 110;
    c.position.set(Math.cos(a) * d, 45 + r() * 25, Math.sin(a) * d);
    c.userData.speed = 0.4 + r() * 0.5;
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
    update(dayPhase, t, renderer, scene, quality) {
      const a = (dayPhase - 0.25) * Math.PI * 2; // sunrise at 6am, sunset at 6pm
      const sunDir = new THREE.Vector3(Math.cos(a), Math.sin(a), 0.35).normalize();
      const elev = sunDir.y;
      const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.22);
      const dusk = Math.max(0, 1 - Math.abs(elev) / 0.28);
      rig.day = day;
      pal.top.copy(P.night.top).lerp(P.day.top, day).lerp(P.dusk.top, dusk * 0.5);
      pal.horizon.copy(P.night.horizon).lerp(P.day.horizon, day).lerp(P.dusk.horizon, dusk * 0.75);
      pal.glow.copy(P.night.glow).lerp(P.day.glow, day).lerp(P.dusk.glow, dusk);
      uniforms.top.value.copy(pal.top);
      uniforms.horizon.value.copy(pal.horizon);
      uniforms.below.value.copy(pal.horizon).multiplyScalar(0.55);
      uniforms.glow.value.copy(pal.glow);
      uniforms.glowStrength.value = 0.35 + dusk * 0.9;
      uniforms.sunDir.value.copy(sunDir);
      uniforms.sunDisc.value = THREE.MathUtils.smoothstep(elev, -0.05, 0.02);
      const moonDir = sunDir.clone().negate().setZ(-0.3).normalize();
      uniforms.moonDir.value.copy(moonDir);
      uniforms.moonDisc.value = THREE.MathUtils.smoothstep(moonDir.y, -0.02, 0.1) * (1 - day);

      sun.position.copy(sunDir).multiplyScalar(120);
      sun.intensity = 2.6 * day;
      sun.color.set('#fff1d6').lerp(new THREE.Color('#ffb070'), dusk * 0.8);
      sun.castShadow = day > 0.02;
      moon.position.copy(moonDir).multiplyScalar(120);
      moon.intensity = 0.95 * (1 - day) * THREE.MathUtils.smoothstep(moonDir.y, -0.05, 0.15);
      hemi.intensity = 0.42 + 0.61 * day; // enough sky light after dark for the paths and trees to read
      hemi.color.copy(pal.horizon).lerp(new THREE.Color('#ffffff'), 0.4);
      hemi.groundColor.set('#3e4a30').multiplyScalar(0.4 + day * 0.6);

      starMat.opacity = (1 - day) * 0.95;
      stars.rotation.y = t * 0.003;
      for (const c of clouds.children) {
        c.position.x += c.userData.speed * 0.016;
        if (c.position.x > 160) c.position.x = -160;
      }
      cloudMat.color.copy(pal.horizon).lerp(new THREE.Color('#ffffff'), 0.25 + day * 0.6).lerp(P.dusk.glow, dusk * 0.25);

      const fog = scene.fog as THREE.FogExp2;
      fog.color.copy(pal.horizon).lerp(pal.top, 0.15);
      fog.density = (quality === 'high' ? 0.0022 : 0.003) * (1 + (1 - day) * 0.6);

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
