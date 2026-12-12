// Dev tool: renders a grid of random valid body specs to eyeball the body system.
// ?live shows the being's own form up close; ?form=<json> shows any one form; add &night for dusk light.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { validateBodySpec } from '../../shared/form';
import type { BodySpec } from '../../shared/types';
import { MockProvider } from '../../server/src/llm/mock';
import { buildCreature, type Creature } from './creature/builder';

const q = new URLSearchParams(location.search);
const seed = Number(q.get('seed') ?? Math.floor(Math.random() * 1e6));
const night = q.has('night');
const info = document.getElementById('info')!;
const mock = new MockProvider(seed);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping; // as on the island
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // what three r187 uses for PCFSoftShadowMap anyway
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(night ? '#0f1724' : '#cfd8dc');
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = night ? 0.15 : 0.6;
scene.add(new THREE.HemisphereLight(night ? '#40507a' : '#ffffff', night ? '#101418' : '#667', night ? 0.4 : 1.2));
const sun = new THREE.DirectionalLight(night ? '#9fb4ff' : '#fff', night ? 0.4 : 2);
sun.position.set(5, 10, 8);
sun.castShadow = true;
Object.assign(sun.shadow.camera, {
  left: -20,
  right: 20,
  top: 20,
  bottom: -20,
});
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(40, 64).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({
    color: night ? '#26332a' : '#8fa98a',
    roughness: 1,
  }),
);
ground.receiveShadow = true;
scene.add(ground);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 200);
const controls = new OrbitControls(camera, renderer.domElement);
const creatures: Creature[] = [];

function place(spec: BodySpec, x: number, z: number) {
  const v = validateBodySpec(spec);
  if (!v.ok) throw new Error(v.errors.join('; '));
  const c = buildCreature(v.spec);
  c.group.position.set(x, c.rideHeight, z);
  c.group.rotation.y = 0.6;
  c.setNight(night ? 1 : 0);
  scene.add(c.group);
  creatures.push(c);
  return c;
}

async function one(): Promise<BodySpec | null> {
  if (q.has('form')) return JSON.parse(q.get('form')!) as BodySpec;
  if (q.has('live'))
    return (
      (await (await fetch('/api/mind')).json()) as {
        identity: { form: BodySpec };
      }
    ).identity.form;
  return null;
}

let single: BodySpec | null = null;
void one().then((form) => {
  single = form;
  if (single) {
    const c = place(single, 0, 0);
    info.textContent = 'One form, up close. Drag to turn it.';
    controls.target.set(0, c.rideHeight, 0);
    camera.position.set(c.radius * 1.6, c.rideHeight + c.radius * 0.7, c.radius * 3.2);
  } else {
    info.textContent = `Random valid body specs. Reload for new ones, or add ?seed=N, ?live or ?form=<json>. Seed ${seed}.`;
    const cols = 4;
    for (let i = 0; i < 12; i++) place(mock.randomForm(), ((i % cols) - (cols - 1) / 2) * 8, (Math.floor(i / cols) - 1) * 8);
    camera.position.set(0, 14, 34);
    controls.target.set(0, 1.5, 0);
  }
});

const timer = new THREE.Timer();
renderer.setAnimationLoop((ts) => {
  timer.update(ts);
  const t = timer.getElapsed();
  creatures.forEach((c, i) => c.update(t, !single && i % 2 === 0));
  controls.update();
  renderer.render(scene, camera);
});
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});
