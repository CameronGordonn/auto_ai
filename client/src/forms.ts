// Dev tool: renders a grid of random valid body specs to eyeball the body system.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { validateBodySpec } from '../../shared/form';
import { MockProvider } from '../../server/src/llm/mock';
import { buildCreature, type Creature } from './creature/builder';

const seed = Number(new URLSearchParams(location.search).get('seed') ?? Math.floor(Math.random() * 1e6));
document.getElementById('info')!.textContent += ` · seed ${seed}`;
const mock = new MockProvider(seed);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#cfd8dc');
scene.add(new THREE.HemisphereLight('#ffffff', '#667', 1.2));
const sun = new THREE.DirectionalLight('#fff', 2);
sun.position.set(5, 10, 8);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 200);
camera.position.set(0, 14, 34);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.5, 0);

const creatures: Creature[] = [];
const cols = 4;
for (let i = 0; i < 12; i++) {
  const spec = mock.randomForm();
  const v = validateBodySpec(spec);
  if (!v.ok) throw new Error(v.errors.join('; '));
  const c = buildCreature(v.spec);
  c.group.position.set((i % cols - (cols - 1) / 2) * 8, c.rideHeight * 0.5, (Math.floor(i / cols) - 1) * 8);
  c.group.rotation.y = 0.6;
  scene.add(c.group);
  creatures.push(c);
}

const timer = new THREE.Timer();
renderer.setAnimationLoop((ts) => {
  timer.update(ts);
  const t = timer.getElapsed();
  creatures.forEach((c, i) => c.update(t, i % 2 === 0));
  controls.update();
  renderer.render(scene, camera);
});
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});
